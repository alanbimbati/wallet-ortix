import { useCallback, useEffect, useRef } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';

import { getLndStatus, onLndActivity, onLndStatus, onPaymentReceived } from '../blue_modules/ortix-lnd';
import { keepNodeOnline, notifyPaymentReceived, stopKeepingNodeOnline } from '../blue_modules/ortix-node';
import { LightningNodeWallet } from '../class/wallets/lightning-node-wallet';
import { errorMessage } from '../helpers/errorMessage';
import loc, { formatBalance } from '../loc';
import { BitcoinUnit } from '../models/bitcoinUnits';
import { useStorage } from './context/useStorage';

const NODE_START_DELAY_MS = 3000;

// Node online with the app closed. Kept out of React on purpose: closing the app from the recent apps unmounts the
// screens, while the process, LND and this module live on behind the notification.
let alwaysOnline = false;
/** text of the notification shown, '' when there is none */
let shownText = '';
let watching = false;

const logFailure = (e: unknown) => console.log('[useLightningNode] notification failed:', errorMessage(e));

/** Shows the notification that keeps the node online, or takes it away, after a change of the node or of the option. */
export const updateNodeNotification = (on: boolean) => {
  alwaysOnline = on;
  const { phase } = getLndStatus();
  const text =
    !on || phase === 'off' || phase === 'error' ? '' : phase === 'ready' ? loc.ortix_ln.online_ready : loc.ortix_ln.online_syncing;
  if (text === shownText) return;
  const first = shownText === '';
  shownText = text;
  (text ? keepNodeOnline(loc.ortix_ln.online_channel, loc.ortix_ln.online_title, text) : stopKeepingNodeOnline()).catch(logFailure);
  // without the permission the node stays online all the same, only the notification is hidden
  if (first && text && Platform.OS === 'android' && Platform.Version >= 33) {
    PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(logFailure);
  }
};

const watchNode = () => {
  if (watching) return;
  watching = true;
  onLndStatus(() => updateNodeNotification(alwaysOnline));
  onPaymentReceived(amount => {
    // in the app the balance and the history already say it
    if (AppState.currentState === 'active') return;
    const text = loc.formatString(loc.ortix_ln.received_text, { amount: formatBalance(amount, BitcoinUnit.SATS, true) });
    notifyPaymentReceived(loc.ortix_ln.received_channel, loc.ortix_ln.received_title, String(text)).catch(logFailure);
  });
};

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
    // after the first screen is drawn and usable: the balances shown come from the disk, the node can wait a moment
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      nodeRef.current?.startNode().catch(e => console.log('[useLightningNode] start failed:', errorMessage(e)));
    };
    // when the JS thread is first idle, at the latest after a few seconds
    const idle = requestIdleCallback(start);
    const timer = setTimeout(start, NODE_START_DELAY_MS);
    updateNodeNotification(!!nodeRef.current?.alwaysOnline);
    watchNode();
    const off = onLndActivity(refresh);
    return () => {
      cancelIdleCallback(idle);
      clearTimeout(timer);
      off();
    };
  }, [nodeID, refresh]);
};

export default useLightningNode;
