"""
Isolated configuration and per-tenant S3 client management for DDN Infinia Live Ops.
Strictly isolated from existing demos (never touches ddn-kv-cache-01 or port 11000).
"""
import copy
import json
import os
import warnings
from pathlib import Path
from typing import Any, Dict, Optional

import boto3
from botocore.config import Config as BotoConfig
from dotenv import load_dotenv
from urllib3.exceptions import InsecureRequestWarning

warnings.simplefilter("ignore", InsecureRequestWarning)

BACKEND_DIR = Path(__file__).resolve().parents[2]
ROOT_DIR = BACKEND_DIR.parent
DATA_DIR = BACKEND_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

load_dotenv(ROOT_DIR / ".env")

CONFIG_PATH = BACKEND_DIR / "liveops_config.json"
TOKEN_PATH = BACKEND_DIR / "liveops_token.json"
FORBIDDEN_BUCKETS = {"ddn-kv-cache-01"}

DEFAULT_CONFIG: Dict[str, Any] = {
    "mode": os.getenv("LIVEOPS_MODE", "dryrun"),  # "live" | "dryrun"
    "mgmt_server": os.getenv("INFINIA_MGMT_SERVER", "192.168.147.129"),
    "mgmt_user": os.getenv("INFINIA_MGMT_USER", "realm_admin"),
    "mgmt_password": os.getenv("INFINIA_MGMT_PASSWORD", ""),
    "ssh_host": os.getenv("INFINIA_SSH_HOST", os.getenv("INFINIA_MGMT_SERVER", "192.168.147.129")),
    "ssh_port": int(os.getenv("INFINIA_SSH_PORT", "22")),
    "ssh_user": os.getenv("INFINIA_SSH_USER", ""),
    "ssh_password": os.getenv("INFINIA_SSH_PASSWORD", ""),
    "s3_endpoint": os.getenv("INFINIA_S3_ENDPOINT", "https://192.168.147.129:8111"),
    "s3_verify_ssl": os.getenv("INFINIA_S3_VERIFY_SSL", "false").lower() == "true",
    "kv_demo_guard_port": int(os.getenv("KV_DEMO_GUARD_PORT", "11000")),
    "tenants": {
        "tenant_a": {
            "name": os.getenv("TENANT_A_NAME", "liveops-tenant-a"),
            "subtenant": "liveops-sub-a",
            "bucket": os.getenv("TENANT_A_BUCKET", "liveops-kv-a"),
            "endpoint": os.getenv("INFINIA_S3_ENDPOINT", "https://192.168.147.129:8111"),
            "access_key": os.getenv("TENANT_A_ACCESS_KEY", ""),
            "secret_key": os.getenv("TENANT_A_SECRET_KEY", ""),
            "vllm_port": int(os.getenv("TENANT_A_VLLM_PORT", "11010")),
            "model": "meta-llama/Llama-3.1-8B-Instruct",
            "provisioned": True,
        },
        "tenant_b": {
            "name": os.getenv("TENANT_B_NAME", "liveops-tenant-b"),
            "subtenant": "liveops-sub-b",
            "bucket": os.getenv("TENANT_B_BUCKET", "liveops-kv-b"),
            "endpoint": os.getenv("INFINIA_S3_ENDPOINT", "https://192.168.147.129:8111"),
            "access_key": os.getenv("TENANT_B_ACCESS_KEY", ""),
            "secret_key": os.getenv("TENANT_B_SECRET_KEY", ""),
            "vllm_port": int(os.getenv("TENANT_B_VLLM_PORT", "11011")),
            "model": "meta-llama/Llama-3.1-8B-Instruct",
            "provisioned": False,
        },
    },
}


def _deep_merge(base: Dict[str, Any], override: Dict[str, Any]) -> Dict[str, Any]:
    out = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config() -> Dict[str, Any]:
    if CONFIG_PATH.exists():
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                saved = json.load(f)
            return _deep_merge(DEFAULT_CONFIG, saved)
        except Exception:
            return copy.deepcopy(DEFAULT_CONFIG)
    return copy.deepcopy(DEFAULT_CONFIG)


