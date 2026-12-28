#!/usr/bin/env bash
# On-chain software that follows the payment, on testnet, in about a minute.
# Deploys the example `points` contract (contracts/points) twice against an
# agreement that already exists, by default the congress case recorded in
# deployments/testnet-congress.json:
#   one follows module "stream"  (paid in full)      -> award works, and the contract stops asking
#   one follows module "support" (unpaid, read-only) -> award fails with Error(Contract, #402); balance still reads
# The agreement is not touched and doesn't know these contracts exist.
# Writes deployments/local/testnet-points.json (RECORD=1 writes the versioned
# deployments/testnet-points.json instead).
cd "$(dirname "$0")/.."
source scripts/lib.sh

AGREEMENT=${AGREEMENT:-$(field deployments/testnet-congress.json agreement)}
PAID=${PAID:-stream}
UNPAID=${UNPAID:-support}
PWASM=target/wasm32v1-none/release/points.wasm

log "Accounts"
OPERATOR=$(ensure_key ptr-client)     # the client's business awards the points
CUSTOMER=$(ensure_key ptr-customer)   # any address: a customer who earns them
echo "operator $OPERATOR" >&2

log "Build"
stellar contract build --package points >/dev/null
PWASM_SHA=$(sha256sum "$PWASM" | cut -d' ' -f1)
echo "points wasm sha256 $PWASM_SHA" >&2

# deploy_points <module> -> sets ID and TX
deploy_points() {
  local out
  out=$(stellar contract deploy --wasm "$PWASM" --source ptr-client --network "$NET" -- \
    --agreement "$AGREEMENT" --module "$1" --operator "$OPERATOR" 2>&1)
  ID=$(grep -oE '\bC[A-Z2-7]{55}\b' <<<"$out" | tail -n 1)
  TX=$(txhash <<<"$out")
  [[ -n $ID && $ID != "$AGREEMENT" ]] || { echo "$out" >&2; return 1; }
  echo "points for \"$1\": $ID" >&2
}

log "Agreement $AGREEMENT says"
echo "$PAID:   $(view "$AGREEMENT" access --module "$PAID")" >&2
echo "$UNPAID: $(view "$AGREEMENT" access --module "$UNPAID")" >&2

log "Module paid in full: writes work, and the first one cuts the cord"
deploy_points "$PAID"; PAID_ID=$ID; PAID_DEPLOY=$TX
PAID_BEFORE=$(view "$PAID_ID" paid_for_good)
PAID_AWARD=$(tx ptr-client "$PAID_ID" award --customer "$CUSTOMER" --points 10)
PAID_AFTER=$(view "$PAID_ID" paid_for_good)
PAID_BALANCE=$(view "$PAID_ID" balance --customer "$CUSTOMER")
echo "paid_for_good before the first write: $PAID_BEFORE, after: $PAID_AFTER; balance $PAID_BALANCE" >&2

log "Module unpaid past its grace period: writes are refused, reads work"
deploy_points "$UNPAID"; UNPAID_ID=$ID; UNPAID_DEPLOY=$TX
UNPAID_CAN_WRITE=$(view "$UNPAID_ID" can_write)
if out=$(stellar contract invoke --id "$UNPAID_ID" --source ptr-client --network "$NET" --send=yes -- \
  award --customer "$CUSTOMER" --points 10 2>&1); then
  echo "$out" >&2
  echo "expected the award to be refused: is \"$UNPAID\" really read-only in this agreement?" >&2
  exit 1
fi
UNPAID_ERROR=$(grep -oE 'Error\(Contract, #[0-9]+\)' <<<"$out" | head -n 1 || true)
[[ -n $UNPAID_ERROR ]] || { echo "$out" >&2; echo "the award failed, but not with a contract error" >&2; exit 1; }
# Any other contract error would be a different failure, not the agreement's answer.
[[ $UNPAID_ERROR == "Error(Contract, #402)" ]] || { echo "$out" >&2; echo "the award was refused with $UNPAID_ERROR, not with PaymentRequired (#402)" >&2; exit 1; }
UNPAID_BALANCE=$(view "$UNPAID_ID" balance --customer "$CUSTOMER")
[[ $UNPAID_CAN_WRITE == false ]] || { echo "can_write answered $UNPAID_CAN_WRITE for a read-only module, expected false" >&2; exit 1; }
[[ ${UNPAID_BALANCE//\"/} == 0 ]] || { echo "the refused award changed the balance: $UNPAID_BALANCE" >&2; exit 1; }
echo "can_write: $UNPAID_CAN_WRITE; award: $UNPAID_ERROR; balance still reads: $UNPAID_BALANCE" >&2

OUT=deployments/testnet-points.json
[[ ${RECORD:-0} == 1 ]] || OUT=deployments/local/testnet-points.json
mkdir -p "$(dirname "$OUT")"
cat > "$OUT" <<JSON
{
  "network": "$NET",
  "case": "Example: a Soroban contract whose writes follow the agreement (contracts/points)",
  "deployed_at": $(date +%s),
  "agreement": "$AGREEMENT",
  "points_wasm_sha256": "$PWASM_SHA",
  "operator": "$OPERATOR",
  "customer": "$CUSTOMER",
  "paid": {
    "module": "$PAID", "contract": "$PAID_ID",
    "paid_for_good_before_first_write": $PAID_BEFORE, "paid_for_good_after": $PAID_AFTER, "balance": $PAID_BALANCE,
    "tx": { "deploy": "$PAID_DEPLOY", "award": "$PAID_AWARD" }
  },
  "unpaid": {
    "module": "$UNPAID", "contract": "$UNPAID_ID",
    "can_write": $UNPAID_CAN_WRITE, "award_error": "$UNPAID_ERROR", "balance": $UNPAID_BALANCE,
    "tx": { "deploy": "$UNPAID_DEPLOY" }
  }
}
JSON
echo "Done: $OUT" >&2
echo "Check it any time, with any funded testnet identity:" >&2
echo "  stellar contract invoke --id $UNPAID_ID --source <you> --network $NET -- can_write    # false" >&2
echo "  stellar contract invoke --id $PAID_ID --source <you> --network $NET -- paid_for_good  # true" >&2
