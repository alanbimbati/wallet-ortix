import { HDSegwitBech32Wallet } from '../class/wallets/hd-segwit-bech32-wallet';
import { TWallet } from '../class/wallets/types';
import { WatchOnlyWallet } from '../class/wallets/watch-only-wallet';

/** The BIP84 wallet that tracks addresses and transactions of [wallet]: itself, or the xpub one inside watch-only and NFC wallets. */
export function segwitBech32Of(wallet: TWallet): HDSegwitBech32Wallet | undefined {
  const hd = wallet instanceof WatchOnlyWallet ? wallet._hdWalletInstance : wallet;
  return hd?.type === HDSegwitBech32Wallet.type ? (hd as HDSegwitBech32Wallet) : undefined;
}
