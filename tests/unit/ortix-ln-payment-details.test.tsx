import React from 'react';
import { render } from '@testing-library/react-native';
import { ThemeProvider } from '@react-navigation/native';

import { LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import { LightningTransaction } from '../../class/wallets/types';
import { BlueDefaultTheme } from '../../components/themes';
import loc, { formatBalance } from '../../loc';
import { BitcoinUnit } from '../../models/bitcoinUnits';
import LNDViewInvoice from '../../screen/lnd/lndViewInvoice';

const wallet = new LightningNodeWallet();
let mockParams: { invoice: LightningTransaction; walletID: string };

jest.mock('../../hooks/context/useStorage', () => ({
  useStorage: () => ({ wallets: [wallet], fetchAndSaveWalletTransactions: jest.fn() }),
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn(), setParams: jest.fn() }),
  useLocale: () => ({ direction: 'ltr' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../blue_modules/hapticFeedback', () => ({ __esModule: true, default: jest.fn(), HapticFeedbackTypes: {} }));

const show = () =>
  render(
    <ThemeProvider value={BlueDefaultTheme}>
      <LNDViewInvoice />
    </ThemeProvider>,
  );

const sats = (n: number) => formatBalance(n, BitcoinUnit.SATS, true);

const payment = (patch: Partial<LightningTransaction>): LightningTransaction => ({
  type: 'paid_invoice',
  amt: 1000,
  fee: 3,
  value: -1003,
  timestamp: 1797600000,
  memo: 'coffee',
  payment_preimage: 'ab'.repeat(32),
  ispaid: true,
  ...patch,
});

describe('Lightning payment details in the node wallet', () => {
  it('a payment still on its way says so, without the empty preimage', () => {
    mockParams = { invoice: payment({ ispaid: false, fee: 0, payment_preimage: '0'.repeat(64) }), walletID: wallet.getID() };
    const screen = show();
    screen.getByText(String(loc.formatString(loc.ortix_ln.payment_pending, { amount: sats(1000) })));
    screen.getByText(String(loc.formatString(loc.ortix_ln.routing_fee, { fee: sats(0) })));
    expect(screen.queryByText(loc.send.create_details)).toBeNull();
  });

  it('a completed payment shows its routing fees and the proof', () => {
    mockParams = { invoice: payment({}), walletID: wallet.getID() };
    const screen = show();
    screen.getByText(String(loc.formatString(loc.ortix_ln.routing_fee, { fee: sats(3) })));
    screen.getByText(loc.send.create_details);
  });

  it('a payment received costs no routing fees', () => {
    mockParams = {
      invoice: { type: 'user_invoice', amt: 500, value: 500, ispaid: true, timestamp: 1797600000, payment_preimage: 'cd'.repeat(32) },
      walletID: wallet.getID(),
    };
    const screen = show();
    screen.getByText(loc.ortix_ln.routing_fee_received);
  });
});
