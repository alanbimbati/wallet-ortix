/**
 * Test builds only: lets tests/upgrade/run.py drive the app on an emulator, with a regtest node. See the README here.
 * Never imported by the app: run.py's build step adds the import to index.js and takes it away.
 */
import { sha256 } from '@noble/hashes/sha256';
import RNFS from 'react-native-fs';

import * as BlueElectrum from '../../blue_modules/BlueElectrum';
import { getLnd, getLndStatus, lndConfig } from '../../blue_modules/ortix-lnd';
import { base64ToUint8Array, uint8ArrayToHex } from '../../blue_modules/uint8array-extras';
import { BlueApp } from '../../class/blue-app';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { HDTaprootWallet } from '../../class/wallets/hd-taproot-wallet';
import { LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import { MultisigHDWallet } from '../../class/wallets/multisig-hd-wallet';
import { WatchOnlyWallet } from '../../class/wallets/watch-only-wallet';

const HOST = 'http://10.0.2.2:18999';
lndConfig.network = 'regtest';
lndConfig.extraArgs = ['--neutrino.connect=10.0.2.2:19444'];

const app = BlueApp.getInstance();
const node = () => app.wallets.find((w): w is LightningNodeWallet => w instanceof LightningNodeWallet);
const digest = (text: string) => uint8ArrayToHex(sha256(text));
const mnemonic = async () => {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generate();
  return wallet.getSecret();
};

const commands: Record<string, (arg: any) => Promise<unknown>> = {
  // random seeds, made here and never funded. The balances of the on-chain wallets are invented, and Electrum is off.
  create: async () => {
    await BlueElectrum.setDisabled(true);
    const hot = new HDSegwitBech32Wallet().setSecret(await mnemonic());
    const taproot = new HDTaprootWallet().setSecret(await mnemonic());
    const watch = new WatchOnlyWallet().setSecret(new HDSegwitBech32Wallet().setSecret(await mnemonic()).getXpub());
    watch.init();
    const vault = new MultisigHDWallet();
    vault.setDerivationPath("m/48'/0'/0'/2'");
    vault.setM(2);
    for (let i = 0; i < 3; i++) vault.addCosigner(await mnemonic());
    const lightning = new LightningNodeWallet();
    await lightning.generate();
    [hot, taproot, watch, vault, lightning].forEach((wallet, i) => {
      wallet.setLabel(`test ${i}`);
      wallet.balance = i < 4 ? 1000 * (i + 1) : 0;
      app.wallets.push(wallet as (typeof app.wallets)[number]);
    });
    await app.saveToDisk();
  },
  dump: async () => {
    const wallets = app.wallets.map(wallet => {
      const w = wallet as HDSegwitBech32Wallet;
      const derives = '_getExternalAddressByIndex' in w && wallet.type !== WatchOnlyWallet.type;
      const inner = wallet instanceof WatchOnlyWallet ? wallet._hdWalletInstance : derives ? w : undefined;
      return {
        type: wallet.type,
        label: wallet.getLabel(),
        balance: wallet.getBalance(),
        secret: digest(wallet.getSecret()),
        receive: inner && [0, 1, 2, 19].map(i => inner._getExternalAddressByIndex(i)),
        change: inner && [0, 1, 2, 19].map(i => inner._getInternalAddressByIndex(i)),
      };
    });
    const ln = node();
    return {
      wallets,
      phase: getLndStatus().phase,
      pubkey: getLndStatus().pubkey,
      onchain: ln?.onchainConfirmed,
      savedChannels: ln?.savedChannels,
      channels: ln?.channels.map(c => ({
        point: c.channelPoint,
        capacity: c.capacity,
        send: c.canSend,
        receive: c.canReceive,
        state: c.state,
      })),
      history: ln?.getTransactions().map(t => ({ value: t.value, memo: t.memo })),
      lndFiles: await RNFS.exists(`${RNFS.DocumentDirectoryPath}/lnd`),
    };
  },
  refresh: async () => {
    // Just opened, the wallets are not loaded yet: saving now would write an empty list over them, as the app never does
    if (app.getWallets().length === 0) return;
    await node()?.fetchBalance();
    await node()?.fetchTransactions();
    await node()?.autoBackup();
    await app.saveToDisk();
  },
  address: async () => {
    await node()?.fetchBtcAddress();
    return node()?.refill_addressess[0];
  },
  open: async ({ peer, amount }) => node()?.openChannel(peer, amount),
  pay: async invoice => node()?.payInvoice(invoice),
  invoice: async amount => node()?.addInvoice(amount, 'upgrade test'),
  // writes the copy on the phone again, as after choosing where it goes
  resave: async () => {
    await node()?.saveBackupNow();
    return node()?.backupPath;
  },
  // LND says which channels it can bring back from a backup file
  verify: async backup => {
    const result = await getLnd().verifyChanBackup({ multiChanBackup: { multiChanBackup: base64ToUint8Array(backup.trim()) } });
    return JSON.parse(JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
  },
};

const loop = async () => {
  for (;;) {
    try {
      const { id, name, arg } = await (await fetch(HOST + '/next')).json();
      if (name) {
        const reply: Record<string, unknown> = { id };
        try {
          reply.result = (await commands[name](arg)) ?? null;
        } catch (e) {
          reply.error = String(e);
        }
        await fetch(HOST + '/reply', { method: 'POST', body: JSON.stringify(reply) });
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
};
loop();
