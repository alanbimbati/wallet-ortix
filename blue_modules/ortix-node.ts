import { NativeModules } from 'react-native';

/** Android side of the Lightning node (`dev.ortix.wallet.node`): Tor, and the copies of the channel backup. */
interface OrtixNodeNative {
  startTor(): Promise<number>;
  awaitTor(): Promise<void>;
  relayFees(): Promise<string>;
  saveBackup(name: string, contents: string): Promise<string>;
  clearBackup(): Promise<void>;
  telegramStatus(): Promise<TelegramBackupStatus>;
  telegramCode(): Promise<string>;
  telegramConnect(url: string): Promise<void>;
  telegramSend(): Promise<void>;
  telegramDisconnect(): Promise<void>;
  driveStatus(): Promise<DriveBackupStatus>;
  driveLogin(name: string): Promise<string>;
  driveLoginCancel(): void;
  driveSave(): Promise<void>;
  driveRead(name: string): Promise<string | null>;
  driveUnlink(): Promise<void>;
  preloadLnd(): Promise<void>;
  folderChoose(): Promise<string | null>;
  folderReset(): Promise<string>;
  folderStatus(): Promise<FolderBackupStatus>;
}

/** The copy on the phone: Download/Wallet Ortix, or a folder the user picked (a Syncthing folder, say). */
export interface FolderBackupStatus {
  isCustom: boolean;
  /** the folder, as a path for the user */
  place: string;
  /** why the last write in the picked folder failed (the copy then went to Download) */
  error: string | null;
}

/** The copy in the app's hidden folder of the user's Google Drive, after a login in the browser (no Google library). */
export interface DriveBackupStatus {
  /** false in a build without a Google OAuth client: the option is not shown */
  isConfigured: boolean;
  isLinked: boolean;
  /** the Google account */
  account: string;
  /** ms, 0 = never */
  lastSaved: number;
  /** the last saved backup is the one in Drive */
  isCurrentSaved: boolean;
  /** why the last write failed */
  error: string | null;
}

export interface TelegramBackupStatus {
  isConnected: boolean;
  /** ms, 0 = never */
  lastSent: number;
  /** the last saved backup is the one in the channel */
  isCurrentSent: boolean;
}

const native: OrtixNodeNative | undefined = NativeModules.OrtixNode;

// @OrtixifyBot's onion service: source in the bot's wallet_backup.py
const BACKUP_URL = 'http://labgc62qpn5erwqns23fherl65lzombgvpjpzvgpc54hi6lm7lrz32id.onion/backup';
/** Telegram asks in which channel to add the bot, with the only right it needs. */
export const BACKUP_BOT_LINK = 'https://t.me/OrtixifyBot?startchannel&admin=post_messages';

const NO_DRIVE: DriveBackupStatus = { isConfigured: false, isLinked: false, account: '', lastSaved: 0, isCurrentSaved: false, error: null };
const DOWNLOAD: FolderBackupStatus = { isCustom: false, place: 'Download/Wallet Ortix', error: null };
const OFF: TelegramBackupStatus = { isConnected: false, lastSent: 0, isCurrentSent: false };

/** Loads LND's library on a background thread: the first call into it would otherwise load it on the JS thread. */
export const preloadLnd = async (): Promise<void> => native?.preloadLnd();
/** SOCKS port of the Tor inside the app, undefined where there is none (tests). Tor goes on connecting on its own. */
export const startTor = async (): Promise<number | undefined> => native?.startTor();
export const awaitTor = async (): Promise<void> => native?.awaitTor();
/** LND asks for the fee estimates outside Tor, whatever its settings: this local address asks for them through Tor. */
export const relayFees = async (): Promise<string> => (await native?.relayFees()) ?? '';

/** @returns where the file is, for the user */
export const saveBackupFile = async (name: string, contents: string): Promise<string> => (await native?.saveBackup(name, contents)) ?? '';
export const clearBackupFile = async (): Promise<void> => native?.clearBackup();

export const telegramBackupStatus = async (): Promise<TelegramBackupStatus> => (await native?.telegramStatus()) ?? OFF;
/** Message that links a channel to this app. It holds the hash of a secret: whoever reads it can do nothing with it. */
export const telegramBackupMessage = async (): Promise<string> => `/backup ${(await native?.telegramCode()) ?? ''}`;
export const connectTelegramBackup = async (): Promise<void> => native?.telegramConnect(BACKUP_URL);
export const sendTelegramBackup = async (): Promise<void> => native?.telegramSend();
export const disconnectTelegramBackup = async (): Promise<void> => native?.telegramDisconnect();

/** @returns false if the user left the picker without choosing */
export const driveBackupStatus = async (): Promise<DriveBackupStatus> => (await native?.driveStatus()) ?? NO_DRIVE;
/** Google's login in the browser; the backup of `fileName` goes up right after. @returns the account. Rejects E_CANCELLED */
export const loginDriveBackup = async (fileName: string): Promise<string> => (await native?.driveLogin(fileName)) ?? '';
export const cancelDriveLogin = (): void => native?.driveLoginCancel();
export const saveDriveBackup = async (): Promise<void> => native?.driveSave();
/** @returns the backup in Drive, null if the account has none for this wallet */
export const readDriveBackup = async (fileName: string): Promise<string | null> => (await native?.driveRead(fileName)) ?? null;
export const unlinkDriveBackup = async (): Promise<void> => native?.driveUnlink();

/** Opens Android's folder picker. @returns the new path of the backup, null if the user went back */
export const chooseBackupFolder = async (): Promise<string | null> => (await native?.folderChoose()) ?? null;
/** Back to Download/Wallet Ortix. @returns the path of the backup */
export const resetBackupFolder = async (): Promise<string> => (await native?.folderReset()) ?? '';
export const folderBackupStatus = async (): Promise<FolderBackupStatus> => (await native?.folderStatus()) ?? DOWNLOAD;
