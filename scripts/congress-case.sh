#!/usr/bin/env bash
# Replays the real case behind this project on testnet, in about 3 minutes:
# a two-day congress live stream, delivered in full, paid in part.
#   milestone 0  "stream"   delivered, deposited, approved (by hash) -> vendor paid, module perpetual
#   milestone 1  "support"  delivered, never deposited     -> read-only after grace
# Real timers (60 s to pay, 60 s grace), no backdated dates.
# Amounts follow the real job in dollars of the demo token (4 + 3).
# With ASSET=CODE:ISSUER it runs on an asset that already exists instead of the
# demo token (the client must hold 4.0000000 of it), e.g. Circle's testnet USDC:
#   ASSET=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 ./scripts/congress-case.sh
# and writes testnet-congress-usdc.json instead.
# Writes deployments/local/testnet-congress.json (RECORD=1 writes the versioned
# deployments/testnet-congress.json instead, for the agreements the README links to).
cd "$(dirname "$0")/.."
source scripts/lib.sh

NEEDS=40000000 # the one deposit this case makes
setup_parties
build

log "Vendor proposes"
NOW=$(date +%s)
DUE=$((NOW + 60)); GRACE=60
deploy_agreement "$(cat <<JSON
[{"module":"stream","amount":"40000000","due":$DUE,"grace":$GRACE,"deliver_by":$((NOW + 86400)),"review":60},
 {"module":"support","amount":"30000000","due":$DUE,"grace":$GRACE,"deliver_by":$((NOW + 86400)),"review":60}]
JSON
)"

log "Client accepts, vendor delivers both stages"
TX_ACCEPT=$(tx ptr-client "$AGREEMENT" accept --token "$TOKEN" --total 70000000)
H0=$(sha congress-stream-26h); H1=$(sha congress-speaker-support)
TX_DELIVER0=$(tx ptr-vendor "$AGREEMENT" deliver --index 0 --hash "$H0")
TX_DELIVER1=$(tx ptr-vendor "$AGREEMENT" deliver --index 1 --hash "$H1")

log "Client pays the first stage only"
TX_DEPOSIT0=$(tx ptr-client "$AGREEMENT" deposit --from "$CLIENT" --index 0)
TX_APPROVE0=$(tx ptr-client "$AGREEMENT" approve --index 0 --deliverable "$H0")

log "Waiting for the due date and the grace period to pass (~2 min)"
while (( $(date +%s) <= DUE + GRACE + 5 )); do sleep 10; printf '.' >&2; done; echo >&2

STREAM=$(view "$AGREEMENT" access --module stream)
SUPPORT=$(view "$AGREEMENT" access --module support)
echo "stream:  $STREAM" >&2
echo "support: $SUPPORT" >&2

CODE_OF_ASSET=${ASSET:-}; CODE_OF_ASSET=${CODE_OF_ASSET%%:*}
NAME=testnet-congress${ASSET:+-${CODE_OF_ASSET,,}}.json
OUT=deployments/$NAME
[[ ${RECORD:-0} == 1 ]] || OUT=deployments/local/$NAME
mkdir -p "$(dirname "$OUT")"
cat > "$OUT" <<JSON
{
  "network": "$NET",
  "case": "Congress live stream: both stages delivered, only the first paid",
  "deployed_at": $NOW,
  "agreement": "$AGREEMENT",
  "token": "$TOKEN",
  "asset": "${ASSET:-$CODE:$ISSUER}",
  "vendor": "$VENDOR",
  "client": "$CLIENT",
  "wasm_sha256": "$WASM_SHA",
  "deliverables": { "stream": "$H0", "support": "$H1" },
  "tx": {
    "deploy": "$TX_DEPLOY", "accept": "$TX_ACCEPT",
    "deliver_0": "$TX_DELIVER0", "deliver_1": "$TX_DELIVER1",
    "deposit_0": "$TX_DEPOSIT0", "approve_0": "$TX_APPROVE0"
  },
  "access_after_grace": { "stream": $STREAM, "support": $SUPPORT }
}
JSON
echo "Done: $OUT" >&2
echo "Check it any time: (cd sdk && npm ci && npm run build && node dist/cli.js status $AGREEMENT stream support --network $NET)" >&2
