import { useContext } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import RNFS from 'react-native-fs';

import { deleteLndNode, nodeDirFor } from '../../blue_modules/ortix-lnd';
import { BlueApp } from '../../class/blue-app';
import { LightningNodeWallet } from '../../class/wallets/lightning-node-wallet';
import { SegwitBech32Wallet } from '../../class/wallets/segwit-bech32-wallet';
import { StorageContext, StorageProvider } from '../../components/Context/StorageProvider';

// The node directory holds the state of the channels: nothing may delete it, except the deletion of its own wallet.
jest.mock('../../blue_modules/ortix-node', () => ({
  clearBackupFile: async () => {},
  disconnectTelegramBackup: async () => {},
  unlinkCloudBackup: async () => {},
}));
jest.mock('../../blue_modules/hapticFeedback', () => ({
  ...jest.requireActual('../../blue_modules/hapticFeedback'),
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../../components/Alert');

const { setExists, reset } = (RNFS as any).__mockFsHelpers;

const newNode = async () => {
  const wallet = new LightningNodeWallet();
  await wallet.generate();
  const dir = nodeDirFor(wallet.getSecret());
  setExists(dir);
  return { wallet, dir };
};

beforeEach(() => {
  reset();
  jest.mocked(RNFS.readDir).mockResolvedValue([]);
});
afterEach(() => jest.restoreAllMocks());

describe('deleting the wallet', () => {
  const setup = async () => {
    const { result } = renderHook(() => useContext(StorageContext)!, { wrapper: StorageProvider });
    const node = await newNode();
    const other = new SegwitBech32Wallet();
    await other.generate();
    await act(async () => {
      result.current.addWallet(node.wallet);
      result.current.addWallet(other);
      await result.current.saveToDisk();
    });
    return { result, other, ...node };
  };

  it('keeps the node when the wallets cannot be saved: the wallet is back at the next start', async () => {
    const { result, wallet, dir } = await setup();
    jest.spyOn(BlueApp.getInstance(), 'setItem').mockRejectedValue(new Error('disk full'));
    await act(async () => {
      expect(await result.current.handleWalletDeletion(wallet.getID())).toBe(false);
    });
    expect(await RNFS.exists(dir)).toBe(true);
  });

  it('deletes the node of the wallet, and only with that wallet', async () => {
    const { result, wallet, other, dir } = await setup();
    await act(async () => {
      expect(await result.current.handleWalletDeletion(other.getID())).toBe(true);
    });
    expect(await RNFS.exists(dir)).toBe(true);
    await act(async () => {
      expect(await result.current.handleWalletDeletion(wallet.getID())).toBe(true);
    });
    expect(await RNFS.exists(dir)).toBe(false);
  });
});

it('one seed never deletes the node of another', async () => {
  const mine = await newNode();
  const theirs = await newNode();
  await deleteLndNode(theirs.wallet.getSecret());
  expect(await RNFS.exists(theirs.dir)).toBe(false);
  expect(await RNFS.exists(mine.dir)).toBe(true);
});

it('moving the Realm files to the cache at startup leaves the node where it is', async () => {
  const { dir } = await newNode();
  setExists('/mock/Documents');
  setExists('/mock/Documents/old.realm');
  jest.mocked(RNFS.readDir).mockResolvedValue([{ name: 'lnd' }, { name: 'arkade' }, { name: 'old.realm' }] as any);
  await new BlueApp().moveRealmFilesToCacheDirectory();
  expect(jest.mocked(RNFS.moveFile).mock.calls).toEqual([['/mock/Documents/old.realm', '/mock/Caches/old.realm']]);
  expect(await RNFS.exists(dir)).toBe(true);
});
