#!/usr/bin/env bash
# Launch an isolated per-tenant vLLM + LMCache instance for DDN Infinia Live Ops.
# Usage:
#   ./scripts/start_vllm_tenant.sh tenant_a 11010 /home/nwasim/models/Llama-3.1-8B-Instruct 0.88
#   ./scripts/start_vllm_tenant.sh tenant_b 11011 /home/nwasim/models/Llama-3.1-8B-Instruct 0.42
set -euo pipefail

TENANT_KEY="${1:-tenant_a}"
PORT="${2:-11010}"
MODEL_PATH="${3:-/home/nwasim/models/Llama-3.1-8B-Instruct}"
GPU_MEM="${4:-0.88}"
SERVED_NAME="${5:-meta-llama/Llama-3.1-8B-Instruct}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LMCACHE_YAML="${SCRIPT_DIR}/../backend/data/lmcache_${TENANT_KEY}.yaml"

# Isolation guardrail: never collide with KV Cache Observatory on port 11000
if curl -sf http://127.0.0.1:11000/health >/dev/null 2>&1; then
  echo "ERROR: Existing KV Cache Observatory vLLM is running on port 11000."
  echo "Stop it first with 'pm2 stop ddn-vllm' (and restart afterward with 'pm2 start ddn-vllm'),"
  echo "or run Live Ops on a dedicated GPU lab node."
  exit 1
fi

if [ ! -f "${LMCACHE_YAML}" ]; then
  echo "Generating isolated LMCache YAML via Live Ops API..."
  curl -sf "http://127.0.0.1:8010/api/workloads/${TENANT_KEY}/lmcache-config" >/dev/null
fi

# Auto-detect dynamo-env on lab nodes
if [ -x "/home/nwasim/dynamo-env/bin/python3" ]; then
  DYNAMO_BIN="/home/nwasim/dynamo-env/bin"
  export CUDA_HOME="/home/nwasim/dynamo-env/lib/python3.12/site-packages/nvidia/cu13"
  export PATH="$DYNAMO_BIN:$CUDA_HOME/bin:$PATH"
  export VIRTUAL_ENV="$DYNAMO_BIN/.."
  PYTHON_BIN="$DYNAMO_BIN/python3"
else
  PYTHON_BIN="python3"
fi

export PYTHONHASHSEED=0
export VLLM_WORKER_MULTIPROC_METHOD=fork
export VLLM_USE_FLASHINFER_SAMPLER=0
export LMCACHE_CONFIG_FILE="${LMCACHE_YAML}"

echo "Starting isolated Live Ops vLLM for ${TENANT_KEY} on port ${PORT}..."
echo "  Model:   ${MODEL_PATH} (served as ${SERVED_NAME})"
echo "  LMCache: ${LMCACHE_YAML}"

exec "$PYTHON_BIN" -m vllm.entrypoints.openai.api_server \
  --model "${MODEL_PATH}" \
  --served-model-name "${SERVED_NAME}" \
  --enable-prefix-caching \
  --enforce-eager \
  --port "${PORT}" \
  --max-model-len 8192 \
  --gpu-memory-utilization "${GPU_MEM}" \
  --kv-transfer-config '{"kv_connector":"LMCacheConnectorV1","kv_role":"kv_both"}'
