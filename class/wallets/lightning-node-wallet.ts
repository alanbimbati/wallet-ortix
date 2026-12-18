import { CipherSeed } from 'aezeed';

import * as BlueElectrum from '../../blue_modules/BlueElectrum';
import { deleteLndNode, getLnd, getLndStatus, isRpcReady, nodeIdFor, startLnd } from '../../blue_modules/ortix-lnd';
import {
  awaitTor,
  clearBackupFile,
  cloudBackupStatus,
  disconnectTelegramBackup,
  saveBackupFile,
  sendTelegramBackup,
  telegramBackupStatus,
  unlinkCloudBackup,
} from '../../blue_modules/ortix-node';
import { base64ToUint8Array, hexToUint8Array, uint8ArrayToBase64, uint8ArrayToHex } from '../../blue_modules/uint8array-extras';
import { errorMessage } from '../../helpers/errorMessage';
import { isOnion, LightningPeer, shortPubkey, SUGGESTED_PEERS } from '../../helpers/lightning-nodes';
import loc, { formatBalance } from '../../loc';
import { BitcoinUnit } from '../../models/bitcoinUnits';
import { randomBytes } from '../rng';
import { LightningCustodianWallet } from './lightning-custodian-wallet';

export type NodeChannelState = 'open' | 'offline' | 'opening' | 'closing';

export interface NodeChannel {
  channelPoint: string;
  peerPubkey: string;
  peerName: string;
  capacity: number;
  /** spendable: our balance minus the reserve the protocol keeps locked */
  canSend: number;
  canReceive: number;
  state: NodeChannelState;
  /** opening or closing: our part, which is not in the balance */
  pendingSats?: number;
  /** force close only: blocks until the funds come back */
  blocksLeft?: number;
  /** the transaction that closes it, when LND knows it */
  closingTxid?: string;
}

/** The on-chain transaction to look at: the closing one for a channel that is closing, or else the opening one. */
export const channelTxid = (channel: NodeChannel): string | undefined =>
  (channel.state === 'closing' ? channel.closingTxid : channel.channelPoint.split(':')[0]) || undefined;

export interface PendingLine {
  text: string;
  txid?: string;
}

/** A channel the user asked for before the node had the money: it is opened as soon as the deposit confirms. */
export interface PlannedChannel {
  peer: LightningPeer;
  amount: number;
  error?: string;
}

// lnrpc enums, written out so this file does not load the protobufs
const PAYMENT_SUCCEEDED = 2;
/** LND's own connections for a restore end within moments */
const RESTORE_SETTLE_MS = 3000;
const PAYMENT_FAILED = 3;
const FAILURE = { TIMEOUT: 1, NO_ROUTE: 2, INCORRECT_DETAILS: 4, INSUFFICIENT_BALANCE: 5 } as const;
const INVOICE_SETTLED = 1;
const INVOICE_CANCELED = 2;
const UNUSED_WITNESS_PUBKEY_HASH = 2;

const CONF_TARGET = 6;
const HISTORY_LIMIT = 200n;
const PAYMENT_TIMEOUT_S = 60;
const PAYMENT_POLL_MS = 2000;
const PAYMENT_GIVE_UP_NS = 90n * 1000000000n;
const CHANNELS_WARMUP_MS = 20000;
// LND keeps this on-chain to speed up a force close
export const ANCHOR_RESERVE = 10000;
const FUNDING_VSIZE = 250;
const FALLBACK_FEE_RATE = 20;
// sat/vB. The two nodes meet halfway between their fee estimates: with LND's default cap (3 times ours) a peer with
// a higher estimate makes the closing fail when fees are low.
const MIN_CLOSE_FEE_CAP = 50;
const CLOSE_TIMEOUT_MS = 60000;
const ASK_TIMEOUT_MS = 30000;
const MEMPOOL_TIMEOUT_MS = 5000;
// both come before anything reached the peer: later errors must not be retried
const PEER_DROPPED = /is not online|unable to send funding request/i;
const PEER_ATTEMPTS = 6;
const PEER_RETRY_MS = 3000;
// If the other side publishes an old state we must come online within this many blocks (a week): phones sleep a lot.
const REMOTE_CSV_DELAY = 1008;
export const MIN_CHANNEL_SATS = 20000;

