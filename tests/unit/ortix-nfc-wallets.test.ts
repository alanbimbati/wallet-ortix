import assert from 'assert';
import BIP32Factory, { BIP32Interface } from 'bip32';
import * as bip39 from 'bip39';
import * as bitcoin from 'bitcoinjs-lib';

import ecc from '../../blue_modules/noble_ecc';
import { hexToUint8Array, uint8ArrayToHex } from '../../blue_modules/uint8array-extras';
import { HDLegacyP2PKHWallet } from '../../class/wallets/hd-legacy-p2pkh-wallet';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { HDSegwitP2SHWallet } from '../../class/wallets/hd-segwit-p2sh-wallet';
import { HDTaprootWallet } from '../../class/wallets/hd-taproot-wallet';
import { HDSegwitElectrumSeedP2WPKHWallet } from '../../class/wallets/hd-segwit-electrum-seed-p2wpkh-wallet';
import { HDLegacyBreadwalletWallet } from '../../class/wallets/hd-legacy-breadwallet-wallet';
import { WatchOnlyWallet } from '../../class/wallets/watch-only-wallet';
import { NfcSeedWallet } from '../../class/wallets/nfc-seed-wallet';
import { parsePath, serializeXpub, TangemScriptType, TangemWallet } from '../../class/wallets/tangem-wallet';
import { HDSegwitBech32Transaction } from '../../class/hd-segwit-bech32-transaction';
import PayjoinTransaction from '../../class/payjoin-transaction';
import { createNfcSignedTransaction, signNfcInputs, signNfcMessage, signNfcPsbt } from '../../helpers/ortix-nfc-send';
import { TangemScan, TangemSignRequest } from '../../blue_modules/ortix-nfc';

const bip32 = BIP32Factory(ecc);
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ROOT: BIP32Interface = bip32.fromSeed(bip39.mnemonicToSeedSync(MNEMONIC));

// A software stand-in for the Tangem chip holding ROOT, answering like the native module does.
const card = {
  signCalls: 0,
  sticker: '',
  stickerPassword: '',
  overwriteTagId: undefined as string | undefined,
  derive: (path: string) => parsePath(path).reduce((node, i) => node.derive(i), ROOT),
  scan(paths: string[]): TangemScan {
    return {
      cardId: 'AC01000000000042',
      firmware: '6.33r',
      batchId: 'AC01',
      keysImportAllowed: true,
      hasWallet: true,
      isHd: true,
      backupCards: 0,
      walletPublicKey: uint8ArrayToHex(ROOT.publicKey),
      chainCode: uint8ArrayToHex(ROOT.chainCode),
      keys: paths.map(path => {
        const n = card.derive(path);
        return {
          path,
          publicKey: uint8ArrayToHex(n.publicKey),
          chainCode: uint8ArrayToHex(n.chainCode),
        };
      }),
    };
  },
};

jest.mock('../../blue_modules/ortix-nfc', () => ({
  isNfcAvailable: () => true,
  isNfcCancel: () => false,
  OrtixNfc: {
    sign: async (walletPublicKey: string, requests: TangemSignRequest[]) => {
      card.signCalls++;
      if (walletPublicKey !== uint8ArrayToHex(ROOT.publicKey)) throw new Error('WalletNotFound');
      return requests.map(r => ({
        path: r.path,
        signatures: r.hashes.map(h => uint8ArrayToHex(ecc.sign(hexToUint8Array(h), card.derive(r.path).privateKey!))),
      }));
    },
    writeSeedSticker: async (secret: string, password: string, overwriteTagId?: string) => {
      card.sticker = secret;
      card.stickerPassword = password;
      card.overwriteTagId = overwriteTagId;
      return '04aabbccddeeff';
    },
    readSeedSticker: async () => card.sticker,
  },
}));

jest.mock('../../helpers/prompt', () => ({ __esModule: true, default: async () => 'correct horse battery' }));

const serverTxs: Record<string, string> = {};
jest.mock('../../blue_modules/BlueElectrum', () => ({
  multiGetTransactionByTxid: async (txids: string[]) => Object.fromEntries(txids.map(t => [t, serverTxs[t]])),
  forgetCachedTransactions: async () => {},
}));

