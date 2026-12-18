/**
 * Wallet Ortix: the LND node that runs inside the app (react-native-turbo-lnd, neutrino backend, mainnet).
 *
 * One process can host one LND, so this module is a singleton: it starts the node of one wallet, unlocks (or creates)
 * it, and reports where it is (starting, syncing, ready). Everything above talks to `getLnd()` and `waitForRpc()`.
 */
import { sha256 } from '@noble/hashes/sha256';
import { Platform } from 'react-native';
import RNFS from 'react-native-fs';

import { errorMessage } from '../helpers/errorMessage';
import loc from '../loc';
import { awaitTor, relayFees, startTor, preloadLnd } from './ortix-node';
import { uint8ArrayToHex } from './uint8array-extras';

type Lnd = typeof import('react-native-turbo-lnd');

export type LndPhase = 'off' | 'starting' | 'syncing' | 'ready' | 'error';

export interface LndStatus {
  phase: LndPhase;
  /** node directory of the wallet this status is about */
  nodeId?: string;
  blockHeight: number;
  syncedToGraph: boolean;
  numPeers: number;
  pubkey?: string;
  error?: string;
  /** while syncing: block where this sync began */
  syncFrom?: number;
  /** first start only: % of the block headers downloaded */
  downloaded?: number;
}

/** lnrpc.WalletState */
const WalletState = { NON_EXISTING: 0, LOCKED: 1, RPC_ACTIVE: 3, SERVER_ACTIVE: 4 } as const;
/** lnrpc.Invoice.InvoiceState.SETTLED */
const INVOICE_SETTLED = 1;

// Headers of the first 980,000 blocks (~110 MB), so the first start takes a minute or two instead of fetching them
// all from peers. At a fixed height the files never change: with the hash pinned here the site need not be trusted.
const HEADERS = [
  {
    option: '--neutrino.blockheaderssource',
    url: 'https://block-dn.org/headers/import/980000',
    bytes: 78400010,
    sha256: 'aad2fd926a999d76ce1cbd93b1692d6a0a20dcfc8ca39470b54b6664e02bfdaa',
  },
  {
    option: '--neutrino.filterheaderssource',
    url: 'https://block-dn.org/filter-headers/import/980000',
    bytes: 31360010,
    sha256: '03998508705a833739646fd9772addae2d6fe4ee3d21e11e387a8bb51ffb80ea',
  },
];
const FEE_URL = 'https://nodes.lightning.computer/fees/v1/btc-fee-estimates.json';
const RECOVERY_WINDOW = 250;
const POLL_SYNCING_MS = 3000;
const POLL_READY_MS = 30000;

/** Changed only by the regtest integration test. */
export const lndConfig = { network: 'mainnet', extraArgs: [] as string[] };

const OFF: LndStatus = { phase: 'off', blockHeight: 0, syncedToGraph: false, numPeers: 0 };

let status: LndStatus = OFF;
let starting: Promise<void> | undefined;
let rpcReady = false;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
const statusListeners = new Set<(s: LndStatus) => void>();
const activityListeners = new Set<() => void>();
const receivedListeners = new Set<(sats: number) => void>();

// Loaded on first use: the native module exists on Android only, and the protobufs are heavy.
export const getLnd = (): Lnd => require('react-native-turbo-lnd');

export const isLndAvailable = (): boolean => Platform.OS === 'android';

export const getLndStatus = (): LndStatus => status;

export const onLndStatus = (listener: (s: LndStatus) => void): (() => void) => {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
};

/** Called when a payment arrives or a channel changes: balances and history should be read again. */
export const onLndActivity = (listener: () => void): (() => void) => {
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
};

/** Called when one of our invoices is paid, with the sats received. */
export const onPaymentReceived = (listener: (sats: number) => void): (() => void) => {
  receivedListeners.add(listener);
  return () => {
    receivedListeners.delete(listener);
  };
};

const setStatus = (patch: Partial<LndStatus>) => {
  status = { ...status, ...patch };
  statusListeners.forEach(l => l(status));
};

const notifyActivity = () => activityListeners.forEach(l => l());

const hash = (text: string) => uint8ArrayToHex(sha256(text));

/** Directory name of the node: derived from the seed, so every seed has its own channel database. */
export const nodeIdFor = (seed: string): string => hash('ortix-lnd-dir:' + seed).slice(0, 16);

// LND encrypts its wallet with a password. The seed is already in the app's storage, so the password comes from it.
const walletPasswordFor = (seed: string): Uint8Array => new TextEncoder().encode(hash('ortix-lnd-password:' + seed));

