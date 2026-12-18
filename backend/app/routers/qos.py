"""
DDN Infinia 2.5.1 — Fair-Share Quality of Service (QoS) Router.

Provides:
  - Live cluster QoS credit tunables (c2s_credit_high / c2s_credit_low) via redcli
  - Live tenant I/O priority management (high=3x / med=2x / low=1x) via redcli tenant update -i
  - Controlled 15s / 30s / 60s parallel S3 contention drill using dedicated buckets
    ('liveops-qos-a' and 'liveops-qos-b') so object counts remain visibly verifiable in
    Infinia Explorer during and after the test without polluting KV-cache buckets.
"""
import math
import os
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional

from botocore.exceptions import ClientError
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import get_s3_client, get_tenant_config
from app.core.infinia_mgmt import ssh_exec, strip_ansi
from app.core.metrics_store import metrics_store

router = APIRouter()

QOS_BUCKET_A = "liveops-qos-a"
QOS_BUCKET_B = "liveops-qos-b"

_VALID_PRIORITIES = {"high", "med", "medium", "low"}


class QosPriorityRequest(BaseModel):
    tenant_key: str  # "tenant_a" | "tenant_b"
    priority: str  # "high" | "med" | "low"


class QosDrillRequest(BaseModel):
    duration_sec: int = 30  # 15 | 30 | 60
    threads_per_tenant: int = 12
    mode: str = "contention"  # "contention" | "solo_b"


class _QosDrillState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running = False
        self.running_mode: str = "contention"
        self.stop_event = threading.Event()
        self.started_at: float = 0.0
        self.duration_sec: int = 30
        self.threads_per_tenant: int = 12
        self.priorities: Dict[str, str] = {"tenant_a": "medium", "tenant_b": "low"}
        self.credits: Dict[str, int] = {"c2s_credit_high": 32, "c2s_credit_low": 32}
        self.live_ops: Dict[str, int] = {"tenant_a": 0, "tenant_b": 0}
        self.live_errors: Dict[str, int] = {"tenant_a": 0, "tenant_b": 0}
        self.solo_baseline: Optional[Dict[str, Any]] = None
        self.last_result: Optional[Dict[str, Any]] = None
        self.last_error: Optional[str] = None
        self._thread: Optional[threading.Thread] = None


qos_state = _QosDrillState()


def _percentile(values: List[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int(math.ceil((p / 100.0) * len(s))) - 1))
    return round(s[idx], 1)


def _normalize_prio(p: str) -> str:
    low = (p or "").strip().lower()
    if low == "medium":
        return "med"
    if low in ("high", "med", "low"):
        return low
    raise HTTPException(status_code=400, detail=f"Invalid priority '{p}'. Use high, med, or low.")


def _display_prio(p: str) -> str:
    low = (p or "").strip().lower()
    if low in ("med", "medium"):
        return "medium"
    return low or "medium"


def _fetch_cluster_qos_info() -> Dict[str, Any]:
    """Read live c2s_credit_high/low tunables and tenant IO priorities from Infinia via redcli."""
    credits: Dict[str, int] = {"c2s_credit_high": 0, "c2s_credit_low": 0}
    tenant_priorities: Dict[str, str] = {}

    rc1, out1, _ = ssh_exec("redcli cluster tunable list | grep c2s_credit", timeout=15)
    if rc1 == 0:
        for ln in strip_ansi(out1 or "").splitlines():
            parts = [p.strip() for p in ln.split("|") if p.strip()]
            if len(parts) >= 2 and parts[0] in credits:
                try:
                    credits[parts[0]] = int(parts[1])
                except ValueError:
                    pass

    rc2, out2, _ = ssh_exec("redcli tenant list", timeout=15)
    if rc2 == 0:
        for ln in strip_ansi(out2 or "").splitlines():
            parts = [p.strip() for p in ln.split("|") if p.strip()]
            # Columns: NAME | ALLOCATED | USAGE | PROVISIONING | IO PRIORITY | PRIMARY ADMIN
            if len(parts) >= 5 and parts[0] not in ("NAME", "CAPACITY"):
                tname = parts[0]
                prio = parts[4].lower()
                if prio in ("high", "medium", "med", "low"):
                    tenant_priorities[tname] = _display_prio(prio)
                elif prio.isdigit():
                    v = int(prio)
                    tenant_priorities[tname] = "high" if v >= 40 else ("medium" if v >= 24 else "low")

    return {"credits": credits, "tenant_priorities": tenant_priorities}


