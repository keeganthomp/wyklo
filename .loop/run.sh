#!/bin/bash
# Waits for both throwaway wallets to have devnet SOL, then plays every case, one after another.
cd "$(dirname "$0")"; D=https://api.devnet.solana.com
for k in a b; do W=$(node key.mjs $k.key)
  for i in $(seq 360); do
    N=$(curl -s $D -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getBalance\",\"params\":[\"$W\"]}" | sed -E 's/.*"value":([0-9]+).*/\1/')
    [ "${N:-0}" -ge 20000000 ] 2>/dev/null && break; sleep 15
  done
  [ "${N:-0}" -ge 20000000 ] 2>/dev/null || { echo "NO SOL in $W"; exit 1; }
done
echo "== no SOL"; CASES=./cases3.cjs SHOTS=shots/3 node loop.cjs c.key
echo "== main"; SHOTS=shots/1 node loop.cjs a.key
sleep 12; echo "== second"; CASES=./cases2.cjs SHOTS=shots/2 node loop.cjs b.key
echo "== end"