export const nodeDirFor = (seed: string): string => `${RNFS.DocumentDirectoryPath}/lnd/${nodeIdFor(seed)}`;

/**
 * Downloads the block headers in the node directory. LND could do it by itself, but it goes through the system's
 * temporary directory, where Android apps cannot write.
 * @returns the LND options to import them, none if the download fails: LND then gets the headers from its peers
 */
const downloadHeaders = async (dir: string): Promise<string[]> => {
  const total = HEADERS.reduce((sum, file) => sum + file.bytes, 0);
  let done = 0;
  try {
    const options = [];
    for (const file of HEADERS) {
      const path = `${dir}/${file.sha256.slice(0, 8)}.headers`;
      const report = (bytes: number) => setStatus({ downloaded: Math.floor((100 * (done + bytes)) / total) });
      const { promise } = RNFS.downloadFile({
        fromUrl: file.url,
        toFile: path,
        connectionTimeout: 10000,
        readTimeout: 20000,
        progressInterval: 500,
        begin: () => report(0),
        progress: ({ bytesWritten }) => report(bytesWritten),
      });
      await promise;
      if ((await RNFS.hash(path, 'sha256')) !== file.sha256) throw new Error('unexpected content from ' + file.url);
      done += file.bytes;
      options.push(`${file.option}=${path}`);
    }
    return options;
  } catch (e) {
    console.log('[ortix-lnd] headers download failed:', errorMessage(e));
    return [];
  } finally {
    setStatus({ downloaded: undefined });
  }
};

const deleteHeaders = async (dir: string) => {
  for (const file of await RNFS.readDir(dir)) {
    if (file.name.endsWith('.headers')) await RNFS.unlink(file.path);
  }
};

const nodeArgs = async (dir: string, isFirstStart: boolean): Promise<string> => {
  const args = [
    `--lnddir=${dir}`,
    '--bitcoin.active',
    `--bitcoin.${lndConfig.network}`,
    '--bitcoin.node=neutrino',
    '--nolisten',
    '--norest',
    '--tlsdisableautofill',
    '--debuglevel=info',
    '--maxlogfiles=1',
    '--maxlogfilesize=5',
    '--sync-freelist',
    '--routing.assumechanvalid',
    '--protocol.wumbo-channels',
    '--protocol.option-scid-alias',
    '--neutrino.persistfilters',
  ];
  if (isFirstStart && lndConfig.network === 'mainnet') args.push(...(await downloadHeaders(dir)));
  return [...args, ...lndConfig.extraArgs].join(' ');
};

const poll = async () => {
  clearTimeout(pollTimer);
  if (!rpcReady) return;
  try {
    const info = await getLnd().getInfo({});
    if (!rpcReady) return; // the node was deleted in the meantime
    const ready = info.syncedToChain;
    const becameReady = ready && status.phase !== 'ready';
    setStatus({
      phase: ready ? 'ready' : 'syncing',
      blockHeight: info.blockHeight,
      syncFrom: ready ? undefined : (status.syncFrom ?? info.blockHeight),
      syncedToGraph: info.syncedToGraph,
      numPeers: info.numPeers,
      pubkey: info.identityPubkey,
      error: undefined,
    });
    if (becameReady) notifyActivity();
  } catch (e) {
    console.log('[ortix-lnd] getInfo:', errorMessage(e));
  }
  if (rpcReady) pollTimer = setTimeout(poll, status.phase === 'ready' ? POLL_READY_MS : POLL_SYNCING_MS);
};

const subscribeActivity = () => {
  const lnd = getLnd();
  const onError = (e: string) => console.log('[ortix-lnd] stream closed:', e);
  lnd.subscribeInvoices(
    {},
    invoice => {
      notifyActivity();
      if (invoice.state === INVOICE_SETTLED) receivedListeners.forEach(l => l(Number(invoice.amtPaidSat)));
    },
    onError,
  );
  lnd.subscribeChannelEvents({}, notifyActivity, onError);
  lnd.subscribeTransactions({}, notifyActivity, onError);
};

/**
 * Tor always runs next to the node, so channels with .onion nodes just work. The rest goes out directly, unless the
 * user wants everything through Tor: then without Tor the node does not start.
 */