def _ensure_qos_bucket(s3, bucket: str) -> None:
    try:
        s3.head_bucket(Bucket=bucket)
    except ClientError:
        s3.create_bucket(Bucket=bucket)


def _count_bucket_objects(s3, bucket: str) -> Dict[str, Any]:
    try:
        s3.head_bucket(Bucket=bucket)
    except ClientError:
        return {"exists": False, "count": 0, "total_mb": 0.0}
    count = 0
    total_bytes = 0
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix="qos-test/"):
        for obj in page.get("Contents", []):
            count += 1
            total_bytes += int(obj.get("Size", 0))
    return {"exists": True, "count": count, "total_mb": round(total_bytes / (1024 * 1024), 1)}


def _empty_qos_prefix(s3, bucket: str) -> int:
    try:
        s3.head_bucket(Bucket=bucket)
    except ClientError:
        return 0
    deleted = 0
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix="qos-test/"):
        objs = page.get("Contents", [])
        if not objs:
            continue
        for i in range(0, len(objs), 500):
            batch = [{"Key": o["Key"]} for o in objs[i : i + 500]]
            s3.delete_objects(Bucket=bucket, Delete={"Objects": batch, "Quiet": True})
            deleted += len(batch)
    return deleted


def get_latest_qos_result() -> Optional[Dict[str, Any]]:
    with qos_state.lock:
        return qos_state.last_result


@router.get("/qos/status")
def get_qos_status(include_buckets: bool = True):
    """Return live QoS tunables, tenant priorities, dedicated QoS bucket counts, and drill progress."""
    t_a = get_tenant_config("tenant_a")
    t_b = get_tenant_config("tenant_b")
    name_a = t_a.get("name", "red")
    name_b = t_b.get("name", "liveops-tenant-b")
    b_provisioned = bool(t_b.get("provisioned") and t_b.get("access_key"))

    with qos_state.lock:
        is_running = qos_state.running
        running_mode = qos_state.running_mode
        elapsed = round(max(0.0, time.time() - qos_state.started_at), 1) if is_running else 0.0
        live_a = qos_state.live_ops["tenant_a"]
        live_b = qos_state.live_ops["tenant_b"]
        err_a = qos_state.live_errors["tenant_a"]
        err_b = qos_state.live_errors["tenant_b"]
        dur = qos_state.duration_sec
        cached_prios = dict(qos_state.priorities)
        cached_credits = dict(qos_state.credits)
        solo_base = qos_state.solo_baseline
        last_res = qos_state.last_result
        last_err = qos_state.last_error

    # Avoid slow SSH polling while a drill is actively saturating the VM
    if is_running:
        credits = cached_credits
        prio_a = cached_prios.get("tenant_a", "high")
        prio_b = cached_prios.get("tenant_b", "low")
        buckets_info = {
            "tenant_a": {"bucket": QOS_BUCKET_A, "exists": True, "count": live_a, "total_mb": round(live_a * 0.5, 1)},
            "tenant_b": {"bucket": QOS_BUCKET_B, "exists": True, "count": live_b, "total_mb": round(live_b * 0.5, 1)},
        }
    else:
        info = _fetch_cluster_qos_info()
        credits = info["credits"]
        t_prios = info["tenant_priorities"]
        prio_a = t_prios.get(name_a, cached_prios.get("tenant_a", "medium"))
        prio_b = t_prios.get(name_b, cached_prios.get("tenant_b", "low")) if b_provisioned else "unprovisioned"
        with qos_state.lock:
            qos_state.credits = credits
            qos_state.priorities = {"tenant_a": prio_a, "tenant_b": prio_b}
        buckets_info = {
            "tenant_a": {"bucket": QOS_BUCKET_A, "exists": False, "count": 0, "total_mb": 0.0},
            "tenant_b": {"bucket": QOS_BUCKET_B, "exists": False, "count": 0, "total_mb": 0.0},
        }
        if include_buckets:
            try:
                buckets_info["tenant_a"] = {"bucket": QOS_BUCKET_A, **_count_bucket_objects(get_s3_client("tenant_a"), QOS_BUCKET_A)}
            except Exception:
                pass
            if b_provisioned:
                try:
                    buckets_info["tenant_b"] = {"bucket": QOS_BUCKET_B, **_count_bucket_objects(get_s3_client("tenant_b"), QOS_BUCKET_B)}
                except Exception:
                    pass

    return {
        "tenant_a": {"name": name_a, "priority": prio_a, "bucket": QOS_BUCKET_A},
        "tenant_b": {"name": name_b, "provisioned": b_provisioned, "priority": prio_b, "bucket": QOS_BUCKET_B},
        "credits": credits,
        "running": is_running,
        "running_mode": running_mode,
        "progress": {
            "elapsed_sec": elapsed,
            "duration_sec": dur,
            "pct": min(100, int(round((elapsed / max(1, dur)) * 100))) if is_running else 0,
            "tenant_a_ops": live_a,
            "tenant_b_ops": live_b,
            "tenant_a_errors": err_a,
            "tenant_b_errors": err_b,
            "live_ratio": round(live_a / max(1, live_b), 2) if (live_a > 0 and live_b > 0) else 0.0,
        },
        "buckets": buckets_info,
        "solo_baseline": solo_base,
        "last_result": last_res,
        "last_error": last_err,
    }


