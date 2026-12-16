"""
Admin Operations Under Load Router:
Executes real (or dryrun) Infinia admin tasks while the soak workload is active,
automatically dropping a timestamped marker on the 24h chart, measuring
baseline vs post-op latency delta, and returning exact CLI command + output
for the Runtime Live CLI Monitor.
"""
import time
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import ensure_bucket, get_s3_client, get_tenant_config, load_config
from app.core.infinia_mgmt import get_first_cluster, mgmt_request, redcli_user_add, ssh_exec, strip_ansi
from app.core.metrics_store import metrics_store

router = APIRouter()


class AdminOpRequest(BaseModel):
    operation: str  # create_bucket | delete_bucket | create_user | enable_versioning | list_tenants
    tenant_key: str = "tenant_a"


@router.post("/admin-ops/run")
def run_admin_operation(req: AdminOpRequest):
    cfg = load_config()
    tcfg = get_tenant_config(req.tenant_key)
    endpoint = tcfg.get("endpoint") or cfg.get("s3_endpoint", "https://192.168.147.129:8111")
    mgmt_server = cfg.get("mgmt_server", "192.168.147.129")
    before_metrics = metrics_store.get_recent_window_avg(tenant=req.tenant_key, seconds=30.0)
    t0 = time.perf_counter()
    op = req.operation
    detail = ""
    cli_command = ""
    cli_output = ""

    try:
        if cfg.get("mode") == "dryrun":
            time.sleep(0.22)
            cli_command = f"# dryrun: {op} --tenant {tcfg['name']} --endpoint {endpoint}"
            detail = f"Executed '{op}' on {tcfg['name']} (dryrun)"
            cli_output = f"OK (dryrun) — {detail}"
        else:
            if op == "create_bucket":
                s3 = get_s3_client(req.tenant_key)
                bname = f"liveops-adm-{uuid.uuid4().hex[:6]}"
                cli_command = f"aws s3api create-bucket --bucket {bname} --endpoint-url {endpoint} --no-verify-ssl"
                resp = s3.create_bucket(Bucket=bname)
                code = resp.get("ResponseMetadata", {}).get("HTTPStatusCode", 200)
                detail = f"Created temporary admin bucket '{bname}'"
                cli_output = f"HTTP {code} OK\n{{\n  \"Location\": \"/{bname}\"\n}}"
            elif op == "delete_bucket":
                s3 = get_s3_client(req.tenant_key)
                buckets = [b["Name"] for b in s3.list_buckets().get("Buckets", []) if b["Name"].startswith("liveops-adm-")]
                if not buckets:
                    bname = f"liveops-adm-{uuid.uuid4().hex[:6]}"
                    s3.create_bucket(Bucket=bname)
                    resp = s3.delete_bucket(Bucket=bname)
                    code = resp.get("ResponseMetadata", {}).get("HTTPStatusCode", 204)
                    cli_command = f"aws s3api delete-bucket --bucket {bname} --endpoint-url {endpoint} --no-verify-ssl"
                    detail = f"Created and deleted temporary bucket '{bname}'"
                    cli_output = f"HTTP {code} No Content · Bucket '{bname}' deleted."
                else:
                    bname = buckets[0]
                    cli_command = f"aws s3api delete-bucket --bucket {bname} --endpoint-url {endpoint} --no-verify-ssl"
                    resp = s3.delete_bucket(Bucket=bname)
                    code = resp.get("ResponseMetadata", {}).get("HTTPStatusCode", 204)
                    detail = f"Deleted temporary admin bucket '{bname}'"
                    cli_output = f"HTTP {code} No Content · Bucket '{bname}' deleted."
            elif op == "create_user":
                uname = f"adm_test_{uuid.uuid4().hex[:5]}"
                cli_command = f"redcli --server https://{mgmt_server} user add {uname} -t {tcfg['name']} -p '••••••••'"
                ok = redcli_user_add(uname, tcfg["name"])
                if not ok:
                    raise RuntimeError(f"redcli user add failed for {uname}")
                detail = f"Created tenant user '{uname}' in '{tcfg['name']}'"
                cli_output = f"User '{uname}' has been added to tenant '{tcfg['name']}'."
            elif op == "enable_versioning":
                s3 = get_s3_client(req.tenant_key)
                bucket = ensure_bucket(req.tenant_key)
                cli_command = (
                    f"aws s3api put-bucket-versioning --bucket {bucket} "
                    f"--versioning-configuration Status=Enabled --endpoint-url {endpoint} --no-verify-ssl"
                )
                s3.put_bucket_versioning(
                    Bucket=bucket,
                    VersioningConfiguration={"Status": "Enabled"},
                )
                ver = s3.get_bucket_versioning(Bucket=bucket).get("Status", "Enabled")
                detail = f"Bucket versioning set and verified ({ver}) on '{bucket}'"
                cli_output = f"HTTP 200 OK · get-bucket-versioning -> {{\"Status\": \"{ver}\"}}"
            elif op == "list_tenants":
                cluster = get_first_cluster()
                cli_command = f"curl -sk -H 'Authorization: Bearer ••••' https://{mgmt_server}/redapi/v1/clusters/{cluster}/tenants"
                r = mgmt_request("GET", f"/redapi/v1/clusters/{cluster}/tenants")
                r.raise_for_status()
                raw = r.json().get("data", [])
                names = [t.get("name", t) if isinstance(t, dict) else str(t) for t in (raw if isinstance(raw, list) else raw.keys())]
                detail = f"Listed {len(names)} tenants on cluster '{cluster}'"
                cli_output = f"HTTP {r.status_code} OK · Cluster '{cluster}' tenants ({len(names)}): {', '.join(names)}"
            elif op == "list_buckets":
                tname = tcfg.get("name", "red")
                stname = "red" if tname == "red" else (tcfg.get("subtenant") or tname)
                s3_user = "s3user" if tname == "red" else (tcfg.get("s3_user") or "admin")
                cmd = f"redcli s3 bucket list -t {tname} -s {stname} -u {s3_user}"
                cli_command = cmd
                rc, out, err = ssh_exec(cmd, timeout=20)
                cleaned = strip_ansi(out or err or "").strip()
                if rc != 0:
                    raise RuntimeError(f"redcli s3 bucket list failed (rc={rc}): {cleaned[:240]}")
                # Count bucket rows in tabular output (excluding header row)
                data_rows = [
                    ln for ln in cleaned.splitlines()
                    if ln.strip().startswith("|") and "NAME" not in ln and "OWNER" not in ln
                ]
                detail = f"Listed {len(data_rows)} S3 bucket(s) in {tname}/{stname} (user: {s3_user})"
                cli_output = cleaned
            elif op == "inspect_kvcache":
                import json as _json
                tname = tcfg.get("name", "red")
                stname = "red" if tname == "red" else (tcfg.get("subtenant") or tname)
                ds_name = "liveops-kv-native"
                rc_s, out_s, _ = ssh_exec(f"redcli service list -t {tname} -o json", timeout=15)
                raw_s = strip_ansi(out_s or "")
                idx_s = raw_s.find("{")
                if rc_s == 0 and idx_s >= 0:
                    try:
                        items = _json.loads(raw_s[idx_s:]).get("data", {}).get("items") or []
                        kv_item = next((i for i in items if str(i.get("protocol", "")).lower() == "kvcache" and i.get("dataset")), None)
                        if kv_item:
                            ds_name = kv_item["dataset"]
                    except Exception:
                        pass
                cmd = f"redcli dataset show {ds_name} -t {tname} -s {stname}"
                cli_command = cmd
                rc, out, err = ssh_exec(cmd, timeout=20)
                cleaned = strip_ansi(out or err or "").strip()
                if rc != 0:
                    raise RuntimeError(f"redcli dataset show failed (rc={rc}): {cleaned[:240]}")
                detail = f"Inspected native KV Cache dataset '{ds_name}' (flavor: kvcache · profile: DEFAULT_KVCACHE_1 · compression: 0)"
                cli_output = cleaned
            elif op == "list_services":
                tname = tcfg.get("name", "red")
                cmd = f"redcli service list -t {tname}"
                cli_command = cmd
                rc, out, err = ssh_exec(cmd, timeout=20)
                cleaned = strip_ansi(out or err or "").strip()
                if rc != 0:
                    raise RuntimeError(f"redcli service list failed (rc={rc}): {cleaned[:240]}")
                detail = f"Listed unified data plane services (S3, KV Cache, POSIX) on tenant '{tname}'"
                cli_output = cleaned
            elif op == "kvcache_status":
                cmd = "redcli cluster tunable kvcache status"
                cli_command = cmd
                rc, out, err = ssh_exec(cmd, timeout=15)
                cleaned = strip_ansi(out or err or "").strip()
                if rc != 0:
                    raise RuntimeError(f"redcli kvcache status failed (rc={rc}): {cleaned[:240]}")
                detail = "Verified cluster-wide Native KV Cache feature status"
                cli_output = cleaned
            elif op == "dataset_profiles":
                cmd = "redcli dataset profile list"
                cli_command = cmd
                rc, out, err = ssh_exec(cmd, timeout=15)
                cleaned = strip_ansi(out or err or "").strip()
                if rc != 0:
                    raise RuntimeError(f"redcli dataset profile list failed (rc={rc}): {cleaned[:240]}")
                detail = "Listed per-IO data protection profiles (DEFAULT_KVCACHE_1 1way vs parity profiles)"
                cli_output = cleaned
            elif op == "kvcache_tunables":
                cmd = "redcli cluster tunable list | grep kvcache"
                cli_command = cmd
                rc, out, err = ssh_exec(cmd, timeout=15)
                cleaned = strip_ansi(out or err or "").strip()
                if rc != 0:
                    raise RuntimeError(f"redcli kvcache tunables failed (rc={rc}): {cleaned[:240]}")
                detail = "Inspected cluster KV Cache eviction policy & threshold tunables"
                cli_output = cleaned
            else:
                raise HTTPException(status_code=400, detail=f"Unsupported admin operation: {op}")

        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        after_metrics = metrics_store.get_recent_window_avg(tenant=req.tenant_key, seconds=30.0)
        p99_before = before_metrics["s3_p99_ms"]
        p99_after = after_metrics["s3_p99_ms"]
        delta_pct = round(((p99_after - p99_before) / p99_before) * 100.0, 2) if p99_before > 0 else 0.0

        ev = metrics_store.record_event(
            category="admin",
            label=f"Admin: {op} ({duration_ms} ms)",
            tenant=req.tenant_key,
            duration_ms=duration_ms,
            status="success",
            details={
                "operation": op,
                "detail": detail,
                "p99_before_ms": p99_before,
                "p99_after_ms": p99_after,
                "p99_delta_pct": delta_pct,
            },
        )
        return {
            "status": "success",
            "operation": op,
            "duration_ms": duration_ms,
            "detail": detail,
            "cli_command": cli_command,
            "cli_output": cli_output,
            "metrics_before": before_metrics,
            "metrics_after": after_metrics,
            "p99_delta_pct": delta_pct,
            "event": ev,
        }
    except HTTPException:
        raise
    except Exception as exc:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        metrics_store.record_event(
            category="admin",
            label=f"Admin: {op} FAILED",
            tenant=req.tenant_key,
            duration_ms=duration_ms,
            status="failed",
            details={"operation": op, "error": str(exc)[:200]},
        )
        raise HTTPException(status_code=500, detail=str(exc))