const networkArgs = async (torOnly: boolean): Promise<string[]> => {
  const direct = [`--fee.url=${FEE_URL}`];
  try {
    const port = await startTor();
    if (port === undefined) return direct;
    const args = ['--tor.active', `--tor.socks=127.0.0.1:${port}`];
    if (!torOnly) return [...args, '--tor.skip-proxy-for-clearnet-targets', ...direct];
    await awaitTor();
    return [...args, `--fee.url=${await relayFees()}`];
  } catch (e) {
    console.log('[ortix-lnd] Tor:', errorMessage(e));
    if (torOnly) throw new Error(loc.ortix_ln.tor_failed);
    return direct;
  }
};

const run = async (seed: string, recover: boolean, torOnly: boolean): Promise<void> => {
  // liblnd.so is loaded here, off the JS thread and while Tor starts: on a slow phone it takes seconds (scripts/gen-lnd-lazy.py)
  const loaded = preloadLnd();
  const lnd = getLnd();
  const dir = nodeDirFor(seed);
  const isFirstStart = !(await RNFS.exists(`${dir}/data/chain/bitcoin/${lndConfig.network}/wallet.db`));
  await RNFS.mkdir(dir);
  const [network] = await Promise.all([networkArgs(torOnly), loaded]);
  // the headers are downloaded outside Tor: with Tor only they come from the peers, which is slower
  await lnd.start([await nodeArgs(dir, isFirstStart && !torOnly), ...network].join(' '));

  await new Promise<void>((resolve, reject) => {
    let opened = false;
    const open = (action: Promise<unknown>) => {
      opened = true;
      action.catch(reject);
    };
    lnd.subscribeState(
      {},
      ({ state }) => {
        if (status.phase === 'off') return; // the node is being deleted
        if (state === WalletState.NON_EXISTING && !opened) {
          open(
            lnd.initWallet({
              walletPassword: walletPasswordFor(seed),
              cipherSeedMnemonic: seed.split(' '),
              recoveryWindow: recover ? RECOVERY_WINDOW : 0,
            }),
          );
        } else if (state === WalletState.LOCKED && !opened) {
          open(lnd.unlockWallet({ walletPassword: walletPasswordFor(seed) }));
        } else if (state === WalletState.RPC_ACTIVE || state === WalletState.SERVER_ACTIVE) {
          if (!rpcReady) {
            rpcReady = true;
            setStatus({ phase: 'syncing' });
            poll();
            deleteHeaders(dir).catch(e => console.log('[ortix-lnd] headers cleanup failed:', errorMessage(e)));
          }
          if (state === WalletState.SERVER_ACTIVE) {
            subscribeActivity();
            resolve();
          }
        }
      },
      e => {
        rpcReady = false;
        reject(new Error(e));
        // after a clean start this means LND died: say so instead of showing a stale "online"
        if (status.phase !== 'off') setStatus({ phase: 'error', error: e });
      },
    );
  });
};

/**
 * Starts the node of this seed if it is not running. Resolves when LND's server is up (after the chain sync).
 * @param recover true when the seed was imported: LND then looks for its old on-chain funds
 * @param torOnly true to send all the traffic of the node through Tor. Read at the start only: LND cannot change it later
 */
export const startLnd = (seed: string, recover = false, torOnly = false): Promise<void> => {
  if (!isLndAvailable()) return Promise.reject(new Error(loc.ortix_ln.android_only));
  const nodeId = nodeIdFor(seed);
  if (starting) {
    if (status.nodeId === nodeId) return starting;
    return Promise.reject(new Error(loc.ortix_ln.status_error));
  }
  setStatus({ ...OFF, phase: 'starting', nodeId });
  starting = run(seed, recover, torOnly).catch(e => {
    // `starting` stays set: LND cannot be started twice in the same process, so a retry needs an app restart
    rpcReady = false;
    setStatus({ phase: 'error', error: errorMessage(e) });
    throw e;
  });
  return starting;
};

/** True when the node of this seed answers RPCs (it may still be syncing). */
export const isRpcReady = (seed: string): boolean => rpcReady && status.nodeId === nodeIdFor(seed);

/** Stops the node if it is the one of this seed, and deletes its data. Only for a wallet that is being deleted. */
export const deleteLndNode = async (seed: string): Promise<void> => {
  if (status.nodeId === nodeIdFor(seed)) {
    clearTimeout(pollTimer);
    setStatus({ phase: 'off' });
    if (rpcReady) {
      rpcReady = false;
      await getLnd().stopDaemon({});
      // stopDaemon answers before the databases are closed
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
  const dir = nodeDirFor(seed);
  if (await RNFS.exists(dir)) await RNFS.unlink(dir);
};
