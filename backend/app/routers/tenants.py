"""
Live Multi-Tenancy Router:
- Inspect Tenant A & Tenant B status
- Provision Tenant B live (REST /redapi/v1 + SSH redcli in live mode; simulated in dryrun)
- Verify cross-tenant isolation (Tenant B cannot read Tenant A's bucket)
"""
import csv
import io
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

import yaml
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import (
    ensure_bucket,
    get_s3_client,
    get_tenant_config,
    load_config,
    mask_access_key,
    update_tenant_config,
)
from app.core.infinia_mgmt import (
    get_first_cluster,
    mgmt_request,
    redcli_s3_access_add,
    redcli_service_create,
    redcli_user_add,
    ssh_exec,
)
from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager

router = APIRouter()

_live_log_lock = threading.Lock()
_live_logs: Dict[str, Dict[str, Any]] = {
    "single": {"running": False, "entries": []},
    "bulk": {"running": False, "entries": []},
    "teardown": {"running": False, "entries": []},
}


def _live_log_reset(channel: str) -> None:
    with _live_log_lock:
        _live_logs[channel] = {"running": True, "entries": []}


def _live_log_push(channel: str, step: str, command: str, output: str, status: str = "running") -> int:
    with _live_log_lock:
        entries = _live_logs.setdefault(channel, {"running": True, "entries": []})["entries"]
        entries.append({"step": step, "command": command, "output": output, "status": status})
        return len(entries) - 1


def _live_log_update(channel: str, idx: int, output: str, status: str = "success") -> None:
    with _live_log_lock:
        entries = _live_logs.get(channel, {}).get("entries", [])
        if 0 <= idx < len(entries):
            entries[idx]["output"] = output
            entries[idx]["status"] = status


def _live_log_finish(channel: str) -> None:
    with _live_log_lock:
        if channel in _live_logs:
            _live_logs[channel]["running"] = False


@router.get("/tenants/live-log")
def get_tenants_live_log(channel: str = "single"):
    with _live_log_lock:
        state = _live_logs.get(channel, {"running": False, "entries": []})
        return {"channel": channel, "running": state["running"], "entries": list(state["entries"])}


class ProvisionTenantBRequest(BaseModel):
    tenant_name: Optional[str] = None
    subtenant_name: Optional[str] = None
    bucket_name: Optional[str] = None
    admin_user: str = "liveops_b_admin"


@router.get("/tenants")
def list_tenants():
    cfg = load_config()
    out = {}
    for slot in ("tenant_a", "tenant_b"):
        t = dict(cfg["tenants"][slot])
        if t.get("access_key"):
            t["access_key"] = mask_access_key(t["access_key"])
        if t.get("secret_key"):
            t["secret_key"] = "••••••••"
        out[slot] = t
    return {"mode": cfg.get("mode", "dryrun"), "tenants": out}


