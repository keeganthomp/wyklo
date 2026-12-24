#!/bin/sh
# Put the vault on Solana, or update the one that is there. The same command does both:
#
#   ./deploy.sh devnet
#
# If a multisig such as Squads holds the upgrade key, this uploads the new version for its members to approve.
# To give a multisig the key, add its address: MULTISIG=<Squads vault address> ./deploy.sh devnet
#
# Pays and signs with the Solana CLI's own keypair. Set SOLANA_RPC_URL to use another RPC.
set -eu
cd "$(dirname "$0")"

network=${1:-}
case $network in
  devnet) url=${SOLANA_RPC_URL:-https://api.devnet.solana.com} lakefile=lakefile.devnet.toml ;;
  mainnet) url=${SOLANA_RPC_URL:-https://api.mainnet-beta.solana.com} lakefile=lakefile.toml ;;
  *) echo "Usage: ./deploy.sh devnet|mainnet" >&2 && exit 1 ;;
esac
multisig=${MULTISIG:-}
address=networks/$network/program
build=build/$network
code=$build/vault.so

stop() { echo "$*" >&2 && exit 1; }
cli() { solana --url "$url" "$@"; }
fact() { cli program show "$program" | sed -n "s/^$1: \([^ ]*\).*/\1/p"; }

[ -z "$multisig" ] || check_multisig=$(cli account "$multisig" 2>/dev/null | sed -n 's/^Owner: //p')
# A Squads multisig has two addresses. Only its vault can approve an upgrade, and giving the key to the other
# one would lose it for good.
[ -z "$multisig" ] || [ "$check_multisig" = 11111111111111111111111111111111 ] ||
  stop "$multisig is not a wallet or a Squads vault. Copy the vault's address, not the multisig's, and send it a little SOL."

if [ "$network" = mainnet ]; then
  [ -f "$address" ] || [ -n "$multisig" ] || stop "On mainnet a multisig must hold the upgrade key. Set MULTISIG."
  printf 'No one outside the project has audited the vault. Type "mainnet" to go on: '
  read -r answer && [ "$answer" = mainnet ] || stop "Stopped."
fi

mkdir -p "$build"
lake --file="$lakefile" build Vault Vault.Proofs
# The compiler looks in the current folder's .lake first, which has mainnet's build, so run it from elsewhere.
lake --file="$lakefile" build lean-svm
(cd "$build" && lake --dir=../.. --file="$lakefile" env \
  ../../.lake/packages/lean-svm/.lake/build/bin/lean-svm build Vault Vault.entrypoint -o vault.so --certify)
size=$(wc -c <"$code" | tr -d ' ')

if [ ! -f "$address" ]; then
  # The new program's keypair is only needed once, to claim its address.
  [ -f "$build/program.json" ] || solana-keygen new --silent --no-bip39-passphrase --outfile "$build/program.json"
  # Twice the room it needs, so that it can grow without asking a multisig first.
  cli program deploy "$code" --use-rpc --program-id "$build/program.json" --max-len $((size * 2))
  program=$(solana-keygen pubkey "$build/program.json")
  echo "$program" >"$address"
  rm "$build/program.json"
else
  program=$(cat "$address")
  authority=$(fact Authority)
  cli program dump "$program" "$build/live.so" >/dev/null
  if cmp -s -n "$size" "$code" "$build/live.so"; then
    echo "$program is already up to date."
  elif [ "$authority" = "$(cli address)" ]; then
    cli program deploy "$code" --use-rpc --program-id "$program"
  elif [ "$authority" = none ]; then
    stop "$program is locked. No one can change it."
  else
    # An upgrade leaves a program exactly the room it needs. Anyone can add more, 10 KB at the least.
    more=$((size - $(fact 'Data Length')))
    [ "$more" -le 0 ] || cli program extend "$program" "$((more > 10240 ? more : 10240))"
    buffer=$(cli program write-buffer "$code" --use-rpc | sed -n 's/^Buffer: //p')
    cli program set-buffer-authority "$buffer" --new-buffer-authority "$authority" >/dev/null
    cat <<MESSAGE

Uploaded. $authority has to approve it.

In Squads, open Developers, then Programs, and add an upgrade:
  Program  $program
  Buffer   $buffer
  Refund   $(cli address)
Or, if that is a wallet: solana --url $url program upgrade $buffer $program

Members can check what they are approving. Both of these should print the same code:
  shasum -a 256 programs/vault/$code
  solana --url $url program dump $buffer check.so && shasum -a 256 check.so
MESSAGE
    exit
  fi
fi

if [ -n "$multisig" ] && [ "$(fact Authority)" != "$multisig" ]; then
  cli program set-upgrade-authority "$program" --new-upgrade-authority "$multisig" \
    --skip-new-upgrade-authority-signer-check
fi
echo "Vault on $network: $program, upgraded by $(fact Authority)"