@router.post("/qos/priority")
def update_tenant_qos_priority(req: QosPriorityRequest):
    """Update a tenant's Fair-Share I/O priority live via redcli tenant update -i."""
    if req.tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=400, detail="tenant_key must be tenant_a or tenant_b.")
    tcfg = get_tenant_config(req.tenant_key)
    if req.tenant_key == "tenant_b" and not tcfg.get("provisioned"):
        raise HTTPException(status_code=400, detail="Provision Tenant B first on Live Tenant Onboarding.")

    prio_flag = _normalize_prio(req.priority)
    tname = tcfg.get("name", "red" if req.tenant_key == "tenant_a" else "liveops-tenant-b")
    cmd = f"redcli tenant update {tname} -i {prio_flag}"
    t0 = time.perf_counter()
    rc, out, err = ssh_exec(cmd, timeout=20)
    ms = round((time.perf_counter() - t0) * 1000.0, 2)
    cleaned = strip_ansi(out or err or "").strip()
    if rc != 0:
        raise HTTPException(status_code=500, detail=f"Failed to update QoS priority: {cleaned[:240]}")

    disp = _display_prio(prio_flag)
    with qos_state.lock:
        qos_state.priorities[req.tenant_key] = disp

    metrics_store.record_event(
        category="qos",
        label=f"QoS Priority: {tname} → {disp.upper()} ({ms} ms)",
        tenant=req.tenant_key,
        duration_ms=ms,
        status="success",
        details={"tenant": tname, "priority": disp, "command": cmd},
    )

    return {
        "status": "updated",
        "tenant_key": req.tenant_key,
        "tenant_name": tname,
        "priority": disp,
        "command": cmd,
        "cli_output": cleaned,
        "duration_ms": ms,
    }


