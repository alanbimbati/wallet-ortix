import React, { useCallback, useState } from 'react';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { StyleSheet, Text, View } from 'react-native';

import { channelTxid, LightningNodeWallet, NodeChannel } from '../../class/wallets/lightning-node-wallet';
import { TWallet } from '../../class/wallets/types';
import presentAlert from '../../components/Alert';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import BlueText from '../../components/BlueText';
import Button from '../../components/Button';
import PressableScale from '../../components/PressableScale';
import { SettingsFootnote, SettingsListItem, SettingsScrollView, SettingsSection } from '../../components/SettingsSection';
import { useTheme } from '../../components/themes';
import { errorMessage } from '../../helpers/errorMessage';
import selectWallet from '../../helpers/select-wallet';
import { unlockWithBiometrics, useBiometrics } from '../../hooks/useBiometrics';
import { useStorage } from '../../hooks/context/useStorage';
import { updateNodeNotification } from '../../hooks/useLightningNode';
import { lndStatusText, useLndStatus } from '../../hooks/useLndStatus';
import { useOpenTransaction } from '../../hooks/useOpenTransaction';
import loc, { formatBalance } from '../../loc';
import { BitcoinUnit, Chain } from '../../models/bitcoinUnits';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

const REFRESH_MS = 10000;

const sats = (amount: number) => formatBalance(amount, BitcoinUnit.SATS, true);

const channelState = (channel: NodeChannel): string | undefined => {
  switch (channel.state) {
    case 'offline':
      return loc.ortix_ln.state_offline;
    case 'opening':
      return loc.ortix_ln.state_opening;
    case 'closing':
      return channel.blocksLeft
        ? loc.formatString(loc.ortix_ln.state_closing_blocks, { blocks: channel.blocksLeft })
        : loc.ortix_ln.state_closing;
  }
};

