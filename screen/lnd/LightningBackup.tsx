import Clipboard from '@react-native-clipboard/clipboard';
import { RouteProp, useFocusEffect, useRoute } from '@react-navigation/native';
import dayjs from 'dayjs';
import React, { useCallback, useState } from 'react';
import { Linking, StyleSheet } from 'react-native';

import { showFilePickerAndReadFile, writeFileAndExport } from '../../blue_modules/fs';
import {
  BACKUP_BOT_LINK,
  chooseBackupFolder,
  FolderBackupStatus,
  folderBackupStatus,
  resetBackupFolder,
  cancelDriveLogin,
  DriveBackupStatus,
  driveBackupStatus,
  connectTelegramBackup,
  loginDriveBackup,
  readDriveBackup,
  saveDriveBackup,
  unlinkDriveBackup,
  disconnectTelegramBackup,
  sendTelegramBackup,
  TelegramBackupStatus,
  telegramBackupMessage,
  telegramBackupStatus,
} from '../../blue_modules/ortix-node';
import { LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import presentAlert from '../../components/Alert';
import { BlueLoading } from '../../components/BlueLoading';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import { SettingsFootnote, SettingsListItem, SettingsScrollView, SettingsSection } from '../../components/SettingsSection';
import { errorMessage } from '../../helpers/errorMessage';
import { useStorage } from '../../hooks/context/useStorage';
import { useLndStatus } from '../../hooks/useLndStatus';
import loc from '../../loc';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

const errorCode = (e: unknown): string | undefined => (e as { code?: string })?.code;

/**
 * Wallet Ortix: the copies of the channel backup. The local one makes itself, the cloud one (Google Drive or another
 * app of the file picker) takes one tap, the Telegram one three.
 */
const LightningBackup: React.FC = () => {
  const { walletID } = useRoute<RouteProp<DetailViewStackParamList, 'LightningBackup'>>().params;
  const { wallets, saveToDisk } = useStorage();
  const isReady = useLndStatus().phase === 'ready';
  const [busy, setBusy] = useState(false);
  const [telegram, setTelegram] = useState<TelegramBackupStatus>();
  const [drive, setDrive] = useState<DriveBackupStatus>();
  const [loggingIn, setLoggingIn] = useState(false);
  const [folder, setFolder] = useState<FolderBackupStatus>();
  const wallet = wallets.find(w => w.getID() === walletID);
  const node = wallet instanceof LightningNodeWallet ? wallet : undefined;

  const reload = useCallback(() => {
    telegramBackupStatus()
      .then(setTelegram)
      .catch(e => console.log('[LightningBackup]', errorMessage(e)));
    driveBackupStatus()
      .then(setDrive)
      .catch(e => console.log('[LightningBackup]', errorMessage(e)));
    folderBackupStatus()
      .then(setFolder)
      .catch(e => console.log('[LightningBackup]', errorMessage(e)));
  }, []);
  useFocusEffect(reload);

  if (!node) return null;

  const hasChannels = node.channels.length > 0;

  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      await saveToDisk();
    } catch (e) {
      const code = errorCode(e);
      let message = errorMessage(e);
      if (code === 'E_CANCELLED') return;
      if (code === 'E_HTTP_404') message = loc.ortix_ln.telegram_not_linked;
      else if (code === 'E_HTTP_502') message = loc.ortix_ln.telegram_refused;
      else if (code?.startsWith('E_HTTP_') || code === 'E_NODE') message = loc.ortix_ln.telegram_unreachable;
      presentAlert({ title: loc.errors.error, message });
    } finally {
      setBusy(false);
      reload();
    }
  };

  const onShare = () =>
    perform(async () => {
      await writeFileAndExport(`${node.getLabel()}-channels-backup.txt`, await node.exportChannelBackup());
      // the share sheet does not tell if the file was saved or the user went back
      presentAlert({
        message: loc.ortix_ln.backup_saved_ask,
        buttons: [
          { text: loc._.cancel, style: 'cancel' },
          { text: loc._.yes, onPress: () => perform(async () => node.markBackedUp()) },
        ],
      });
    });

  const restore = (read: () => Promise<string | null>) =>
    perform(async () => {
      const data = await read();
      if (!data) return;
      await node.restoreChannelBackup(data);
      presentAlert({ message: loc.ortix_ln.backup_restore_done });
    });

  const fromFile = async () => (await showFilePickerAndReadFile()).data || null;

  const fromDrive = async () => {
    if (!(await driveBackupStatus()).isLinked) await login();
    const data = await readDriveBackup(node.backupFileName());
    if (data === null) {
      const { account } = await driveBackupStatus();
      presentAlert({ message: loc.formatString(loc.ortix_ln.drive_restore_none, { account }) });
    }
    return data;
  };

  const onRestore = () =>
    presentAlert({
      title: loc.ortix_ln.backup_restore,
      message: loc.ortix_ln.backup_restore_ask,
      buttons: [
        { text: loc._.cancel, style: 'cancel' },
        ...(drive?.isConfigured
          ? [{ text: loc.ortix_ln.drive_restore, style: 'destructive' as const, onPress: () => restore(fromDrive) }]
          : []),
        { text: loc.ortix_ln.backup_restore_file, style: 'destructive', onPress: () => restore(fromFile) },
      ],
    });

  const onChooseFolder = () =>
    perform(async () => {
      const path = await chooseBackupFolder();
      if (path === null) return;
      if (hasChannels) node.backupPath = path;
      presentAlert({ message: hasChannels ? loc.formatString(loc.ortix_ln.folder_done, { path }) : loc.ortix_ln.folder_done_empty });
    });

  const onResetFolder = () =>
    perform(async () => {
      const path = await resetBackupFolder();
      if (hasChannels) node.backupPath = path;
    });

  const phoneNote = (): string => {
    if (folder?.error) return loc.formatString(loc.ortix_ln.folder_error, { error: folder.error });
    if (node.backupPath && hasChannels) return loc.formatString(loc.ortix_ln.backup_phone_path, { path: node.backupPath });
    if (folder?.isCustom) return loc.formatString(loc.ortix_ln.folder_empty, { path: folder.place });
    return loc.ortix_ln.backup_phone_empty;
  };

  const login = async () => {
    setLoggingIn(true);
    try {
      await loginDriveBackup(node.backupFileName());
    } finally {
      setLoggingIn(false);
    }
  };

  const onLogin = () =>
    perform(async () => {
      await login();
      await node.autoBackup();
      const status = await driveBackupStatus();
      if (status.error) return;
      presentAlert({
        message: hasChannels
          ? loc.formatString(loc.ortix_ln.drive_done, { account: status.account })
          : loc.formatString(loc.ortix_ln.drive_done_empty, { account: status.account }),
      });
    });

  const onSaveDrive = () =>
    perform(async () => {
      await saveDriveBackup();
      await node.autoBackup();
      presentAlert({ message: loc.formatString(loc.ortix_ln.drive_done, { account: drive?.account ?? '' }) });
    });

  const driveNote = (status: DriveBackupStatus): string => {
    const account = loc.formatString(loc.ortix_ln.drive_account, { account: status.account || '?' });
    if (status.error) return `${account}\n${loc.formatString(loc.ortix_ln.drive_error, { error: status.error })}`;
    if (status.lastSaved === 0) return `${account}\n${loc.ortix_ln.drive_first_on_channel}`;
    return `${account}\n${loc.formatString(loc.ortix_ln.drive_last, { date: dayjs(status.lastSaved).format('LLL') })}`;
  };

  const onCopyMessage = () =>
    perform(async () => {
      Clipboard.setString(await telegramBackupMessage());
      presentAlert({ message: loc.ortix_ln.telegram_copied });
    });

  const onVerify = () =>
    perform(async () => {
      await connectTelegramBackup();
      await node.autoBackup();
      const { lastSent } = await telegramBackupStatus();
      presentAlert({ message: lastSent > 0 ? loc.ortix_ln.telegram_done : loc.ortix_ln.telegram_done_empty });
    });

  const onSendNow = () =>
    perform(async () => {
      await sendTelegramBackup();
      presentAlert({ message: loc.ortix_ln.telegram_done });
    });

  return (
    <SettingsScrollView testID="LightningBackupScroll">
      <SettingsFootnote style={styles.intro}>{loc.ortix_ln.backup_what}</SettingsFootnote>

      <SettingsSection title={loc.ortix_ln.backup_phone}>
        <SettingsFootnote style={styles.note}>{phoneNote()}</SettingsFootnote>
        <SettingsListItem
          title={loc.ortix_ln.folder_choose}
          subtitle={loc.ortix_ln.folder_choose_hint}
          subtitleNumberOfLines={0}
          onPress={onChooseFolder}
          disabled={busy}
          chevron
          testID="BackupFolderChoose"
        />
        {folder?.isCustom && <SettingsListItem title={loc.ortix_ln.folder_reset} onPress={onResetFolder} disabled={busy} />}
        <SettingsListItem
          title={loc.ortix_ln.backup_share}
          onPress={onShare}
          disabled={busy || !isReady || !hasChannels}
          chevron
          bottomDivider={false}
        />
      </SettingsSection>

      {drive?.isLinked ? (
        <SettingsSection title={loc.ortix_ln.drive_title}>
          <SettingsFootnote style={styles.note}>{driveNote(drive)}</SettingsFootnote>
          <SettingsListItem title={loc.ortix_ln.drive_save} onPress={onSaveDrive} disabled={busy || !hasChannels} />
          <SettingsListItem
            title={loc.ortix_ln.drive_unlink}
            onPress={() => perform(unlinkDriveBackup)}
            disabled={busy}
            bottomDivider={false}
          />
        </SettingsSection>
      ) : drive?.isConfigured ? (
        <SettingsSection title={loc.ortix_ln.drive_title}>
          <SettingsFootnote style={styles.note}>{loggingIn ? loc.ortix_ln.drive_in_browser : loc.ortix_ln.drive_explain}</SettingsFootnote>
          {loggingIn ? (
            <SettingsListItem title={loc._.cancel} onPress={cancelDriveLogin} bottomDivider={false} />
          ) : (
            <SettingsListItem
              title={loc.ortix_ln.drive_login}
              onPress={onLogin}
              disabled={busy}
              chevron
              bottomDivider={false}
              testID="DriveBackupLogin"
            />
          )}
        </SettingsSection>
      ) : null}

      {telegram?.isConnected ? (
        <SettingsSection title={loc.ortix_ln.telegram_title}>
          <SettingsFootnote style={styles.note}>
            {telegram.lastSent > 0
              ? loc.formatString(loc.ortix_ln.telegram_last, { date: dayjs(telegram.lastSent).format('LLL') })
              : loc.ortix_ln.telegram_done_empty}
          </SettingsFootnote>
          <SettingsListItem title={loc.ortix_ln.telegram_send} onPress={onSendNow} disabled={busy || !hasChannels} />
          <SettingsListItem
            title={loc.ortix_ln.telegram_disconnect}
            onPress={() => perform(disconnectTelegramBackup)}
            disabled={busy}
            bottomDivider={false}
          />
        </SettingsSection>
      ) : (
        <SettingsSection title={loc.ortix_ln.telegram_title}>
          <SettingsFootnote style={styles.note}>{loc.ortix_ln.telegram_explain}</SettingsFootnote>
          <SettingsListItem
            title={loc.ortix_ln.telegram_step1}
            subtitle={loc.ortix_ln.telegram_step1_hint}
            subtitleNumberOfLines={0}
            onPress={() => Linking.openURL(BACKUP_BOT_LINK).catch(e => presentAlert({ message: errorMessage(e) }))}
            disabled={busy}
            chevron
          />
          <SettingsListItem
            title={loc.ortix_ln.telegram_step2}
            subtitle={loc.ortix_ln.telegram_step2_hint}
            subtitleNumberOfLines={0}
            onPress={onCopyMessage}
            disabled={busy}
            testID="TelegramBackupCopy"
          />
          <SettingsListItem
            title={loc.ortix_ln.telegram_step3}
            onPress={onVerify}
            disabled={busy}
            bottomDivider={false}
            testID="TelegramBackupVerify"
          />
        </SettingsSection>
      )}
      {busy && <BlueLoading />}

      <SettingsSection>
        <SettingsFootnote style={styles.note}>{loc.ortix_ln.backup_restore_hint}</SettingsFootnote>
        <SettingsListItem
          title={loc.ortix_ln.backup_restore}
          onPress={onRestore}
          disabled={busy || !isReady}
          chevron
          bottomDivider={false}
        />
      </SettingsSection>
      <BlueSpacing20 />
    </SettingsScrollView>
  );
};

const styles = StyleSheet.create({
  intro: { marginHorizontal: 20, marginBottom: 16 },
  note: { margin: 16 },
});

export default LightningBackup;
