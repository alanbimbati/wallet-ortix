import fs from 'fs';
import { Platform } from 'react-native';

import { lndConfig } from '../../blue_modules/ortix-lnd';
import { LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import { SUGGESTED_PEERS } from '../../helpers/lightning-nodes';
import { isRegtestEnabled, mine, waitFor } from './helpers/lnd-regtest';

jest.mock('react-native-turbo-lnd/core', () => ({}), { virtual: true });
jest.mock('../../node_modules/react-native-turbo-lnd/lib/commonjs/core/NativeTurboLnd', () => ({
  __esModule: true,
  default: require('./helpers/lnd-regtest').isRegtestEnabled ? require('./helpers/lnd-regtest').createNativeLnd() : {},
}));
jest.mock('react-native-fs', () => {
  const nodeFs = require('fs');
  return {
    DocumentDirectoryPath: '/tmp/ortix-lnd-test-' + process.pid,
    readDir: async () => [],
    exists: async (p: string) => nodeFs.existsSync(p),
    mkdir: async (p: string) => nodeFs.mkdirSync(p, { recursive: true }),
    unlink: async (p: string) => nodeFs.rmSync(p, { recursive: true }),
  };
});

const LEFTOVER = '/tmp/ortix-lnd-test-backup.json';

// Run after ortix-lnd.test.ts, in its own process: LND starts once per process.
(isRegtestEnabled ? describe : describe.skip)('Lightning node restored on a new phone (regtest)', () => {
  jest.setTimeout(240000);

  it('gets the channel funds back from the 24 words and the backup file', async () => {
    Platform.OS = 'android';
    lndConfig.network = 'regtest';
    lndConfig.extraArgs = ['--neutrino.connect=127.0.0.1:19444'];
    const { seed, backup, local, remote } = JSON.parse(fs.readFileSync(LEFTOVER, 'utf8'));
    // as Barattolo in the app: a suggested node, so its address is known on the new phone
    SUGGESTED_PEERS.push(remote);
    const wallet = new LightningNodeWallet();
    wallet.setSecret(seed);
    wallet.needsRecovery = true;
    await wallet.startNode();
    await waitFor('node ready', () => wallet.isNodeReady());
    await wallet.restoreChannelBackup(backup);
    await waitFor(
      'funds back on-chain',
      async () => {
        mine(1);
        await new Promise(resolve => setTimeout(resolve, 1000));
        await wallet.fetchBalance();
        // both channels close; their sweeps cost a little
        return wallet.onchainConfirmed > local - 20000;
      },
      200,
    );
    await wallet.onDelete();
  });
});
