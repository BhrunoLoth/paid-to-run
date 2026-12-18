#!/usr/bin/env bash
# Deploys the live-demo agreement on Stellar testnet, from scratch, with fresh
# funded accounts and a demo dollar token. Short timers so that the states
# change while you watch:
#   milestone 0  "inventory"  300 PTRUSD  due in DUE0 s (default 180), grace GRACE0 s (180)
#   milestone 1  "reports"    400 PTRUSD  due in 7 days, grace 3 days
# The client accepts the terms. Nothing is deposited: drive the demo by hand
# (commands printed at the end) or from the web demo.
# Writes deployments/local/testnet.json (RECORD=1 writes the versioned
# deployments/testnet.json instead, for the agreements the README links to).
cd "$(dirname "$0")/.."
source scripts/lib.sh

DUE0=${DUE0:-180}
GRACE0=${GRACE0:-180}

setup_parties
build

log "Vendor proposes the agreement"
NOW=$(date +%s)
deploy_agreement "$(cat <<JSON
[{"module":"inventory","amount":"3000000000","due":$((NOW + DUE0)),"grace":$GRACE0,"deliver_by":$((NOW + 2*86400)),"review":120},
 {"module":"reports","amount":"4000000000","due":$((NOW + 7*86400)),"grace":$((3*86400)),"deliver_by":$((NOW + 10*86400)),"review":$((2*86400))}]
JSON
)"

log "Client accepts the terms"
TX_ACCEPT=$(tx ptr-client "$AGREEMENT" accept --token "$TOKEN" --total 7000000000)
for m in inventory reports; do echo "$m: $(view "$AGREEMENT" access --module $m)" >&2; done

OUT=deployments/testnet.json
[[ ${RECORD:-0} == 1 ]] || OUT=deployments/local/testnet.json
mkdir -p "$(dirname "$OUT")"
cat > "$OUT" <<JSON
{
  "network": "$NET",
  "purpose": "live demo, short timers",
  "deployed_at": $NOW,
  "agreement": "$AGREEMENT",
  "token": "$TOKEN",
  "vendor": "$VENDOR",
  "client": "$CLIENT",
  "wasm_sha256": "$WASM_SHA",
  "tx": { "deploy": "$TX_DEPLOY", "accept": "$TX_ACCEPT" }
}
JSON

cat <<TXT

Done: $OUT. inventory falls to grace in ${DUE0}s and to read-only $((DUE0 + GRACE0))s from now.
  stellar contract invoke --id $AGREEMENT --source ptr-client --network $NET -- access --module inventory
  stellar contract invoke --id $AGREEMENT --source ptr-client --network $NET -- deposit --from $CLIENT --index 0
  stellar contract invoke --id $AGREEMENT --source ptr-vendor --network $NET -- deliver --index 0 --hash $(sha demo-inventory-v1)
  stellar contract invoke --id $AGREEMENT --source ptr-client --network $NET -- approve --index 0 --deliverable $(sha demo-inventory-v1)
  stellar contract invoke --id $AGREEMENT --source ptr-client --network $NET -- dispute --index 0
TXT
