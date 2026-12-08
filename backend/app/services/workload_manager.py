"""
Per-tenant vLLM + LMCache workload monitor, LMCache YAML generator, GPU VRAM monitor,
KV-demo pause/restore control, and managed Live Ops vLLM launcher with live CLI logs.
"""
import json
import os
import signal
import subprocess
import time
import urllib.request
from collections import deque
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional

import yaml

from app.core.config import DATA_DIR, ROOT_DIR, get_tenant_config, load_config, update_tenant_config
from app.core.metrics_store import metrics_store

_CLI_LOG: Deque[str] = deque(maxlen=200)
_MANAGED_PROCS: Dict[str, subprocess.Popen] = {}

MODEL_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "llama-3.1-8b",
        "label": "Llama 3.1 8B Instruct (Meta · 16 GB)",
        "served_name": "meta-llama/Llama-3.1-8B-Instruct",
        "path": "/home/nwasim/models/Llama-3.1-8B-Instruct",
    },
    {
        "id": "qwen3-8b",
        "label": "Qwen 3 8B (Alibaba · 2025 · 16 GB)",
        "served_name": "Qwen/Qwen3-8B",
        "path": "/home/nwasim/models/Qwen3-8B",
    },
    {
        "id": "gemma-3-4b",
        "label": "Gemma 3 4B Instruct (Google · 2025 · 8 GB)",
        "served_name": "google/gemma-3-4b-it",
        "path": "/home/nwasim/models/gemma-3-4b-it",
    },
]


def get_available_models() -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for m in MODEL_CATALOG:
        installed = (
            os.path.isdir(m["path"]) and any(fn.endswith(".safetensors") for fn in os.listdir(m["path"]))
            if os.path.isdir(m["path"])
            else False
        )
        out.append({**m, "installed": installed})
    return out


def _append_cli(line: str) -> None:
    ts = time.strftime("%H:%M:%S")
    for raw in line.splitlines():
        _CLI_LOG.append(f"[{ts}] {raw}")


def _is_port_healthy(port: int, path: str = "/health") -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=1.5) as resp:
            return resp.status == 200
    except Exception:
        return False


def _get_served_models(port: int) -> list:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/v1/models", timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return [m.get("id") for m in data.get("data", []) if m.get("id")]
    except Exception:
        return []


