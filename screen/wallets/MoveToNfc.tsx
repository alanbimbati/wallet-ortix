import React, { useMemo, useState } from 'react';
import { RouteProp, StackActions, useNavigation, useRoute } from '@react-navigation/native';
import { Alert, StyleSheet, TextInput, View } from 'react-native';
import { isNfcCancel, nfcNotEmpty, NfcNotEmpty, OrtixNfc } from '../../blue_modules/ortix-nfc';
import { HDLegacyP2PKHWallet } from '../../class/wallets/hd-legacy-p2pkh-wallet';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { HDSegwitP2SHWallet } from '../../class/wallets/hd-segwit-p2sh-wallet';
import { MIN_STICKER_PASSWORD, NfcSeedWallet } from '../../class/wallets/nfc-seed-wallet';
import { TangemWallet } from '../../class/wallets/tangem-wallet';
import { TWallet } from '../../class/wallets/types';
import presentAlert from '../../components/Alert';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import BlueFormLabel from '../../components/BlueFormLabel';
import BlueText from '../../components/BlueText';
import Button from '../../components/Button';
import SafeAreaScrollView from '../../components/SafeAreaScrollView';
import SegmentedControl from '../../components/SegmentedControl';
import { useTheme } from '../../components/themes';
import { errorMessage } from '../../helpers/errorMessage';
import { useStorage } from '../../hooks/context/useStorage';
import loc from '../../loc';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

type RouteProps = RouteProp<DetailViewStackParamList, 'MoveToNfc'>;

/** BIP39 wallets the Tangem card can both hold (seed import) and sign for (no taproot). */
const TANGEM_TYPES: string[] = [HDSegwitBech32Wallet.type, HDSegwitP2SHWallet.type, HDLegacyP2PKHWallet.type];

