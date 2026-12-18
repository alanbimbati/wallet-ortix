export interface LightningPeer {
  name: string;
  pubkey: string;
  host: string;
}

/** Well connected nodes offered when opening a channel. Keys and addresses checked on mempool.space on 17 December 2026. */
export const SUGGESTED_PEERS: LightningPeer[] = [
  { name: 'ACINQ', pubkey: '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f', host: '3.33.236.230:9735' },
  {
    name: 'Barattolo',
    pubkey: '02e0a08d0e07d8de6871b9e9683c9974fab511736b30b482c5a15aa48406176050',
    host: 'p2erpdwhcokduo2uxmmjytcx52ibxnoxrhjwbmge22sx7camzzo4fjid.onion:9735',
  },
  { name: 'Olympus by ZEUS', pubkey: '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581', host: '45.79.192.236:9735' },
  { name: 'LNBiG', pubkey: '034ea80f8b148c750463546bd999bf7321a0e6dfc60aaf84bd0400a2e8d376c0d5', host: '213.174.156.79:9735' },
  { name: 'CoinGate', pubkey: '0242a4ae0c5bef18048fbecf995094b74bfb0f7391418d71ed394784373f41e4f3', host: '3.124.63.44:9735' },
];

/** Reachable only through Tor. */
export const isOnion = (peer: LightningPeer): boolean => /\.onion(:\d+)?$/i.test(peer.host);

const PUBKEY = /^0[23][0-9a-f]{64}$/;

export const shortPubkey = (pubkey: string): string => `${pubkey.slice(0, 8)}…${pubkey.slice(-8)}`;

/**
 * Reads what people paste or scan: `pubkey@host:port`, `pubkey@host`, or a bare `pubkey`.
 * A bare key is accepted only for a suggested node, since otherwise there is no address to connect to.
 */
export const parsePeer = (text: string): LightningPeer | undefined => {
  const [key, host, ...rest] = text
    .trim()
    .replace(/^lightning:/i, '')
    .split('@');
  const pubkey = key.toLowerCase();
  if (!PUBKEY.test(pubkey) || rest.length > 0) return undefined;
  const known = SUGGESTED_PEERS.find(p => p.pubkey === pubkey);
  if (!host) return known;
  if (/\s|\//.test(host)) return undefined;
  const hasPort = /:\d{1,5}$/.test(host);
  return { name: known?.name ?? shortPubkey(pubkey), pubkey, host: hasPort ? host : `${host}:9735` };
};
