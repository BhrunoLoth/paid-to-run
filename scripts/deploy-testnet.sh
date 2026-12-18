#!/usr/bin/env bash
# Deploys a demo agreement on Stellar testnet, from scratch, with fresh
# funded accounts. Needs only the Stellar CLI (30.0.1+) and network access.
#
#   ./scripts/deploy-testnet.sh
#
# Creates three local identities (ptr-vendor, ptr-client, ptr-issuer), a demo
# dollar token (PTRUSD, issued by ptr-issuer, 7 decimals), and one agreement:
#   milestone 0  module "inventory"  300 PTRUSD  due in DUE0 s, grace GRACE0 s
#   milestone 1  module "reports"    400 PTRUSD  due in 7 days, grace 3 days
# The client accepts the terms. Nothing is paid: run demo steps by hand.
# Writes the IDs to deployments/testnet.json.
set -Eeuo pipefail
shopt -s inherit_errexit

NET=testnet
DUE0=${DUE0:-180}
GRACE0=${GRACE0:-180}
CODE=PTRUSD
cd "$(dirname "$0")/.."

log() { printf '\n== %s\n' "$*"; }
# Runs stellar with --network placed before any "--" (after it, flags would
# be read as contract arguments) and prints the last line of output.
st() {
  local args=() seen=0 x
  for x in "$@"; do
    if [[ $x == -- && $seen == 0 ]]; then args+=(--network "$NET" --); seen=1
    else args+=("$x"); fi
  done
  [[ $seen == 0 ]] && args+=(--network "$NET")
  stellar "${args[@]}" 2>/dev/null | tail -n 1 | tr -d '"'
}

ensure_key() {
  if stellar keys address "$1" >/dev/null 2>&1; then
    stellar keys fund "$1" --network "$NET" >/dev/null 2>&1 || true
  else
    stellar keys generate "$1" --network "$NET" --fund >/dev/null
  fi
  stellar keys address "$1"
}

log "Accounts (funded by friendbot)"
VENDOR=$(ensure_key ptr-vendor)
CLIENT=$(ensure_key ptr-client)
ISSUER=$(ensure_key ptr-issuer)
echo "vendor $VENDOR"; echo "client $CLIENT"; echo "issuer $ISSUER"

log "Demo token $CODE"
ASSET="$CODE:$ISSUER"
stellar contract asset deploy --asset "$ASSET" --source ptr-issuer --network "$NET" >/dev/null 2>&1 || true
TOKEN=$(st contract id asset --asset "$ASSET")
echo "token $TOKEN"
for who in ptr-client ptr-vendor; do  # the vendor needs a trustline to be paid
  stellar tx new change-trust --source "$who" --line "$ASSET" --network "$NET" >/dev/null 2>&1 || true
done
stellar contract invoke --id "$TOKEN" --source ptr-issuer --network "$NET" -- \
  mint --to "$CLIENT" --amount 10000000000 >/dev/null
echo "minted 1000 $CODE to client"

log "Build"
stellar contract build --package agreement >/dev/null
WASM=target/wasm32v1-none/release/agreement.wasm
echo "wasm sha256 $(sha256sum "$WASM" | cut -d' ' -f1)"

log "Agreement (vendor proposes)"
NOW=$(date +%s)
TERMS=$(cat <<JSON
[{"module":"inventory","amount":"3000000000","due":$((NOW + DUE0)),"grace":$GRACE0},
 {"module":"reports","amount":"4000000000","due":$((NOW + 7*86400)),"grace":$((3*86400))}]
JSON
)
AGREEMENT=$(st contract deploy --wasm "$WASM" --source ptr-vendor -- \
  --vendor "$VENDOR" --client "$CLIENT" --token "$TOKEN" --terms "$TERMS")
echo "agreement $AGREEMENT"

log "Client accepts the terms"
stellar contract invoke --id "$AGREEMENT" --source ptr-client --network "$NET" -- accept >/dev/null
echo "accepted: $(st contract invoke --id "$AGREEMENT" --source ptr-client -- accepted)"

log "Access right now"
for m in inventory reports; do
  echo "$m: $(st contract invoke --id "$AGREEMENT" --source ptr-client -- access --module $m)"
done

mkdir -p deployments
cat > deployments/testnet.json <<JSON
{
  "network": "testnet",
  "deployed_at": $NOW,
  "agreement": "$AGREEMENT",
  "token": "$TOKEN",
  "vendor": "$VENDOR",
  "client": "$CLIENT",
  "wasm_sha256": "$(sha256sum "$WASM" | cut -d' ' -f1)"
}
JSON

cat <<TXT

Done. deployments/testnet.json has the IDs.
Next, by hand (inventory falls to grace in ${DUE0}s and to read-only $((DUE0 + GRACE0))s from now):
  stellar contract invoke --id $AGREEMENT --source ptr-client --network $NET -- access --module inventory
  stellar contract invoke --id $AGREEMENT --source ptr-client --network $NET -- pay --index 0
TXT
