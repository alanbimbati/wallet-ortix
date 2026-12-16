import { OrtixNfc } from '../../blue_modules/ortix-nfc';
import { WalletDescriptor } from '../wallet-descriptor';
import { AbstractHDElectrumWallet } from './abstract-hd-electrum-wallet';
import { HDLegacyP2PKHWallet } from './hd-legacy-p2pkh-wallet';
import { HDSegwitBech32Wallet } from './hd-segwit-bech32-wallet';
import { HDSegwitP2SHWallet } from './hd-segwit-p2sh-wallet';
import { HDTaprootWallet } from './hd-taproot-wallet';
import { SLIP39LegacyP2PKHWallet, SLIP39SegwitBech32Wallet, SLIP39SegwitP2SHWallet } from './slip39-wallets';
import { TWallet } from './types';
import { WatchOnlyWallet } from './watch-only-wallet';

/** Wallets that can move to a sticker: single-sig HD whose xpub, path and fingerprint describe them exactly. */
const CONVERTIBLE = {
  [HDSegwitBech32Wallet.type]: HDSegwitBech32Wallet,
  [HDSegwitP2SHWallet.type]: HDSegwitP2SHWallet,
  [HDLegacyP2PKHWallet.type]: HDLegacyP2PKHWallet,
  [HDTaprootWallet.type]: HDTaprootWallet,
  [SLIP39SegwitBech32Wallet.type]: SLIP39SegwitBech32Wallet,
  [SLIP39SegwitP2SHWallet.type]: SLIP39SegwitP2SHWallet,
  [SLIP39LegacyP2PKHWallet.type]: SLIP39LegacyP2PKHWallet,
} as const;

type ConvertibleType = keyof typeof CONVERTIBLE;
export type ConvertibleWallet = InstanceType<(typeof CONVERTIBLE)[ConvertibleType]>;

/** What goes on the sticker, encrypted: enough to rebuild the original wallet. */
type StickerPayload = {
  v: 1;
  t: ConvertibleType;
  s: string;
  p?: string;
  d: string;
};

export const MIN_STICKER_PASSWORD = 12;

/**
 * Wallet Ortix: a software HD wallet whose secret was moved to an NFC sticker, encrypted with a password.
 * The phone keeps only the account descriptor (watch-only); to send, the user taps the sticker and types the
 * password, the original wallet is rebuilt in memory, signs with BlueWallet's own code, and is dropped.
 */
export class NfcSeedWallet extends WatchOnlyWallet {
  static readonly type = 'nfcSeed';
  static readonly typeReadable = 'NFC + password';
  // @ts-ignore: override
  public readonly type = NfcSeedWallet.type;
  // @ts-ignore: override
  public readonly typeReadable = NfcSeedWallet.typeReadable;
  public isWatchOnlyWarningVisible = false;
  use_with_hardware_wallet = true;

  originalType = '';
  stickerId = '';

  static canConvert(wallet: TWallet): wallet is ConvertibleWallet {
    return wallet.type in CONVERTIBLE && wallet instanceof AbstractHDElectrumWallet && !!WalletDescriptor.fromWallet(wallet as TWallet);
  }

  /** The watch-only twin of [wallet], checked to produce the same addresses. */
  static twinOf(wallet: TWallet): NfcSeedWallet {
    if (!NfcSeedWallet.canConvert(wallet)) throw new Error('This wallet type cannot be moved to NFC');
    const w = new NfcSeedWallet();
    w.setSecret(WalletDescriptor.fromWallet(wallet)!);
    w.init();
    w.setLabel(wallet.getLabel());
    w.originalType = wallet.type;
    w.preferredBalanceUnit = wallet.preferredBalanceUnit;
    for (const i of [0, 1, 19]) {
      if (
        w._getExternalAddressByIndex(i) !== wallet._getExternalAddressByIndex(i) ||
        w._getInternalAddressByIndex(i) !== wallet._getInternalAddressByIndex(i)
      ) {
        throw new Error('Internal error: watch-only twin derives different addresses');
      }
    }
    return w;
  }

  static payloadOf(wallet: ConvertibleWallet): string {
    const payload: StickerPayload = {
      v: 1,
      t: wallet.type as ConvertibleType,
      s: wallet.getSecret(),
      d: wallet.getDerivationPath()!,
    };
    const p = wallet.getPassphrase();
    if (p) payload.p = p;
    return JSON.stringify(payload);
  }

  /**
   * Converts [wallet]: writes its encrypted secret to a sticker; returns the twin to store instead of [wallet].
   * A sticker that already holds a wallet is refused (E_NOT_EMPTY) unless it is [overwriteTagId].
   */
  static async convert(wallet: TWallet, password: string, overwriteTagId?: string): Promise<NfcSeedWallet> {
    const twin = NfcSeedWallet.twinOf(wallet);
    twin.stickerId = await OrtixNfc.writeSeedSticker(NfcSeedWallet.payloadOf(wallet as ConvertibleWallet), password, overwriteTagId);
    return twin;
  }

  /** Rebuilds the original wallet from [payloadJson] (decrypted sticker), refusing a sticker of another wallet. */
  restore(payloadJson: string): ConvertibleWallet {
    const payload: StickerPayload = JSON.parse(payloadJson);
    const Cls = CONVERTIBLE[payload.t];
    if (payload.v !== 1 || !Cls) throw new Error('Unknown sticker content');
    const w: ConvertibleWallet = new Cls();
    w.setSecret(payload.s);
    if (payload.p) w.setPassphrase(payload.p);
    w.setDerivationPath(payload.d);
    if (NfcSeedWallet.twinOf(w).getSecret() !== this.getSecret()) {
      throw new Error('This sticker belongs to another wallet');
    }
    // address indexes are needed to find the key of each input
    const hd = this._hdWalletInstance!;
    w.next_free_address_index = hd.next_free_address_index;
    w.next_free_change_address_index = hd.next_free_change_address_index;
    return w;
  }

  /** Decrypted content of the sticker, checked to be this wallet's. The caller must not keep it. */
  async readPayload(password: string): Promise<string> {
    const payload = await OrtixNfc.readSeedSticker(password);
    this.restore(payload);
    return payload;
  }

  /** Writes [payload] back to this wallet's sticker, encrypted with a new password. */
  async writePayload(payload: string, password: string): Promise<void> {
    this.restore(payload);
    await OrtixNfc.writeSeedSticker(payload, password, this.stickerId);
  }

  async unlock(password: string): Promise<ConvertibleWallet> {
    return this.restore(await OrtixNfc.readSeedSticker(password));
  }

  allowSignVerifyMessage() {
    return this._hdWalletInstance?.allowSignVerifyMessage() ?? false;
  }

  allowCosignPsbt() {
    return this.segwitType !== 'p2tr'; // PSBTs with taproot inputs can't be cosigned by software wallets either
  }

  allowSilentPaymentSend() {
    return this._hdWalletInstance?.allowSilentPaymentSend() ?? false;
  }

  allowLnurlAuth() {
    return true;
  }

  allowXpub() {
    return true;
  }

  getXpub() {
    return this.getSecret();
  }
}