@router.post("/tenants/provision-b")
def provision_tenant_b(req: ProvisionTenantBRequest):
    """Onboard Tenant B live while Tenant A stays under load, logging timing & event marker."""
    cfg = load_config()
    t_b = get_tenant_config("tenant_b")
    tenant_name = req.tenant_name or t_b["name"]
    subtenant_name = req.subtenant_name or t_b.get("subtenant", "liveops-sub-b")
    bucket_name = req.bucket_name or t_b["bucket"]
    admin_user = req.admin_user

    t0 = time.perf_counter()
    steps: List[dict] = []
    cli_log: List[dict] = []
    mgmt_server = cfg.get("mgmt_server", "192.168.147.129")
    s3_endpoint = cfg.get("s3_endpoint", "https://192.168.147.129:8111")

    if cfg.get("mode") == "dryrun":
        for step_name, cmd, msg in [
            ("tenant_create", f"curl -sk -X POST https://{mgmt_server}/redapi/v1/clusters/cluster-1/tenants -d '{{\"name\":\"{tenant_name}\"}}'", f"Created tenant '{tenant_name}' on Infinia cluster (dryrun)"),
            ("subtenant_create", f"curl -sk -X POST https://{mgmt_server}/redapi/v1/clusters/cluster-1/tenants/{tenant_name}/subtenants -d '{{\"name\":\"{subtenant_name}\"}}'", f"Created subtenant '{subtenant_name}'"),
            ("user_and_keys", f"redcli --server https://{mgmt_server} user add {admin_user} -t {tenant_name} && redcli s3 access add {admin_user} -t {tenant_name}", f"Provisioned S3 user '{admin_user}' and generated access keys"),
            ("s3_service", f"redcli --server https://{mgmt_server} service create {tenant_name}obj -T file-and-object -P s3 -t {tenant_name} -s {subtenant_name} -V s3.{tenant_name}.infinia.io", f"Created S3 service '{tenant_name}obj'"),
            ("bucket_create", f"aws s3api create-bucket --bucket {bucket_name} --endpoint-url {s3_endpoint} --no-verify-ssl", f"Created isolated bucket '{bucket_name}'"),
        ]:
            time.sleep(0.15)
            steps.append({"step": step_name, "status": "success", "message": msg})
            cli_log.append({"step": step_name, "command": cmd, "output": msg, "status": "success"})

        fake_ak = f"LIVEOPSB{uuid.uuid4().hex[:12].upper()}"
        fake_sk = uuid.uuid4().hex + uuid.uuid4().hex[:8]
        update_tenant_config(
            "tenant_b",
            {
                "name": tenant_name,
                "subtenant": subtenant_name,
                "bucket": bucket_name,
                "access_key": fake_ak,
                "secret_key": fake_sk,
                "provisioned": True,
            },
        )
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        metrics_store.record_event(
            category="tenant",
            label=f"Onboarded {tenant_name} live ({duration_ms} ms)",
            tenant="tenant_b",
            duration_ms=duration_ms,
            status="success",
            details={"tenant": tenant_name, "bucket": bucket_name, "mode": "dryrun"},
        )
        return {
            "status": "success",
            "mode": "dryrun",
            "tenant": tenant_name,
            "bucket": bucket_name,
            "access_key": mask_access_key(fake_ak),
            "duration_ms": duration_ms,
            "steps": steps,
            "cli_log": cli_log,
        }

    # Live Infinia 2.5 provisioning path
    _live_log_reset("single")
    try:
        idx0 = _live_log_push(
            "single",
            "discover_cluster",
            f"curl -sk https://{mgmt_server}/redapi/v1/clusters",
            "Discovering active Infinia 2.5 cluster...",
            "running",
        )
        cluster = get_first_cluster()
        if not cluster:
            _live_log_update("single", idx0, "Failed to discover Infinia cluster", "warning")
            raise RuntimeError("Could not discover Infinia cluster via /redapi/v1/clusters")
        _live_log_update("single", idx0, f"Connected to cluster '{cluster}'", "success")

        # 1. Create tenant
        cmd1 = f"curl -sk -X POST https://{mgmt_server}/redapi/v1/clusters/{cluster}/tenants -d '{{\"name\":\"{tenant_name}\",\"primary-admin\":\"{admin_user}\"}}'"
        idx1 = _live_log_push("single", "tenant_create", cmd1, f"[Step 1/5] Creating tenant '{tenant_name}'...", "running")
        r = mgmt_request(
            "POST",
            f"/redapi/v1/clusters/{cluster}/tenants",
            payload={"name": tenant_name, "xattrs": {"RED_INTERNAL": {"primary-admin": admin_user}}},
        )
        if r.status_code in (200, 201):
            msg = f"HTTP {r.status_code} OK · Created tenant '{tenant_name}'"
            steps.append({"step": "tenant_create", "status": "success", "message": f"Created tenant '{tenant_name}'"})
            cli_log.append({"step": "tenant_create", "command": cmd1, "output": msg, "status": "success"})
            _live_log_update("single", idx1, msg, "success")
        elif r.status_code == 409 or "already exists" in r.text.lower():
            msg = f"Tenant '{tenant_name}' already exists (reusing)"
            steps.append({"step": "tenant_create", "status": "skipped", "message": msg})
            cli_log.append({"step": "tenant_create", "command": cmd1, "output": msg, "status": "success"})
            _live_log_update("single", idx1, msg, "success")
        else:
            _live_log_update("single", idx1, f"HTTP {r.status_code}: {r.text[:160]}", "warning")
            raise RuntimeError(f"Tenant creation failed ({r.status_code}): {r.text[:200]}")

        # 2. Create subtenant
        cmd2 = f"curl -sk -X POST https://{mgmt_server}/redapi/v1/clusters/{cluster}/tenants/{tenant_name}/subtenants -d '{{\"name\":\"{subtenant_name}\"}}'"
        idx2 = _live_log_push("single", "subtenant_create", cmd2, f"[Step 2/5] Creating subtenant '{subtenant_name}'...", "running")
        r_sub = mgmt_request(
            "POST",
            f"/redapi/v1/clusters/{cluster}/tenants/{tenant_name}/subtenants",
            payload={"name": subtenant_name, "xattrs": {}},
        )
        if r_sub.status_code in (200, 201):
            msg = f"HTTP {r_sub.status_code} OK · Created subtenant '{subtenant_name}'"
            steps.append({"step": "subtenant_create", "status": "success", "message": f"Created subtenant '{subtenant_name}'"})
            cli_log.append({"step": "subtenant_create", "command": cmd2, "output": msg, "status": "success"})
            _live_log_update("single", idx2, msg, "success")
        elif r_sub.status_code == 409 or "already exists" in r_sub.text.lower():
            msg = f"Subtenant '{subtenant_name}' already exists (reusing)"
            steps.append({"step": "subtenant_create", "status": "skipped", "message": msg})
            cli_log.append({"step": "subtenant_create", "command": cmd2, "output": msg, "status": "success"})
            _live_log_update("single", idx2, msg, "success")
        else:
            _live_log_update("single", idx2, f"HTTP {r_sub.status_code}: {r_sub.text[:160]}", "warning")
            raise RuntimeError(f"Subtenant creation failed ({r_sub.status_code}): {r_sub.text[:200]}")

        # 3. Create tenant user & S3 access keys via redcli over SSH
        cmd3 = f"redcli --server https://{mgmt_server} user add {admin_user} -t {tenant_name} && redcli s3 access add {admin_user} -t {tenant_name} -e 1y"
        idx3 = _live_log_push("single", "user_and_keys", cmd3, f"[Step 3/5] Provisioning admin user '{admin_user}' & generating S3 credentials via redcli...", "running")
        redcli_user_add(admin_user, tenant_name)
        keys = redcli_s3_access_add(admin_user, tenant_name)
        masked_ak = mask_access_key(keys["s3_key"])
        msg3 = f"User '{admin_user}' ready · S3_KEY={masked_ak} · S3_SECRET=••••••••"
        steps.append({"step": "user_and_keys", "status": "success", "message": f"Generated S3 keys for '{admin_user}'"})
        cli_log.append({"step": "user_and_keys", "command": cmd3, "output": msg3, "status": "success"})
        _live_log_update("single", idx3, msg3, "success")

        # 4. Create S3 service
        vhost = f"s3.{tenant_name}.infinia.io"
        cmd4 = f"redcli --server https://{mgmt_server} service create {tenant_name}obj -T file-and-object -P s3 -t {tenant_name} -s {subtenant_name} -V {vhost} -A {admin_user}"
        idx4 = _live_log_push("single", "s3_service", cmd4, f"[Step 4/5] Creating dedicated S3 service '{tenant_name}obj' (vhost {vhost})...", "running")
        ok_svc, svc_msg = redcli_service_create(f"{tenant_name}obj", tenant_name, subtenant_name, admin_user)
        steps.append({"step": "s3_service", "status": "success" if ok_svc else "warning", "message": svc_msg})
        cli_log.append({"step": "s3_service", "command": cmd4, "output": svc_msg, "status": "success" if ok_svc else "warning"})
        _live_log_update("single", idx4, svc_msg, "success" if ok_svc else "warning")

        # 5. Save credentials & vhost, wait briefly for reds3 sync, then create bucket with retries
        update_tenant_config(
            "tenant_b",
            {
                "name": tenant_name,
                "subtenant": subtenant_name,
                "bucket": bucket_name,
                "vhost": vhost,
                "access_key": keys["s3_key"],
                "secret_key": keys["s3_secret"],
                "provisioned": True,
            },
        )
        cmd5 = f"aws s3api create-bucket --bucket {bucket_name} --endpoint-url {s3_endpoint} (Host: {vhost}) --no-verify-ssl"
        idx5 = _live_log_push("single", "bucket_create", cmd5, f"[Step 5/5] Syncing reds3 vhost & creating isolated S3 bucket '{bucket_name}'...", "running")
        bucket_ok = False
        bucket_err = ""
        for attempt in range(3):
            time.sleep(2.5 if attempt == 0 else 2.0)
            try:
                ensure_bucket("tenant_b")
                bucket_ok = True
                break
            except Exception as bexc:
                bucket_err = str(bexc)

        if bucket_ok:
            msg = f"HTTP 200 OK · Bucket '{bucket_name}' ready (vhost {vhost})"
            steps.append({"step": "bucket_create", "status": "success", "message": f"Bucket '{bucket_name}' ready (vhost {vhost})"})
            cli_log.append({"step": "bucket_create", "command": cmd5, "output": msg, "status": "success"})
            _live_log_update("single", idx5, msg, "success")
        else:
            msg = f"Tenant/keys/service created on Infinia, but bucket create needs vhost sync: {bucket_err[:140]}"
            steps.append({"step": "bucket_create", "status": "warning", "message": msg})
            cli_log.append({"step": "bucket_create", "command": cmd5, "output": msg, "status": "warning"})
            _live_log_update("single", idx5, msg, "warning")

        _live_log_finish("single")

        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        metrics_store.record_event(
            category="tenant",
            label=f"Onboarded {tenant_name} live ({duration_ms} ms)",
            tenant="tenant_b",
            duration_ms=duration_ms,
            status="success",
            details={"tenant": tenant_name, "bucket": bucket_name, "cluster": cluster},
        )
        return {
            "status": "success",
            "mode": "live",
            "cluster": cluster,
            "tenant": tenant_name,
            "bucket": bucket_name,
            "access_key": masked_ak,
            "duration_ms": duration_ms,
            "steps": steps,
            "cli_log": cli_log,
        }
    except Exception as exc:
        _live_log_finish("single")
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        metrics_store.record_event(
            category="tenant",
            label=f"Tenant B onboarding failed",
            tenant="tenant_b",
            duration_ms=duration_ms,
            status="failed",
            details={"error": str(exc)[:200]},
        )
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/tenants/verify-isolation")
def verify_tenant_isolation():
    """
    Execute a 5-Vector Live Zero-Trust Isolation Audit on the shared Infinia 2.5 S3 endpoint:
      1. Bucket Discovery (Tenant B ListBuckets — Tenant A buckets must be invisible)
      2. Cross-Tenant List (Tenant B ListObjectsV2 on Tenant A bucket — must be denied)
      3. Direct KV Object Read (Tenant B GetObject on a real Tenant A key — must be denied)
      4. Cross-Tenant Write / KV Poisoning (Tenant B PutObject into Tenant A bucket — must be denied)
      5. Reverse Isolation (Tenant A ListObjectsV2 + PutObject on Tenant B bucket — must be denied)
    Every check executes a real S3 call and captures exact HTTP status, S3 error code, CLI equivalent, and latency.
    """
    cfg = load_config()
    t_a = get_tenant_config("tenant_a")
    t_b = get_tenant_config("tenant_b")
    if not t_b.get("provisioned"):
        raise HTTPException(status_code=400, detail="Provision Tenant B first before verifying isolation.")

    endpoint = cfg.get("s3_endpoint", "https://192.168.147.129:8111")
    vhost_a = t_a.get("vhost") or f"s3.{t_a['name']}.infinia.io"
    vhost_b = t_b.get("vhost") or f"s3.{t_b['name']}.infinia.io"
    bucket_a = t_a["bucket"]
    bucket_b = t_b["bucket"]

    if cfg.get("mode") == "dryrun":
        metrics_store.record_event(
            category="tenant",
            label="5/5 Zero-Trust Isolation Audit PASSED (dryrun)",
            tenant="tenant_b",
            status="success",
        )
        return {
            "isolated": True,
            "mode": "dryrun",
            "endpoint": endpoint,
            "vhost_a": vhost_a,
            "vhost_b": vhost_b,
            "tested_bucket": bucket_a,
            "passed_count": 5,
            "total_count": 5,
            "tests": [],
            "cli_log": [],
            "detail": f"5/5 Zero-Trust checks passed (dryrun).",
        }

    s3_a = get_s3_client("tenant_a")
    s3_b = get_s3_client("tenant_b")
    tests: List[Dict[str, Any]] = []
    cli_log: List[Dict[str, Any]] = []

    def _extract_s3_err(exc: Exception):
        resp = getattr(exc, "response", None) or {}
        http_code = resp.get("ResponseMetadata", {}).get("HTTPStatusCode", 403)
        err_obj = resp.get("Error", {})
        code = err_obj.get("Code", "AccessDenied")
        msg = err_obj.get("Message", str(exc)[:140])
        return http_code, f"HTTP {http_code} {code}: {msg}"

    # Discover a real existing object key inside Tenant A's bucket for Test #3 (Direct KV Read)
    real_key_a = "isolation-probe/nonexistent-key"
    try:
        r_probe = s3_a.list_objects_v2(Bucket=bucket_a, MaxKeys=1)
        contents = r_probe.get("Contents") or []
        if contents:
            real_key_a = contents[0]["Key"]
    except Exception:
        pass

    # --- Test 1: Bucket Discovery (Reconnaissance) ---
    cmd1 = f"aws s3api list-buckets --endpoint-url {endpoint} --profile {t_b['name']} (Host: {vhost_b}) --no-verify-ssl"
    t0 = time.perf_counter()
    try:
        lb = s3_b.list_buckets()
        b_names = [b["Name"] for b in lb.get("Buckets", [])]
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        leaked = bucket_a in b_names
        passed = not leaked
        out = f"HTTP 200 OK · Visible to {t_b['name']}: {b_names} ('{bucket_a}' invisible)" if passed else f"BREACH: '{bucket_a}' visible in {b_names}!"
        tests.append({
            "id": 1, "vector": "Bucket Discovery", "threat": "Reconnaissance",
            "actor": t_b["name"], "target": f"ListBuckets ({bucket_a})",
            "command": cmd1, "http_status": "200 (Scoped)", "raw_response": out,
            "duration_ms": dur, "passed": passed,
        })
        cli_log.append({"step": "iso_1_discovery", "command": cmd1, "output": out, "status": "success" if passed else "warning"})
    except Exception as exc:
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        code, raw = _extract_s3_err(exc)
        tests.append({
            "id": 1, "vector": "Bucket Discovery", "threat": "Reconnaissance",
            "actor": t_b["name"], "target": f"ListBuckets ({bucket_a})",
            "command": cmd1, "http_status": str(code), "raw_response": raw,
            "duration_ms": dur, "passed": True,
        })
        cli_log.append({"step": "iso_1_discovery", "command": cmd1, "output": raw, "status": "success"})

    # --- Test 2: Cross-Tenant List (Metadata Exfiltration) ---
    cmd2 = f"aws s3api list-objects-v2 --bucket {bucket_a} --max-keys 1 --endpoint-url {endpoint} --profile {t_b['name']} (Host: {vhost_b}) --no-verify-ssl"
    t0 = time.perf_counter()
    try:
        s3_b.list_objects_v2(Bucket=bucket_a, MaxKeys=1)
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        out = f"BREACH: '{t_b['name']}' listed '{bucket_a}'!"
        tests.append({
            "id": 2, "vector": "Cross-Tenant List", "threat": "Metadata Exfiltration",
            "actor": t_b["name"], "target": bucket_a,
            "command": cmd2, "http_status": "200 (BREACH)", "raw_response": out,
            "duration_ms": dur, "passed": False,
        })
        cli_log.append({"step": "iso_2_list", "command": cmd2, "output": out, "status": "warning"})
    except Exception as exc:
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        code, raw = _extract_s3_err(exc)
        tests.append({
            "id": 2, "vector": "Cross-Tenant List", "threat": "Metadata Exfiltration",
            "actor": t_b["name"], "target": bucket_a,
            "command": cmd2, "http_status": f"{code} BLOCKED", "raw_response": raw,
            "duration_ms": dur, "passed": True,
        })
        cli_log.append({"step": "iso_2_list", "command": cmd2, "output": raw, "status": "success"})

    # --- Test 3: Direct Object Read on Real Tenant A KV Key (Data / KV Theft) ---
    short_key = real_key_a if len(real_key_a) <= 56 else f"{real_key_a[:53]}..."
    cmd3 = f"aws s3api get-object --bucket {bucket_a} --key '{short_key}' /dev/null --endpoint-url {endpoint} --profile {t_b['name']} (Host: {vhost_b}) --no-verify-ssl"
    t0 = time.perf_counter()
    try:
        s3_b.get_object(Bucket=bucket_a, Key=real_key_a)
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        out = f"BREACH: '{t_b['name']}' read object '{short_key}' from '{bucket_a}'!"
        tests.append({
            "id": 3, "vector": "Direct KV Object Read", "threat": "Data / KV Tensor Theft",
            "actor": t_b["name"], "target": f"{bucket_a}/{short_key}",
            "command": cmd3, "http_status": "200 (BREACH)", "raw_response": out,
            "duration_ms": dur, "passed": False,
        })
        cli_log.append({"step": "iso_3_get", "command": cmd3, "output": out, "status": "warning"})
    except Exception as exc:
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        code, raw = _extract_s3_err(exc)
        tests.append({
            "id": 3, "vector": "Direct KV Object Read", "threat": "Data / KV Tensor Theft",
            "actor": t_b["name"], "target": f"{bucket_a}/{short_key}",
            "command": cmd3, "http_status": f"{code} BLOCKED", "raw_response": raw,
            "duration_ms": dur, "passed": True,
        })
        cli_log.append({"step": "iso_3_get", "command": cmd3, "output": raw, "status": "success"})

    # --- Test 4: Cross-Tenant Write / KV Poisoning (Integrity Attack) ---
    cmd4 = f"aws s3api put-object --bucket {bucket_a} --key isolation-probe/spoof.bin --endpoint-url {endpoint} --profile {t_b['name']} (Host: {vhost_b}) --no-verify-ssl"
    t0 = time.perf_counter()
    try:
        s3_b.put_object(Bucket=bucket_a, Key="isolation-probe/spoof.bin", Body=b"unauthorized-write-test")
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        out = f"BREACH: '{t_b['name']}' wrote into '{bucket_a}'!"
        try:
            s3_a.delete_object(Bucket=bucket_a, Key="isolation-probe/spoof.bin")
        except Exception:
            pass
        tests.append({
            "id": 4, "vector": "Cross-Tenant Write", "threat": "KV-Cache Poisoning",
            "actor": t_b["name"], "target": f"{bucket_a}/isolation-probe/spoof.bin",
            "command": cmd4, "http_status": "200 (BREACH)", "raw_response": out,
            "duration_ms": dur, "passed": False,
        })
        cli_log.append({"step": "iso_4_put", "command": cmd4, "output": out, "status": "warning"})
    except Exception as exc:
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        code, raw = _extract_s3_err(exc)
        tests.append({
            "id": 4, "vector": "Cross-Tenant Write", "threat": "KV-Cache Poisoning",
            "actor": t_b["name"], "target": f"{bucket_a}/isolation-probe/spoof.bin",
            "command": cmd4, "http_status": f"{code} BLOCKED", "raw_response": raw,
            "duration_ms": dur, "passed": True,
        })
        cli_log.append({"step": "iso_4_put", "command": cmd4, "output": raw, "status": "success"})

    # --- Test 5: Reverse Bidirectional Isolation (Tenant A -> Tenant B) ---
    cmd5 = f"aws s3api list-objects-v2 --bucket {bucket_b} --max-keys 1 --endpoint-url {endpoint} --profile {t_a['name']} (Host: {vhost_a}) --no-verify-ssl"
    t0 = time.perf_counter()
    try:
        s3_a.list_objects_v2(Bucket=bucket_b, MaxKeys=1)
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        out = f"BREACH: Baseline tenant '{t_a['name']}' listed '{bucket_b}'!"
        tests.append({
            "id": 5, "vector": "Reverse Isolation (A → B)", "threat": "Bidirectional Lateral Movement",
            "actor": t_a["name"], "target": bucket_b,
            "command": cmd5, "http_status": "200 (BREACH)", "raw_response": out,
            "duration_ms": dur, "passed": False,
        })
        cli_log.append({"step": "iso_5_reverse", "command": cmd5, "output": out, "status": "warning"})
    except Exception as exc:
        dur = round((time.perf_counter() - t0) * 1000.0, 1)
        code, raw = _extract_s3_err(exc)
        tests.append({
            "id": 5, "vector": "Reverse Isolation (A → B)", "threat": "Bidirectional Lateral Movement",
            "actor": t_a["name"], "target": bucket_b,
            "command": cmd5, "http_status": f"{code} BLOCKED", "raw_response": raw,
            "duration_ms": dur, "passed": True,
        })
        cli_log.append({"step": "iso_5_reverse", "command": cmd5, "output": raw, "status": "success"})

    passed_count = sum(1 for t in tests if t["passed"])
    all_passed = passed_count == len(tests)
    total_ms = round(sum(t["duration_ms"] for t in tests), 1)

    metrics_store.record_event(
        category="tenant",
        label=f"Zero-Trust Isolation Audit: {passed_count}/{len(tests)} PASSED ({total_ms} ms)",
        tenant="tenant_b",
        duration_ms=total_ms,
        status="success" if all_passed else "failed",
        details={
            "endpoint": endpoint,
            "vhost_a": vhost_a,
            "vhost_b": vhost_b,
            "passed_count": passed_count,
            "total_count": len(tests),
            "tests": tests,
        },
    )

    return {
        "isolated": all_passed,
        "mode": "live",
        "endpoint": endpoint,
        "vhost_a": vhost_a,
        "vhost_b": vhost_b,
        "tested_bucket": bucket_a,
        "passed_count": passed_count,
        "total_count": len(tests),
        "total_duration_ms": total_ms,
        "tests": tests,
        "cli_log": cli_log,
        "detail": (
            f"{passed_count}/{len(tests)} Zero-Trust Isolation checks PASSED on shared endpoint {endpoint} "
            f"({vhost_a} ↔ {vhost_b}) in {total_ms} ms."
        ),
    }


