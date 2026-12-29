import { BlueApp } from '../../class/blue-app';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';

// tests/upgrade/hook.ts is what the emulator test adds to the app to drive it
it('upgrade test: a refresh asked before the wallets are loaded leaves the saved ones alone', async () => {
  const app = BlueApp.getInstance();
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generate();
  app.wallets = [wallet];
  await app.saveToDisk();
  app.wallets = []; // the app just opened

  const fetchBefore = global.fetch;
  const reply = new Promise<{ error?: string }>(resolve => {
    let asked = false;
    global.fetch = jest.fn((url: string, options?: { body: string }) => {
      if (url.endsWith('/reply')) {
        resolve(JSON.parse(options!.body));
      } else if (!asked) {
        asked = true;
        return Promise.resolve({ json: () => Promise.resolve({ id: 1, name: 'refresh' }) });
      }
      return new Promise(() => {}); // nothing more to do: the hook waits here
    }) as unknown as typeof fetch;
  });
  require('../upgrade/hook');

  expect((await reply).error).toBeUndefined();
  global.fetch = fetchBefore;
  await app.loadFromDisk();
  expect(app.getWallets().map(w => w.getSecret())).toEqual([wallet.getSecret()]);
});
