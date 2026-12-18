import React from 'react';
import { ThemeProvider } from '@react-navigation/native';
import { Linking } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';

import { LightningNodeWallet, NodeChannel } from '../../class/wallets/lightning-node-wallet';
import presentAlert from '../../components/Alert';
import { BlueDefaultTheme } from '../../components/themes';
import LightningChannels from '../../screen/lnd/LightningChannels';

const OPENING = 'aa'.repeat(32);
const CLOSING = 'bb'.repeat(32);
const mockWallets: LightningNodeWallet[] = [];

jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useRoute: () => ({ params: { walletID: 'id' } }),
  useNavigation: () => ({ navigate: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
jest.mock('../../hooks/context/useStorage', () => ({ useStorage: () => ({ wallets: mockWallets, saveToDisk: jest.fn() }) }));
jest.mock('../../hooks/context/useSettings', () => ({
  useSettings: () => ({ selectedBlockExplorer: { url: 'https://explorer.test' } }),
}));
jest.mock('../../hooks/useBiometrics', () => ({ useBiometrics: () => ({}), unlockWithBiometrics: jest.fn() }));
jest.mock('../../hooks/useLndStatus', () => ({ useLndStatus: () => ({ phase: 'ready' }), lndStatusText: () => 'Online' }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../components/Alert', () => ({ __esModule: true, default: jest.fn() }));

const show = (state: NodeChannel['state'], closingTxid?: string) => {
  const wallet = new LightningNodeWallet();
  wallet.getID = () => 'id';
  wallet.channels = [
    { channelPoint: `${OPENING}:0`, peerPubkey: '02', peerName: 'Peer', capacity: 50000, canSend: 1, canReceive: 1, state, closingTxid },
  ];
  mockWallets.splice(0, mockWallets.length, wallet);
  return render(
    <ThemeProvider value={BlueDefaultTheme}>
      <LightningChannels />
    </ThemeProvider>,
  );
};

describe('on-chain transaction of a channel', () => {
  let openURL: jest.SpyInstance;
  beforeEach(() => {
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    openURL.mockClear();
    (presentAlert as jest.Mock).mockClear();
  });

  it('opens the funding transaction of a channel that is opening', () => {
    fireEvent.press(show('opening').getByText('Peer'));
    expect(openURL).toHaveBeenCalledWith(`https://explorer.test/tx/${OPENING}`);
  });

  it('opens the closing transaction of a channel that is closing', () => {
    fireEvent.press(show('closing', CLOSING).getByText('Peer'));
    expect(openURL).toHaveBeenCalledWith(`https://explorer.test/tx/${CLOSING}`);
  });

  it('offers it next to the closing of an open channel', () => {
    fireEvent.press(show('open').getByText('Peer'));
    expect(openURL).not.toHaveBeenCalled();
    const { buttons } = (presentAlert as jest.Mock).mock.calls[0][0];
    expect(buttons).toHaveLength(3);
    buttons[1].onPress();
    expect(openURL).toHaveBeenCalledWith(`https://explorer.test/tx/${OPENING}`);
  });
});