/** Wallet Ortix: the channels of the Lightning node inside the app. */
const LightningChannels: React.FC = () => {
  const { walletID } = useRoute<RouteProp<DetailViewStackParamList, 'LightningChannels'>>().params;
  const navigation = useNavigation<NativeStackNavigationProp<DetailViewStackParamList, 'LightningChannels'>>();
  const { wallets, saveToDisk } = useStorage();
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const { colors } = useTheme();
  const status = useLndStatus();
  const openTransaction = useOpenTransaction();
  const [busy, setBusy] = useState(false);
  const [, redraw] = useState(0);
  const wallet = wallets.find(w => w.getID() === walletID);
  const node = wallet instanceof LightningNodeWallet ? wallet : undefined;
  const isReady = status.phase === 'ready';

  useFocusEffect(
    useCallback(() => {
      if (!node || !isReady) return;
      const refresh = () =>
        node
          .fetchBalance()
          .then(() => redraw(n => n + 1))
          .catch(e => console.log('[LightningChannels] refresh failed:', errorMessage(e)));
      refresh();
      const timer = setInterval(refresh, REFRESH_MS);
      return () => clearInterval(timer);
    }, [node, isReady]),
  );

  if (!node) return null;

  const stylesHook = StyleSheet.create({
    dot: { backgroundColor: isReady ? colors.ortixGreen : status.phase === 'error' ? colors.redText : colors.lnborderColor },
    muted: { color: colors.alternativeTextColor },
    link: { color: colors.ortixGreen },
    send: { backgroundColor: colors.lnborderColor },
    receive: { backgroundColor: colors.formBorder },
    card: { backgroundColor: colors.cardSectionBackground },
  });

  /** Runs an action that moves money or data: one at a time, with the errors shown. */
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      await saveToDisk();
    } catch (e) {
      presentAlert({ title: loc.errors.error, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const isAllowed = async () => !(await isBiometricUseCapableAndEnabled()) || (await unlockWithBiometrics());

  const onChannelPress = (channel: NodeChannel) => {
    const txid = channelTxid(channel);
    if (channel.state === 'opening' || channel.state === 'closing') {
      if (txid) openTransaction(txid);
      return;
    }
    const force = channel.state === 'offline';
    presentAlert({
      title: channel.peerName,
      message: force ? loc.formatString(loc.ortix_ln.close_force_text, { name: channel.peerName }) : loc.ortix_ln.close_text,
      buttons: [
        { text: loc._.cancel, style: 'cancel' },
        ...(txid ? [{ text: loc.ortix_ln.view_opening_tx, onPress: () => openTransaction(txid) }] : []),
        {
          text: force ? loc.ortix_ln.close_force : loc.ortix_ln.close_channel,
          style: 'destructive',
          onPress: async () => {
            if (await isAllowed()) await perform(() => node.closeChannel(channel.channelPoint, force));
          },
        },
      ],
    });
  };

  const withdrawTo = async (target: TWallet) => {
    const address = 'getAddressAsync' in target ? await target.getAddressAsync() : undefined;
    if (!address) throw new Error(loc.ortix_ln.withdraw_no_wallet);
    presentAlert({
      title: loc.ortix_ln.withdraw,
      message: `${loc.formatString(loc.ortix_ln.withdraw_ask, { wallet: target.getLabel() })}\n\n${address}`,
      buttons: [
        { text: loc._.cancel, style: 'cancel' },
        {
          text: loc._.ok,
          onPress: async () => {
            if (!(await isAllowed())) return;
            await perform(async () => {
              await node.withdrawOnchain(address);
              presentAlert({ message: loc.ortix_ln.withdraw_done });
            });
          },
        },
      ],
    });
  };

  const onWithdraw = () => {
    if (!wallets.some(w => w.chain === Chain.ONCHAIN)) {
      presentAlert({ message: loc.ortix_ln.withdraw_no_wallet });
      return;
    }
    selectWallet(navigation, 'LightningChannels', Chain.ONCHAIN).then(target => perform(() => withdrawTo(target)));
  };

  const onTorOnly = (value: boolean) =>
    perform(async () => {
      node.torOnly = value;
      presentAlert({ message: loc.ortix_ln.tor_restart });
    });

  const onAlwaysOnline = (value: boolean) =>
    perform(async () => {
      node.alwaysOnline = value;
      updateNodeNotification(value);
    });

  const retryPlan = () =>
    perform(async () => {
      if (node.plannedChannel) node.plannedChannel = { ...node.plannedChannel, error: undefined };
      await node.openPlannedChannel(saveToDisk);
    });

  const cancelPlan = () =>
    perform(async () => {
      node.plannedChannel = undefined;
    });

  const openChannels = node.channels.filter(c => c.state === 'open' || c.state === 'offline');
  const total = (key: 'canSend' | 'canReceive') => openChannels.reduce((sum, c) => sum + c[key], 0);
  const plan = node.plannedChannel;

  return (
    <SettingsScrollView testID="LightningChannelsScroll">
      <View style={styles.status}>
        <View style={[styles.dot, stylesHook.dot]} />
        <BlueText style={styles.statusText} testID="LightningNodeStatus">
          {lndStatusText(status)}
        </BlueText>
      </View>

      {openChannels.length > 0 && (
        <View style={styles.totals}>
          <View>
            <Text style={stylesHook.muted}>{loc.ortix_ln.can_send}</Text>
            <BlueText style={styles.total}>{sats(total('canSend'))}</BlueText>
          </View>
          <View style={styles.right}>
            <Text style={stylesHook.muted}>{loc.ortix_ln.can_receive}</Text>
            <BlueText style={styles.total}>{sats(total('canReceive'))}</BlueText>
          </View>
        </View>
      )}

      {plan && (
        <SettingsSection>
          <SettingsFootnote style={styles.note}>
            {plan.error
              ? `${loc.formatString(loc.ortix_ln.plan_failed, { name: plan.peer.name })}: ${plan.error}`
              : node.onchainUnconfirmed > 0
                ? loc.formatString(loc.ortix_ln.pending_deposit, { amount: sats(node.onchainUnconfirmed), name: plan.peer.name })
                : loc.formatString(loc.ortix_ln.plan_waiting, { amount: sats(plan.amount), name: plan.peer.name })}
          </SettingsFootnote>
          {plan.error && <SettingsListItem title={loc.ortix_ln.plan_retry} onPress={retryPlan} disabled={busy || !isReady} />}
          <SettingsListItem title={loc.ortix_ln.plan_cancel} onPress={cancelPlan} disabled={busy} bottomDivider={false} />
        </SettingsSection>
      )}

      {node.channels.length === 0 && !plan && <SettingsFootnote style={styles.empty}>{loc.ortix_ln.channels_empty}</SettingsFootnote>}

      {node.channels.map(channel => {
        const state = channelState(channel);
        const isMoving = channel.state === 'opening' || channel.state === 'closing';
        return (
          <PressableScale
            key={channel.channelPoint}
            onPress={() => onChannelPress(channel)}
            disabled={isMoving ? !channelTxid(channel) : busy || !isReady}
            style={[styles.card, stylesHook.card]}
          >
            <View style={styles.row}>
              <BlueText style={styles.peer} numberOfLines={1}>
                {channel.peerName}
              </BlueText>
              <Text style={stylesHook.muted}>{sats(channel.capacity)}</Text>
            </View>
            {state && <Text style={stylesHook.muted}>{state}</Text>}
            {isMoving && channelTxid(channel) && <Text style={stylesHook.link}>{loc.ortix_ln.view_tx}</Text>}
            {(channel.state === 'open' || channel.state === 'offline') && (
              <>
                <View style={styles.bar}>
                  <View style={[stylesHook.send, { flex: channel.canSend }]} />
                  <View style={[stylesHook.receive, { flex: Math.max(1, channel.canReceive) }]} />
                </View>
                <View style={styles.row}>
                  <Text style={stylesHook.muted}>{sats(channel.canSend)}</Text>
                  <Text style={stylesHook.muted}>{sats(channel.canReceive)}</Text>
                </View>
              </>
            )}
          </PressableScale>
        );
      })}

      <View style={styles.button}>
        <Button
          title={loc.ortix_ln.open_title}
          onPress={() => navigation.navigate('OpenLightningChannel', { walletID })}
          disabled={busy || !isReady || (!!plan && !plan.error)}
          showActivityIndicator={busy}
          testID="OpenChannelButton"
        />
        {!isReady && status.phase !== 'error' && <SettingsFootnote style={styles.empty}>{loc.ortix_ln.open_wait}</SettingsFootnote>}
      </View>

      <SettingsSection>
        <SettingsListItem title={loc.ortix_ln.info} onPress={() => navigation.navigate('LightningInfo', { walletID })} chevron />
        <SettingsListItem
          title={loc.ortix_ln.onchain}
          rightTitle={sats(node.onchainConfirmed)}
          subtitle={
            node.onchainUnconfirmed > 0
              ? loc.formatString(loc.ortix_ln.onchain_arriving, { amount: sats(node.onchainUnconfirmed) })
              : undefined
          }
          bottomDivider={node.onchainConfirmed > 0}
        />
        {node.onchainConfirmed > 0 && (
          <SettingsListItem title={loc.ortix_ln.withdraw} onPress={onWithdraw} disabled={busy || !isReady} chevron bottomDivider={false} />
        )}
      </SettingsSection>

      <SettingsSection>
        <SettingsListItem
          title={loc.ortix_ln.backup}
          subtitle={node.needsChannelBackup() ? loc.ortix_ln.backup_needed : undefined}
          subtitleNumberOfLines={0}
          onPress={() => navigation.navigate('LightningBackup', { walletID })}
          chevron
          testID="LightningBackupButton"
        />
        <SettingsListItem
          title={loc.ortix_ln.tor_only}
          subtitle={loc.ortix_ln.tor_only_hint}
          subtitleNumberOfLines={0}
          switch={{ value: node.torOnly, onValueChange: onTorOnly, disabled: busy }}
          switchTestID="TorOnlySwitch"
        />
        <SettingsListItem
          title={loc.ortix_ln.always_online}
          subtitle={loc.ortix_ln.always_online_hint}
          subtitleNumberOfLines={0}
          switch={{ value: node.alwaysOnline, onValueChange: onAlwaysOnline, disabled: busy }}
          switchTestID="AlwaysOnlineSwitch"
          bottomDivider={false}
        />
      </SettingsSection>
      <BlueSpacing20 />
    </SettingsScrollView>
  );
};

const styles = StyleSheet.create({
  status: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginBottom: 16, gap: 8 },
  statusText: { flexShrink: 1 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  totals: { flexDirection: 'row', justifyContent: 'space-between', marginHorizontal: 20, marginBottom: 16 },
  total: { fontSize: 20, fontWeight: 'bold' },
  right: { alignItems: 'flex-end' },
  note: { margin: 16 },
  empty: { marginHorizontal: 20, marginVertical: 16 },
  card: { marginHorizontal: 16, marginBottom: 12, padding: 16, borderRadius: 12, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  peer: { flexShrink: 1, fontSize: 16, fontWeight: 'bold' },
  bar: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden' },
  button: { marginHorizontal: 16, marginVertical: 16 },
});

export default LightningChannels;
