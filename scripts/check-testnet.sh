#!/usr/bin/env bash
# Is testnet running the WASM this source builds to?
# For every agreement recorded in deployments/, downloads the code from the
# network and compares its sha256 with the recorded wasm_sha256 (which CI also
# compares with a fresh build). Needs only the Stellar CLI.
#
#   ./scripts/check-testnet.sh
#
# Exit 0: every agreement matches. Exit 1: one differs. Exit 3: testnet RPC
# could not be fetched after three tries (RPC down), so it was not compared.
set -euo pipefail
cd "$(dirname "$0")/.."
STELLAR="${STELLAR:-stellar}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

status=0
field() { grep -oE "\"$2\": *\"[^\"]+\"" "$1" | head -n 1 | cut -d'"' -f4; }

for file in deployments/testnet.json deployments/testnet-congress.json deployments/testnet-congress-usdc.json; do
  id=$(field "$file" agreement)
  want=$(field "$file" wasm_sha256)
  got=""
  for try in 1 2 3; do
    if "$STELLAR" contract fetch --id "$id" --network testnet -o "$tmp/$id.wasm" 2>"$tmp/err"; then
      got=$(sha256sum "$tmp/$id.wasm" | cut -d' ' -f1)
      break
    fi
    sleep $((try * 5))
  done
  if [ -z "$got" ]; then
    echo "NOT COMPARED  $id ($file): the code could not be fetched: $(tail -n 1 "$tmp/err")"
    [ "$status" -eq 0 ] && status=3
  elif [ "$got" = "$want" ]; then
    echo "MATCH         $id runs $got"
  else
    echo "DIFFERENT     $id runs $got, $file records $want"
    status=1
  fi
done
exit "$status"
