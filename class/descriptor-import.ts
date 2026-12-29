/* eslint-disable no-bitwise -- the BIP 380 checksum is a 40-bit polynomial */
const INPUT = '0123456789()[],\'/*abcdefgh@:$%{}IJKLMNOPQRSTUVWXYZ&+-.;<=>?!^_|~ijklmnopqrstuvwxyzABCDEFGH`#"\\ ';
const OUTPUT = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATORS = [0xf5dee51989n, 0xa9fdca3312n, 0x1bab10e32dn, 0x3706b1677an, 0x644d626ffdn];

/** @see https://github.com/bitcoin/bips/blob/master/bip-0380.mediawiki#checksum */
export const descriptorChecksum = (body: string): string => {
  let state = 1n;
  const feed = (symbol: number) => {
    const top = Number(state >> 35n);
    state = ((state & 0x7ffffffffn) << 5n) ^ BigInt(symbol);
    GENERATORS.forEach((generator, bit) => {
      if (top & (1 << bit)) state ^= generator;
    });
  };
  // the high bits of every three characters make one more symbol
  let group = 0;
  for (let i = 0; i < body.length; i++) {
    const position = INPUT.indexOf(body[i]);
    if (position < 0) return '';
    feed(position & 31);
    group = group * 3 + (position >> 5);
    if (i % 3 === 2 || i === body.length - 1) {
      feed(group);
      group = 0;
    }
  }
  for (let i = 0; i < 8; i++) feed(0);
  state ^= 1n;
  return [7, 6, 5, 4, 3, 2, 1, 0].map(i => OUTPUT[Number((state >> BigInt(i * 5)) & 31n)]).join('');
};

/** A descriptor may come without a checksum, but a wrong one means it was damaged on the way. */
export const isDescriptorDamaged = (text: string): boolean =>
  text.split(/\s*\n\s*/).some(line => {
    const m = line.trim().match(/^([a-z]+\(.+\))#([a-z0-9]{8})$/);
    return !!m && descriptorChecksum(m[1]) !== m[2];
  });

/** We always derive 0/* and 1/* from the key: a descriptor with any other branch is of a wallet with other addresses. */
export const isUsualBranch = (key: string): boolean => {
  const suffix = key.replace(/[()]/g, '').split('#')[0].trim().split('/').slice(1).join('/');
  return ['', '0/*', '1/*', '<0;1>/*', '**'].includes(suffix);
};
