import React, { useEffect, useMemo, useState } from 'react';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { StyleSheet, View } from 'react-native';

import { btcToSatoshi, fiatToBTC, satoshiToBTC } from '../../blue_modules/currency';
import DeeplinkSchemaMatch from '../../class/deeplink-schema-match';
import { ANCHOR_RESERVE, LightningNodeWallet, MIN_CHANNEL_SATS } from '../../class/wallets/lightning-node-wallet';
import AddressInput from '../../components/AddressInput';
import presentAlert from '../../components/Alert';
import { AmountInput } from '../../components/AmountInput';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import Button from '../../components/Button';
import { SettingsFootnote, SettingsListItem, SettingsScrollView, SettingsSection } from '../../components/SettingsSection';
import { errorMessage } from '../../helpers/errorMessage';
import { parsePeer, SUGGESTED_PEERS } from '../../helpers/lightning-nodes';
import selectWallet from '../../helpers/select-wallet';
import { unlockWithBiometrics, useBiometrics } from '../../hooks/useBiometrics';
import { useStorage } from '../../hooks/context/useStorage';
import loc, { formatBalance } from '../../loc';
import { BitcoinUnit, Chain } from '../../models/bitcoinUnits';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

const toSats = (amount: string, unit: BitcoinUnit): number => {
  if (!amount) return 0;
  if (unit === BitcoinUnit.BTC) return btcToSatoshi(amount);
  if (unit === BitcoinUnit.LOCAL_CURRENCY) return btcToSatoshi(fiatToBTC(Number(amount)));
  return parseInt(amount, 10) || 0;
};