def _run_qos_drill_worker(duration_sec: int, threads_per_tenant: int, prio_a: str, prio_b: str, credits: Dict[str, int]) -> None:
    """Background worker executing identical parallel 512 KB S3 PUT storms on liveops-qos-a and liveops-qos-b."""
    try:
        s3_a = get_s3_client("tenant_a")
        s3_b = get_s3_client("tenant_b")
        _ensure_qos_bucket(s3_a, QOS_BUCKET_A)
        _ensure_qos_bucket(s3_b, QOS_BUCKET_B)
        # Clean previous drill objects so Explorer shows exact counts for THIS run
        _empty_qos_prefix(s3_a, QOS_BUCKET_A)
        _empty_qos_prefix(s3_b, QOS_BUCKET_B)

        payload = os.urandom(512 * 1024)  # 512 KB per PUT
        t_start = time.perf_counter()
        stop_at = t_start + float(duration_sec)
        with qos_state.lock:
            qos_state.started_at = time.time()

        lat_a: List[float] = []
        lat_b: List[float] = []
        lat_lock = threading.Lock()

        # Track per-window latencies for live Runtime Dashboard plotting every 3s
        win_a: List[float] = []
        win_b: List[float] = []

        def _blast(tenant_key: str, s3_client, bucket: str, tid: int) -> None:
            idx = 0
            while not qos_state.stop_event.is_set() and time.perf_counter() < stop_at:
                key = f"qos-test/{tenant_key}/t{tid:02d}-{idx:05d}.bin"
                idx += 1
                op0 = time.perf_counter()
                try:
                    s3_client.put_object(Bucket=bucket, Key=key, Body=payload)
                    dt_ms = (time.perf_counter() - op0) * 1000.0
                    with lat_lock:
                        if tenant_key == "tenant_a":
                            lat_a.append(dt_ms)
                            win_a.append(dt_ms)
                        else:
                            lat_b.append(dt_ms)
                            win_b.append(dt_ms)
                    with qos_state.lock:
                        qos_state.live_ops[tenant_key] += 1
                except Exception:
                    with qos_state.lock:
                        qos_state.live_errors[tenant_key] += 1

        def _telemetry_sampler() -> None:
            while not qos_state.stop_event.is_set() and time.perf_counter() < stop_at:
                time.sleep(3.0)
                with lat_lock:
                    sa = list(win_a)
                    sb = list(win_b)
                    win_a.clear()
                    win_b.clear()
                if sa:
                    metrics_store.record_metric(
                        tenant="tenant_a",
                        workload_mode="qos_drill",
                        ttft_ms=0.0,
                        tokens_per_sec=0.0,
                        s3_p50_ms=round(statistics.median(sa), 2),
                        s3_p99_ms=_percentile(sa, 99),
                        ops_per_sec=round(len(sa) / 3.0, 1),
                        throughput_mbps=round((len(sa) * 0.5) / 3.0, 1),
                        error_count=0,
                    )
                if sb:
                    metrics_store.record_metric(
                        tenant="tenant_b",
                        workload_mode="qos_drill",
                        ttft_ms=0.0,
                        tokens_per_sec=0.0,
                        s3_p50_ms=round(statistics.median(sb), 2),
                        s3_p99_ms=_percentile(sb, 99),
                        ops_per_sec=round(len(sb) / 3.0, 1),
                        throughput_mbps=round((len(sb) * 0.5) / 3.0, 1),
                        error_count=0,
                    )

        sampler_t = threading.Thread(target=_telemetry_sampler, daemon=True)
        sampler_t.start()

        with ThreadPoolExecutor(max_workers=threads_per_tenant * 2) as pool:
            futs = []
            for i in range(threads_per_tenant):
                futs.append(pool.submit(_blast, "tenant_a", s3_a, QOS_BUCKET_A, i))
                futs.append(pool.submit(_blast, "tenant_b", s3_b, QOS_BUCKET_B, i))
            for f in futs:
                f.result()

        elapsed = max(0.5, time.perf_counter() - t_start)
        with qos_state.lock:
            ops_a = qos_state.live_ops["tenant_a"]
            ops_b = qos_state.live_ops["tenant_b"]
            err_a = qos_state.live_errors["tenant_a"]
            err_b = qos_state.live_errors["tenant_b"]

        total_ops = max(1, ops_a + ops_b)
        share_a = round((ops_a / total_ops) * 100.0, 1)
        share_b = round((ops_b / total_ops) * 100.0, 1)
        p50_a = round(statistics.median(lat_a), 1) if lat_a else 0.0
        p99_a = _percentile(lat_a, 99)
        p50_b = round(statistics.median(lat_b), 1) if lat_b else 0.0
        p99_b = _percentile(lat_b, 99)

        if ops_a >= ops_b:
            leader = "tenant_a"
            ratio = round(ops_a / max(1, ops_b), 2)
        else:
            leader = "tenant_b"
            ratio = round(ops_b / max(1, ops_a), 2)

        t_a_name = get_tenant_config("tenant_a").get("name", "red")
        t_b_name = get_tenant_config("tenant_b").get("name", "liveops-tenant-b")

        result = {
            "completed_at": time.time(),
            "duration_sec": round(elapsed, 1),
            "configured_duration_sec": duration_sec,
            "threads_per_tenant": threads_per_tenant,
            "object_kb": 512,
            "credits": credits,
            "leader": leader,
            "fair_share_ratio": ratio,
            "zero_starvation": (ops_a > 0 and ops_b > 0 and err_a == 0 and err_b == 0),
            "tenant_a": {
                "name": t_a_name,
                "bucket": QOS_BUCKET_A,
                "priority": prio_a,
                "ops": ops_a,
                "ops_per_sec": round(ops_a / elapsed, 1),
                "share_pct": share_a,
                "p50_ms": p50_a,
                "p99_ms": p99_a,
                "total_mb": round(ops_a * 0.5, 1),
                "errors": err_a,
            },
            "tenant_b": {
                "name": t_b_name,
                "bucket": QOS_BUCKET_B,
                "priority": prio_b,
                "ops": ops_b,
                "ops_per_sec": round(ops_b / elapsed, 1),
                "share_pct": share_b,
                "p50_ms": p50_b,
                "p99_ms": p99_b,
                "total_mb": round(ops_b * 0.5, 1),
                "errors": err_b,
            },
        }

        with qos_state.lock:
            solo_b = qos_state.solo_baseline

        if solo_b and float(solo_b.get("ops_per_sec", 0) or 0) > 0:
            solo_ops_s = float(solo_b["ops_per_sec"])
            cont_ops_s = round(ops_b / elapsed, 1)
            delta_pct = round(((cont_ops_s - solo_ops_s) / solo_ops_s) * 100.0, 1)
            result["work_conserving_delta"] = {
                "tenant_name": t_b_name,
                "solo_priority": solo_b.get("priority", "low"),
                "contended_priority": prio_b,
                "solo_ops_per_sec": solo_ops_s,
                "contended_ops_per_sec": cont_ops_s,
                "solo_p50_ms": solo_b.get("p50_ms", 0.0),
                "contended_p50_ms": p50_b,
                "delta_pct": delta_pct,
            }

        with qos_state.lock:
            qos_state.last_result = result
            qos_state.last_error = None
            qos_state.running = False

        metrics_store.record_event(
            category="qos",
            label=(
                f"QoS Drill COMPLETE ({round(elapsed)}s): "
                f"{t_a_name} [{prio_a.upper()}] {ops_a} ops vs {t_b_name} [{prio_b.upper()}] {ops_b} ops "
                f"({ratio}× ratio · {err_a + err_b} err)"
            ),
            tenant="tenant_a",
            duration_ms=round(elapsed * 1000.0, 1),
            status="success",
            details=result,
        )
    except Exception as exc:
        with qos_state.lock:
            qos_state.last_error = str(exc)
            qos_state.running = False


