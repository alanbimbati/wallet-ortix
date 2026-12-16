import React, { useState } from 'react';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { Alert, StyleSheet, TextInput, View } from 'react-native';
import { isNfcCancel, OrtixNfc } from '../../blue_modules/ortix-nfc';
import { MIN_STICKER_PASSWORD, NfcSeedWallet } from '../../class/wallets/nfc-seed-wallet';
import { TangemWallet } from '../../class/wallets/tangem-wallet';
import presentAlert from '../../components/Alert';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import BlueFormLabel from '../../components/BlueFormLabel';
import BlueText from '../../components/BlueText';
import Button from '../../components/Button';
import SafeAreaScrollView from '../../components/SafeAreaScrollView';
import { useTheme } from '../../components/themes';
import { errorMessage } from '../../helpers/errorMessage';
import { useStorage } from '../../hooks/context/useStorage';
import loc from '../../loc';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

type RouteProps = RouteProp<DetailViewStackParamList, 'ChangeNfcPassword'>;

const MIN_ACCESS_CODE = 6;

const ask = (title: string, text: string, yes: string) =>
  new Promise<boolean>(resolve =>
    Alert.alert(
      title,
      text,
      [
        { text: loc._.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: yes, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: false },
    ),
  );

/** Wallet Ortix: changes the password of a sticker, or sets/changes the access code of a Tangem card or ring. */
const ChangeNfcPassword: React.FC = () => {
  const { walletID } = useRoute<RouteProps>().params;
  const navigation = useNavigation();
  const { colors } = useTheme();
  const { wallets } = useStorage();
  const wallet = wallets.find(w => w.getID() === walletID);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);

  const stylesHook = StyleSheet.create({
    input: { borderColor: colors.formBorder, backgroundColor: colors.inputBackgroundColor, color: colors.foregroundColor },
    hint: { color: colors.alternativeTextColor },
  });

  if (!(wallet instanceof NfcSeedWallet) && !(wallet instanceof TangemWallet)) return null;
  const isSticker = wallet instanceof NfcSeedWallet;

  const changeSticker = async (sticker: NfcSeedWallet): Promise<boolean> => {
    const payload = await sticker.readPayload(current);
    // From the first write the old content is gone: the decrypted one is kept here until a write succeeds.
    for (;;) {
      try {
        await sticker.writePayload(payload, password);
        return true;
      } catch (e) {
        if (!(await ask(loc.ortix.change_failed_title, `${errorMessage(e)}\n\n${loc.ortix.change_failed_text}`, loc.ortix.change_retry)))
          return false;
      }
    }
  };

  const onChange = async () => {
    const min = isSticker ? MIN_STICKER_PASSWORD : MIN_ACCESS_CODE;
    if (password.length < min) {
      presentAlert({ message: loc.formatString(loc.ortix.password_too_short, { min }) });
      return;
    }
    if (password !== repeat) {
      presentAlert({ message: loc.ortix.password_mismatch });
      return;
    }
    const warning = isSticker ? loc.ortix.change_sticker_warning : loc.ortix.change_code_warning;
    if (!(await ask(loc.ortix.backup_title, warning, loc.ortix.backup_yes))) return;
    setBusy(true);
    try {
      if (wallet instanceof NfcSeedWallet) {
        if (!(await changeSticker(wallet))) return;
      } else {
        await OrtixNfc.setAccessCode(wallet.walletPublicKey, password, loc.ortix.change_code_message);
      }
      presentAlert({ message: isSticker ? loc.ortix.change_sticker_done : loc.ortix.change_code_done });
      navigation.goBack();
    } catch (e) {
      if (!isNfcCancel(e)) presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, value: string, onChangeText: (text: string) => void, testID: string) => (
    <>
      <BlueFormLabel>{label}</BlueFormLabel>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.input, stylesHook.input]}
        editable={!busy}
        testID={testID}
      />
    </>
  );

  return (
    <SafeAreaScrollView>
      <BlueSpacing20 />
      <BlueText style={[styles.hint, stylesHook.hint]}>{isSticker ? loc.ortix.change_sticker_hint : loc.ortix.change_code_hint}</BlueText>
      <BlueSpacing20 />
      {isSticker && field(loc.ortix.password_current, current, setCurrent, 'ChangeNfcCurrent')}
      {field(isSticker ? loc.ortix.password_new : loc.ortix.code_new, password, setPassword, 'ChangeNfcNew')}
      {field(loc.ortix.password_repeat, repeat, setRepeat, 'ChangeNfcRepeat')}
      <BlueSpacing20 />
      <View style={styles.row}>
        <Button
          title={isSticker ? loc.ortix.change_sticker : loc.ortix.change_code}
          onPress={onChange}
          disabled={busy}
          showActivityIndicator={busy}
          testID="ChangeNfcSave"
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

export default ChangeNfcPassword;
