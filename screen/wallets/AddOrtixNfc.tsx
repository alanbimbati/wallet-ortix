import React, { useState } from 'react';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Alert, StyleSheet, TextInput, View } from 'react-native';
import { isNfcCancel, OrtixNfc, TangemScan } from '../../blue_modules/ortix-nfc';
import { validateBip32 } from '../../class/wallet-import';
import { TangemScriptType, TangemWallet } from '../../class/wallets/tangem-wallet';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import BlueFormLabel from '../../components/BlueFormLabel';
import BlueText from '../../components/BlueText';
import Button from '../../components/Button';
import presentAlert from '../../components/Alert';
import SafeAreaScrollView from '../../components/SafeAreaScrollView';
import SegmentedControl from '../../components/SegmentedControl';
import { useTheme } from '../../components/themes';
import { errorMessage } from '../../helpers/errorMessage';
import { useStorage } from '../../hooks/context/useStorage';
import loc from '../../loc';
import { AddWalletStackParamList } from '../../navigation/AddWalletStack';

type RouteProps = RouteProp<AddWalletStackParamList, 'AddOrtixNfc'>;
type NavigationProp = NativeStackNavigationProp<AddWalletStackParamList, 'AddOrtixNfc'>;

const SCRIPT_TYPES: TangemScriptType[] = ['p2wpkh', 'p2sh(p2wpkh)', 'p2pkh'];
const SCRIPT_LABELS = ['bc1q… (BIP84)', '3… (BIP49)', '1… (BIP44)'];

/** Wallet Ortix: adds a wallet whose keys live in a Tangem card or ring. */
const AddOrtixNfc: React.FC = () => {
  const navigation = useNavigation<NavigationProp>();
  const { label } = useRoute<RouteProps>().params ?? {};
  const { colors } = useTheme();
  const { addAndSaveWallet } = useStorage();
  const [typeIndex, setTypeIndex] = useState(0);
  const [account, setAccount] = useState('0');
  const [path, setPath] = useState(TangemWallet.accountPath('p2wpkh', 0));
  const [busy, setBusy] = useState(false);

  const stylesHook = StyleSheet.create({
    input: { borderColor: colors.formBorder, backgroundColor: colors.inputBackgroundColor, color: colors.foregroundColor },
    hint: { color: colors.alternativeTextColor },
  });

  const updatePath = (index: number, acc: string) => {
    const n = Number(acc);
    if (Number.isInteger(n) && n >= 0) setPath(TangemWallet.accountPath(SCRIPT_TYPES[index], n));
  };

  const onType = (index: number) => {
    setTypeIndex(index);
    updatePath(index, account);
  };

  const onAccount = (value: string) => {
    const digits = value.replace(/[^0-9]/g, '');
    setAccount(digits);
    updatePath(typeIndex, digits);
  };

  const save = async (scan: TangemScan, accountPath: string) => {
    if (!scan.isHd) throw new Error(loc.ortix.not_hd);
    const wallet = TangemWallet.fromScan(scan, accountPath, SCRIPT_TYPES[typeIndex]);
    wallet.setLabel(label || `${loc.ortix.nfc_title} ${scan.cardId.slice(-4)}`);
    await addAndSaveWallet(wallet);
    navigation.getParent()?.goBack();
  };

  const askCreateOnChip = (scan: TangemScan, accountPath: string) =>
    new Promise<boolean>(resolve =>
      Alert.alert(loc.ortix.empty_card_title, loc.ortix.empty_card_text, [
        { text: loc._.cancel, style: 'cancel', onPress: () => resolve(false) },
        {
          text: loc.ortix.create_on_chip,
          onPress: async () => {
            try {
              const created = await OrtixNfc.initialize(
                scan.cardId,
                null,
                TangemWallet.pathsFor(accountPath),
                loc.ortix.tangem_scan_message,
              );
              await save(created, accountPath);
            } catch (e) {
              if (!isNfcCancel(e)) presentAlert({ title: loc.errors.error, message: errorMessage(e) });
            }
            resolve(true);
          },
        },
      ]),
    );

  const onTap = async () => {
    const accountPath = path.trim();
    if (!validateBip32(accountPath)) {
      presentAlert({ title: loc.errors.error, message: loc.wallets.import_wrong_path });
      return;
    }
    setBusy(true);
    try {
      const status = await OrtixNfc.getStatus();
      if (!status.supported) throw new Error(loc.ortix.no_nfc);
      if (!status.enabled) throw new Error(loc.ortix.nfc_off);
      const scan = await OrtixNfc.scan(TangemWallet.pathsFor(accountPath), loc.ortix.tangem_scan_message);
      if (!scan.hasWallet) {
        await askCreateOnChip(scan, accountPath);
      } else {
        await save(scan, accountPath);
      }
    } catch (e) {
      if (!isNfcCancel(e)) presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaScrollView>
      <BlueSpacing20 />
      <BlueText style={[styles.hint, stylesHook.hint]}>{loc.ortix.tangem_intro}</BlueText>
      <BlueSpacing20 />
      <BlueFormLabel>{loc.ortix.script_type}</BlueFormLabel>
      <View style={styles.row}>
        <SegmentedControl values={SCRIPT_LABELS} selectedIndex={typeIndex} onChange={onType} usePlatformStyle />
      </View>
      <BlueFormLabel>{loc.ortix.account}</BlueFormLabel>
      <TextInput
        value={account}
        onChangeText={onAccount}
        keyboardType="number-pad"
        style={[styles.input, stylesHook.input]}
        editable={!busy}
        testID="OrtixNfcAccount"
      />
      <BlueFormLabel>{loc.ortix.path}</BlueFormLabel>
      <TextInput
        value={path}
        onChangeText={setPath}
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.input, stylesHook.input]}
        editable={!busy}
        testID="OrtixNfcPath"
      />
      <BlueSpacing20 />
      <View style={styles.row}>
        <Button title={loc.ortix.tap_card} onPress={onTap} disabled={busy} showActivityIndicator={busy} testID="OrtixNfcTap" />
      </View>
    </SafeAreaScrollView>
  );
};

const styles = StyleSheet.create({
  row: { marginHorizontal: 20, marginVertical: 8 },
  input: { marginHorizontal: 20, marginVertical: 8, borderWidth: 1, borderRadius: 4, minHeight: 44, paddingHorizontal: 8 },
  hint: { marginHorizontal: 20, fontSize: 13 },
});

export default AddOrtixNfc;
