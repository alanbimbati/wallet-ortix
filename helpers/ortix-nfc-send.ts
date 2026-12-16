import * as bitcoin from 'bitcoinjs-lib';
import { CoinSelectOutput } from 'coinselect';
import { isNfcCancel } from '../blue_modules/ortix-nfc';
import { areUint8ArraysEqual, hexToUint8Array, uint8ArrayToHex } from '../blue_modules/uint8array-extras';
import { NfcSeedWallet } from '../class/wallets/nfc-seed-wallet';
import { TangemWallet } from '../class/wallets/tangem-wallet';
import { CreateTransactionTarget, CreateTransactionUtxo, TWallet } from '../class/wallets/types';
import loc from '../loc';
import { errorMessage } from './errorMessage';
import prompt from './prompt';

export const isOrtixNfcWallet = (wallet: TWallet | null | undefined): wallet is TangemWallet | NfcSeedWallet =>
  wallet?.type === TangemWallet.type || wallet?.type === NfcSeedWallet.type;

type NfcWallet = TangemWallet | NfcSeedWallet;

/** The user closed the NFC sheet or the password prompt: not an error worth an alert. */
export const isNfcAbort = (e: unknown): boolean => isNfcCancel(e) || errorMessage(e) === 'Cancel Pressed';

/** Asks for password and sticker; the caller must drop the returned wallet as soon as it has signed. */
export async function unlockNfcSeed(wallet: NfcSeedWallet) {
  return wallet.unlock(await prompt(loc.ortix.sticker_password_title, loc.ortix.sticker_password_sign));
}

/** Unsigned inputs of [psbt] that [wallet] has the key of; puts that key first in their bip32Derivation. */
function claimOwnInputs(wallet: NfcWallet, psbt: bitcoin.Psbt): number[] {
  const fingerprint = wallet.getMasterFingerprintHex();
  const hd = wallet._hdWalletInstance!;
  const own: number[] = [];
  psbt.data.inputs.forEach((input, i) => {
    if (input.finalScriptSig || input.finalScriptWitness) return;
    const derivations = input.bip32Derivation ?? [];
    let key = derivations.find(d => uint8ArrayToHex(d.masterFingerprint) === fingerprint);
    if (!key) {
      // no usable derivation in the PSBT: recognize the input by its address
      const script =
        input.witnessUtxo?.script ??
        (input.nonWitnessUtxo && bitcoin.Transaction.fromBuffer(input.nonWitnessUtxo).outs[psbt.txInputs[i].index]?.script);
      let address: string;
      try {
        address = bitcoin.address.fromOutputScript(script!);
      } catch (_) {
        return;
      }
      const pubkey = hd._getPubkeyByAddress(address);
      const path = hd._getDerivationPathByAddress(address);
      if (!pubkey || !path) return;
      key = { masterFingerprint: hexToUint8Array(fingerprint), pubkey, path };
    }
    const { pubkey } = key;
    if (input.partialSig?.some(s => areUint8ArraysEqual(s.pubkey, pubkey))) return;
    input.bip32Derivation = [key, ...derivations.filter(d => !areUint8ArraysEqual(d.pubkey, pubkey))];
    own.push(i);
  });
  return own;
}

/** Signs and finalizes, with one NFC tap, the inputs of [psbt] that belong to [wallet]; leaves the others as they are. */
export async function signNfcInputs(wallet: NfcWallet, psbt: bitcoin.Psbt): Promise<void> {
  const own = claimOwnInputs(wallet, psbt);
  if (own.length === 0) throw new Error(loc.ortix.psbt_not_ours);
  if (wallet instanceof NfcSeedWallet) {
    const root = (await unlockNfcSeed(wallet))._getBip32Root();
    for (const i of own) psbt.signInputHD(i, root);
  } else {
    await wallet.signInputsWithCard(psbt, own, loc.ortix.tangem_sign_message);
  }
  try {
    for (const i of own) psbt.finalizeInput(i);
  } catch (_) {
    throw new Error(loc.ortix.psbt_incomplete); // e.g. multisig input that needs other cosigners
  }
}

/** Like [signNfcInputs], for a PSBT that only needs our signatures to become a transaction. */
export async function signNfcPsbt(wallet: NfcWallet, psbt: bitcoin.Psbt): Promise<bitcoin.Transaction> {
  await signNfcInputs(wallet, psbt);
  if (psbt.data.inputs.some(i => !i.finalScriptSig && !i.finalScriptWitness)) throw new Error(loc.ortix.psbt_incomplete);
  return psbt.extractTransaction();
}

export async function signNfcMessage(wallet: NfcWallet, message: string, address: string): Promise<string> {
  if (wallet instanceof NfcSeedWallet) return (await unlockNfcSeed(wallet)).signMessage(message, address);
  return wallet.signMessageWithCard(message, address, loc.ortix.tangem_sign_text);
}

type Created = {
  tx: bitcoin.Transaction;
  outputs: CoinSelectOutput[];
  psbt: bitcoin.Psbt;
  fee: number;
};

/**
 * Builds and signs a transaction for a Wallet Ortix NFC wallet, with the same coin selection as any HD wallet:
 * - Tangem: unsigned PSBT from the watch-only xpub, signed by the card in one tap;
 * - NFC + password: the user types the password and taps the sticker; the original wallet is rebuilt in memory
 *   and signs exactly as it did before the conversion.
 */
export async function createNfcSignedTransaction(
  wallet: NfcWallet,
  utxos: CreateTransactionUtxo[],
  targets: CreateTransactionTarget[],
  feeRate: number,
  change: string,
  sequence: number,
): Promise<Created> {
  if (wallet instanceof NfcSeedWallet) {
    const original = await unlockNfcSeed(wallet);
    // silent payments derive the output from the keys of the inputs, which the watch-only UTXOs don't carry
    const withKeys = utxos.map(u => ({
      ...u,
      wif: original._getWifForAddress(u.address!),
    }));
    const { tx, outputs, psbt, fee } = original.createTransaction(withKeys, targets, feeRate, change, sequence);
    if (!tx) throw new Error('Could not sign the transaction');
    return { tx, outputs, psbt, fee };
  }
  const { outputs, psbt, fee } = wallet.createTransaction(utxos, targets, feeRate, change, sequence);
  const tx = await signNfcPsbt(wallet, psbt);
  return { tx, outputs, psbt, fee };
}