def _run_qos_solo_b_worker(duration_sec: int, threads: int, prio_b: str, credits: Dict[str, int]) -> None:
    """Background worker executing Tenant B alone (uncontended) to prove work-conserving full throughput."""
    try:
        s3_b = get_s3_client("tenant_b")
        _ensure_qos_bucket(s3_b, QOS_BUCKET_B)
        _empty_qos_prefix(s3_b, QOS_BUCKET_B)

        payload = os.urandom(512 * 1024)
        t_start = time.perf_counter()
        stop_at = t_start + float(duration_sec)
        with qos_state.lock:
            qos_state.started_at = time.time()

        lat_b: List[float] = []
        win_b: List[float] = []
        lat_lock = threading.Lock()

        def _blast_b(tid: int) -> None:
            idx = 0
            while not qos_state.stop_event.is_set() and time.perf_counter() < stop_at:
                key = f"qos-test/tenant_b/solo-t{tid:02d}-{idx:05d}.bin"
                idx += 1
                op0 = time.perf_counter()
                try:
                    s3_b.put_object(Bucket=QOS_BUCKET_B, Key=key, Body=payload)
                    dt_ms = (time.perf_counter() - op0) * 1000.0
                    with lat_lock:
                        lat_b.append(dt_ms)
                        win_b.append(dt_ms)
                    with qos_state.lock:
                        qos_state.live_ops["tenant_b"] += 1
                except Exception:
                    with qos_state.lock:
                        qos_state.live_errors["tenant_b"] += 1

        def _telemetry_sampler() -> None:
            while not qos_state.stop_event.is_set() and time.perf_counter() < stop_at:
                time.sleep(3.0)
                with lat_lock:
                    sb = list(win_b)
                    win_b.clear()
                if sb:
                    metrics_store.record_metric(
                        tenant="tenant_b",
                        workload_mode="qos_solo_baseline",
                        ttft_ms=0.0,
                        tokens_per_sec=0.0,
                        s3_p50_ms=round(statistics.median(sb), 2),
                        s3_p99_ms=_percentile(sb, 99),
                        ops_per_sec=round(len(sb) / 3.0, 1),
                        throughput_mbps=round((len(sb) * 0.5) / 3.0, 1),
                        error_count=0,
                    )

        sampler_t = threading.Thread(target=_telemetry_sampler, daemon=True)
        sampler_t.start()

        with ThreadPoolExecutor(max_workers=threads) as pool:
            futs = [pool.submit(_blast_b, i) for i in range(threads)]
            for f in futs:
                f.result()

        elapsed = max(0.5, time.perf_counter() - t_start)
        with qos_state.lock:
            ops_b = qos_state.live_ops["tenant_b"]
            err_b = qos_state.live_errors["tenant_b"]

        p50_b = round(statistics.median(lat_b), 1) if lat_b else 0.0
        p99_b = _percentile(lat_b, 99)
        ops_s = round(ops_b / elapsed, 1)
        t_b_name = get_tenant_config("tenant_b").get("name", "liveops-tenant-b")

        solo_res = {
            "completed_at": time.time(),
            "duration_sec": round(elapsed, 1),
            "configured_duration_sec": duration_sec,
            "threads": threads,
            "object_kb": 512,
            "credits": credits,
            "tenant_name": t_b_name,
            "bucket": QOS_BUCKET_B,
            "priority": prio_b,
            "ops": ops_b,
            "ops_per_sec": ops_s,
            "p50_ms": p50_b,
            "p99_ms": p99_b,
            "total_mb": round(ops_b * 0.5, 1),
            "errors": err_b,
        }

        with qos_state.lock:
            qos_state.solo_baseline = solo_res
            qos_state.last_error = None
            qos_state.running = False

        metrics_store.record_event(
            category="qos",
            label=(
                f"QoS Solo Baseline COMPLETE ({round(elapsed)}s): "
                f"{t_b_name} [{prio_b.upper()}] uncontended — {ops_s} ops/s ({ops_b} ops · {err_b} err)"
            ),
            tenant="tenant_b",
            duration_ms=round(elapsed * 1000.0, 1),
            status="success",
            details=solo_res,
        )
    except Exception as exc:
        with qos_state.lock:
            qos_state.last_error = str(exc)
            qos_state.running = False