/** A confirmed funding transaction paying [value] to [address], as a UTXO with its raw hex (needed for p2pkh). */
function fundingUtxo(address: string, value: number) {
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(7), 0);
  tx.addOutput(bitcoin.address.toOutputScript(address), BigInt(value));
  return {
    txid: tx.getId(),
    vout: 0,
    value,
    address,
    txhex: tx.toHex(),
    height: 800000,
    confirmations: 6,
  };
}

const CASES: [TangemScriptType, string, typeof HDSegwitBech32Wallet | typeof HDSegwitP2SHWallet | typeof HDLegacyP2PKHWallet][] = [
  ['p2wpkh', "m/84'/0'/0'", HDSegwitBech32Wallet],
  ['p2sh(p2wpkh)', "m/49'/0'/0'", HDSegwitP2SHWallet],
  ['p2pkh', "m/44'/0'/0'", HDLegacyP2PKHWallet],
];

describe('Wallet Ortix: Tangem wallet', () => {
  it('serializes the account xpub like BIP32 does', () => {
    const account = card.derive("m/84'/0'/0'");
    const parent = card.derive("m/84'/0'");
    assert.strictEqual(serializeXpub("m/84'/0'/0'", account.publicKey, account.chainCode, parent.publicKey), account.neutered().toBase58());
  });

  it.each(CASES)('derives the same %s wallet as BlueWallet from the card keys', (scriptType, path, Cls) => {
    const soft = new Cls();
    soft.setSecret(MNEMONIC);
    const w = TangemWallet.fromScan(card.scan(TangemWallet.pathsFor(path)), path, scriptType);

    assert.strictEqual(w.getSecret(), soft.getXpub());
    assert.strictEqual(w.getMasterFingerprintHex(), '73c5da0a');
    assert.strictEqual(w.getDerivationPath(), path);
    assert.strictEqual(w._getExternalAddressByIndex(0), soft._getExternalAddressByIndex(0));
    assert.strictEqual(w._getInternalAddressByIndex(3), soft._getInternalAddressByIndex(3));
    assert.ok(w.allowSend());
  });

  it('rejects a card without a wallet and a single-key card', () => {
    const scan = card.scan(TangemWallet.pathsFor("m/84'/0'/0'"));
    assert.throws(() => TangemWallet.fromScan({ ...scan, hasWallet: false, walletPublicKey: undefined }, "m/84'/0'/0'", 'p2wpkh'));
    assert.throws(() => TangemWallet.fromScan({ ...scan, isHd: false }, "m/84'/0'/0'", 'p2wpkh'));
  });

  it.each(CASES)('signs a %s transaction in one tap, identical to the software wallet', async (scriptType, path, Cls) => {
    const soft = new Cls();
    soft.setSecret(MNEMONIC);
    const w = TangemWallet.fromScan(card.scan(TangemWallet.pathsFor(path)), path, scriptType);
    const utxos = [
      fundingUtxo(soft._getExternalAddressByIndex(0) as string, 30000),
      fundingUtxo(soft._getExternalAddressByIndex(1) as string, 20000),
      fundingUtxo(soft._getInternalAddressByIndex(0) as string, 15000),
    ];
    const targets = [{ address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', value: 55000 }];
    const change = soft._getInternalAddressByIndex(1) as string;

    const expected = soft.createTransaction(utxos, targets, 2, change, HDSegwitBech32Wallet.defaultRBFSequence);
    const { psbt } = w.createTransaction(utxos, targets, 2, change, HDSegwitBech32Wallet.defaultRBFSequence);
    card.signCalls = 0;
    const tx = await signNfcPsbt(w, psbt);

    assert.strictEqual(card.signCalls, 1);
    assert.strictEqual(tx.ins.length, 3);
    assert.strictEqual(tx.toHex(), expected.tx!.toHex());
  });

  it('refuses signatures from another card', async () => {
    const w = TangemWallet.fromScan(card.scan(TangemWallet.pathsFor("m/84'/0'/0'")), "m/84'/0'/0'", 'p2wpkh');
    const utxos = [fundingUtxo(w._getExternalAddressByIndex(0) as string, 30000)];
    const { psbt } = w.createTransaction(
      utxos,
      [{ address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' }],
      1,
      w._getInternalAddressByIndex(0) as string,
      0xfffffffd,
    );
    w.walletPublicKey = uint8ArrayToHex(card.derive("m/1'").publicKey);
    await assert.rejects(signNfcPsbt(w, psbt));
  });
});

describe('Wallet Ortix: NFC + password wallet', () => {
  it.each([HDSegwitBech32Wallet, HDSegwitP2SHWallet, HDLegacyP2PKHWallet, HDTaprootWallet])(
    'moves a %p to a sticker and signs like before',
    async Cls => {
      const soft = new Cls();
      soft.setSecret(MNEMONIC);
      soft.setLabel('savings');
      assert.ok(NfcSeedWallet.canConvert(soft));

      const twin = await NfcSeedWallet.convert(soft, 'correct horse battery');
      assert.strictEqual(twin.stickerId, '04aabbccddeeff');
      assert.strictEqual(twin.getLabel(), 'savings');
      assert.ok(!twin.getSecret().includes('abandon'));
      assert.ok(twin.allowSend());
      assert.strictEqual(twin._getExternalAddressByIndex(5), soft._getExternalAddressByIndex(5));

      const utxos = [fundingUtxo(soft._getExternalAddressByIndex(2) as string, 40000)];
      const targets = [{ address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', value: 10000 }];
      const change = soft._getInternalAddressByIndex(0) as string;
      const expected = soft.createTransaction(utxos, targets, 3, change, 0xfffffffd);

      twin._hdWalletInstance!.next_free_address_index = 3;
      const restored = await twin.unlock('correct horse battery');
      const { tx } = restored.createTransaction(utxos, targets, 3, change, 0xfffffffd);
      assert.strictEqual(tx!.toHex(), expected.tx!.toHex());
    },
  );

  it('keeps the passphrase and refuses the sticker of another wallet', async () => {
    const soft = new HDSegwitBech32Wallet();
    soft.setSecret(MNEMONIC);
    soft.setPassphrase('extra');
    const twin = await NfcSeedWallet.convert(soft, 'correct horse battery');
    assert.strictEqual((await twin.unlock('x')).getPassphrase(), 'extra');

    const other = new HDSegwitBech32Wallet();
    other.setSecret(MNEMONIC);
    await NfcSeedWallet.convert(other, 'correct horse battery'); // the mock sticker now holds another wallet
    await assert.rejects(twin.unlock('x'), /another wallet/);
  });

  it('changes the password of its own sticker only', async () => {
    const soft = new HDSegwitBech32Wallet();
    soft.setSecret(MNEMONIC);
    const twin = await NfcSeedWallet.convert(soft, 'correct horse battery');
    await twin.writePayload(await twin.readPayload('correct horse battery'), 'a much better password');
    assert.strictEqual(card.stickerPassword, 'a much better password');
    assert.strictEqual(card.overwriteTagId, twin.stickerId);
    assert.strictEqual((await twin.unlock('x')).getSecret(), MNEMONIC);

    const other = new HDSegwitBech32Wallet();
    other.setSecret(MNEMONIC);
    other.setPassphrase('extra');
    await NfcSeedWallet.convert(other, 'other password');
    await assert.rejects(twin.readPayload('x'), /another wallet/);
    await assert.rejects(twin.writePayload(card.sticker, 'stolen'), /another wallet/);
    assert.strictEqual(card.stickerPassword, 'other password');
  });

  it('does not convert wallets it cannot describe exactly', () => {
    const electrum = new HDSegwitElectrumSeedP2WPKHWallet(); // non-BIP39 seed: no real master fingerprint
    electrum.setSecret('method expire lemon rookie robust hold remain stairs sugar fit ripple wrist');
    const bread = new HDLegacyBreadwalletWallet(); // mixed address types
    bread.setSecret(MNEMONIC);
    const watch = new WatchOnlyWallet();
    watch.setSecret('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs');
    for (const w of [electrum, bread, watch]) assert.ok(!NfcSeedWallet.canConvert(w), w.type);
  });

  it('survives a save/load round trip', () => {
    const soft = new HDSegwitBech32Wallet();
    soft.setSecret(MNEMONIC);
    const twin = NfcSeedWallet.twinOf(soft);
    const loaded = NfcSeedWallet.fromJson(JSON.stringify(twin));
    loaded.init();
    assert.strictEqual(loaded.type, NfcSeedWallet.type);
    assert.strictEqual(loaded._getExternalAddressByIndex(0), soft._getExternalAddressByIndex(0));

    const t = TangemWallet.fromScan(card.scan(TangemWallet.pathsFor("m/84'/0'/0'")), "m/84'/0'/0'", 'p2wpkh');
    const tl = TangemWallet.fromJson(JSON.stringify(t));
    tl.init();
    assert.strictEqual(tl.walletPublicKey, t.walletPublicKey);
    assert.strictEqual(tl._getExternalAddressByIndex(0), soft._getExternalAddressByIndex(0));
  });
});

describe('Wallet Ortix: what a hot wallet does, with a tap', () => {
  const RECIPIENT = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

  const tangemOf = (type: TangemScriptType, path: string) => TangemWallet.fromScan(card.scan(TangemWallet.pathsFor(path)), path, type);
  const stickerOf = (soft: InstanceType<(typeof CASES)[number][2]>) => NfcSeedWallet.convert(soft, 'correct horse battery');
  const softOf = (Cls: (typeof CASES)[number][2]) => {
    const soft = new Cls();
    soft.setSecret(MNEMONIC);
    return soft;
  };

  it.each(['tangem', 'sticker'])('%s: bumps, cancels and CPFPs like the hot wallet', async kind => {
    const soft = softOf(HDSegwitBech32Wallet) as HDSegwitBech32Wallet;
    const w = kind === 'tangem' ? tangemOf('p2wpkh', "m/84'/0'/0'") : await stickerOf(soft);
    assert.ok(w.allowRBF());
    const utxo = fundingUtxo(soft._getExternalAddressByIndex(0), 100000);
    const { tx } = soft.createTransaction([utxo], [{ address: RECIPIENT, value: 50000 }], 2, soft._getInternalAddressByIndex(0));
    serverTxs[utxo.txid] = utxo.txhex;
    serverTxs[tx!.getId()] = tx!.toHex();

    const hot = () => new HDSegwitBech32Transaction(null, tx!.getId(), soft);
    const nfc = () =>
      new HDSegwitBech32Transaction(null, tx!.getId(), w._hdWalletInstance as HDSegwitBech32Wallet, w.getMasterFingerprint());
    for (const op of ['createRBFbumpFee', 'createRBFcancelTx'] as const) {
      const expected = await hot()[op](10);
      const signed = await signNfcPsbt(w, (await nfc()[op](10)).psbt);
      assert.strictEqual(signed.toHex(), expected.tx!.toHex(), op);
    }

    const child = await nfc().createCPFPbumpFee(10);
    assert.strictEqual(child.tx, undefined);
    const signed = await signNfcPsbt(w, child.psbt);
    const parentFee = 100000 - tx!.outs.reduce((sum, o) => sum + Number(o.value), 0);
    const combined = (parentFee + child.fee) / (tx!.virtualSize() + signed.virtualSize());
    assert.ok(combined >= 10 && combined < 13, String(combined));
  });

  it.each(CASES)('signs messages with a %s address, identical to the hot wallet', async (type, path, Cls) => {
    const soft = softOf(Cls);
    const address = soft._getExternalAddressByIndex(3) as string;
    const expected = soft.signMessage('ciao Ortix', address);
    for (const w of [tangemOf(type, path), await stickerOf(soft)]) {
      assert.ok(w.allowSignVerifyMessage());
      const signature = await signNfcMessage(w, 'ciao Ortix', address);
      assert.strictEqual(signature, expected);
      assert.ok(w.verifyMessage('ciao Ortix', address, signature));
      await assert.rejects(signNfcMessage(w, 'ciao Ortix', RECIPIENT));
    }
  });

  it('cosigns a PSBT with and without our derivation paths, and refuses the ones of others', async () => {
    const soft = softOf(HDSegwitBech32Wallet);
    const utxos = [fundingUtxo(soft._getExternalAddressByIndex(4) as string, 30000)];
    const change = soft._getInternalAddressByIndex(0) as string;
    const expected = soft.createTransaction(utxos, [{ address: RECIPIENT, value: 9000 }], 2, change).tx!.toHex();

    for (const w of [tangemOf('p2wpkh', "m/84'/0'/0'"), await stickerOf(soft)]) {
      const make = () => w.createTransaction(utxos, [{ address: RECIPIENT, value: 9000 }], 2, change, 0x80000000).psbt;
      assert.strictEqual((await signNfcPsbt(w, make())).toHex(), expected);

      const bare = make();
      delete bare.data.inputs[0].bip32Derivation;
      assert.strictEqual((await signNfcPsbt(w, bare)).toHex(), expected);

      const foreign = make();
      delete foreign.data.inputs[0].bip32Derivation;
      foreign.data.inputs[0].witnessUtxo!.script = bitcoin.address.toOutputScript(RECIPIENT);
      await assert.rejects(signNfcPsbt(w, foreign), /no key/);

      const shared = make();
      shared.addInput({
        hash: 'bb'.repeat(32),
        index: 0,
        witnessUtxo: { script: bitcoin.address.toOutputScript(RECIPIENT), value: 5000n },
      });
      await assert.rejects(signNfcPsbt(w, shared), /other wallets/);
    }
  });

  it.each(['tangem', 'sticker'])('%s: payjoin reuses the first signature and taps once for the proposal', async kind => {
    const soft = softOf(HDSegwitBech32Wallet) as HDSegwitBech32Wallet;
    const w = kind === 'tangem' ? tangemOf('p2wpkh', "m/84'/0'/0'") : await stickerOf(soft);
    const utxos = [fundingUtxo(soft._getExternalAddressByIndex(0), 50000)];
    const change = soft._getInternalAddressByIndex(0);
    const { tx, psbt } = await createNfcSignedTransaction(w, utxos, [{ address: RECIPIENT, value: 20000 }], 2, change, 0xfffffffd);

    let taps = 0;
    const hd = w._hdWalletInstance as HDSegwitBech32Wallet;
    const pj = new PayjoinTransaction(
      psbt,
      async () => true,
      hd,
      async p => {
        taps++;
        await signNfcInputs(w, p);
      },
    );
    const original = await pj.getPsbt();
    assert.strictEqual(taps, 0);
    assert.strictEqual(original.clone().finalizeAllInputs().extractTransaction().toHex(), tx.toHex());

    const proposal = original.clone();
    delete proposal.data.inputs[0].partialSig;
    const receiver = { script: bitcoin.address.toOutputScript(RECIPIENT), value: 7000n };
    const receiverWitness = new Uint8Array([1, 1, 1]);
    proposal.addInput({
      hash: 'cc'.repeat(32),
      index: 1,
      sequence: 0xfffffffd,
      witnessUtxo: receiver,
      finalScriptWitness: receiverWitness,
    });
    const signed = await pj.signPsbt(proposal);
    assert.strictEqual(taps, 1);
    assert.strictEqual(uint8ArrayToHex(signed.data.inputs[1].finalScriptWitness!), '010101');
    const payjoined = signed.extractTransaction(true);
    const [sig, pubkey] = payjoined.ins[0].witness;
    const hash = payjoined.hashForWitnessV0(0, bitcoin.payments.p2pkh({ pubkey }).output!, 50000n, 1);
    assert.ok(ecc.verify(hash, pubkey, bitcoin.script.signature.decode(sig).signature));
  });

  it('sticker: pays a silent payment address, which Tangem cannot', async () => {
    const soft = softOf(HDSegwitBech32Wallet);
    const w = await stickerOf(soft);
    const sp = 'sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv';
    const utxo = fundingUtxo(soft._getExternalAddressByIndex(0) as string, 50000);
    const change = soft._getInternalAddressByIndex(0) as string;
    const { tx } = await createNfcSignedTransaction(w, [utxo], [{ address: sp, value: 20000 }], 2, change, 0xfffffffd);
    assert.ok(tx.outs.some(o => bitcoin.address.fromOutputScript(o.script).startsWith('bc1p')));
    assert.ok(w.allowSilentPaymentSend());
    assert.ok(!tangemOf('p2wpkh', "m/84'/0'/0'").allowSilentPaymentSend());
  });
});
