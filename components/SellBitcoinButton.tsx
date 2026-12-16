import React from 'react';

import loc from '../loc';
import { BARATTOLO_P2P_URL } from './BuyBitcoinButton';
import { BuyBitcoinButtonVariant, MoonPayRampButton } from './MoonPayRampButton';

/** Wallet Ortix: selling also goes to Barattolo's peer-to-peer exchange; no address is sent. */
export const sellBitcoinUrl = (_address: string): string => BARATTOLO_P2P_URL;

/**
 * Off-ramp needs a spendable on-chain balance and a wallet that can send.
 * A plain watch-only wallet is excluded. One paired with a hardware wallet can send, so it is included.
 */
export const canOfferSellBitcoin = (canSend: boolean, isWatchOnly: boolean, balance: number, hardwareWallet = false): boolean =>
  canSend && balance > 0 && (!isWatchOnly || hardwareWallet);

interface SellBitcoinButtonProps {
  variant: BuyBitcoinButtonVariant;
  getReceiveAddress: () => Promise<string | false | undefined>;
}

export const SellBitcoinButton: React.FC<SellBitcoinButtonProps> = ({ variant, getReceiveAddress }) => (
  <MoonPayRampButton
    variant={variant}
    getReceiveAddress={getReceiveAddress}
    url={sellBitcoinUrl}
    label={loc.wallets.sell_bitcoin}
    testID="SellBitcoinButton"
    activityTestID="SellBitcoinButtonActivity"
    logName="sell-bitcoin"
  />
);