/**
 * The smallest channel a node accepts, read from its refusal: nodes do not publish it. LND, Eclair (ACINQ) and Core
 * Lightning each have their own words.
 */
export const minChannelFrom = (refusal: string): number | undefined => {
  const btc = /min(?:imum)? chan(?:nel)? size of ([\d.]+) BTC/i.exec(refusal);
  if (btc) return Math.round(Number(btc[1]) * 1e8);
  const sats = /\bmin=(\d+)/i.exec(refusal) ?? /below (?:min(?:imum)?(?: of)? )?(\d+)\s?sat/i.exec(refusal);
  return sats ? Number(sats[1]) : undefined;
};

class ChannelTooSmall extends Error {
  constructor(
    peer: LightningPeer,
    readonly min: number,
  ) {
    super(loc.formatString(loc.ortix_ln.peer_min, { name: peer.name, min: formatBalance(min, BitcoinUnit.SATS, true) }));
  }
}

/** Wallet Ortix: a Lightning wallet backed by the LND node inside the app. The secret is LND's 24 word aezeed. */
export class LightningNodeWallet extends LightningCustodianWallet {
  static readonly type = 'lightningNodeWallet';
  static readonly typeReadable = 'Lightning';
  static readonly subtitleReadable = 'LND';
  // @ts-ignore: override
  public readonly type = LightningNodeWallet.type;
  public readonly typeReadable = LightningNodeWallet.typeReadable;

  channels: NodeChannel[] = [];
  onchainConfirmed: number = 0;
  onchainUnconfirmed: number = 0;
  plannedChannel?: PlannedChannel;
  /** set on import: LND has to look for old on-chain funds the first time it starts */
  needsRecovery: boolean = false;
  /** channels covered by the last backup file the user saved */
  backedUpChannels: string[] = [];
  /** channels in the last file written by autoBackup */
  savedChannels: string[] = [];
  /** where that file is */
  backupPath: string = '';
  /** all the traffic of the node through Tor; applies from the next start of the app */
  torOnly: boolean = false;
  /** the node stays online with the app closed, behind a notification always shown */
  alwaysOnline: boolean = true;

  async generate(): Promise<void> {
    this.secret = CipherSeed.random().toMnemonic();
  }

  setSecret(newSecret: string): this {
    this.secret = newSecret.trim().toLowerCase().replace(/\s+/g, ' ');
    return this;
  }

  getSecret(): string {
    return this.secret;
  }

  getBaseURI(): undefined {
    return undefined;
  }

  async init(): Promise<void> {
    await this.startNode();
  }

  // LNDHub logins do not exist here
  async checkLogin(): Promise<void> {}
  async authorize(): Promise<void> {}
  async fetchPendingTransactions(): Promise<void> {}

  async startNode(): Promise<void> {
    await startLnd(this.secret, this.needsRecovery, this.torOnly);
    this.needsRecovery = false;
  }

  isNodeReady(): boolean {
    return isRpcReady(this.secret) && getLndStatus().phase === 'ready';
  }

  private _assertReady(): void {
    if (!this.isNodeReady()) throw new Error(loc.ortix_ln.not_ready);
  }

  async fetchBalance(): Promise<void> {
    if (!isRpcReady(this.secret)) {
      // the first start takes a minute: keep the last known balance, the node reports when it is ready
      this.startNode().catch(e => console.log('[LightningNodeWallet] start failed:', errorMessage(e)));
      return;
    }
    const onchain = await getLnd().walletBalance({});
    this.onchainConfirmed = Number(onchain.confirmedBalance);
    this.onchainUnconfirmed = Math.max(Number(onchain.unconfirmedBalance), await this._depositInMempool());
    const { localBalance } = await getLnd().channelBalance({});
    this.balance = Number(localBalance?.sat ?? 0n);
    this._lastBalanceFetch = Date.now();
    if (this.isNodeReady()) await this.fetchChannels();
  }