/** Wallet Ortix: pick a node, type an amount, done. If the node has no money yet, the deposit opens the channel. */
const OpenLightningChannel: React.FC = () => {
  const { walletID } = useRoute<RouteProp<DetailViewStackParamList, 'OpenLightningChannel'>>().params;
  const navigation = useNavigation<NativeStackNavigationProp<DetailViewStackParamList, 'OpenLightningChannel'>>();
  const { wallets, saveToDisk } = useStorage();
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const [selected, setSelected] = useState(0);
  const [custom, setCustom] = useState('');
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<BitcoinUnit>(BitcoinUnit.SATS);
  const [fee, setFee] = useState<number>();
  const [useAll, setUseAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [minimum, setMinimum] = useState<{ pubkey: string; sats: number }>();
  const wallet = wallets.find(w => w.getID() === walletID);
  const node = wallet instanceof LightningNodeWallet ? wallet : undefined;

  const isCustom = selected === SUGGESTED_PEERS.length;
  const peer = useMemo(() => (isCustom ? parsePeer(custom) : SUGGESTED_PEERS[selected]), [custom, isCustom, selected]);
  const amountSats = toSats(amount, unit);

  useEffect(() => {
    let isCurrent = true;
    node?.openingFee().then(value => isCurrent && setFee(value));
    return () => {
      isCurrent = false;
    };
  }, [node]);

  if (!node) return null;

  const onchain = node.onchainConfirmed;
  // an amount that leaves no room for the miner fee means the same as the switch: everything, the fee comes out of it
  const isAll = useAll || (fee !== undefined && amountSats > 0 && amountSats <= onchain && amountSats + fee > onchain);
  const channelSats = isAll ? onchain - (fee ?? 0) : amountSats;
  const isAmountValid = channelSats >= MIN_CHANNEL_SATS;
  const isFunded = isAll || (fee !== undefined && amountSats + fee <= onchain);
  // a deposit also brings the reserve that LND likes to keep for a forced closing
  const missing = amountSats + ANCHOR_RESERVE + (fee ?? 0) - onchain;

  const openNow = async () => {
    if (!peer) return;
    if ((await isBiometricUseCapableAndEnabled()) && !(await unlockWithBiometrics())) return;
    setBusy(true);
    try {
      await node.openChannel(peer, isAll ? 'all' : amountSats);
      node.plannedChannel = undefined; // an earlier attempt that failed: this one replaces it
      await saveToDisk();
      presentAlert({ message: loc.ortix_ln.open_done });
      navigation.goBack();
    } catch (e) {
      presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  /** Writes down what to open, so the deposit is all the user has to do. */
  const planChannel = async (): Promise<string> => {
    if (!peer) throw new Error(loc.ortix_ln.other_node_invalid);
    await node.fetchBtcAddress();
    node.plannedChannel = { peer, amount: amountSats };
    await saveToDisk();
    return node.refill_addressess[0];
  };

  // The deposit takes the place of this screen: going back here would invite to open the same channel twice.
  const depositFromWallet = async () => {
    try {
      const source = await selectWallet(
        navigation,
        'OpenLightningChannel',
        Chain.ONCHAIN,
        wallets.filter(w => w.chain === Chain.ONCHAIN && w.allowSend()),
      );
      const address = await planChannel();
      // not a replace: this route belongs to the outer navigator, where it would take the place of the whole app
      navigation.goBack();
      navigation.navigate('SendDetailsRoot', {
        screen: 'SendDetails',
        params: {
          walletID: source.getID(),
          uri: `bitcoin:${address}?amount=${satoshiToBTC(missing)}&label=${encodeURIComponent(`${loc.ortix_ln.open_title}: ${peer?.name}`)}`,
        },
      });
    } catch (e) {
      presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    }
  };

  const depositExternal = async () => {
    try {
      const address = await planChannel();
      navigation.replace('ReceiveDetails', {
        walletID,
        address,
        isCustom: true,
        customAmount: String(missing),
        customUnit: BitcoinUnit.SATS,
        bip21encoded: DeeplinkSchemaMatch.bip21encode(address, { amount: satoshiToBTC(missing) }),
      });
    } catch (e) {
      presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    }
  };

  const askMinimum = async () => {
    if (!peer) return;
    setBusy(true);
    try {
      setMinimum({ pubkey: peer.pubkey, sats: await node.minChannelOf(peer) });
    } catch (e) {
      presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const onDeposit = async () => {
    if (!peer) return;
    // better a refusal now than after the deposit
    setBusy(true);
    try {
      await node.askPeer(peer, amountSats);
    } catch (e) {
      presentAlert({ title: loc.errors.error, message: errorMessage(e) });
      return;
    } finally {
      setBusy(false);
    }
    const canPay = wallets.some(w => w.chain === Chain.ONCHAIN && w.allowSend());
    presentAlert({
      title: loc.ortix_ln.deposit_button,
      message: loc.formatString(loc.ortix_ln.deposit_hint, { amount: formatBalance(missing, BitcoinUnit.SATS, true) }),
      buttons: [
        ...(canPay ? [{ text: loc.ortix_ln.deposit_from_wallet, onPress: depositFromWallet }] : []),
        { text: loc.ortix_ln.deposit_external, onPress: depositExternal },
        { text: loc._.cancel, style: 'cancel' as const },
      ],
    });
  };

  let hint = loc.ortix_ln.open_hint;
  if ((isAll || amountSats > 0) && !isAmountValid) {
    hint = loc.formatString(loc.ortix_ln.open_min, { min: MIN_CHANNEL_SATS.toLocaleString() });
  } else if (isAll) {
    hint = loc.formatString(loc.ortix_ln.all_hint, { amount: formatBalance(channelSats, BitcoinUnit.SATS, true) });
  }

  return (
    <SettingsScrollView keyboardShouldPersistTaps="handled" testID="OpenLightningChannelScroll">
      <SettingsSection title={loc.ortix_ln.open_with}>
        {[...SUGGESTED_PEERS.map(p => p.name), loc.ortix_ln.other_node].map((name, index) => (
          <SettingsListItem
            key={name}
            title={name}
            checkmark={selected === index}
            onPress={() => setSelected(index)}
            bottomDivider={index < SUGGESTED_PEERS.length}
            testID={`Peer${index}`}
          />
        ))}
      </SettingsSection>
      {isCustom && (
        <View style={styles.custom}>
          <AddressInput
            address={custom}
            onChangeText={setCustom}
            placeholder={loc.ortix_ln.other_node_placeholder}
            isLoading={busy}
            testID="CustomPeerInput"
          />
          {custom.length > 0 && !peer && <SettingsFootnote>{loc.ortix_ln.other_node_invalid}</SettingsFootnote>}
        </View>
      )}

      {peer && (
        <SettingsSection>
          <SettingsListItem
            title={loc.ortix_ln.ask_min}
            subtitle={minimum?.pubkey === peer.pubkey ? undefined : loc.formatString(loc.ortix_ln.ask_min_hint, { name: peer.name })}
            rightTitle={minimum?.pubkey === peer.pubkey ? formatBalance(minimum.sats, BitcoinUnit.SATS, true) : undefined}
            onPress={askMinimum}
            disabled={busy}
            bottomDivider={false}
            testID="AskMinimum"
          />
        </SettingsSection>
      )}

      {onchain > 0 && (
        <SettingsSection>
          <SettingsListItem
            title={loc.ortix_ln.use_all}
            subtitle={loc.formatString(loc.ortix_ln.use_all_hint, { amount: formatBalance(onchain, BitcoinUnit.SATS, true) })}
            switch={{ value: useAll, onValueChange: setUseAll, disabled: busy }}
            switchTestID="UseAllSwitch"
            bottomDivider={false}
          />
        </SettingsSection>
      )}

      {!useAll && (
        <View style={styles.amount}>
          <AmountInput amount={amount} unit={unit} onChangeText={setAmount} onAmountUnitChange={setUnit} isLoading={busy} />
        </View>
      )}
      <SettingsFootnote style={styles.hint}>{hint}</SettingsFootnote>

      <View style={styles.button}>
        <Button
          title={isFunded || !isAmountValid ? loc.ortix_ln.open_button : loc.ortix_ln.deposit_button}
          onPress={isFunded ? openNow : onDeposit}
          disabled={busy || !peer || fee === undefined || !isAmountValid}
          showActivityIndicator={busy}
          testID="ConfirmOpenChannel"
        />
      </View>
      <BlueSpacing20 />
    </SettingsScrollView>
  );
};

const styles = StyleSheet.create({
  custom: { marginHorizontal: 16, marginBottom: 12 },
  amount: { marginVertical: 12 },
  hint: { marginHorizontal: 20, textAlign: 'center' },
  button: { marginHorizontal: 16, marginTop: 20 },
});

export default OpenLightningChannel;
