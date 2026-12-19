#!/usr/bin/env bash
set -euo pipefail

HOST="dadmin@10.0.30.111"
TAG="$(date -u +%Y%m%d-%H%M%S)"
MANIFEST="/home/dadmin/thirdlight-staging-p45/exports/garner@r4058/manifest.json"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
EXTRA_ARGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --manifest) MANIFEST="$2"; shift 2 ;;
    --) shift; EXTRA_ARGS+=("$@"); break ;;
    *) EXTRA_ARGS+=("$1"); shift ;;
  esac
done

mkdir -p "$HOME/.cache/thirdlight-tmp" "$HOME/.cache/thirdlight-voxel-bench/perf-loop/$TAG"
export TMPDIR="$HOME/.cache/thirdlight-tmp"

cd "$REPO_ROOT"
echo "=== [perf-loop] Rebuilding JS bundles locally -> dist/perf-loop-js ==="
node tools/voxel-bench/run.mjs perf-loop rebuild --manifest "$MANIFEST" --out dist/perf-loop-js --no-memory-cap

echo "=== [perf-loop] Syncing bundles and repo tools to $HOST ==="
rsync -a --delete dist/perf-loop-js/ "$HOST:~/perf-loop/exports/garner-run/js/"
rsync -a --exclude='node_modules' --exclude='dist' --exclude='.git' packages/ "$HOST:~/perf-loop/repo/packages/"
rsync -a --exclude='node_modules' --exclude='dist' --exclude='.git' tools/ "$HOST:~/perf-loop/repo/tools/"

echo "=== [perf-loop] Running tag=$TAG on $HOST ==="
ssh -o BatchMode=yes "$HOST" "
  set -euo pipefail
  export TMPDIR=\$HOME/perf-loop/tmp
  export PATH=\"\$HOME/.local/bin:\$PATH\"
  cd \$HOME/perf-loop/repo
  node tools/voxel-bench/run.mjs perf-loop run \
    --dir \$HOME/perf-loop/exports/garner-run \
    --routes-file \$HOME/perf-loop/routes.json \
    --out-dir \$HOME/perf-loop/runs/$TAG \
    --tag $TAG \
    --no-memory-cap \
    ${EXTRA_ARGS[*]:-}
"

echo "=== [perf-loop] Fetching summary and screenshots ==="
rsync -a "$HOST:~/perf-loop/runs/$TAG/" "$HOME/.cache/thirdlight-voxel-bench/perf-loop/$TAG/" \
  --include='summary.json' --include='summary.md' --include='shots/' --include='shots/*.png' --exclude='*'
echo "Saved local copy: $HOME/.cache/thirdlight-voxel-bench/perf-loop/$TAG"