@router.post("/qos/drill/start")
def start_qos_drill(req: QosDrillRequest):
    """Start a Fair-Share QoS contention drill ('contention') or Tenant B uncontended baseline ('solo_b')."""
    t_b = get_tenant_config("tenant_b")
    if not (t_b.get("provisioned") and t_b.get("access_key")):
        raise HTTPException(
            status_code=400,
            detail="Tenant B is not provisioned yet. Onboard Tenant B first on Live Tenant Onboarding.",
        )

    mode = (req.mode or "contention").strip().lower()
    if mode not in ("contention", "solo_b"):
        raise HTTPException(status_code=400, detail="mode must be 'contention' or 'solo_b'.")

    duration = int(req.duration_sec)
    if duration not in (15, 30, 60):
        duration = max(10, min(60, duration))
    threads = max(4, min(16, int(req.threads_per_tenant or 12)))

    with qos_state.lock:
        if qos_state.running:
            raise HTTPException(status_code=409, detail="A Fair-Share QoS drill is already running.")

    # Snapshot live cluster priorities & credits right before starting
    info = _fetch_cluster_qos_info()
    t_a_name = get_tenant_config("tenant_a").get("name", "red")
    t_b_name = t_b.get("name", "liveops-tenant-b")
    prio_a = info["tenant_priorities"].get(t_a_name, "high")
    prio_b = info["tenant_priorities"].get(t_b_name, "low")
    credits = info["credits"]

    with qos_state.lock:
        qos_state.running = True
        qos_state.running_mode = mode
        qos_state.stop_event.clear()
        qos_state.started_at = time.time()
        qos_state.duration_sec = duration
        qos_state.threads_per_tenant = threads
        qos_state.priorities = {"tenant_a": prio_a, "tenant_b": prio_b}
        qos_state.credits = credits
        qos_state.live_ops = {"tenant_a": 0, "tenant_b": 0}
        qos_state.live_errors = {"tenant_a": 0, "tenant_b": 0}
        qos_state.last_error = None
        if mode == "solo_b":
            t = threading.Thread(
                target=_run_qos_solo_b_worker,
                args=(duration, threads, prio_b, credits),
                name="liveops-qos-solo-b",
                daemon=True,
            )
        else:
            t = threading.Thread(
                target=_run_qos_drill_worker,
                args=(duration, threads, prio_a, prio_b, credits),
                name="liveops-qos-drill",
                daemon=True,
            )
        qos_state._thread = t
        t.start()

    if mode == "solo_b":
        metrics_store.record_event(
            category="qos",
            label=f"QoS Solo Baseline STARTED ({duration}s · {t_b_name}={prio_b.upper()} uncontended)",
            tenant="tenant_b",
            status="success",
            details={"mode": mode, "duration_sec": duration, "threads": threads, "prio_b": prio_b},
        )
    else:
        metrics_store.record_event(
            category="qos",
            label=f"QoS Contention Drill STARTED ({duration}s · {t_a_name}={prio_a.upper()} vs {t_b_name}={prio_b.upper()})",
            tenant="tenant_a",
            status="success",
            details={"mode": mode, "duration_sec": duration, "threads_per_tenant": threads, "prio_a": prio_a, "prio_b": prio_b},
        )

    return {
        "status": "started",
        "mode": mode,
        "duration_sec": duration,
        "threads_per_tenant": threads,
        "bucket_a": QOS_BUCKET_A,
        "bucket_b": QOS_BUCKET_B,
        "priorities": {"tenant_a": prio_a, "tenant_b": prio_b},
        "credits": credits,
    }


