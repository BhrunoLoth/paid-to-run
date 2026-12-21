# Shared helpers for the testnet scripts. Source it; don't run it.
# Needs the Stellar CLI (30.0.1+) on PATH and network access to testnet.
set -Eeuo pipefail
shopt -s inherit_errexit

NET=${NET:-testnet}
CODE=${CODE:-PTRUSD}
WASM=target/wasm32v1-none/release/agreement.wasm

log() { printf '\n== %s\n' "$*" >&2; }

# field <file.json> <key>: the first string value of "key" in a deployments file,
# without needing jq.
field() { grep -oE "\"$2\": *\"[^\"]+\"" "$1" | head -n 1 | cut -d'"' -f4; }

# Runs stellar with --network placed before any "--" (after it, flags would be
# read as contract arguments). Prints the last line of stdout, unquoted.
st() {
  local args=() seen=0 x
  for x in "$@"; do
    if [[ $x == -- && $seen == 0 ]]; then args+=(--network "$NET" --); seen=1
    else args+=("$x"); fi
  done
  [[ $seen == 0 ]] && args+=(--network "$NET")
  stellar "${args[@]}" 2>/dev/null | tail -n 1 | tr -d '"'
}

# Extracts the transaction hash from CLI output. The CLI 30.x prints it as
# "Signing transaction: <hash>" and in the stellar.expert link ".../tx/<hash>";
# it never prints the words "transaction hash".
txhash() { grep -oE '(Signing transaction: |/tx/)[0-9a-f]{64}' | grep -oE '[0-9a-f]{64}' | tail -n 1 || true; }

# Sends a contract call as a transaction and prints its hash.
#   tx <source-identity> <contract-id> <fn> [args...]
tx() {
  local src=$1 id=$2; shift 2
  local out
  out=$(stellar contract invoke --id "$id" --source "$src" --network "$NET" --send=yes -- "$@" 2>&1) || {
    echo "$out" >&2; return 1; }
  local h
  h=$(txhash <<<"$out")
  if [[ -z $h ]]; then
    echo "$out" >&2
    echo "no transaction hash in the CLI output for: $*" >&2
    return 1
  fi
  echo "$h"
}

# Read-only call (simulated, no transaction). Keeps the output as JSON (quotes
# intact), so it can be written straight into deployments/*.json.
view() {
  local id=$1; shift
  stellar contract invoke --id "$id" --source ptr-client --network "$NET" -- "$@" 2>/dev/null | tail -n 1
}

ensure_key() {
  if stellar keys address "$1" >/dev/null 2>&1; then
    stellar keys fund "$1" --network "$NET" >/dev/null 2>&1 || true
  else
    stellar keys generate "$1" --network "$NET" --fund >/dev/null
  fi
  stellar keys address "$1"
}

# Creates ptr-vendor, ptr-client, ptr-issuer, the demo token, trustlines, and
# mints 1000 tokens to the client. Sets VENDOR CLIENT ISSUER TOKEN.
setup_parties() {
  log "Accounts (XLM for fees from friendbot)"
  VENDOR=$(ensure_key ptr-vendor)
  CLIENT=$(ensure_key ptr-client)
  ISSUER=$(ensure_key ptr-issuer)
  echo "vendor $VENDOR" >&2; echo "client $CLIENT" >&2

  # ASSET=CODE:ISSUER uses an asset that already exists (e.g. Circle's testnet
  # USDC) instead of issuing the demo token. Nothing is minted: the client
  # must already hold enough of it.
  if [[ -n ${ASSET:-} ]]; then
    log "Existing asset $ASSET"
    TOKEN=$(st contract id asset --asset "$ASSET")
    for who in ptr-client ptr-vendor; do
      stellar tx new change-trust --source "$who" --line "$ASSET" --network "$NET" >/dev/null 2>&1 || true
    done
    local have
    have=$(st contract invoke --id "$TOKEN" --source ptr-client -- balance --id "$CLIENT")
    echo "token $TOKEN; the client holds ${have:-?} base units" >&2
    if [[ -n ${NEEDS:-} ]] && ! [[ ${have:-0} =~ ^[0-9]+$ && $have -ge $NEEDS ]]; then
      echo "the client needs at least $NEEDS base units of $ASSET to run this case" >&2
      return 1
    fi
    return 0
  fi

  log "Demo dollar token $CODE (7 decimals)"
  local asset="$CODE:$ISSUER"
  stellar contract asset deploy --asset "$asset" --source ptr-issuer --network "$NET" >/dev/null 2>&1 || true
  TOKEN=$(st contract id asset --asset "$asset")
  for who in ptr-client ptr-vendor; do
    stellar tx new change-trust --source "$who" --line "$asset" --network "$NET" >/dev/null 2>&1 || true
  done
  stellar contract invoke --id "$TOKEN" --source ptr-issuer --network "$NET" -- \
    mint --to "$CLIENT" --amount 10000000000 >/dev/null
  echo "token $TOKEN (1000 $CODE minted to the client)" >&2
}

build() {
  log "Build"
  stellar contract build --package agreement >/dev/null
  WASM_SHA=$(sha256sum "$WASM" | cut -d' ' -f1)
  echo "wasm sha256 $WASM_SHA" >&2
}

# deploy_agreement <terms-json>  -> sets AGREEMENT and TX_DEPLOY
deploy_agreement() {
  local out
  out=$(stellar contract deploy --wasm "$WASM" --source ptr-vendor --network "$NET" -- \
    --vendor "$VENDOR" --client "$CLIENT" --token "$TOKEN" --terms "$1" 2>&1)
  AGREEMENT=$(grep -oE '\bC[A-Z2-7]{55}\b' <<<"$out" | tail -n 1)
  TX_DEPLOY=$(txhash <<<"$out")
  [[ -n $AGREEMENT ]] || { echo "$out" >&2; return 1; }
  echo "agreement $AGREEMENT" >&2
}

# A stable 32-byte id for a delivery, e.g. the sha256 of a release archive.
sha() { printf '%s' "$1" | sha256sum | cut -d' ' -f1; }