  /**
   * The node reads blocks only, so it sees a deposit once confirmed: until then the Electrum server of the app knows about it.
   * Not asked with Tor only, where the address must not leave Tor. Never fails, and never holds the refresh for long.
   */
  async _depositInMempool(): Promise<number> {
    const address = this.refill_addressess[0];
    if (!address || this.torOnly) return 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<number>(resolve => {
      timer = setTimeout(() => resolve(0), MEMPOOL_TIMEOUT_MS);
    });
    const deposit = BlueElectrum.getBalanceByAddress(address).then(
      ({ unconfirmed }) => Math.max(unconfirmed, 0),
      () => 0,
    );
    return Promise.race([deposit, timeout]).finally(() => clearTimeout(timer));
  }

  async fetchTransactions(): Promise<void> {
    if (!isRpcReady(this.secret)) return;
    const { payments } = await getLnd().listPayments({ reversed: true, maxPayments: HISTORY_LIMIT, includeIncomplete: true });
    this.transactions_raw = payments
      .filter(p => p.status !== PAYMENT_FAILED)
      .map(p => ({
        type: 'paid_invoice' as const,
        payment_hash: p.paymentHash,
        payment_preimage: p.paymentPreimage,
        payment_request: p.paymentRequest,
        amt: Number(p.valueSat),
        fee: Number(p.feeSat),
        timestamp: Number(p.creationTimeNs / 1000000000n),
        memo: this._memoOf(p.paymentRequest),
        ispaid: p.status === PAYMENT_SUCCEEDED,
      }))
      // LightningCustodianWallet.getTransactions() expects the newest last
      .sort((a, b) => a.timestamp - b.timestamp);
    await this.fetchUserInvoices();
    this._lastTxFetch = Date.now();
  }

  private _memoOf(paymentRequest: string): string {
    if (!paymentRequest) return '';
    try {
      return this.decodeInvoice(paymentRequest).description;
    } catch {
      return '';
    }
  }

  async getUserInvoices() {
    if (!isRpcReady(this.secret)) return this.user_invoices_raw;
    const { invoices } = await getLnd().listInvoices({ reversed: true, numMaxInvoices: HISTORY_LIMIT });
    this.user_invoices_raw = invoices.map(i => ({
      type: 'user_invoice' as const,
      payment_hash: uint8ArrayToHex(i.rHash),
      payment_request: i.paymentRequest,
      payment_preimage: uint8ArrayToHex(i.rPreimage),
      description: i.memo,
      amt: Number(i.state === INVOICE_SETTLED ? i.amtPaidSat : i.value),
      ispaid: i.state === INVOICE_SETTLED,
      failed: i.state === INVOICE_CANCELED,
      expire_time: Number(i.expiry),
      timestamp: Number(i.creationDate),
    }));
    return this.user_invoices_raw;
  }

  async addInvoice(amt: number, memo: string): Promise<string> {
    this._assertReady();
    // nobody could pay an invoice bigger than the room in the channels
    await this.fetchChannels();
    const room = this.channels.reduce((sum, c) => sum + c.canReceive, 0);
    if (room === 0 || amt > room) {
      throw new Error(loc.formatString(loc.ortix_ln.receive_no_room, { amount: formatBalance(room, BitcoinUnit.SATS, true) }));
    }
    // private: our channels are not announced, so the invoice has to carry the hint on how to reach us
    const { paymentRequest } = await getLnd().addInvoice({ value: BigInt(Math.round(amt)), memo, private: true });
    return paymentRequest;
  }

  /** Most we accept to pay in routing fees. */
  getMaxFee(sats: number): number {
    return Math.max(10, Math.ceil(sats * 0.01));
  }

