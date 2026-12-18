import assert from 'assert';

import { LightningNodeWallet, NodeChannel } from '../../class/wallets/lightning-node-wallet';

// the native side: Download, the cloud file and Telegram
const native = {
  saved: [] as string[],
  cloud: { isLinked: false, place: '', fileName: '', lastSaved: 0, isCurrentSaved: false, error: null as string | null },
  unlinked: 0,
};
jest.mock('../../blue_modules/ortix-node', () => ({
  saveBackupFile: async (name: string) => {
    native.saved.push(name);
    return `Download/Wallet Ortix/${name}`;
  },
  clearBackupFile: async () => {},
  cloudBackupStatus: async () => native.cloud,
  unlinkCloudBackup: async () => {
    native.unlinked++;
  },
  telegramBackupStatus: async () => ({ isConnected: false, lastSent: 0, isCurrentSent: false }),
  sendTelegramBackup: async () => {},
  disconnectTelegramBackup: async () => {},
  awaitTor: async () => {},
}));
jest.mock('../../blue_modules/ortix-lnd', () => ({
  ...jest.requireActual('../../blue_modules/ortix-lnd'),
  deleteLndNode: async () => {},
}));

const channel = (point: string): NodeChannel => ({
  channelPoint: point,
  peerPubkey: '02' + 'ab'.repeat(32),
  peerName: 'Barattolo',
  capacity: 100000,
  canSend: 99000,
  canReceive: 0,
  state: 'open',
});

describe('channel backup on Google Drive', () => {
  const wallet = new LightningNodeWallet();

  beforeAll(async () => {
    await wallet.generate();
    jest.spyOn(wallet, 'isNodeReady').mockReturnValue(true);
    jest.spyOn(wallet, 'exportChannelBackup').mockResolvedValue('encrypted');
  });

  it('a copy on the phone alone does not count as a backup', async () => {
    wallet.channels = [channel('aa:0')];
    await wallet.autoBackup();
    assert.deepStrictEqual(native.saved, [wallet.backupFileName()]);
    assert.ok(wallet.needsChannelBackup());
  });

  it('a second channel to the same node is written again, and counts once it is in the cloud file', async () => {
    native.cloud = { ...native.cloud, isLinked: true, place: 'Drive', fileName: wallet.backupFileName() };
    wallet.channels.push(channel('bb:1'));
    await wallet.autoBackup();
    assert.strictEqual(native.saved.length, 2);
    assert.ok(wallet.needsChannelBackup(), 'the write failed: still asking');
    native.cloud = { ...native.cloud, isCurrentSaved: true, lastSaved: Date.now() };
    await wallet.autoBackup();
    assert.strictEqual(native.saved.length, 2, 'same channels: nothing new to write');
    assert.ok(!wallet.needsChannelBackup());
  });

  it('a new folder gets the backup at once, even with the same channels', async () => {
    const before = native.saved.length;
    await wallet.saveBackupNow();
    assert.strictEqual(native.saved.length, before + 1);
  });

  it('names the file after the node, so two wallets never share it', async () => {
    const other = new LightningNodeWallet();
    await other.generate();
    assert.match(wallet.backupFileName(), /^wallet-ortix-channels-[0-9a-f]{8}\.txt$/);
    assert.notStrictEqual(other.backupFileName(), wallet.backupFileName());
  });

  it('stops writing in the file when the wallet is deleted', async () => {
    await wallet.onDelete();
    assert.strictEqual(native.unlinked, 1);
  });
});
