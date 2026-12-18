import assert from 'assert';

import { channelTxid, LightningNodeWallet, minChannelFrom } from '../../class/wallets/lightning-node-wallet';
import { syncPercent } from '../../hooks/useLndStatus';
import { isOnion, parsePeer, SUGGESTED_PEERS } from '../../helpers/lightning-nodes';

const KEY = '02' + 'ab'.repeat(32);

describe('parsePeer', () => {
  it('reads node addresses', () => {
    assert.deepStrictEqual(parsePeer(` ${KEY}@1.2.3.4:9736\n`), { name: '02ababab…abababab', pubkey: KEY, host: '1.2.3.4:9736' });
    assert.strictEqual(parsePeer(`lightning:${KEY.toUpperCase()}@node.example.com`)?.host, 'node.example.com:9735');
  });

  it('takes a bare key only for the suggested nodes', () => {
    assert.deepStrictEqual(parsePeer(SUGGESTED_PEERS[0].pubkey), SUGGESTED_PEERS[0]);
    assert.strictEqual(parsePeer(KEY), undefined);
  });

  it('tells the nodes that need Tor', () => {
    assert.ok(isOnion({ name: '', pubkey: KEY, host: 'abc.onion:9735' }));
    assert.ok(!isOnion({ name: '', pubkey: KEY, host: '1.2.3.4:9735' }));
    assert.strictEqual(parsePeer(SUGGESTED_PEERS.find(p => isOnion(p))?.pubkey ?? '')?.name, 'Barattolo');
  });

  it('refuses everything else', () => {
    for (const text of ['', 'hello', '05' + 'ab'.repeat(32) + '@1.2.3.4', `${KEY}@a@b`, `${KEY}@1.2.3.4/x`, 'lnbc1abc']) {
      assert.strictEqual(parsePeer(text), undefined, text);
    }
  });

  it('suggests well formed nodes', () => {
    for (const peer of SUGGESTED_PEERS) assert.deepStrictEqual(parsePeer(`${peer.pubkey}@${peer.host}`), peer);
  });
});

describe('LightningNodeWallet', () => {
  it('survives the storage with its channels and the planned one', async () => {
    const wallet = new LightningNodeWallet();
    await wallet.generate();
    assert.strictEqual(wallet.getSecret().split(' ').length, 24);
    wallet.plannedChannel = { peer: SUGGESTED_PEERS[0], amount: 100000 };
    wallet.backedUpChannels = ['aa:0'];
    wallet.prepareForSerialization();
    const restored = LightningNodeWallet.fromJson(JSON.stringify({ ...wallet, type: wallet.type }));
    assert.strictEqual(restored.getSecret(), wallet.getSecret());
    assert.deepStrictEqual(restored.plannedChannel, wallet.plannedChannel);
    assert.deepStrictEqual(restored.backedUpChannels, ['aa:0']);
  });

  it('asks for a backup only when a channel is not in the last one', () => {
    const wallet = new LightningNodeWallet();
    assert.ok(!wallet.needsChannelBackup());
    const channel = { channelPoint: 'aa:0', peerPubkey: KEY, peerName: 'x', capacity: 1, canSend: 1, canReceive: 0 };
    wallet.channels = [{ ...channel, state: 'open' }];
    assert.ok(wallet.needsChannelBackup());
    wallet.markBackedUp();
    assert.ok(!wallet.needsChannelBackup());
    wallet.channels.push({ ...channel, channelPoint: 'bb:0', state: 'closing' });
    assert.ok(!wallet.needsChannelBackup());
    wallet.channels.push({ ...channel, channelPoint: 'cc:0', state: 'opening' });
    assert.ok(wallet.needsChannelBackup());
  });
});

describe('money on its way', () => {
  it('follows a planned channel from the deposit to the closing', () => {
    const wallet = new LightningNodeWallet();
    const texts = () => wallet.pendingLines().map(line => line.text);
    assert.deepStrictEqual(texts(), []);
    assert.strictEqual(wallet.unusableSats(), 0);

    wallet.plannedChannel = { peer: SUGGESTED_PEERS[0], amount: 100000 };
    assert.match(texts().join(), /Waiting for the deposit/);
    wallet.onchainUnconfirmed = 110000;
    assert.match(texts().join(), /Deposit arriving: 110,?000/);
    assert.strictEqual(wallet.unusableSats(), 110000);

    wallet.plannedChannel = undefined;
    wallet.onchainUnconfirmed = 0;
    const channel = { channelPoint: 'aa:0', peerPubkey: KEY, peerName: 'x', capacity: 100000, canSend: 0, canReceive: 0 };
    wallet.channels = [
      { ...channel, state: 'open' },
      { ...channel, state: 'opening', pendingSats: 99000 },
      { ...channel, state: 'closing', pendingSats: 88000, closingTxid: 'bb' },
    ];
    wallet.onchainUnconfirmed = 88000; // the same money of the closing channel
    const lines = wallet.pendingLines();
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(wallet.unusableSats(), 99000 + 88000);
    assert.match(lines[0].text, /opening with x: 99,?000/);
    assert.match(lines[1].text, /closing with x: 88,?000/);
    assert.deepStrictEqual(
      lines.map(line => line.txid),
      ['aa', 'bb'],
    );
    // LND may not know the closing transaction yet: never show the opening one in its place
    assert.strictEqual(channelTxid({ ...channel, state: 'closing', closingTxid: '' }), undefined);
  });
});

describe('sync progress', () => {
  it('counts only the blocks that were missing, and leaves 100% to a node that is online', () => {
    assert.strictEqual(syncPercent(980000, 980000, 980500), 0);
    assert.strictEqual(syncPercent(980000, 980250, 980500), 50);
    assert.strictEqual(syncPercent(980000, 980500, 980500), 99);
    assert.strictEqual(syncPercent(980500, 980500, 980500), 99);
  });
});

describe('smallest channel of a node', () => {
  it('is read from the refusals of the different implementations', () => {
    const lnd = 'received funding error from 02ab: chan_id=00, err=chan size of 0.0002 BTC is below min chan size of 0.001 BTC';
    assert.strictEqual(minChannelFrom(lnd), 100000);
    assert.strictEqual(minChannelFrom('invalid funding_amount=20000 sat (min=400000 sat max=1000000000 sat)'), 400000);
    assert.strictEqual(minChannelFrom('too many pending channels'), undefined);
  });
});