  async payInvoice(invoice: string, freeAmount: number = 0): Promise<void> {
    this._assertReady();
    const decoded = this.decodeInvoice(invoice);
    const hasAmount = (decoded.num_millisatoshis ?? 0) > 0 || decoded.num_satoshis > 0;
    const sats = hasAmount ? decoded.num_satoshis : freeAmount;
    const deadline = Date.now() + CHANNELS_WARMUP_MS;
    for (;;) {
      const failure = await this._sendPayment(invoice, hasAmount ? 0 : freeAmount, sats);
      if (failure === undefined) return;
      // Channels count as empty until the peer is connected, which takes a few seconds after the node starts or a
      // channel opens. Nothing left the node: try again if the money is there.
      await this.fetchChannels();
      const available = this.channels.reduce((sum, c) => sum + c.canSend, 0);
      if (failure !== FAILURE.INSUFFICIENT_BALANCE || available < sats || Date.now() > deadline) {
        throw new Error(this._failureText(failure));
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /**
   * The result comes from the payment stream or, should its last message get lost, from LND's payment list: an
   * unknown result would invite the user to pay twice.
   * @returns why the payment failed, undefined if it went through
   */
  private _sendPayment(invoice: string, amt: number, sats: number): Promise<number | undefined> {
    const lnd = getLnd();
    const hash = this.decodeInvoice(invoice).payment_hash;
    const startedAt = BigInt(Date.now()) * 1000000n;
    return new Promise((resolve, reject) => {
      let isDone = false;
      const finish = (settle: () => void) => {
        if (isDone) return;
        isDone = true;
        clearInterval(poll);
        unsubscribe?.();
        settle();
      };
      const onPayment = (payment: { status: number; paymentPreimage: string; paymentHash: string; failureReason: number }) => {
        if (payment.status === PAYMENT_SUCCEEDED) {
          this.last_paid_invoice_result = {
            payment_preimage: payment.paymentPreimage,
            payment_hash: payment.paymentHash,
            payment_request: invoice,
          };
          finish(() => resolve(undefined));
        } else if (payment.status === PAYMENT_FAILED) {
          finish(() => resolve(payment.failureReason));
        }
      };
      const poll = setInterval(async () => {
        try {
          const { payments } = await lnd.listPayments({ includeIncomplete: true, reversed: true, maxPayments: 10n });
          // an older record is the previous attempt at the same invoice
          const payment = payments.find(p => p.paymentHash === hash && p.creationTimeNs >= startedAt);
          if (payment) onPayment(payment);
        } catch (e) {
          console.log('[LightningNodeWallet] payment lookup failed:', errorMessage(e));
        }
        if (BigInt(Date.now()) * 1000000n - startedAt > PAYMENT_GIVE_UP_NS) finish(() => reject(new Error(loc.ortix_ln.pay_pending)));
      }, PAYMENT_POLL_MS);
      const unsubscribe = lnd.routerSendPaymentV2(
        {
          paymentRequest: invoice,
          amt: BigInt(amt),
          timeoutSeconds: PAYMENT_TIMEOUT_S,
          feeLimitSat: BigInt(this.getMaxFee(sats)),
          noInflightUpdates: true,
        },
        onPayment,
        // EOF is the normal end of the stream: the result was sent before it, or the list has it
        e => e !== 'EOF' && finish(() => reject(new Error(e))),
      );
    });
  }

  private _failureText(reason: number): string {
    switch (reason) {
      case FAILURE.TIMEOUT:
        return loc.ortix_ln.pay_timeout;
      case FAILURE.NO_ROUTE:
        return loc.ortix_ln.pay_no_route;
      case FAILURE.INCORRECT_DETAILS:
        return loc.ortix_ln.pay_wrong_details;
      case FAILURE.INSUFFICIENT_BALANCE:
        return loc.ortix_ln.pay_no_balance;
      default:
        return loc.ortix_ln.pay_failed;
    }
  }

  async allowOnchainAddress(): Promise<boolean> {
    return true;
  }

  async fetchBtcAddress(): Promise<void> {
    if (!isRpcReady(this.secret)) throw new Error(loc.ortix_ln.not_ready);
    const { address } = await getLnd().newAddress({ type: UNUSED_WITNESS_PUBKEY_HASH });
    this.refill_addressess = [address];
  }

  async decodeInvoiceRemote(invoice: string) {
    return this.decodeInvoice(invoice);
  }

  // ---- channels ----

  async fetchChannels(): Promise<void> {
    const lnd = getLnd();
    const [{ channels }, pending] = await Promise.all([lnd.listChannels({ peerAliasLookup: true }), lnd.pendingChannels({})]);
    const nameOf = (pubkey: string, alias?: string) =>
      SUGGESTED_PEERS.find(p => p.pubkey === pubkey)?.name ?? (alias && !alias.includes('unable to lookup') ? alias : shortPubkey(pubkey));
    const pendingRow = (
      c: { channel?: { channelPoint: string; remoteNodePub: string; capacity: bigint } },
      state: NodeChannelState,
      pendingSats: bigint,
      blocksLeft?: number,
    ): NodeChannel => ({
      channelPoint: c.channel?.channelPoint ?? '',
      peerPubkey: c.channel?.remoteNodePub ?? '',
      peerName: nameOf(c.channel?.remoteNodePub ?? ''),
      capacity: Number(c.channel?.capacity ?? 0n),
      canSend: 0,
      canReceive: 0,
      state,
      pendingSats: Number(pendingSats),
      blocksLeft,
    });
    this.channels = [
      ...channels.map(
        (c): NodeChannel => ({
          channelPoint: c.channelPoint,
          peerPubkey: c.remotePubkey,
          peerName: nameOf(c.remotePubkey, c.peerAlias),
          capacity: Number(c.capacity),
          canSend: Math.max(0, Number(c.localBalance - c.localChanReserveSat)),
          canReceive: Math.max(0, Number(c.remoteBalance - c.remoteChanReserveSat)),
          state: c.active ? 'open' : 'offline',
        }),
      ),
      ...pending.pendingOpenChannels.map(c => pendingRow(c, 'opening', c.channel?.localBalance ?? 0n)),
      ...pending.waitingCloseChannels.map(c => ({ ...pendingRow(c, 'closing', c.limboBalance), closingTxid: c.closingTxid })),
      ...pending.pendingForceClosingChannels.map(c => ({
        ...pendingRow(c, 'closing', c.limboBalance, Math.max(0, c.blocksTilMaturity)),
        closingTxid: c.closingTxid,
      })),
    ];
  }

  /** What the node needs on-chain to open a channel of this size: the channel, the miner fee and LND's reserve. */
  async fundsNeededFor(amount: number): Promise<number> {
    return amount + ANCHOR_RESERVE + (await this.openingFee());
  }

  async openingFee(): Promise<number> {
    return (await this._feeRate()) * FUNDING_VSIZE;
  }

  /** sat/vB */
  private async _feeRate(): Promise<number> {
    try {
      const { satPerKw } = await getLnd().walletKitEstimateFee({ confTarget: CONF_TARGET });
      return Math.max(1, Math.ceil(Number(satPerKw) / 250));
    } catch (e) {
      console.log('[LightningNodeWallet] fee estimate failed:', errorMessage(e));
      return FALLBACK_FEE_RATE;
    }
  }

  private async _connect(peer: LightningPeer): Promise<void> {
    const lnd = getLnd();
    if (isOnion(peer)) {
      await awaitTor().catch(() => {
        throw new Error(loc.ortix_ln.tor_failed);
      });
    }
    try {
      await lnd.connectPeer({ addr: { pubkey: peer.pubkey, host: peer.host }, perm: false, timeout: isOnion(peer) ? 60n : 20n });
    } catch (e) {
      if (!errorMessage(e).includes('already connected'))
        throw new Error(loc.formatString(loc.ortix_ln.peer_unreachable, { name: peer.name }));
    }
  }

  /**
   * Connects to a peer and negotiates a channel with it. Through Tor the connection often drops between the two: LND then fails
   * before the first message of the negotiation was sent, so starting again is safe.
   */
  private async _withPeer(peer: LightningPeer, negotiate: () => Promise<void>): Promise<void> {
    for (let left = PEER_ATTEMPTS - 1; ; left--) {
      await this._connect(peer);
      try {
        return await negotiate();
      } catch (e) {
        if (!PEER_DROPPED.test(errorMessage(e))) throw e;
        if (left === 0) throw new Error(loc.formatString(loc.ortix_ln.peer_unreachable, { name: peer.name }));
        console.log('[LightningNodeWallet] the peer dropped, connecting again');
        await new Promise(resolve => setTimeout(resolve, PEER_RETRY_MS));
      }
    }
  }

  private _refusal(peer: LightningPeer, e: unknown): Error {
    const min = minChannelFrom(errorMessage(e));
    if (min === undefined) return e instanceof Error ? e : new Error(errorMessage(e));
    return new ChannelTooSmall(peer, min);
  }

  /**
   * Asks a node if it accepts a channel of this size, without money: the opening stops before the funding transaction.
   * Throws the reason of the refusal.
   */
  async askPeer(peer: LightningPeer, amount: number): Promise<void> {
    this._assertReady();
    await this._withPeer(peer, () => this._askPeer(peer, amount));
  }

  private async _askPeer(peer: LightningPeer, amount: number): Promise<void> {
    const lnd = getLnd();
    const pendingChanId = await randomBytes(32);
    const cancel = () =>
      lnd
        .fundingStateStep({ trigger: { case: 'shimCancel', value: { pendingChanId } } })
        .catch(e => console.log('[LightningNodeWallet] cancel failed:', errorMessage(e)));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cancel();
        reject(new Error(loc.formatString(loc.ortix_ln.peer_unreachable, { name: peer.name })));
      }, ASK_TIMEOUT_MS);
      lnd.openChannel(
        {
          nodePubkey: hexToUint8Array(peer.pubkey),
          localFundingAmount: BigInt(amount),
          private: true,
          fundingShim: { shim: { case: 'psbtShim', value: { pendingChanId, noPublish: true } } },
        },
        ({ update }) => {
          if (update.case !== 'psbtFund') return;
          clearTimeout(timer);
          cancel().then(() => resolve());
        },
        // after the cancellation this is its echo, and the promise is already settled
        e => {
          clearTimeout(timer);
          reject(this._refusal(peer, e));
        },
      );
    });
  }

  /** @returns the smallest channel the node accepts, at least {@link MIN_CHANNEL_SATS} */
  async minChannelOf(peer: LightningPeer): Promise<number> {
    try {
      await this.askPeer(peer, MIN_CHANNEL_SATS);
      return MIN_CHANNEL_SATS;
    } catch (e) {
      if (e instanceof ChannelTooSmall) return e.min;
      throw e;
    }
  }

  /** @param amount 'all' puts everything the node has on-chain in the channel, minus the miner fee: no reserve is left */
  async openChannel(peer: LightningPeer, amount: number | 'all'): Promise<void> {
    this._assertReady();
    await this._withPeer(peer, () => this._openChannel(peer, amount));
    await this.fetchBalance();
  }

  private async _openChannel(peer: LightningPeer, amount: number | 'all'): Promise<void> {
    const lnd = getLnd();
    const request = {
      nodePubkeyString: peer.pubkey,
      ...(amount === 'all' ? { fundMax: true } : { localFundingAmount: BigInt(amount) }),
      targetConf: CONF_TARGET,
      private: true,
    };
    try {
      await lnd.openChannelSync({ ...request, remoteCsvDelay: REMOTE_CSV_DELAY });
    } catch (e) {
      // the peer may refuse such a long delay: take the usual one. Nothing was broadcast, the negotiation failed.
      if (!/csv|delay/i.test(errorMessage(e))) throw this._refusal(peer, e);
      await lnd.openChannelSync(request).catch(error => {
        throw this._refusal(peer, error);
      });
    }
  }

  /**
   * Opens the planned channel once the deposit is confirmed.
   * @param persist saves the wallet: the plan is dropped on disk before the opening, so it can never run twice
   * @returns true when a channel was opened
   */
  async openPlannedChannel(persist: () => Promise<void>): Promise<boolean> {
    const plan = this.plannedChannel;
    if (!plan || plan.error || !this.isNodeReady()) return false;
    if (this.onchainConfirmed < plan.amount + ANCHOR_RESERVE) return false;
    this.plannedChannel = undefined;
    await persist();
    try {
      await this.openChannel(plan.peer, plan.amount);
      return true;
    } catch (e) {
      this.plannedChannel = { ...plan, error: errorMessage(e) };
      return false;
    } finally {
      await persist();
    }
  }

  /** @param force the peer is not answering: our funds come back on-chain only after the channel's delay */
  async closeChannel(channelPoint: string, force: boolean): Promise<void> {
    this._assertReady();
    const [txid, outputIndex] = channelPoint.split(':');
    const maxFeePerVbyte = BigInt(Math.max(MIN_CLOSE_FEE_CAP, (await this._feeRate()) * 5));
    await new Promise<void>((resolve, reject) => {
      // LND stays silent if the peer never agrees: it goes on by itself at the next connection
      const timer = setTimeout(() => reject(new Error(loc.ortix_ln.close_timeout)), CLOSE_TIMEOUT_MS);
      getLnd().closeChannel(
        {
          channelPoint: { fundingTxid: { case: 'fundingTxidStr', value: txid }, outputIndex: Number(outputIndex) },
          force,
          ...(force ? {} : { targetConf: CONF_TARGET, maxFeePerVbyte }),
        },
        () => {
          clearTimeout(timer);
          resolve();
        },
        e => {
          clearTimeout(timer);
          reject(new Error(e));
        },
      );
    });
    await this.fetchBalance();
  }

  /** Sends everything the node has on-chain (closed channels, unused deposits) to an address. */
  async withdrawOnchain(address: string): Promise<string> {
    this._assertReady();
    const { txid } = await getLnd().sendCoins({ addr: address, sendAll: true, targetConf: CONF_TARGET });
    await this.fetchBalance();
    return txid;
  }

  /** Money of this wallet that cannot be spent over Lightning: on-chain in the node, or in a channel opening or closing. */
  unusableSats(): number {
    const pending = (state: NodeChannelState) =>
      this.channels.filter(c => c.state === state).reduce((sum, c) => sum + (c.pendingSats ?? 0), 0);
    // the money of a closing channel may be on-chain already, unconfirmed: count it once
    return this.onchainConfirmed + pending('opening') + Math.max(pending('closing'), this.onchainUnconfirmed);
  }

  /** Money on its way between on-chain and the channels: none of it is in the balance. One line each, for the header. */
  pendingLines(): PendingLine[] {
    const sats = (amount: number) => formatBalance(amount, BitcoinUnit.SATS, true);
    const moving = this.channels.filter(c => c.state === 'opening' || c.state === 'closing');
    const lines: PendingLine[] = moving.map(c => ({
      text: loc.formatString(c.state === 'opening' ? loc.ortix_ln.pending_opening : loc.ortix_ln.pending_closing, {
        amount: sats(c.pendingSats ?? 0),
        name: c.peerName,
      }),
      txid: channelTxid(c),
    }));
    if (this.plannedChannel && !this.plannedChannel.error) {
      const { amount, peer } = this.plannedChannel;
      lines.push({
        text:
          this.onchainUnconfirmed > 0
            ? loc.formatString(loc.ortix_ln.pending_deposit, { amount: sats(this.onchainUnconfirmed), name: peer.name })
            : loc.formatString(loc.ortix_ln.plan_waiting, { amount: sats(amount), name: peer.name }),
      });
    } else if (this.onchainUnconfirmed > 0 && !moving.some(c => c.state === 'closing')) {
      // the money of a closing channel is unconfirmed on-chain as well: one line is enough
      lines.push({ text: loc.formatString(loc.ortix_ln.pending_onchain, { amount: sats(this.onchainUnconfirmed) }) });
    }
    if (this.onchainConfirmed > 0) lines.push({ text: `${loc.ortix_ln.onchain}: ${sats(this.onchainConfirmed)}` });
    return lines;
  }

  // ---- backup ----

  /** Channel backup (SCB), encrypted by LND with a key from the seed: useless without the 24 words. */
  async exportChannelBackup(): Promise<string> {
    const { multiChanBackup } = await getLnd().exportAllChannelBackups({});
    if (!multiChanBackup || multiChanBackup.multiChanBackup.length === 0) throw new Error(loc.ortix_ln.backup_empty);
    return uint8ArrayToBase64(multiChanBackup.multiChanBackup);
  }

  /**
   * Keeps the copies of the backup up to date without the user: in the Download folder when channels open or close,
   * and in the Telegram channel if there is one (which also gets it every day, even with the app closed).
   */
  async autoBackup(): Promise<void> {
    if (!this.isNodeReady()) return;
    const points = this.channels.map(c => c.channelPoint).sort();
    if (points.length === 0) {
      if (this.savedChannels.length > 0) await clearBackupFile();
      this.savedChannels = [];
      return;
    }
    if (points.join() !== this.savedChannels.join()) {
      // the native side writes it in Download and in the cloud file
      this.backupPath = await saveBackupFile(this.backupFileName(), await this.exportChannelBackup());
      this.savedChannels = points;
    }
    if ((await cloudBackupStatus()).isCurrentSaved) this.backedUpChannels = this.savedChannels;
    let telegram = await telegramBackupStatus();
    if (!telegram.isConnected) return;
    if (!telegram.isCurrentSent) {
      await sendTelegramBackup();
      telegram = await telegramBackupStatus();
    }
    if (telegram.isCurrentSent) this.backedUpChannels = this.savedChannels;
  }

  /** Writes the backup again now, from the node: after the user picks a new place for the copy on the phone. */
  async saveBackupNow(): Promise<void> {
    // forgotten first: if the node is not ready yet, the next autoBackup writes it
    this.savedChannels = [];
    if (this.channels.length > 0) this._assertReady();
    await this.autoBackup();
  }

  /** The same name everywhere: Download, cloud, shared copies. The node id tells two wallets apart. */
  backupFileName(): string {
    return `wallet-ortix-channels-${nodeIdFor(this.secret).slice(0, 8)}.txt`;
  }

  markBackedUp(): void {
    this.backedUpChannels = this.channels.map(c => c.channelPoint);
  }

  needsChannelBackup(): boolean {
    return this.channels.some(c => c.state !== 'closing' && !this.backedUpChannels.includes(c.channelPoint));
  }

  /** The peers are asked to close the channels: the funds come back on-chain. */
  async restoreChannelBackup(backup: string): Promise<void> {
    this._assertReady();
    await getLnd().restoreChannelBackups({ backup: { case: 'multiChanBackup', value: base64ToUint8Array(backup.trim()) } });
    await this.askRestoredPeers();
    await this.fetchBalance();
  }

  /**
   * LND restores the channels one by one and drops the connection to the peer for each: with two channels to the same node
   * the peer hears only about the first, and nobody connects again. A new connection, once all of them are in, makes the
   * peer close the others. Also called at every start, until the closings are on-chain. Never fails.
   */
  async askRestoredPeers(): Promise<void> {
    try {
      const lnd = getLnd();
      const { waitingCloseChannels } = await lnd.pendingChannels({});
      // our own closings have their transaction already: these are channels that only the peer can close
      const pubkeys = new Set(waitingCloseChannels.filter(c => !c.closingTxid && c.channel).map(c => c.channel!.remoteNodePub));
      if (pubkeys.size > 0) await new Promise(resolve => setTimeout(resolve, RESTORE_SETTLE_MS));
      for (const pubkey of pubkeys) {
        const host = SUGGESTED_PEERS.find(p => p.pubkey === pubkey)?.host ?? (await this._announcedHost(pubkey));
        if (!host) continue;
        // the connections LND opens for the restore are still coming and going: wait until it is gone, or ours is refused
        await lnd.disconnectPeer({ pubKey: pubkey }).catch(() => {});
        for (let i = 0; i < 20 && (await lnd.listPeers({})).peers.some(p => p.pubKey === pubkey); i++) {
          await new Promise(resolve => setTimeout(resolve, 500));
          await lnd.disconnectPeer({ pubKey: pubkey }).catch(() => {});
        }
        await this._connect({ name: shortPubkey(pubkey), pubkey, host }).catch(e =>
          console.log('[LightningNodeWallet] restored peer not reached:', errorMessage(e)),
        );
      }
    } catch (e) {
      console.log('[LightningNodeWallet] restored peers:', errorMessage(e));
    }
  }

  private async _announcedHost(pubkey: string): Promise<string | undefined> {
    const info = await getLnd()
      .getNodeInfo({ pubKey: pubkey })
      .catch(() => undefined);
    const addresses = info?.node?.addresses.map(a => a.addr) ?? [];
    // through Tor if there is one, as the user would
    return addresses.find(a => a.includes('.onion')) ?? addresses[0];
  }

  async onDelete(): Promise<void> {
    await deleteLndNode(this.secret);
    // the copy in Download stays
    await clearBackupFile();
    await disconnectTelegramBackup();
    // the file stays where it is, but a new wallet must not write over the backup of this one
    await unlinkCloudBackup();
  }
}
