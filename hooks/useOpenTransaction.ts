import { useCallback } from 'react';
import { Linking } from 'react-native';

import presentAlert from '../components/Alert';
import loc from '../loc';
import { useSettings } from './context/useSettings';

/** Opens an on-chain transaction in the block explorer chosen in the settings. */
export const useOpenTransaction = () => {
  const { selectedBlockExplorer } = useSettings();
  return useCallback(
    (txid: string) => {
      Linking.openURL(`${selectedBlockExplorer.url}/tx/${txid}`).catch(() => presentAlert({ message: loc.transactions.open_url_error }));
    },
    [selectedBlockExplorer],
  );
};