@router.post("/qos/drill/stop")
def stop_qos_drill():
    """Stop an in-progress QoS contention drill early."""
    with qos_state.lock:
        if not qos_state.running:
            return {"status": "idle"}
        qos_state.stop_event.set()
    return {"status": "stopping"}


@router.delete("/qos/cleanup")
def cleanup_qos_buckets():
    """Delete all qos-test/ objects from dedicated buckets liveops-qos-a and liveops-qos-b."""
    with qos_state.lock:
        if qos_state.running:
            raise HTTPException(status_code=409, detail="Stop the running QoS drill before cleaning buckets.")

    del_a = 0
    del_b = 0
    try:
        del_a = _empty_qos_prefix(get_s3_client("tenant_a"), QOS_BUCKET_A)
    except Exception:
        pass
    t_b = get_tenant_config("tenant_b")
    if t_b.get("provisioned") and t_b.get("access_key"):
        try:
            del_b = _empty_qos_prefix(get_s3_client("tenant_b"), QOS_BUCKET_B)
        except Exception:
            pass

    with qos_state.lock:
        qos_state.last_result = None
        qos_state.solo_baseline = None

    return {
        "status": "cleaned",
        "deleted_a": del_a,
        "deleted_b": del_b,
        "bucket_a": QOS_BUCKET_A,
        "bucket_b": QOS_BUCKET_B,
    }
