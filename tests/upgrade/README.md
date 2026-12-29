# Upgrade test

Installs the new version over the old one on an emulator, with invented wallets and a regtest Lightning node, and compares
balances, addresses, channels and channel backup before and after. Then does the same around "Clear Cache on Next Launch",
with the old version as control. No real seeds, no mainnet funds.

```sh
git switch --detach <old tag>; tests/upgrade/build.sh /tmp/old.apk   # copy this directory there if it is missing
git switch -; tests/upgrade/build.sh /tmp/new.apk
./tests/integration/helpers/lnd-regtest.sh
tests/upgrade/run.py /tmp/old.apk /tmp/new.apk                       # emulator with adb root, x86_64
./tests/integration/helpers/lnd-regtest.sh down
```