def get_gpu_status() -> Dict[str, Any]:
    """Query local NVIDIA GPU VRAM usage via nvidia-smi."""
    try:
        r = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if r.returncode != 0 or not r.stdout.strip():
            return {"available": False, "error": r.stderr.strip() or "nvidia-smi unavailable"}

        first = r.stdout.strip().splitlines()[0]
        parts = [p.strip() for p in first.split(",")]
        name = parts[0].replace("Laptop GPU", "Workstation GPU").replace("Laptop", "Workstation")
        total_mib = int(float(parts[1]))
        used_mib = int(float(parts[2]))
        free_mib = int(float(parts[3]))
        util_pct = int(float(parts[4])) if len(parts) > 4 else 0
        return {
            "available": True,
            "name": name,
            "memory_total_mib": total_mib,
            "memory_used_mib": used_mib,
            "memory_free_mib": free_mib,
            "utilization_pct": util_pct,
            "used_pct": round((used_mib / max(1, total_mib)) * 100.0, 1),
            "raw_cli": f"{name} | Total: {total_mib} MiB | Used: {used_mib} MiB | Free: {free_mib} MiB | Util: {util_pct}%",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def check_kv_demo_guard() -> Dict[str, Any]:
    """Check whether the existing KV Cache Observatory vLLM (port 11000) is active on this machine."""
    cfg = load_config()
    guard_port = int(cfg.get("kv_demo_guard_port", 11000))
    kv_demo_active = _is_port_healthy(guard_port)
    return {
        "guard_port": guard_port,
        "kv_demo_active": kv_demo_active,
        "safe_to_start_inference": not kv_demo_active,
        "message": (
            f"BLOCKED: Existing KV Cache Observatory vLLM detected on port {guard_port}. "
            "Click 'Pause KV Demo & Free GPU' below for a 5-minute test, or run on a dedicated GPU lab node."
            if kv_demo_active
            else f"Clear: port {guard_port} is idle. Safe to launch isolated Live Ops vLLM on port 11010."
        ),
    }


def get_vllm_status(tenant_key: str) -> Dict[str, Any]:
    tcfg = get_tenant_config(tenant_key)
    port = int(tcfg.get("vllm_port", 11010))
    running = _is_port_healthy(port)
    served_models = _get_served_models(port) if running else []
    proc = _MANAGED_PROCS.get(tenant_key)
    starting = bool(proc and proc.poll() is None and not running)
    return {
        "tenant_key": tenant_key,
        "tenant_name": tcfg.get("name"),
        "port": port,
        "model": served_models[0] if served_models else tcfg.get("model", "meta-llama/Llama-3.1-8B-Instruct"),
        "served_models": served_models,
        "bucket": tcfg.get("bucket"),
        "status": "running" if running else ("starting" if starting else "stopped"),
        "health_url": f"http://127.0.0.1:{port}/health",
    }


def pause_kv_demo() -> Dict[str, Any]:
    """Temporarily stop PM2 ddn-vllm to free GPU VRAM for a 5-minute Live Ops test."""
    _append_cli("$ pm2 stop ddn-vllm")
    r = subprocess.run(["pm2", "stop", "ddn-vllm"], capture_output=True, text=True, timeout=20)
    if r.stdout.strip():
        _append_cli(r.stdout.strip())
    if r.stderr.strip():
        _append_cli(r.stderr.strip())

    # Wait briefly for GPU memory to release
    time.sleep(2.5)
    gpu = get_gpu_status()
    _append_cli("$ nvidia-smi --query-gpu=name,memory.total,memory.used,memory.free --format=csv")
    _append_cli(gpu.get("raw_cli", gpu.get("error", "")))

    metrics_store.record_event(
        category="gpu",
        label=f"Paused ddn-vllm ({gpu.get('memory_free_mib', 0)} MiB free)",
        tenant="tenant_a",
        status="success" if r.returncode == 0 else "failed",
    )
    return {
        "status": "paused" if r.returncode == 0 else "error",
        "gpu": gpu,
        "kv_demo_guard": check_kv_demo_guard(),
        "terminal": get_terminal_output("tenant_a"),
    }


def restore_kv_demo() -> Dict[str, Any]:
    """Stop any Live Ops vLLM first, then restart PM2 ddn-vllm."""
    for slot in ("tenant_a", "tenant_b"):
        if slot in _MANAGED_PROCS and _MANAGED_PROCS[slot].poll() is None:
            stop_liveops_vllm(slot)

    _append_cli("$ pm2 start ddn-vllm")
    r = subprocess.run(["pm2", "start", "ddn-vllm"], capture_output=True, text=True, timeout=20)
    if r.stdout.strip():
        _append_cli(r.stdout.strip())
    if r.stderr.strip():
        _append_cli(r.stderr.strip())

    time.sleep(2.0)
    gpu = get_gpu_status()
    _append_cli("$ nvidia-smi --query-gpu=name,memory.total,memory.used,memory.free --format=csv")
    _append_cli(gpu.get("raw_cli", gpu.get("error", "")))

    metrics_store.record_event(
        category="gpu",
        label="Restored KV Demo (ddn-vllm)",
        tenant="tenant_a",
        status="success" if r.returncode == 0 else "failed",
    )
    return {
        "status": "restored" if r.returncode == 0 else "error",
        "gpu": gpu,
        "kv_demo_guard": check_kv_demo_guard(),
        "terminal": get_terminal_output("tenant_a"),
    }


def launch_liveops_vllm(
    tenant_key: str = "tenant_a",
    model_path: str = "/home/nwasim/models/Llama-3.1-8B-Instruct",
    gpu_mem: float = 0.88,
    served_name: Optional[str] = None,
) -> Dict[str, Any]:
    """Launch isolated Live Ops vLLM + LMCache for the tenant in the background with live log capture."""
    guard = check_kv_demo_guard()
    if not guard["safe_to_start_inference"]:
        raise RuntimeError(guard["message"])

    if _is_port_healthy(int(get_tenant_config(tenant_key).get("vllm_port", 11010))):
        return {
            "status": "already_running",
            "vllm": get_vllm_status(tenant_key),
            "gpu": get_gpu_status(),
            "terminal": get_terminal_output(tenant_key),
        }

    # Resolve served model name from catalog & persist active model on tenant config
    if not served_name:
        match = next((m for m in MODEL_CATALOG if m["path"] == model_path), None)
        served_name = match["served_name"] if match else get_tenant_config(tenant_key).get("model", "meta-llama/Llama-3.1-8B-Instruct")

    update_tenant_config(tenant_key, {"model": served_name, "model_path": model_path})

    # Ensure LMCache YAML exists
    generate_lmcache_yaml(tenant_key)

    tcfg = get_tenant_config(tenant_key)
    port = int(tcfg.get("vllm_port", 11010))
    script_path = ROOT_DIR / "scripts" / "start_vllm_tenant.sh"
    log_path = DATA_DIR / f"vllm_{tenant_key}.log"

    cmd = ["bash", str(script_path), tenant_key, str(port), model_path, str(gpu_mem), served_name]
    _append_cli(f"$ {' '.join(cmd)}")
    _append_cli(f"Launching vLLM on port {port} (model: {served_name})... logs -> {log_path}")

    log_file = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        cmd,
        stdout=log_file,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    _MANAGED_PROCS[tenant_key] = proc

    metrics_store.record_event(
        category="vllm",
        label=f"Launched Live Ops vLLM ({served_name} on :{port})",
        tenant=tenant_key,
        status="success",
    )
    return {
        "status": "starting",
        "pid": proc.pid,
        "port": port,
        "model": served_name,
        "vllm": get_vllm_status(tenant_key),
        "gpu": get_gpu_status(),
        "terminal": get_terminal_output(tenant_key),
    }


def stop_liveops_vllm(tenant_key: str = "tenant_a") -> Dict[str, Any]:
    """Stop the managed Live Ops vLLM process and release GPU memory."""
    proc = _MANAGED_PROCS.pop(tenant_key, None)
    if proc and proc.poll() is None:
        _append_cli(f"$ kill -TERM -{proc.pid} (stopping Live Ops vLLM for {tenant_key})")
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            proc.wait(timeout=10)
        except Exception:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                pass
    else:
        tcfg = get_tenant_config(tenant_key)
        port = int(tcfg.get("vllm_port", 11010))
        _append_cli(f"$ pkill -f 'port {port}' (cleanup Live Ops vLLM)")
        subprocess.run(["pkill", "-f", f"--port {port}"], capture_output=True)

    time.sleep(2.0)
    gpu = get_gpu_status()
    _append_cli(gpu.get("raw_cli", ""))
    metrics_store.record_event(
        category="vllm",
        label=f"Stopped Live Ops vLLM ({tenant_key})",
        tenant=tenant_key,
        status="success",
    )
    return {
        "status": "stopped",
        "vllm": get_vllm_status(tenant_key),
        "gpu": gpu,
        "terminal": get_terminal_output(tenant_key),
    }


def get_terminal_output(tenant_key: str = "tenant_a") -> Dict[str, Any]:
    """Return combined CLI command log + tail of vLLM server log."""
    log_path = DATA_DIR / f"vllm_{tenant_key}.log"
    vllm_tail: list = []
    if log_path.exists():
        try:
            lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
            vllm_tail = lines[-50:]
        except Exception:
            vllm_tail = []
    return {
        "cli_lines": list(_CLI_LOG)[-60:],
        "vllm_log_lines": vllm_tail,
    }


def generate_lmcache_yaml(tenant_key: str) -> Dict[str, Any]:
    """Generate an isolated per-tenant LMCache YAML pointing to the tenant's Infinia bucket."""
    cfg = load_config()
    tcfg = get_tenant_config(tenant_key)
    bucket = tcfg["bucket"]
    endpoint = (
        (tcfg.get("endpoint") or cfg.get("s3_endpoint", "https://192.168.147.129:8111"))
        .replace("https://", "")
        .replace("http://", "")
        .rstrip("/")
    )

    lmcache_doc = {
        "chunk_size": 256,
        "local_cpu": True,
        "max_local_cpu_size": 4.0,
        "save_decode_cache": False,
        "use_layerwise": False,
        "save_unfull_chunk": False,
        "remote_url": f"s3://{bucket}.{endpoint}",
        "remote_serde": "naive",
        "extra_config": {
            "s3_region": "us-east-1",
            "aws_access_key_id": tcfg.get("access_key") or "<TENANT_ACCESS_KEY>",
            "aws_secret_access_key": tcfg.get("secret_key") or "<TENANT_SECRET_KEY>",
            "disable_tls": False,
            "s3_use_path_style": True,
            "s3_prefer_http2": False,
            "s3_num_io_threads": 16,
        },
    }

    yaml_text = yaml.safe_dump(lmcache_doc, sort_keys=False)
    out_path = DATA_DIR / f"lmcache_{tenant_key}.yaml"
    out_path.write_text(yaml_text, encoding="utf-8")

    port = int(tcfg.get("vllm_port", 11010))
    model = tcfg.get("model", "meta-llama/Llama-3.1-8B-Instruct")
    launch_cmd = f"./scripts/start_vllm_tenant.sh {tenant_key} {port} /home/nwasim/models/Llama-3.1-8B-Instruct 0.88 {model}"
    return {
        "tenant_key": tenant_key,
        "yaml_path": str(out_path),
        "yaml_content": yaml_text,
        "launch_command": launch_cmd,
    }
