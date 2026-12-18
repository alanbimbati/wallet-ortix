import assert from 'assert';
import fs from 'fs';
import { Platform } from 'react-native';

import { getLndStatus, lndConfig, nodeDirFor } from '../../blue_modules/ortix-lnd';
import { channelTxid, LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import { bitcoinCli, isRegtestEnabled, mine, remoteLncli, waitFor } from './helpers/lnd-regtest';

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

(isRegtestEnabled ? describe : describe.skip)('Lightning node in the app (regtest)', () => {
  jest.setTimeout(240000);
  const wallet = new LightningNodeWallet();
  const save = jest.fn(async () => {});
  let remote = { name: 'remote', pubkey: '', host: '127.0.0.1:19735' };

  beforeAll(() => {
    Platform.OS = 'android';
    lndConfig.network = 'regtest';
    lndConfig.extraArgs = ['--neutrino.connect=127.0.0.1:19444'];
    remote = {
      ...remote,
      pubkey: JSON.parse(remoteLncli('getinfo')).identity_pubkey,
    };
  });

  const openWithDeposit = async (amount: number) => {
    const before = wallet.channels.length;
    await wallet.fetchBtcAddress();
    const needed = await wallet.fundsNeededFor(amount);
    wallet.plannedChannel = { peer: remote, amount };
    assert.strictEqual(await wallet.openPlannedChannel(save), false); // no money yet
    assert.ok(wallet.plannedChannel);
    const missing = needed - wallet.onchainConfirmed;
    bitcoinCli('sendtoaddress', String(wallet.refill_addressess[0]), (missing / 1e8).toFixed(8));
    mine(1);
    await waitFor('deposit', async () => {
      await wallet.fetchBalance();
      return wallet.onchainConfirmed >= needed;
    });
    const opened = await wallet.openPlannedChannel(save);
    assert.strictEqual((wallet.plannedChannel as { error?: string } | undefined)?.error, undefined);
    assert.ok(opened);
    assert.strictEqual(await wallet.openPlannedChannel(save), false); // never twice
    assert.deepStrictEqual(
      wallet.channels.filter(c => c.state === 'opening').map(c => c.capacity),
      [amount],
    );
    assert.match(wallet.pendingLines()[0].text, /opening with/i);
    // the copies are made as soon as the channel is there, not when it confirms
    assert.ok((await wallet.exportChannelBackup()).length > 100);
    await wallet.autoBackup();
    assert.deepStrictEqual([...(wallet.savedChannels ?? [])].sort(), wallet.channels.map(c => c.channelPoint).sort());
    mine(6);
    await waitFor('channel open', async () => {
      await wallet.fetchBalance();
      return wallet.channels.length === before + 1 && wallet.channels.every(c => c.state === 'open');
    });
  };

  it('creates the node from a seed made by the app', async () => {
    await wallet.generate();
    assert.strictEqual(wallet.getSecret().split(' ').length, 24);
    await wallet.startNode();
    await waitFor('node ready', () => wallet.isNodeReady());
    assert.match(getLndStatus().pubkey ?? '', /^0[23][0-9a-f]{64}$/);
  });

  it('asks a node what it accepts, without money', async () => {
    // Only the acceptance: the desktop addon loses the errors of the streams, so a refusal has to be tried on Android
    // (--minchansize in lnd-regtest.sh).
    await wallet.askPeer(remote, 150000);
    await wallet.askPeer(remote, 150000); // nothing left behind on either side
    await wallet.fetchBalance();
    assert.deepStrictEqual(wallet.channels, []);
  });

  it('opens the planned channel once the deposit confirms', async () => {
    await openWithDeposit(500000);
    const [channel] = wallet.channels;
    assert.strictEqual(channel.capacity, 500000);
    assert.ok(channel.canSend > 480000 && channel.canSend < 500000);
    assert.strictEqual(channel.canReceive, 0);
    assert.ok(wallet.getBalance() > 490000);
  });

  it('pays and receives', async () => {
    await assert.rejects(wallet.addInvoice(1000, 'too early'), /at most 0/);
    const invoice = JSON.parse(remoteLncli('addinvoice', '--amt=100000', '--memo=coffee')).payment_request;
    await wallet.payInvoice(invoice);
    assert.ok(wallet.last_paid_invoice_result?.payment_preimage);
    const free = JSON.parse(remoteLncli('addinvoice')).payment_request;
    await wallet.payInvoice(free, 5000);

    const ours = await wallet.addInvoice(20000, 'thanks');
    remoteLncli('payinvoice', '--force', ours);
    await wallet.fetchBalance();
    await wallet.fetchTransactions();
    const txs = wallet.getTransactions();
    assert.deepStrictEqual(
      txs.map(t => t.value).sort((a, b) => Number(a) - Number(b)),
      [-100000, -5000, 20000],
    );
    assert.strictEqual(txs.find(t => t.value === -100000)?.memo, 'coffee');
    assert.ok(txs.find(t => t.value === 20000)?.ispaid);
    assert.ok(wallet.channels[0].canReceive > 0);
    JSON.stringify(wallet); // no BigInt may reach the storage
  });

  it('explains a payment that cannot go through', async () => {
    const invoice = JSON.parse(remoteLncli('addinvoice', '--amt=900000')).payment_request;
    await assert.rejects(wallet.payInvoice(invoice), /enough|route/i);
  });

  it('reports a node that does not answer', async () => {
    await assert.rejects(wallet.openChannel({ ...remote, pubkey: '02' + '11'.repeat(32), host: '127.0.0.1:1' }, 50000), /not answering/);
  });

  it('closes the channel and moves the money out', async () => {
    await wallet.closeChannel(wallet.channels[0].channelPoint, false);
    assert.strictEqual(wallet.channels[0].state, 'closing');
    assert.ok((wallet.channels[0].pendingSats ?? 0) > 300000);
    const closingTxid = channelTxid(wallet.channels[0]);
    assert.ok(closingTxid && bitcoinCli('getrawtransaction', closingTxid), 'the closing transaction is on the network');
    mine(6);
    await waitFor('closed', async () => {
      await wallet.fetchBalance();
      return wallet.channels.length === 0 && wallet.onchainConfirmed > 300000;
    });
    await wallet.withdrawOnchain(bitcoinCli('getnewaddress'));
    mine(1);
    await waitFor('withdrawn', async () => {
      await wallet.fetchBalance();
      return wallet.onchainConfirmed === 0;
    });
  });

  it('opens a channel with all the funds, without asking for a reserve', async () => {
    await wallet.fetchBtcAddress();
    bitcoinCli('sendtoaddress', String(wallet.refill_addressess[0]), '0.00160500');
    mine(1);
    await waitFor('deposit', async () => {
      await wallet.fetchBalance();
      return wallet.onchainConfirmed === 160500;
    });
    await wallet.openChannel(remote, 'all');
    const [channel] = wallet.channels;
    assert.ok(channel.capacity > 155000 && channel.capacity < 160500, String(channel.capacity));
    assert.strictEqual(wallet.onchainConfirmed + wallet.onchainUnconfirmed, 0);
    mine(6);
    await waitFor('open', async () => {
      await wallet.fetchBalance();
      return wallet.channels.length === 1 && wallet.channels[0].state === 'open';
    });
  });

  it('backs up the channels, and deletes the node of a deleted wallet', async () => {
    // a second channel to the same node is how a channel gets bigger: LND has no splicing
    await openWithDeposit(300000);
    assert.strictEqual(new Set(wallet.channels.map(c => c.peerPubkey)).size, 1);
    // more than either channel can send: the payment is split over both
    assert.ok(wallet.channels.every(c => c.canSend < 320000));
    const big = JSON.parse(remoteLncli('addinvoice', '--amt=320000', '--memo=both channels')).payment_request;
    await wallet.payInvoice(big);
    assert.ok(wallet.last_paid_invoice_result?.payment_preimage);
    await wallet.fetchBalance();
    const local = wallet.channels.reduce((sum, c) => sum + c.canSend, 0);
    assert.ok(local > 100000 && local < 160000, String(local));
    assert.ok(wallet.needsChannelBackup());
    const backup = await wallet.exportChannelBackup();
    wallet.markBackedUp();
    assert.ok(!wallet.needsChannelBackup());
    // read by ortix-lnd-restore.test.ts, which plays the new phone
    fs.writeFileSync(LEFTOVER, JSON.stringify({ seed: wallet.getSecret(), backup, local, remote }));
    const dir = nodeDirFor(wallet.getSecret());
    assert.ok(fs.existsSync(dir));
    await wallet.onDelete();
    assert.ok(!fs.existsSync(dir));
  });
});
