"""
SQLite time-series metrics & event marker store for DDN Infinia Live Ops.
Designed to comfortably retain 24h+ of 5-second samples (~17,280 rows/tenant/day)
plus admin/ops event markers and checkpoint/restore stopwatch runs.
"""
import csv
import io
import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.core.config import DATA_DIR

DB_PATH = DATA_DIR / "liveops_metrics.db"


class MetricsStore:
    def __init__(self, db_path: Path = DB_PATH):
        self.db_path = db_path
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS metrics (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts REAL NOT NULL,
                    tenant TEXT NOT NULL,
                    workload_mode TEXT NOT NULL,
                    ttft_ms REAL DEFAULT 0,
                    tokens_per_sec REAL DEFAULT 0,
                    s3_p50_ms REAL DEFAULT 0,
                    s3_p99_ms REAL DEFAULT 0,
                    ops_per_sec REAL DEFAULT 0,
                    throughput_mbps REAL DEFAULT 0,
                    error_count INTEGER DEFAULT 0,
                    cache_status TEXT DEFAULT '',
                    session_id INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_metrics_ts_tenant ON metrics(ts, tenant);

                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts REAL NOT NULL,
                    category TEXT NOT NULL,
                    label TEXT NOT NULL,
                    tenant TEXT DEFAULT '',
                    duration_ms REAL DEFAULT 0,
                    status TEXT DEFAULT 'success',
                    details TEXT DEFAULT '{}'
                );
                CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

                CREATE TABLE IF NOT EXISTS checkpoints (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts REAL NOT NULL,
                    tenant TEXT NOT NULL,
                    checkpoint_id TEXT NOT NULL,
                    checkpoint_type TEXT NOT NULL,
                    objects_saved INTEGER DEFAULT 0,
                    bytes_saved INTEGER DEFAULT 0,
                    flush_ms REAL DEFAULT 0,
                    stop_ms REAL DEFAULT 0,
                    restart_ms REAL DEFAULT 0,
                    restore_ms REAL DEFAULT 0,
                    total_rto_ms REAL DEFAULT 0,
                    cold_ttft_ms REAL DEFAULT 0,
                    restored_ttft_ms REAL DEFAULT 0,
                    notes TEXT DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS session_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )
            # Seamless schema migration for existing SQLite databases
            existing_cols = {r["name"] for r in conn.execute("PRAGMA table_info(metrics)").fetchall()}
            if "cache_status" not in existing_cols:
                conn.execute("ALTER TABLE metrics ADD COLUMN cache_status TEXT DEFAULT ''")
            if "session_id" not in existing_cols:
                conn.execute("ALTER TABLE metrics ADD COLUMN session_id INTEGER DEFAULT 0")

            cur = conn.execute("SELECT value FROM session_meta WHERE key = 'started_at'")
            if cur.fetchone() is None:
                conn.execute(
                    "INSERT INTO session_meta (key, value) VALUES ('started_at', ?)",
                    (str(time.time()),),
                )

    def get_started_at(self) -> float:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM session_meta WHERE key = 'started_at'").fetchone()
            return float(row["value"]) if row else time.time()

    def set_started_at(self, ts: float) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO session_meta (key, value) VALUES ('started_at', ?)",
                (str(ts),),
            )

    def record_metric(
        self,
        tenant: str,
        workload_mode: str,
        ttft_ms: float,
        tokens_per_sec: float,
        s3_p50_ms: float,
        s3_p99_ms: float,
        ops_per_sec: float,
        throughput_mbps: float,
        error_count: int = 0,
        ts: Optional[float] = None,
        cache_status: str = "",
        session_id: int = 0,
    ) -> None:
        now = ts if ts is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO metrics (
                    ts, tenant, workload_mode, ttft_ms, tokens_per_sec,
                    s3_p50_ms, s3_p99_ms, ops_per_sec, throughput_mbps, error_count,
                    cache_status, session_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    now,
                    tenant,
                    workload_mode,
                    round(ttft_ms, 2),
                    round(tokens_per_sec, 2),
                    round(s3_p50_ms, 2),
                    round(s3_p99_ms, 2),
                    round(ops_per_sec, 2),
                    round(throughput_mbps, 2),
                    error_count,
                    cache_status,
                    int(session_id or 0),
                ),
            )

    def record_event(
        self,
        category: str,
        label: str,
        tenant: str = "",
        duration_ms: float = 0.0,
        status: str = "success",
        details: Optional[Dict[str, Any]] = None,
        ts: Optional[float] = None,
    ) -> Dict[str, Any]:
        now = ts if ts is not None else time.time()
        details_json = json.dumps(details or {})
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO events (ts, category, label, tenant, duration_ms, status, details)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (now, category, label, tenant, round(duration_ms, 2), status, details_json),
            )
            event_id = cur.lastrowid
        return {
            "id": event_id,
            "ts": now,
            "category": category,
            "label": label,
            "tenant": tenant,
            "duration_ms": round(duration_ms, 2),
            "status": status,
            "details": details or {},
        }

    def query_metrics(
        self,
        hours: float = 24.0,
        tenant: Optional[str] = None,
        max_points: int = 400,
    ) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600.0)
        with self._lock, self._connect() as conn:
            if tenant:
                rows = conn.execute(
                    "SELECT * FROM metrics WHERE ts >= ? AND tenant = ? ORDER BY ts ASC",
                    (cutoff, tenant),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM metrics WHERE ts >= ? ORDER BY ts ASC",
                    (cutoff,),
                ).fetchall()

        items = [dict(r) for r in rows]
        if len(items) > max_points and max_points > 0:
            step = max(1, len(items) // max_points)
            items = items[::step]
        return items

    def query_events(self, hours: float = 24.0) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600.0)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM events WHERE ts >= ? ORDER BY ts ASC",
                (cutoff,),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            try:
                d["details"] = json.loads(d.get("details") or "{}")
            except Exception:
                d["details"] = {}
            out.append(d)
        return out

    def get_summary(self, hours: float = 24.0) -> Dict[str, Any]:
        cutoff = time.time() - (hours * 3600.0)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    tenant,
                    COUNT(*) AS samples,
                    AVG(ttft_ms) AS avg_ttft_ms,
                    MAX(ttft_ms) AS max_ttft_ms,
                    AVG(tokens_per_sec) AS avg_tokens_per_sec,
                    AVG(s3_p50_ms) AS avg_s3_p50_ms,
                    AVG(s3_p99_ms) AS avg_s3_p99_ms,
                    MAX(s3_p99_ms) AS max_s3_p99_ms,
                    AVG(ops_per_sec) AS avg_ops_per_sec,
                    AVG(throughput_mbps) AS avg_throughput_mbps,
                    SUM(error_count) AS total_errors
                FROM metrics
                WHERE ts >= ?
                GROUP BY tenant
                """,
                (cutoff,),
            ).fetchall()
        per_tenant = {r["tenant"]: {k: round(r[k], 2) if isinstance(r[k], float) else r[k] for k in r.keys()} for r in rows}
        return {
            "window_hours": hours,
            "started_at": self.get_started_at(),
            "uptime_seconds": round(max(0.0, time.time() - self.get_started_at()), 1),
            "per_tenant": per_tenant,
        }

    def get_recent_window_avg(self, tenant: str = "tenant_a", seconds: float = 30.0) -> Dict[str, float]:
        cutoff = time.time() - seconds
        with self._lock, self._connect() as conn:
            row = conn.execute(
                """
                SELECT AVG(s3_p50_ms) AS p50, AVG(s3_p99_ms) AS p99, AVG(ttft_ms) AS ttft, AVG(ops_per_sec) AS ops
                FROM metrics WHERE tenant = ? AND ts >= ?
                """,
                (tenant, cutoff),
            ).fetchone()
        return {
            "s3_p50_ms": round(row["p50"] or 0.0, 2),
            "s3_p99_ms": round(row["p99"] or 0.0, 2),
            "ttft_ms": round(row["ttft"] or 0.0, 2),
            "ops_per_sec": round(row["ops"] or 0.0, 2),
        }

    def record_checkpoint(self, record: Dict[str, Any]) -> Dict[str, Any]:
        now = record.get("ts", time.time())
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO checkpoints (
                    ts, tenant, checkpoint_id, checkpoint_type,
                    objects_saved, bytes_saved, flush_ms, stop_ms,
                    restart_ms, restore_ms, total_rto_ms,
                    cold_ttft_ms, restored_ttft_ms, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    now,
                    record["tenant"],
                    record["checkpoint_id"],
                    record["checkpoint_type"],
                    record.get("objects_saved", 0),
                    record.get("bytes_saved", 0),
                    round(record.get("flush_ms", 0.0), 2),
                    round(record.get("stop_ms", 0.0), 2),
                    round(record.get("restart_ms", 0.0), 2),
                    round(record.get("restore_ms", 0.0), 2),
                    round(record.get("total_rto_ms", 0.0), 2),
                    round(record.get("cold_ttft_ms", 0.0), 2),
                    round(record.get("restored_ttft_ms", 0.0), 2),
                    record.get("notes", ""),
                ),
            )
            record["id"] = cur.lastrowid
            record["ts"] = now
        return record

    def list_checkpoints(self, limit: int = 25) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM checkpoints ORDER BY ts DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def reset_for_repeat(self, clear_tenant_a_metrics: bool = False) -> Dict[str, int]:
        """Reset Tenant B metrics, all events, and checkpoints while optionally keeping Tenant A soak data."""
        with self._lock, self._connect() as conn:
            if clear_tenant_a_metrics:
                m_del = conn.execute("DELETE FROM metrics").rowcount
            else:
                m_del = conn.execute("DELETE FROM metrics WHERE tenant != 'tenant_a'").rowcount
            e_del = conn.execute("DELETE FROM events").rowcount
            c_del = conn.execute("DELETE FROM checkpoints").rowcount
        return {"metrics_deleted": m_del, "events_deleted": e_del, "checkpoints_deleted": c_del}

    def export_csv(self, hours: float = 24.0) -> str:
        from datetime import datetime, timezone

        rows = self.query_metrics(hours=hours, max_points=100000)
        buf = io.StringIO()
        raw_writer = csv.writer(buf)

        # Compute executive summary statistics across the exported window
        total_rows = len(rows)
        total_errors = sum(int(r.get("error_count") or 0) for r in rows)
        fulfilled_rows = [r for r in rows if int(r.get("error_count") or 0) == 0]
        vllm_rows = [r for r in fulfilled_rows if str(r.get("workload_mode") or "").startswith("vllm_inference")]
        soak_rows = [r for r in fulfilled_rows if str(r.get("workload_mode") or "").startswith("s3_soak")]
        noisy_rows = [r for r in fulfilled_rows if str(r.get("workload_mode") or "").startswith("noisy_neighbor")]

        prefill_rows = [r for r in vllm_rows if r.get("cache_status") == "kv_miss_prefill"]
        reuse_rows = [r for r in vllm_rows if r.get("cache_status") == "kv_hit_reuse"]
        untagged_vllm = len(vllm_rows) - len(prefill_rows) - len(reuse_rows)

        def _avg(items, field):
            vals = [float(x.get(field) or 0) for x in items if float(x.get(field) or 0) > 0]
            return round(sum(vals) / len(vals), 2) if vals else 0.0

        tagged_vllm_total = len(prefill_rows) + len(reuse_rows)
        reuse_pct = round((len(reuse_rows) / tagged_vllm_total) * 100.0, 1) if tagged_vllm_total else 0.0

        raw_writer.writerow(["DDN INFINIA LIVE OPS — EXECUTION SUMMARY", f"Window: Last {hours}h"])
        raw_writer.writerow(["Metric", "Value", "Notes"])
        raw_writer.writerow(["Total Samples Recorded", total_rows, f"{len(fulfilled_rows)} fulfilled / {total_errors} errors"])
        raw_writer.writerow(["vLLM Inference Requests Fulfilled", len(vllm_rows), "Live Llama-3.1-8B-Instruct streaming requests"])
        raw_writer.writerow([
            "  - Prefill Compute (KV Miss -> Offloaded to Infinia)",
            len(prefill_rows),
            f"Avg TTFT: {_avg(prefill_rows, 'ttft_ms')} ms (new sessions computing full prefill)",
        ])
        raw_writer.writerow([
            "  - KV Cache Reused (KV Hit from Infinia)",
            len(reuse_rows),
            f"Avg TTFT: {_avg(reuse_rows, 'ttft_ms')} ms | KV Reuse Rate: {reuse_pct}%",
        ])
        if untagged_vllm > 0:
            raw_writer.writerow([
                "  - Earlier vLLM Requests (before cache tagging)",
                untagged_vllm,
                "Recorded prior to per-request cache_status tracking",
            ])
        raw_writer.writerow(["S3 KV-Chunk Soak Batches Fulfilled", len(soak_rows), "Direct S3 PUT/GET batches (6 ops/tick)"])
        if noisy_rows:
            raw_writer.writerow(["Noisy Neighbor Burst Batches Fulfilled", len(noisy_rows), "Heavy 2MB PUT/GET + List/Head/Delete churn (12 ops/tick)"])
        raw_writer.writerow(["Overall Avg S3 p50 / p99 (ms)", f"{_avg(fulfilled_rows, 's3_p50_ms')} / {_avg(fulfilled_rows, 's3_p99_ms')}", "Infinia S3 latency across all fulfilled samples"])
        raw_writer.writerow([])

        fieldnames = [
            "id", "timestamp_iso", "ts", "tenant", "workload_mode", "session_id", "cache_status",
            "ttft_ms", "tokens_per_sec", "s3_p50_ms", "s3_p99_ms", "ops_per_sec", "throughput_mbps", "error_count",
        ]
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        for r in rows:
            ts_val = float(r.get("ts") or 0)
            iso = datetime.fromtimestamp(ts_val, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC") if ts_val else ""
            row_out = {k: r.get(k, "") for k in fieldnames if k != "timestamp_iso"}
            row_out["timestamp_iso"] = iso
            if not row_out.get("cache_status"):
                row_out["cache_status"] = "s3_soak" if str(r.get("workload_mode") or "").startswith("s3_soak") else "vllm_inference"
            writer.writerow(row_out)
        return buf.getvalue()


metrics_store = MetricsStore()
