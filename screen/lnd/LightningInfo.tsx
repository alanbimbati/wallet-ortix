import { RouteProp, useRoute } from '@react-navigation/native';
import React from 'react';
import { Linking, StyleSheet } from 'react-native';

import { ANCHOR_RESERVE, LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import presentAlert from '../../components/Alert';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import { SettingsFootnote, SettingsListItem, SettingsScrollView, SettingsSection } from '../../components/SettingsSection';
import { errorMessage } from '../../helpers/errorMessage';
import { useStorage } from '../../hooks/context/useStorage';
import loc, { formatBalance } from '../../loc';
import { BitcoinUnit } from '../../models/bitcoinUnits';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

const ARTICLES_URL = 'https://ortix.vercel.app/bitcoin/';

const sats = (amount: number) => formatBalance(amount, BitcoinUnit.SATS, true);

/** Wallet Ortix: what the Lightning wallet does with the money, and why part of it cannot be spent yet. */
const LightningInfo: React.FC = () => {
  const { walletID } = useRoute<RouteProp<DetailViewStackParamList, 'LightningInfo'>>().params;
  const { wallets } = useStorage();
  const node = wallets.find((w): w is LightningNodeWallet => w instanceof LightningNodeWallet && w.getID() === walletID);

  if (!node) return null;

  const spendable = node.channels.filter(c => c.state === 'open').reduce((sum, c) => sum + c.canSend, 0);
  const details = node
    .pendingLines()
    .map(line => line.text)
    .join('\n');

  const explanations = [
    { title: loc.ortix_ln.info_why_title, text: loc.ortix_ln.info_why },
    { title: loc.ortix_ln.info_how_title, text: loc.ortix_ln.info_how },
    { title: loc.ortix_ln.info_left_title, text: loc.formatString(loc.ortix_ln.info_left, { reserve: sats(ANCHOR_RESERVE) }) },
    { title: loc.ortix_ln.info_receive_title, text: loc.ortix_ln.info_receive },
    { title: loc.ortix_ln.info_close_title, text: loc.ortix_ln.info_close },
  ];

  const articles = [
    { title: loc.ortix_ln.article_lightning, path: 'lightning-network/lightning-network/' },
    { title: loc.ortix_ln.article_prepaid, path: 'lightning-network/bitcoin-come-una-carta-prepagata/' },
    { title: loc.ortix_ln.article_channel, path: 'definizioni/lightning/canale-di-pagamento/' },
    { title: loc.ortix_ln.article_liquidity, path: 'definizioni/lightning/liquidita-in-entrata/' },
    { title: loc.ortix_ln.article_state, path: 'definizioni/lightning/stato-dei-canali/' },
    { title: loc.ortix_ln.article_sovereign, path: 'lightning-network/00-come-essere-sovrano-su-ln-step-by-step/' },
  ];

  return (
    <SettingsScrollView testID="LightningInfoScroll">
      <SettingsSection title={loc.ortix_ln.info_now}>
        <SettingsListItem title={loc.ortix_ln.info_spendable} rightTitle={sats(spendable)} />
        <SettingsListItem
          title={loc.ortix_ln.info_unusable}
          rightTitle={sats(node.unusableSats())}
          subtitle={details || undefined}
          subtitleNumberOfLines={0}
          bottomDivider={false}
        />
      </SettingsSection>

      {explanations.map(({ title, text }) => (
        <SettingsSection key={title} title={title}>
          <SettingsFootnote style={styles.note}>{text}</SettingsFootnote>
        </SettingsSection>
      ))}

      <SettingsSection title={loc.ortix_ln.info_articles}>
        {articles.map(({ title, path }, index) => (
          <SettingsListItem
            key={path}
            title={title}
            onPress={() => Linking.openURL(ARTICLES_URL + path).catch(e => presentAlert({ message: errorMessage(e) }))}
            chevron
            bottomDivider={index < articles.length - 1}
          />
        ))}
      </SettingsSection>
      <BlueSpacing20 />
    </SettingsScrollView>
  );
};

const styles = StyleSheet.create({
  note: { margin: 16 },
});

export default LightningInfo;
