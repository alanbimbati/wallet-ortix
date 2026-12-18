#!/bin/sh
# Regtest network for ortix-lnd*.test.ts: bitcoind serving compact filters, and an LND playing the well connected node.
docker rm -f ortix-btc ortix-lnd >/dev/null 2>&1
[ "$1" = "down" ] && { docker network rm ortix-rt; exit 0; }
docker network create ortix-rt >/dev/null 2>&1
docker run -d --name ortix-btc --network ortix-rt -p 127.0.0.1:19444:18444 ruimarinho/bitcoin-core:24 -regtest -server -txindex=1 \
  -blockfilterindex=1 -peerblockfilters=1 -rpcuser=u -rpcpassword=p -rpcallowip=0.0.0.0/0 -rpcbind=0.0.0.0 -fallbackfee=0.00005 \
  -zmqpubrawblock=tcp://0.0.0.0:28332 -zmqpubrawtx=tcp://0.0.0.0:28333 -listen=1 -bind=0.0.0.0
sleep 4
cli="docker exec ortix-btc bitcoin-cli -regtest -rpcuser=u -rpcpassword=p"
$cli createwallet m >/dev/null
$cli -generate 110 >/dev/null
docker run -d --name ortix-lnd --network ortix-rt -p 127.0.0.1:19735:9735 lightninglabs/lnd:v0.20.0-beta --noseedbackup --bitcoin.active \
  --bitcoin.regtest --bitcoin.node=bitcoind --bitcoind.rpchost=ortix-btc:18443 --bitcoind.rpcuser=u --bitcoind.rpcpass=p \
  --bitcoind.zmqpubrawblock=tcp://ortix-btc:28332 --bitcoind.zmqpubrawtx=tcp://ortix-btc:28333 --minchansize=100000 --alias=remote --listen=0.0.0.0:9735
sleep 12
docker exec ortix-lnd lncli --network=regtest getinfo | grep -E 'identity|synced_to_chain'