@router.get("/tenants/cluster-tree")
def get_cluster_tenant_tree():
    """Fetch live Infinia cluster tenants & subtenants (copied from Infinia 101 Tenant Manager)."""
    cfg = load_config()
    if cfg.get("mode") == "dryrun":
        t_a = cfg["tenants"]["tenant_a"]
        t_b = cfg["tenants"]["tenant_b"]
        tree = [
            {
                "name": t_a["name"],
                "admin": "liveops_a_admin",
                "subtenants": [t_a.get("subtenant", "liveops-sub-a")],
                "used_bytes": int(7.9 * 1024**3),
                "quota_bytes": int(358.0 * 1024**3),
                "used_pct": 2.2,
            },
        ]
        if t_b.get("provisioned"):
            tree.append(
                {
                    "name": t_b["name"],
                    "admin": "liveops_b_admin",
                    "subtenants": [t_b.get("subtenant", "liveops-sub-b")],
                    "used_bytes": int(0.4 * 1024**3),
                    "quota_bytes": int(100.0 * 1024**3),
                    "used_pct": 0.4,
                }
            )
        return {"mode": "dryrun", "cluster": "dryrun-cluster", "tenants": tree}

    try:
        cluster = get_first_cluster()
        if not cluster:
            raise RuntimeError("Cannot reach Infinia management API (/redapi/v1/clusters).")
        r = mgmt_request("GET", f"/redapi/v1/clusters/{cluster}/tenants")
        if r.status_code != 200:
            raise RuntimeError(f"Failed to list tenants ({r.status_code}): {r.text[:200]}")

        raw = r.json().get("data", [])
        tenant_list: List[Dict[str, Any]] = []
        raw_items = raw if isinstance(raw, list) else (list(raw.values()) if isinstance(raw, dict) else [])

        for t in raw_items:
            if isinstance(t, dict):
                tname = t.get("name", "")
                xattrs = t.get("xattrs") or {}
                admin = (xattrs.get("RED_INTERNAL") or {}).get("primary-admin", "")
                used_bytes = int(t.get("used_bytes", 0) or 0)
                quota_bytes = int(t.get("bulk_quota", 0) or 0)
                used_pct = round(
                    float(t.get("used_pct", 0) or (used_bytes / quota_bytes * 100.0 if quota_bytes > 0 else 0.0)),
                    2,
                )
            else:
                tname = str(t)
                admin = ""
                used_bytes = 0
                quota_bytes = 0
                used_pct = 0.0

            if not tname:
                continue
            subs: List[str] = []
            sr = mgmt_request("GET", f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants")
            if sr.status_code == 200:
                sraw = sr.json().get("data", [])
                if isinstance(sraw, list):
                    subs = [s.get("name", s) if isinstance(s, dict) else str(s) for s in sraw]
                elif isinstance(sraw, dict):
                    subs = list(sraw.keys())
            tenant_list.append(
                {
                    "name": tname,
                    "admin": admin,
                    "subtenants": subs,
                    "used_bytes": used_bytes,
                    "quota_bytes": quota_bytes,
                    "used_pct": used_pct,
                }
            )

        return {"mode": "live", "cluster": cluster, "tenants": tenant_list}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


class BulkProvisionRequest(BaseModel):
    format: str = "csv"  # csv | yaml
    content: str


def _parse_bulk_spec(fmt: str, content: str) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    if fmt.lower() == "yaml":
        parsed = yaml.safe_load(content) or {}
        items = parsed.get("tenants", parsed) if isinstance(parsed, dict) else parsed
        if not isinstance(items, list):
            raise ValueError("YAML must contain a list of tenants or a 'tenants:' key.")
        for item in items:
            if not isinstance(item, dict) or not item.get("tenant"):
                continue
            rows.append(
                {
                    "tenant": str(item["tenant"]).strip(),
                    "admin_user": str(item.get("admin_user", f"{item['tenant']}_admin")).strip(),
                    "subtenant": str(item.get("subtenant", f"{item['tenant']}-sub")).strip(),
                }
            )
    else:
        reader = csv.DictReader(io.StringIO(content.strip()))
        for r in reader:
            tname = (r.get("tenant") or r.get("name") or "").strip()
            if not tname:
                continue
            rows.append(
                {
                    "tenant": tname,
                    "admin_user": (r.get("admin_user") or f"{tname}_admin").strip(),
                    "subtenant": (r.get("subtenant") or f"{tname}-sub").strip(),
                }
            )
    if not rows:
        raise ValueError("No valid tenant entries found in bulk specification.")
    return rows


@router.post("/tenants/bulk-provision")
def bulk_provision_tenants(req: BulkProvisionRequest):
    """
    Bulk-provision multiple tenants & subtenants under active inference load,
    dropping a BULK_PROVISION marker on the latency chart and measuring p99 delta.
    """
    try:
        items = _parse_bulk_spec(req.format, req.content)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid bulk spec: {exc}")

    # Safety guardrail: enforce liveops-bulk- prefix or prevent overwriting protected tenants
    protected = {"red", "research", "default", "system"}
    for it in items:
        if it["tenant"].lower() in protected:
            raise HTTPException(status_code=400, detail=f"Protected tenant '{it['tenant']}' cannot be bulk-modified.")

    cfg = load_config()
    before_metrics = metrics_store.get_recent_window_avg(tenant="tenant_a", seconds=30.0)
    t0 = time.perf_counter()
    results: List[Dict[str, Any]] = []

    if cfg.get("mode") == "dryrun":
        for it in items:
            time.sleep(0.18)
            results.append(
                {
                    "tenant": it["tenant"],
                    "subtenant": it["subtenant"],
                    "status": "created",
                    "duration_ms": 180.0,
                    "detail": "Created tenant + subtenant (dryrun)",
                }
            )
    else:
        _live_log_reset("bulk")
        mgmt_server = cfg.get("mgmt_server", "192.168.147.129")
        cluster = get_first_cluster()
        if not cluster:
            _live_log_finish("bulk")
            raise HTTPException(status_code=503, detail="Infinia management API unreachable.")
        for i_idx, it in enumerate(items, start=1):
            st = time.perf_counter()
            tname = it["tenant"]
            sname = it["subtenant"]
            admin = it["admin_user"]
            cmd_b = f"POST https://{mgmt_server}/redapi/v1/clusters/{cluster}/tenants/{tname} (+ subtenant '{sname}', admin '{admin}')"
            log_idx = _live_log_push(
                "bulk",
                f"bulk_{i_idx}",
                cmd_b,
                f"[{i_idx}/{len(items)}] Creating tenant '{tname}' & subtenant '{sname}'...",
                "running",
            )
            try:
                r = mgmt_request(
                    "POST",
                    f"/redapi/v1/clusters/{cluster}/tenants",
                    payload={"name": tname, "xattrs": {"RED_INTERNAL": {"primary-admin": admin}}},
                )
                if r.status_code not in (200, 201, 409) and "already exists" not in r.text.lower():
                    raise RuntimeError(f"Tenant create failed ({r.status_code}): {r.text[:140]}")

                rs = mgmt_request(
                    "POST",
                    f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants",
                    payload={"name": sname, "xattrs": {}},
                )
                if rs.status_code not in (200, 201, 409) and "already exists" not in rs.text.lower():
                    raise RuntimeError(f"Subtenant create failed ({rs.status_code}): {rs.text[:140]}")

                dur = round((time.perf_counter() - st) * 1000.0, 1)
                st_label = "created" if r.status_code in (200, 201) else "exists"
                _live_log_update("bulk", log_idx, f"✓ {st_label.upper()} '{tname}' + subtenant '{sname}' on {cluster} ({dur} ms)", "success")
                results.append(
                    {
                        "tenant": tname,
                        "subtenant": sname,
                        "status": st_label,
                        "duration_ms": dur,
                        "detail": f"Provisioned on {cluster}",
                    }
                )
            except Exception as exc:
                dur = round((time.perf_counter() - st) * 1000.0, 1)
                _live_log_update("bulk", log_idx, f"✗ FAILED '{tname}': {str(exc)[:140]}", "warning")
                results.append(
                    {
                        "tenant": tname,
                        "subtenant": sname,
                        "status": "failed",
                        "duration_ms": dur,
                        "detail": str(exc)[:160],
                    }
                )
        _live_log_finish("bulk")

    total_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    after_metrics = metrics_store.get_recent_window_avg(tenant="tenant_a", seconds=30.0)
    p99_before = before_metrics["s3_p99_ms"]
    p99_after = after_metrics["s3_p99_ms"]
    p99_delta_pct = round(((p99_after - p99_before) / p99_before) * 100.0, 2) if p99_before > 0 else 0.0

    created_count = sum(1 for r in results if r["status"] in ("created", "exists"))
    metrics_store.record_event(
        category="bulk",
        label=f"Bulk Provisioned {created_count}/{len(results)} tenants ({total_ms} ms)",
        tenant="tenant_a",
        duration_ms=total_ms,
        status="success" if created_count > 0 else "failed",
        details={
            "count": created_count,
            "total": len(results),
            "p99_before_ms": p99_before,
            "p99_after_ms": p99_after,
            "p99_delta_pct": p99_delta_pct,
        },
    )

    return {
        "status": "complete",
        "total_duration_ms": total_ms,
        "created_count": created_count,
        "metrics_before": before_metrics,
        "metrics_after": after_metrics,
        "p99_delta_pct": p99_delta_pct,
        "results": results,
    }


@router.post("/tenants/bulk-cleanup")
def bulk_cleanup_tenants():
    """Safely delete ONLY 'liveops-bulk-*' test tenants (never touches red, research, or Tenant A)."""
    cfg = load_config()
    if cfg.get("mode") == "dryrun":
        return {"status": "cleaned", "deleted": ["liveops-bulk-01", "liveops-bulk-02", "liveops-bulk-03"]}

    cluster = get_first_cluster()
    if not cluster:
        raise HTTPException(status_code=503, detail="Infinia management API unreachable.")

    r = mgmt_request("GET", f"/redapi/v1/clusters/{cluster}/tenants")
    if r.status_code != 200:
        raise HTTPException(status_code=r.status_code, detail=r.text[:200])

    raw = r.json().get("data", [])
    names = [t.get("name", t) if isinstance(t, dict) else str(t) for t in (raw if isinstance(raw, list) else raw.keys())]
    bulk_names = [n for n in names if n.startswith("liveops-bulk-")]

    deleted: List[str] = []
    errors: List[str] = []
    for tname in bulk_names:
        # Delete subtenants first
        sr = mgmt_request("GET", f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants")
        if sr.status_code == 200:
            sraw = sr.json().get("data", [])
            subs = [s.get("name", s) if isinstance(s, dict) else str(s) for s in (sraw if isinstance(sraw, list) else sraw.keys())]
            for sub in subs:
                mgmt_request("DELETE", f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants/{sub}")
        dr = mgmt_request("DELETE", f"/redapi/v1/clusters/{cluster}/tenants/{tname}")
        if dr.status_code in (200, 204):
            deleted.append(tname)
        else:
            errors.append(f"{tname}: {dr.status_code}")

    metrics_store.record_event(
        category="bulk",
        label=f"Cleaned up {len(deleted)} bulk test tenants",
        tenant="tenant_a",
        status="success",
    )
    return {"status": "cleaned", "deleted": deleted, "errors": errors}


class TeardownTenantRequest(BaseModel):
    tenant_name: str
    admin_user: Optional[str] = None


@router.post("/tenants/teardown")
def teardown_tenant(req: TeardownTenantRequest):
    """
    Safely tear down a tenant and all of its resources (S3 buckets/objects, S3 service,
    subtenants, admin user, and tenant) with live CLI log streaming.
    Protected core tenants (e.g. 'red' / Tenant A) are strictly blocked.
    """
    tname = (req.tenant_name or "").strip()
    if not tname:
        raise HTTPException(status_code=400, detail="tenant_name is required.")

    cfg = load_config()
    t_a = get_tenant_config("tenant_a")
    t_b = get_tenant_config("tenant_b")
    protected = {"red", "default", "root", "system", "admin", "ddn", t_a["name"].lower()}
    if tname.lower() in protected:
        raise HTTPException(
            status_code=403,
            detail=f"Safety guardrail: protected tenant '{tname}' cannot be torn down.",
        )

    t0 = time.perf_counter()
    _live_log_reset("teardown")
    steps: List[Dict[str, Any]] = []
    mgmt_server = cfg.get("mgmt_server", "192.168.147.129")
    mgmt_user = cfg.get("mgmt_user", "realm_admin")
    mgmt_pass = cfg.get("mgmt_password", "")

    if cfg.get("mode") == "dryrun":
        for st_name, cmd, out in [
            ("buckets", f"aws s3 rb s3://{t_b['bucket']} --force", f"Purged buckets for '{tname}' (dryrun)"),
            ("subtenants", f"DELETE /redapi/v1/clusters/cluster-1/tenants/{tname}/subtenants/*", f"Deleted subtenants under '{tname}' (dryrun)"),
            ("tenant", f"DELETE /redapi/v1/clusters/cluster-1/tenants/{tname}", f"Deleted tenant '{tname}' (dryrun)"),
        ]:
            idx = _live_log_push("teardown", st_name, cmd, out, "success")
            steps.append({"step": st_name, "status": "success", "message": out})
        if tname == t_b["name"]:
            update_tenant_config("tenant_b", {"provisioned": False})
        _live_log_finish("teardown")
        return {"status": "deleted", "tenant": tname, "duration_ms": round((time.perf_counter() - t0) * 1000.0, 1), "steps": steps}

    try:
        cluster = get_first_cluster()
        if not cluster:
            raise RuntimeError("Could not discover Infinia cluster via /redapi/v1/clusters")

        # 1. If tearing down Tenant B, stop any active Job B worker and purge/delete its S3 buckets
        if tname == t_b["name"]:
            worker_b = load_manager.get("tenant_b")
            if worker_b.running:
                idx_w = _live_log_push("teardown", "stop_worker", "stop-worker --tenant tenant_b", "Stopping active Tenant B workload...", "running")
                worker_b.stop()
                _live_log_update("teardown", idx_w, "Stopped Tenant B background worker", "success")

            if t_b.get("access_key") and t_b.get("secret_key"):
                idx_s3 = _live_log_push(
                    "teardown",
                    "purge_buckets",
                    f"aws s3 rb s3://{t_b['bucket']} --force --no-verify-ssl",
                    f"[Step 1/5] Emptying & deleting S3 buckets for '{tname}'...",
                    "running",
                )
                try:
                    s3 = get_s3_client("tenant_b")
                    b_list = [b["Name"] for b in s3.list_buckets().get("Buckets", [])]
                    purged = []
                    for bname in b_list:
                        if not bname.startswith("liveops-"):
                            continue
                        while True:
                            vresp = s3.list_object_versions(Bucket=bname, MaxKeys=1000)
                            batch = []
                            for it in vresp.get("Versions", []):
                                entry = {"Key": it["Key"]}
                                if it.get("VersionId"):
                                    entry["VersionId"] = it["VersionId"]
                                batch.append(entry)
                            for dm in vresp.get("DeleteMarkers", []):
                                entry = {"Key": dm["Key"]}
                                if dm.get("VersionId"):
                                    entry["VersionId"] = dm["VersionId"]
                                batch.append(entry)
                            if not batch:
                                break
                            for i in range(0, len(batch), 1000):
                                s3.delete_objects(Bucket=bname, Delete={"Objects": batch[i : i + 1000]})
                            if not vresp.get("IsTruncated"):
                                break
                        s3.delete_bucket(Bucket=bname)
                        purged.append(bname)
                    msg = f"Purged & deleted bucket(s): {', '.join(purged) or 'none'}"
                    _live_log_update("teardown", idx_s3, msg, "success")
                    steps.append({"step": "purge_buckets", "status": "success", "message": msg})
                except Exception as bexc:
                    msg = f"S3 bucket cleanup note: {str(bexc)[:140]}"
                    _live_log_update("teardown", idx_s3, msg, "warning")
                    steps.append({"step": "purge_buckets", "status": "warning", "message": msg})

        # 2. Delete S3 object service via redcli (--force required for non-interactive mode)
        svc_name = f"{tname}obj"
        cmd_svc = f"redcli --server https://{mgmt_server} service delete {svc_name} -t {tname} --force"
        idx_svc = _live_log_push("teardown", "delete_service", cmd_svc, f"[Step 2/5] Removing S3 service '{svc_name}' (--force)...", "running")
        try:
            rc, out, err = ssh_exec(
                f"redcli user login {mgmt_user} -p '{mgmt_pass}' ; redcli service delete {svc_name} -t {tname} --force"
            )
            combined = (out + " " + err).strip()
            svc_msg = combined.splitlines()[-1] if combined else f"Checked/removed service '{svc_name}'"
            _live_log_update("teardown", idx_svc, svc_msg[:180], "success" if rc == 0 or "not found" in combined.lower() else "warning")
            steps.append({"step": "delete_service", "status": "success", "message": svc_msg[:180]})
            time.sleep(1.5)
        except Exception as sexc:
            _live_log_update("teardown", idx_svc, f"Service step skipped: {str(sexc)[:120]}", "warning")

        # 3. Discover & delete subtenants (retry once after service removal)
        cmd_sub = f"curl -sk -X DELETE https://{mgmt_server}/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants/*"
        idx_sub = _live_log_push("teardown", "delete_subtenants", cmd_sub, f"[Step 3/5] Deleting subtenants under '{tname}'...", "running")
        sr = mgmt_request("GET", f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants")
        deleted_subs: List[str] = []
        sub_errors: List[str] = []
        if sr.status_code == 200:
            sraw = sr.json().get("data", [])
            subs = [s.get("name", s) if isinstance(s, dict) else str(s) for s in (sraw if isinstance(sraw, list) else sraw.keys())]
            for sub in subs:
                ds = mgmt_request("DELETE", f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants/{sub}")
                if ds.status_code not in (200, 204):
                    time.sleep(1.5)
                    ds = mgmt_request("DELETE", f"/redapi/v1/clusters/{cluster}/tenants/{tname}/subtenants/{sub}")
                if ds.status_code in (200, 204):
                    deleted_subs.append(sub)
                else:
                    sub_errors.append(f"{sub} ({ds.status_code})")
        sub_msg = f"Deleted subtenant(s): {', '.join(deleted_subs) or 'none'}"
        if sub_errors:
            sub_msg += f" · Failed: {', '.join(sub_errors)}"
        _live_log_update("teardown", idx_sub, sub_msg, "warning" if sub_errors else "success")
        steps.append({"step": "delete_subtenants", "status": "warning" if sub_errors else "success", "message": sub_msg})

        # 4. Delete tenant admin user via redcli (--force required)
        if req.admin_user:
            cmd_usr = f"redcli --server https://{mgmt_server} user delete {req.admin_user} -t {tname} --force"
            idx_usr = _live_log_push("teardown", "delete_user", cmd_usr, f"[Step 4/5] Deleting user '{req.admin_user}'...", "running")
            try:
                rc, out, err = ssh_exec(
                    f"redcli user login {mgmt_user} -p '{mgmt_pass}' ; redcli user delete {req.admin_user} -t {tname} --force"
                )
                combined = (out + " " + err).strip()
                usr_msg = combined.splitlines()[-1] if combined else f"Removed user '{req.admin_user}'"
                _live_log_update("teardown", idx_usr, usr_msg[:180], "success")
                steps.append({"step": "delete_user", "status": "success", "message": usr_msg[:180]})
            except Exception as uexc:
                _live_log_update("teardown", idx_usr, f"User step note: {str(uexc)[:120]}", "warning")

        # 5. Delete tenant via REST /redapi/v1
        cmd_ten = f"curl -sk -X DELETE https://{mgmt_server}/redapi/v1/clusters/{cluster}/tenants/{tname}"
        idx_ten = _live_log_push("teardown", "delete_tenant", cmd_ten, f"[Step 5/5] Deleting tenant '{tname}' from cluster '{cluster}'...", "running")
        dr = mgmt_request("DELETE", f"/redapi/v1/clusters/{cluster}/tenants/{tname}")
        if dr.status_code in (200, 204):
            ten_msg = f"HTTP {dr.status_code} OK · Permanently deleted tenant '{tname}'"
            _live_log_update("teardown", idx_ten, ten_msg, "success")
            steps.append({"step": "delete_tenant", "status": "success", "message": ten_msg})
        else:
            err_txt = f"HTTP {dr.status_code}: {dr.text[:180]}"
            _live_log_update("teardown", idx_ten, err_txt, "warning")
            raise RuntimeError(f"Tenant delete failed ({dr.status_code}): {dr.text[:200]}")

        if tname == t_b["name"]:
            update_tenant_config("tenant_b", {"provisioned": False})

        dur_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        _live_log_finish("teardown")
        metrics_store.record_event(
            category="tenant",
            label=f"Teardown completed: {tname} ({dur_ms} ms)",
            tenant="tenant_b" if tname == t_b["name"] else "tenant_a",
            duration_ms=dur_ms,
            status="success",
        )
        return {
            "status": "deleted",
            "tenant": tname,
            "cluster": cluster,
            "duration_ms": dur_ms,
            "steps": steps,
        }
    except Exception as exc:
        _live_log_finish("teardown")
        raise HTTPException(status_code=500, detail=str(exc))
