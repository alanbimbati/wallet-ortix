import { NativeModules, Platform } from 'react-native';

/**
 * Wallet Ortix: bridge to the Android TangemNfc module (android/app/src/main/java/dev/ortix/wallet/tangem).
 * Tangem cards and rings keep the key in their secure chip; NTAG stickers hold a password-encrypted wallet secret.
 */

export type TangemDerivedKey = { path: string; publicKey: string; chainCode: string };

export type TangemScan = {
  cardId: string;
  firmware: string;
  batchId: string;
  keysImportAllowed: boolean;
  hasWallet: boolean;
  isHd: boolean;
  backupCards: number;
  walletPublicKey?: string; // compressed, hex
  chainCode?: string;
  keys: TangemDerivedKey[];
};

export type TangemSignRequest = { path: string; hashes: string[] };
export type TangemSignResult = { path: string; signatures: string[] };

type Native = {
  getStatus(): Promise<{ supported: boolean; enabled: boolean }>;
  scan(paths: string[], message: string | null): Promise<TangemScan>;
  initialize(
    cardId: string | null,
    mnemonic: string | null,
    paths: string[],
    message: string | null,
    overwrite: boolean,
  ): Promise<TangemScan>;
  sign(walletPublicKey: string, requests: TangemSignRequest[], message: string | null): Promise<TangemSignResult[]>;
  writeSeedSticker(secret: string, password: string, overwriteTagId: string | null): Promise<string>;
  readSeedSticker(password: string): Promise<string>;
  setAccessCode(walletPublicKey: string, code: string, message: string | null): Promise<void>;
};

const native: Native | undefined = NativeModules.TangemNfc;

export const isNfcAvailable = (): boolean => Platform.OS === 'android' && !!native;

const get = (): Native => {
  if (!native) throw new Error('NFC is available only in the Android app');
  return native;
};

export const OrtixNfc = {
  getStatus: () => (native ? native.getStatus() : Promise.resolve({ supported: false, enabled: false })),
  scan: (paths: string[], message?: string) => get().scan(paths, message ?? null),
  /** With [overwrite] the card's existing Bitcoin wallet is destroyed first; pass the [cardId] the user confirmed. */
  initialize: (cardId: string | null, mnemonic: string | null, paths: string[], message?: string, overwrite = false) =>
    get().initialize(cardId, mnemonic, paths, message ?? null, overwrite),
  sign: (walletPublicKey: string, requests: TangemSignRequest[], message?: string) =>
    get().sign(walletPublicKey, requests, message ?? null),
  /** Only the sticker whose id is [overwriteTagId] may be overwritten if it already holds a wallet. */
  writeSeedSticker: (secret: string, password: string, overwriteTagId?: string) =>
    get().writeSeedSticker(secret, password, overwriteTagId ?? null),
  readSeedSticker: (password: string) => get().readSeedSticker(password),
  /** Only on the card that holds [walletPublicKey]; if it already has a code, the NFC sheet asks for it. */
  setAccessCode: (walletPublicKey: string, code: string, message?: string) => get().setAccessCode(walletPublicKey, code, message ?? null),
};

/** True when the user closed the NFC sheet: not an error worth an alert. */
export const isNfcCancel = (e: unknown): boolean => (e as { code?: string })?.code === 'E_CANCELLED';

/** The chip already holds a wallet and nothing was written: `cardId`/`backupCards` (Tangem) or `tagId` (sticker). */
export type NfcNotEmpty = { cardId?: string; backupCards?: number; tagId?: string };

export const nfcNotEmpty = (e: unknown): NfcNotEmpty | undefined => {
  const err = e as { code?: string; userInfo?: NfcNotEmpty };
  return err?.code === 'E_NOT_EMPTY' ? (err.userInfo ?? {}) : undefined;
};
