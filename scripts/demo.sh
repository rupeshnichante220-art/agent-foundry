#!/usr/bin/env bash
# One-command demo run (macOS / Linux / Git Bash): asks for anything not already set, then runs the factory
# on a throwaway copy of a small sample library. Tokens stay in this process only; nothing is written to disk.
#   bash scripts/demo.sh
set -euo pipefail
cd "$(dirname "$0")/.."

need() { # name, label, [secret]
  local name=$1 label=$2 secret=${3:-} v
  if [ -n "${!name:-}" ]; then echo "$name already set"; return; fi
  if [ -n "$secret" ]; then read -r -s -p "$label (hidden): " v; echo; else read -r -p "$label: " v; fi
  [ -n "$v" ] || { echo "$name is required" >&2; exit 1; }
  export "$name=$v"
}

need FACTORY_BASE_URL "Model base URL (ends in /v1)"
need FACTORY_MODEL "Model name"
need FACTORY_API_KEY "Model API key" secret
# optional status server; press Enter to skip
if [ -z "${FACTORY_REPORT_URL:-}" ]; then
  read -r -p "Status server events URL (optional, Enter to skip): " v || v=""
  if [ -n "$v" ]; then export FACTORY_REPORT_URL=$v; need FACTORY_TEAM_TOKEN "Status server token" secret; fi
fi

rm -rf work/slugify-demo
mkdir -p work
cp -R samples/js-strings work/slugify-demo
echo "Running on a fresh copy: work/slugify-demo"
node bin/run.js --repo work/slugify-demo --request "Add a slugify(str) function with tests" --no-watch
