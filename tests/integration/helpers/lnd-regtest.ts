/**
 * Runs the app's own Lightning code against a real LND (the Linux build of the library shipped in the APK) on regtest.
 *
 * Setup: ./tests/integration/helpers/lnd-regtest.sh, then ORTIX_LIBLND=/path/to/liblnd.so
 * (liblnd-linux.zip from the react-native-turbo-lnd release; `fetch-lnd.js --targets=linux` downloads it).
 */
import { execFileSync } from 'child_process';

export const isRegtestEnabled = !!process.env.ORTIX_LIBLND;

const run = (...args: string[]) => execFileSync('docker', ['exec', ...args], { encoding: 'utf8' }).trim();
export const bitcoinCli = (...args: string[]) => run('ortix-btc', 'bitcoin-cli', '-regtest', '-rpcuser=u', '-rpcpassword=p', ...args);
export const remoteLncli = (...args: string[]) => run('ortix-lnd', 'lncli', '--network=regtest', ...args);
export const mine = (blocks: number) => bitcoinCli('-generate', String(blocks));

export const waitFor = async (what: string, check: () => Promise<boolean> | boolean, seconds = 60) => {
  for (let i = 0; i < seconds * 2; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('timeout: ' + what);
};

/** NativeTurboLnd replacement on top of the Node addon of the package. */
export const createNativeLnd = () => {
  const addon =
    require('react-native-turbo-lnd/package.json') &&
    require(require.resolve('react-native-turbo-lnd/package.json').replace('package.json', 'native/napi/linux-x64/turbolnd_napi.node'));
  const streams = [
    'subscribeState',
    'subscribeInvoices',
    'subscribeChannelEvents',
    'subscribeTransactions',
    'routerSendPaymentV2',
    'closeChannel',
    'openChannel',
  ];
  const unary = [
    'initWallet',
    'unlockWallet',
    'getInfo',
    'walletBalance',
    'channelBalance',
    'listPayments',
    'listInvoices',
    'addInvoice',
    'newAddress',
    'listChannels',
    'pendingChannels',
    'walletKitEstimateFee',
    'connectPeer',
    'disconnectPeer',
    'listPeers',
    'getNodeInfo',
    'openChannelSync',
    'fundingStateStep',
    'sendCoins',
    'exportAllChannelBackups',
    'restoreChannelBackups',
    'stopDaemon',
  ];
  addon.initialize(process.env.ORTIX_LIBLND, {
    unaryMethods: unary,
    serverStreamMethods: streams,
    bidiStreamMethods: [],
  });
  const bytes = (b64: string) => Buffer.from(b64, 'base64');
  const base64 = (data: Uint8Array) => Buffer.from(data).toString('base64');
  const native: Record<string, unknown> = {
    start: (args: string) => addon.start(args),
  };
  for (const method of unary) native[method] = async (data: string) => base64(await addon.invokeUnary(method, bytes(data)));
  for (const method of streams) {
    native[method] = (data: string, onData: (d: string) => void, onError: (e: string) => void) => {
      const id = addon.openServerStream(method, bytes(data), (d: Uint8Array) => onData(base64(d)), onError);
      return () => addon.closeServerStream(id);
    };
  }
  return native;
};