const confirmBackup = () =>
  new Promise<boolean>(resolve =>
    Alert.alert(
      loc.ortix.backup_title,
      loc.ortix.backup_text,
      [
        { text: loc._.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: loc.ortix.backup_yes, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: false },
    ),
  );

/** Asks before destroying the wallet already on the chip; [text] says which chip and what is lost. */
const confirmOverwrite = (text: string) =>
  new Promise<boolean>(resolve =>
    Alert.alert(
      loc.ortix.overwrite_title,
      text,
      [
        { text: loc._.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: loc.ortix.overwrite_yes, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: false },
    ),
  );

/**
 * Wallet Ortix: moves the seed of a software HD wallet to NFC (password-encrypted sticker or a new Tangem card)
 * and replaces the wallet with its watch-only twin, so the phone no longer holds the seed.
 */
const MoveToNfc: React.FC = () => {
  const { walletID } = useRoute<RouteProps>().params;
  const navigation = useNavigation();
  const { colors } = useTheme();
  const { wallets, setWalletsWithNewOrder, saveToDisk, fetchAndSaveWalletTransactions } = useStorage();
  const found = useMemo(() => wallets.find(w => w.getID() === walletID), [wallets, walletID]);
  const wallet = found && NfcSeedWallet.canConvert(found) ? found : undefined;
  const tangemOk = !!wallet && TANGEM_TYPES.includes(wallet.type) && !wallet.getPassphrase() && !!wallet.getDerivationPath();
  const [target, setTarget] = useState(0);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);

  const stylesHook = StyleSheet.create({
    input: { borderColor: colors.formBorder, backgroundColor: colors.inputBackgroundColor, color: colors.foregroundColor },
    hint: { color: colors.alternativeTextColor },
  });

  if (!wallet) return null;
  const toSticker = target === 0;

  const replaceWith = async (replacement: TWallet) => {
    replacement.setLabel(wallet.getLabel());
    replacement.preferredBalanceUnit = wallet.preferredBalanceUnit;
    replacement.hideBalance = wallet.hideBalance;
    replacement.setUserHasSavedExport(true);
    setWalletsWithNewOrder(wallets.map(w => (w.getID() === walletID ? replacement : w)));
    await saveToDisk();
    fetchAndSaveWalletTransactions(replacement.getID()).catch(e => console.warn('MoveToNfc refresh failed', e));
  };

  const moveToTangem = async (overwriteCardId?: string) => {
    const path = wallet.getDerivationPath()!;
    const scan = await OrtixNfc.initialize(
      overwriteCardId ?? null,
      wallet.getSecret(),
      TangemWallet.pathsFor(path),
      loc.ortix.tangem_scan_message,
      !!overwriteCardId,
    );
    const card = TangemWallet.fromScan(
      scan,
      path,
      wallet.segwitType === 'p2wpkh' || wallet.segwitType === 'p2sh(p2wpkh)' ? wallet.segwitType : 'p2pkh',
    );
    if (card.getSecret() !== NfcSeedWallet.twinOf(wallet).getSecret()) throw new Error(loc.ortix.tangem_mismatch);
    return card;
  };

  const onWrite = async () => {
    if (toSticker) {
      if (password.length < MIN_STICKER_PASSWORD) {
        presentAlert({ message: loc.formatString(loc.ortix.password_too_short, { min: MIN_STICKER_PASSWORD }) });
        return;
      }
      if (password !== repeat) {
        presentAlert({ message: loc.ortix.password_mismatch });
        return;
      }
    }
    if (!(await confirmBackup())) return;
    setBusy(true);
    try {
      const status = await OrtixNfc.getStatus();
      if (!status.supported) throw new Error(loc.ortix.no_nfc);
      if (!status.enabled) throw new Error(loc.ortix.nfc_off);
      // The first tap never overwrites: if the chip already holds a wallet, ask, then write only to that same chip.
      const write = (confirmed?: NfcNotEmpty) =>
        toSticker ? NfcSeedWallet.convert(wallet, password, confirmed?.tagId) : moveToTangem(confirmed?.cardId);
      let replacement: TWallet;
      try {
        replacement = await write();
      } catch (e) {
        const occupied = nfcNotEmpty(e);
        if (!occupied) throw e;
        const text = toSticker
          ? loc.ortix.overwrite_sticker
          : occupied.backupCards
            ? `${loc.ortix.overwrite_tangem}\n\n${loc.formatString(loc.ortix.overwrite_backups, { count: occupied.backupCards })}`
            : loc.ortix.overwrite_tangem;
        if (!(await confirmOverwrite(text))) return;
        replacement = await write(occupied);
      }
      await replaceWith(replacement);
      setPassword('');
      setRepeat('');
      presentAlert({ message: loc.ortix.converted });
      navigation.dispatch(StackActions.popToTop());
    } catch (e) {
      if (!isNfcCancel(e)) presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaScrollView>
      <BlueSpacing20 />
      <BlueText style={[styles.hint, stylesHook.hint]}>{loc.ortix.convert_explain}</BlueText>
      <BlueSpacing20 />
      <View style={styles.row}>
        <SegmentedControl
          values={tangemOk ? [loc.ortix.convert_target_sticker, loc.ortix.convert_target_tangem] : [loc.ortix.convert_target_sticker]}
          selectedIndex={target}
          onChange={setTarget}
          usePlatformStyle
        />
      </View>
      <BlueText style={[styles.hint, stylesHook.hint]}>
        {toSticker ? loc.ortix.sticker_hint : loc.ortix.tangem_hint}
        {tangemOk ? '' : `\n\n${loc.ortix.tangem_not_supported}`}
      </BlueText>
      {toSticker && (
        <>
          <BlueSpacing20 />
          <BlueFormLabel>{loc.ortix.password}</BlueFormLabel>
          <TextInput
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, stylesHook.input]}
            editable={!busy}
            testID="MoveToNfcPassword"
          />
          <BlueFormLabel>{loc.ortix.password_repeat}</BlueFormLabel>
          <TextInput
            value={repeat}
            onChangeText={setRepeat}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, stylesHook.input]}
            editable={!busy}
            testID="MoveToNfcPasswordRepeat"
          />
        </>
      )}
      <BlueSpacing20 />
      <View style={styles.row}>
        <Button
          title={toSticker ? loc.ortix.write_sticker : loc.ortix.write_tangem}
          onPress={onWrite}
          disabled={busy}
          showActivityIndicator={busy}
          testID="MoveToNfcWrite"
        />
      </View>
    </SafeAreaScrollView>
  );
};

const styles = StyleSheet.create({
  row: { marginHorizontal: 20, marginVertical: 8 },
  input: { marginHorizontal: 20, marginVertical: 8, borderWidth: 1, borderRadius: 4, minHeight: 44, paddingHorizontal: 8 },
  hint: { marginHorizontal: 20, fontSize: 13 },
});

export default MoveToNfc;
