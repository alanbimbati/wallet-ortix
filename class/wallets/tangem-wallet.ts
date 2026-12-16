import b58 from 'bs58check';
import * as bitcoin from 'bitcoinjs-lib';
import bitcoinMessage from 'bitcoinjs-message';
import ecc from '../../blue_modules/noble_ecc';
import { concatUint8Arrays, hexToUint8Array, uint8ArrayToHex } from '../../blue_modules/uint8array-extras';
import { OrtixNfc, TangemScan } from '../../blue_modules/ortix-nfc';
import { WalletDescriptor } from '../wallet-descriptor';
import { WatchOnlyWallet } from './watch-only-wallet';

export type TangemScriptType = 'p2wpkh' | 'p2sh(p2wpkh)' | 'p2pkh';

/** BlueWallet's single-sig purposes the Tangem secp256k1 key can sign. Taproot needs a tweaked key: not possible on the card. */
export const TANGEM_PURPOSES: Record<TangemScriptType, number> = {
  p2wpkh: 84,
  'p2sh(p2wpkh)': 49,
  p2pkh: 44,
};

const HARDENED = 0x80000000;

/** "m/84'/0'/0'" -> [84|H, 0|H, 0|H] */
export function parsePath(path: string): number[] {
  const parts = path.replace(/^m\/?/, '').split('/').filter(Boolean);
  return parts.map(p => {
    const hardened = /['hH]$/.test(p);
    const n = Number(p.replace(/['hH]$/, ''));
    if (!Number.isInteger(n) || n < 0 || n >= HARDENED) throw new Error('Invalid derivation path: ' + path);
    return hardened ? n + HARDENED : n;
  });
}

export function parentPath(path: string): string {
  const parts = path.split('/');
  return parts.length > 1 ? parts.slice(0, -1).join('/') : 'm';
}

export function fingerprintHex(compressedPubkey: Uint8Array): string {
  return uint8ArrayToHex(bitcoin.crypto.hash160(compressedPubkey).slice(0, 4));
}

/** BIP32 xpub of [path], from the key the card derived for it and the key of its parent. */
export function serializeXpub(path: string, pubkey: Uint8Array, chainCode: Uint8Array, parentPubkey: Uint8Array): string {
  const indexes = parsePath(path);
  if (indexes.length === 0 || indexes.length > 255) throw new Error('Account path must have 1..255 levels');
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x0488b21e);
  header[4] = indexes.length;
  header.set(bitcoin.crypto.hash160(parentPubkey).slice(0, 4), 5);
  view.setUint32(9, indexes[indexes.length - 1]);
  return b58.encode(concatUint8Arrays([header, chainCode, pubkey]));
}

/**
 * Wallet Ortix: HD wallet whose keys live in a Tangem card or ring. Addresses, balances and coin selection are
 * BlueWallet's watch-only HD code fed with the account xpub the card derived; every input is signed by the card
 * over NFC, in one tap for the whole transaction.
 */
export class TangemWallet extends WatchOnlyWallet {
  static readonly type = 'tangem';
  static readonly typeReadable = 'Tangem NFC';
  // @ts-ignore: override
  public readonly type = TangemWallet.type;
  // @ts-ignore: override
  public readonly typeReadable = TangemWallet.typeReadable;
  public isWatchOnlyWarningVisible = false;
  use_with_hardware_wallet = true;

  /** Card that created the wallet; any card of the same backup set signs too. */
  cardId = '';
  /** Master public key of the card's secp256k1 wallet (compressed hex): selects the wallet on the chip. */
  walletPublicKey = '';

  /** Account paths to ask the card for, with their parents (needed for the xpub's parent fingerprint). */
  static pathsFor(accountPath: string): string[] {
    return [accountPath, parentPath(accountPath)];
  }

  static accountPath(scriptType: TangemScriptType, account: number, coin = 0): string {
    return `m/${TANGEM_PURPOSES[scriptType]}'/${coin}'/${account}'`;
  }

  static fromScan(scan: TangemScan, accountPath: string, scriptType: TangemScriptType): TangemWallet {
    if (!scan.hasWallet || !scan.walletPublicKey) throw new Error('No Bitcoin wallet on this card');
    if (!scan.isHd) throw new Error('This card has a single key and cannot derive HD addresses');
    const key = scan.keys.find(k => k.path === accountPath);
    const parent = scan.keys.find(k => k.path === parentPath(accountPath));
    if (!key || !parent) throw new Error('The card did not return the keys for ' + accountPath);
    const xpub = serializeXpub(
      accountPath,
      hexToUint8Array(key.publicKey),
      hexToUint8Array(key.chainCode),
      hexToUint8Array(parent.publicKey),
    );
    const fp = fingerprintHex(hexToUint8Array(scan.walletPublicKey));

    const w = new TangemWallet();
    w.setSecret(WalletDescriptor.getDescriptor(fp, accountPath, xpub, scriptType));
    w.cardId = scan.cardId;
    w.walletPublicKey = scan.walletPublicKey;
    w.init();
    return w;
  }

  allowSignVerifyMessage() {
    return this._hdWalletInstance?.allowSignVerifyMessage() ?? false;
  }

  allowCosignPsbt() {
    return this._hdWalletInstance?.allowCosignPsbt() ?? false;
  }

  allowXpub() {
    return true;
  }

  getXpub() {
    return this.getSecret();
  }

  /**
   * Adds the card's signature to the inputs [indexes] of [psbt], whose first bip32Derivation is the key to use. First
   * pass records the sighash of each input (bitcoinjs computes them for every script type); then one NFC session signs
   * them, grouped by derivation path; second pass inserts the card's signatures, verifying each one.
   */
  async signInputsWithCard(psbt: bitcoin.Psbt, indexes: number[], message?: string): Promise<void> {
    const byPath = new Map<string, string[]>();
    const probe = psbt.clone();
    for (const i of indexes) {
      const d = psbt.data.inputs[i].bip32Derivation?.[0];
      if (!d) throw new Error('Input without derivation path: cannot sign with the card');
      probe.signInput(i, {
        publicKey: d.pubkey,
        sign: (hash: Uint8Array) => {
          const list = byPath.get(d.path) ?? [];
          list.push(uint8ArrayToHex(hash));
          byPath.set(d.path, list);
          return new Uint8Array(64).fill(1);
        },
      });
    }

    const requests = [...byPath.entries()].map(([path, hashes]) => ({
      path,
      hashes,
    }));
    const results = await OrtixNfc.sign(this.walletPublicKey, requests, message);
    const sigs = new Map<string, Uint8Array>();
    results.forEach((r, i) => {
      if (r.path !== requests[i].path || r.signatures.length !== requests[i].hashes.length)
        throw new Error('Unexpected answer from the card');
      r.signatures.forEach((s, j) => sigs.set(r.path + ':' + requests[i].hashes[j], hexToUint8Array(s)));
    });

    for (const i of indexes) {
      const d = psbt.data.inputs[i].bip32Derivation![0];
      psbt.signInput(i, {
        publicKey: d.pubkey,
        sign: (hash: Uint8Array) => {
          const s = sigs.get(d.path + ':' + uint8ArrayToHex(hash));
          if (!s) throw new Error('The card did not sign input ' + i);
          if (!ecc.verify(hash, d.pubkey, s)) throw new Error('The card signatures do not match this wallet: is it the right card?');
          return s;
        },
      });
    }
  }

  /** Signs [message] with the key of [address], in the same format as the software wallets. */
  async signMessageWithCard(message: string, address: string, nfcMessage?: string): Promise<string> {
    const path = this._hdWalletInstance?._getDerivationPathByAddress(address);
    if (!path) throw new Error('Invalid address');
    const hash = uint8ArrayToHex(bitcoinMessage.magicHash(message));
    const [result] = await OrtixNfc.sign(this.walletPublicKey, [{ path, hashes: [hash] }], nfcMessage);
    const signature = hexToUint8Array(result.signatures[0]);
    // flag byte (BIP137): address type + recovery id. The card does not return the latter: take the one that verifies
    const base = { p2pkh: 31, 'p2sh(p2wpkh)': 35, p2wpkh: 39 }[this.segwitType as TangemScriptType] ?? 31;
    for (let recovery = 0; recovery < 4; recovery++) {
      const encoded = Buffer.from(concatUint8Arrays([new Uint8Array([base + recovery]), signature])).toString('base64');
      try {
        if (this.verifyMessage(message, address, encoded)) return encoded;
      } catch (_) {} // no public key for this recovery id
    }
    throw new Error('The card signature does not match this address: is it the right card?');
  }
}
