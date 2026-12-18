import { useCallback, useEffect, useRef } from 'react';

import { onLndActivity } from '../blue_modules/ortix-lnd';
import { LightningNodeWallet } from '../class/wallets/lightning-node-wallet';
import { errorMessage } from '../helpers/errorMessage';
import { useStorage } from './context/useStorage';

/**
 * Wallet Ortix: starts the Lightning node as soon as the wallets are loaded, and keeps its wallet up to date:
 * balance and history are read again when something happens on the node, and a planned channel is opened once funded.
 */
const useLightningNode = () => {
  const { wallets, walletsInitialized, saveToDisk } = useStorage();
  const node = walletsInitialized ? wallets.find((w): w is LightningNodeWallet => w instanceof LightningNodeWallet) : undefined;
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const saveRef = useRef(saveToDisk);
  saveRef.current = saveToDisk;
  const running = useRef(false);
  const again = useRef(false);
  // once per start of the app: channels restored from a backup whose peer was not told yet
  const restoredAsked = useRef(false);
  const nodeID = node?.getID();

  const refresh = useCallback(async () => {
    // one at a time; what happens meanwhile triggers one more round
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    try {
      do {
        again.current = false;
        const wallet = nodeRef.current;
        if (!wallet) return;
        await wallet.fetchBalance();
        if (!restoredAsked.current && wallet.isNodeReady()) {
          restoredAsked.current = true;
          await wallet.askRestoredPeers();
        }
        await wallet.fetchTransactions();
        await saveRef.current();
        await wallet.openPlannedChannel(() => saveRef.current());
        // last, and on its own: a bot or Tor out of reach must not stop the rest
        await wallet.autoBackup().catch(e => console.log('[useLightningNode] backup failed:', errorMessage(e)));
        await saveRef.current();
      } while (again.current);
    } catch (e) {
      console.log('[useLightningNode] refresh failed:', errorMessage(e));
    } finally {
      running.current = false;
    }
  }, []);

  useEffect(() => {
    if (!nodeID) return;
    nodeRef.current?.startNode().catch(e => console.log('[useLightningNode] start failed:', errorMessage(e)));
    return onLndActivity(refresh);
  }, [nodeID, refresh]);
};

export default useLightningNode;
