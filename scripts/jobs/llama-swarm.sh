#!/usr/bin/env bash
# The llama.cpp leg of the Qwen3.8-27B campaign, as one HF Job on one GPU.
# Runs in ghcr.io/ggml-org/llama.cpp:server-cuda, which has /app/llama-server and python3 but no
# git, Node or npm: the script installs git and Node 22. It serves the GGUF with llama-server, runs
# the campaign steps against it, and writes everything to $OUT. See docs/llama-cpp.md.
#
# Inputs (env): SRC (read-only pi-swarm checkout, default /src), OUT (writable, default /out),
# STEPS (comma-separated, default smoke,race,e2e), GGUF (default unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M),
# TRIALS (10), RACE_MINUTES (60), RACE_WORKERS (3), CTX (327680 tokens shared by SLOTS=5 parallel
# slots, 64k each), USD_PER_HOUR (the flavor's price, 2.50 for a100-large), E2E_TIMEOUT_MIN (45),
# PI_SWARM_COMMIT (the exported commit, recorded in results).
# HF_TOKEN is optional (rate limits only; the GGUF repo is public).
set -euo pipefail

SRC=${SRC:-/src}
OUT=${OUT:-/out}
GGUF=${GGUF:-unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M}
STEPS=${STEPS:-smoke,race,e2e}
TRIALS=${TRIALS:-10}
RACE_MINUTES=${RACE_MINUTES:-60}
RACE_WORKERS=${RACE_WORKERS:-3}
CTX=${CTX:-327680}
SLOTS=${SLOTS:-5}
USD_PER_HOUR=${USD_PER_HOUR:-2.50}
E2E_TIMEOUT_MIN=${E2E_TIMEOUT_MIN:-45}
NODE_VERSION=22.19.0

START=$(date +%s)
RUN="$OUT/llama-cpp-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$RUN"
exec > >(tee -a "$RUN/job.log") 2>&1
step() { echo "[$(date -u +%H:%M:%S)] $*"; }

step "tools: git, Node $NODE_VERSION, Python with pytest"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git curl xz-utils ca-certificates >/dev/null
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" | tar -xJ -C /opt
export PATH="/opt/node-v$NODE_VERSION-linux-x64/bin:$PATH"
curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/opt/uv sh >/dev/null
/opt/uv/uv venv -q --python 3.12 /opt/venv
/opt/uv/uv pip install -q --python /opt/venv/bin/python pytest

step "llama-server: $GGUF, ctx $CTX over $SLOTS slots"
/app/llama-server --version 2>&1 | tee "$RUN/llama-server-version.txt" || true
/app/llama-server -hf "$GGUF" --alias qwen3.8-27b --jinja -ngl 999 -c "$CTX" -np "$SLOTS" \
	--host 127.0.0.1 --port 8080 --metrics >"$RUN/llama-server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT

step "pi-swarm: copy $SRC and npm ci"
cp -r "$SRC" /work
cd /work
npm ci --no-audit --no-fund --loglevel=error
export PI_CODING_AGENT_DIR=/tmp/pi-agent PI_OFFLINE=1
mkdir -p "$PI_CODING_AGENT_DIR"
cp docs/llama-cpp.models.json "$PI_CODING_AGENT_DIR/models.json"
git config --global user.email swarm-bench@example.com
git config --global user.name swarm-bench

step "waiting for the model to download and load"
for _ in $(seq 1 360); do
	curl -sf http://127.0.0.1:8080/health >/dev/null && break
	kill -0 $SERVER 2>/dev/null || { tail -50 "$RUN/llama-server.log"; exit 1; }
	sleep 5
done
curl -sf http://127.0.0.1:8080/health >/dev/null || { step "server not ready after 30 min"; exit 1; }
nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv | tee "$RUN/gpu.csv"
READY=$(date +%s)

TS="node --experimental-transform-types --no-warnings"
LLAMA=(--provider llamacpp --model qwen3.8-27b --usd-per-hour "$USD_PER_HOUR")
has() { [[ ",$STEPS," == *",$1,"* ]]; }
if has smoke; then
	step "smoke: $TRIALS trials"
	$TS bench/smoke.ts "${LLAMA[@]}" --trials "$TRIALS" --out "$RUN" || step "smoke exited with $?"
fi
if has race; then
	for mode in solo swarm; do
		step "race: $mode, $RACE_MINUTES min"
		$TS bench/race.ts "${LLAMA[@]}" --mode "$mode" --task coreutils --minutes "$RACE_MINUTES" \
			--workers "$RACE_WORKERS" --out "$RUN" || step "race $mode exited with $?"
	done
fi
if has e2e; then
	step "end to end: gguf-peek"
	$TS bench/e2e.ts "${LLAMA[@]}" --out "$RUN" --timeout "$E2E_TIMEOUT_MIN" --python /opt/venv/bin/python ||
		step "e2e exited with $?"
fi

END=$(date +%s)
cat >"$RUN/job.json" <<EOF
{
	"gguf": "$GGUF",
	"ctx": $CTX,
	"slots": $SLOTS,
	"usdPerHour": $USD_PER_HOUR,
	"setupS": $((READY - START)),
	"benchS": $((END - READY)),
	"totalS": $((END - START)),
	"jobCostUsd": $(awk "BEGIN { printf \"%.4f\", ($END - $START) / 3600 * $USD_PER_HOUR }")
}
EOF
step "done: $RUN"
cat "$RUN/job.json"