def save_config(cfg: Dict[str, Any]) -> Dict[str, Any]:
    # Enforce isolation guardrail: never allow touching existing demo bucket
    for slot in ("tenant_a", "tenant_b"):
        bucket = cfg.get("tenants", {}).get(slot, {}).get("bucket", "")
        if bucket in FORBIDDEN_BUCKETS:
            raise ValueError(f"Isolation guardrail: bucket '{bucket}' belongs to existing KV demo and cannot be used.")
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    return cfg


def get_tenant_config(tenant_key: str) -> Dict[str, Any]:
    cfg = load_config()
    tenants = cfg.get("tenants", {})
    if tenant_key not in tenants:
        raise KeyError(f"Unknown tenant slot: {tenant_key}")
    return tenants[tenant_key]


def update_tenant_config(tenant_key: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    cfg = load_config()
    if tenant_key not in cfg["tenants"]:
        cfg["tenants"][tenant_key] = {}
    cfg["tenants"][tenant_key].update(updates)
    save_config(cfg)
    return cfg["tenants"][tenant_key]


def mask_access_key(key: str) -> str:
    """Hide the last 8 characters of an S3 access key for safe screen-sharing."""
    if not key:
        return ""
    if len(key) <= 8:
        return "••••••••"
    return f"{key[:-8]}••••••••"


def sanitize_config(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Return config with secrets and trailing access key chars masked for frontend display."""
    safe = copy.deepcopy(cfg)
    for secret_field in ("mgmt_password", "ssh_password"):
        if safe.get(secret_field):
            safe[secret_field] = "••••••••"
    for slot in safe.get("tenants", {}):
        if safe["tenants"][slot].get("access_key"):
            safe["tenants"][slot]["access_key"] = mask_access_key(safe["tenants"][slot]["access_key"])
        if safe["tenants"][slot].get("secret_key"):
            safe["tenants"][slot]["secret_key"] = "••••••••"
    return safe


def get_s3_client(tenant_key: str = "tenant_a"):
    """Create a boto3 S3 client isolated to the specified Live Ops tenant."""
    cfg = load_config()
    tcfg = get_tenant_config(tenant_key)
    endpoint = tcfg.get("endpoint") or cfg.get("s3_endpoint")
    access_key = tcfg.get("access_key", "")
    secret_key = tcfg.get("secret_key", "")
    if not access_key or not secret_key:
        raise RuntimeError(f"S3 credentials not configured for {tenant_key} ({tcfg.get('name')})")

    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="us-east-1",
        verify=bool(cfg.get("s3_verify_ssl", False)),
        config=BotoConfig(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=10,
            read_timeout=30,
            retries={"max_attempts": 2},
        ),
    )

    # If the tenant uses a dedicated Infinia S3 vhost (e.g. s3.liveops-tenant-b.infinia.io),
    # inject the Host header before SigV4 signing so reds3 routes to that tenant without /etc/hosts edits.
    vhost = tcfg.get("vhost", "")
    if vhost and vhost not in endpoint:
        port = endpoint.rstrip("/").split(":")[-1] if ":" in endpoint.replace("https://", "").replace("http://", "") else ""
        host_header = f"{vhost}:{port}" if port.isdigit() else vhost

        def _inject_vhost(request, **kwargs):
            request.headers["Host"] = host_header

        client.meta.events.register("before-sign.s3.*", _inject_vhost)

    return client


def ensure_bucket(tenant_key: str) -> str:
    """Ensure the tenant's isolated bucket exists."""
    tcfg = get_tenant_config(tenant_key)
    bucket = tcfg["bucket"]
    if bucket in FORBIDDEN_BUCKETS:
        raise ValueError(f"Isolation guardrail: forbidden bucket '{bucket}'")
    s3 = get_s3_client(tenant_key)
    try:
        s3.head_bucket(Bucket=bucket)
    except Exception:
        s3.create_bucket(Bucket=bucket)
    return bucket
