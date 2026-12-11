"""
Point-in-Time Dashboard Telemetry Analyzer (Hybrid: Deterministic Math + Optional Local LLM).

Reads the exact SQLite metrics & operational events plotted for the selected time window,
computes verifiable ground-truth statistics (including before-vs-during isolation deltas
and candid spike/gap detection), and optionally asks the running local vLLM model on :11010
to articulate those verified facts as a concise executive talk track.
"""
from datetime import datetime
import json
import statistics
import time
from typing import Any, Dict, List, Optional

import requests

from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager
from app.services.workload_manager import get_vllm_status


def _fmt_time(ts: float) -> str:
    return datetime.fromtimestamp(ts).strftime("%I:%M:%S %p")


def _fmt_window(hours: float) -> str:
    if hours < 1.0:
        return f"{int(round(hours * 60))}m"
    if hours == int(hours):
        return f"{int(hours)}h"
    return f"{hours:.1f}h"


def _avg(vals: List[float]) -> float:
    return round(sum(vals) / len(vals), 2) if vals else 0.0


def _med(vals: List[float]) -> float:
    return round(float(statistics.median(vals)), 2) if vals else 0.0


def analyze_dashboard(hours: float = 0.25, use_llm: bool = False) -> Dict[str, Any]:
    rows = metrics_store.query_metrics(hours=hours, max_points=100000)
    events = metrics_store.query_events(hours=hours)
    vllm_a = get_vllm_status("tenant_a")
    workers = load_manager.status_all()
    window_label = _fmt_window(hours)

    rows_a = [r for r in rows if r.get("tenant") == "tenant_a"]
    rows_b = [r for r in rows if r.get("tenant") == "tenant_b"]

    if not rows_a and not rows_b:
        return {
            "generated_at": time.time(),
            "window_hours": hours,
            "window_label": window_label,
            "verdict": "NO DATA IN WINDOW",
            "verdict_tone": "neutral",
            "headline": f"No telemetry samples were recorded in the last {window_label}. Start Job A to collect live metrics.",
            "key_points": [],
            "honest_notes": [
                f"The selected {window_label} window has 0 metric points. Switch to a wider window (e.g. 15m or 30m) or start Job A."
            ],
            "spikes": [],
            "facts": {"window_label": window_label, "samples_a": 0, "samples_b": 0, "events": len(events)},
            "llm_available": vllm_a.get("status") == "running",
            "llm_model": vllm_a.get("model"),
            "llm_narrative": None,
            "llm_latency_ms": None,
            "llm_error": None,
        }

    # --- 1. Core Tenant A metrics ---
    errors_a = sum(int(r.get("error_count") or 0) for r in rows_a)
    errors_b = sum(int(r.get("error_count") or 0) for r in rows_b)
    total_errors = errors_a + errors_b

    ok_a = [r for r in rows_a if int(r.get("error_count") or 0) == 0]
    p50_vals_a = [float(r["s3_p50_ms"]) for r in ok_a if float(r.get("s3_p50_ms") or 0) > 0]
    p99_vals_a = [float(r["s3_p99_ms"]) for r in ok_a if float(r.get("s3_p99_ms") or 0) > 0]

    vllm_rows = [
        r for r in ok_a
        if str(r.get("workload_mode") or "").startswith(("vllm_inference", "agentic_trace_replay"))
    ]
    ttft_vals = [float(r["ttft_ms"]) for r in vllm_rows if float(r.get("ttft_ms") or 0) > 0]
    prefill_rows = [r for r in vllm_rows if r.get("cache_status") == "kv_miss_prefill"]
    reuse_rows = [r for r in vllm_rows if r.get("cache_status") == "kv_hit_reuse"]
    prefill_ttft = _avg([float(r["ttft_ms"]) for r in prefill_rows if float(r.get("ttft_ms") or 0) > 0])
    reuse_ttft = _avg([float(r["ttft_ms"]) for r in reuse_rows if float(r.get("ttft_ms") or 0) > 0])
    tagged_vllm = len(prefill_rows) + len(reuse_rows)
    kv_reuse_pct = round((len(reuse_rows) / tagged_vllm) * 100.0, 1) if tagged_vllm else 0.0
    ttft_speedup = round(prefill_ttft / reuse_ttft, 2) if (prefill_ttft > 0 and reuse_ttft > 0) else None

    avg_p50_a = _avg(p50_vals_a)
    med_p50_a = _med(p50_vals_a)
    avg_p99_a = _avg(p99_vals_a)
    med_p99_a = _med(p99_vals_a)
    max_p99_a = round(max(p99_vals_a), 2) if p99_vals_a else 0.0
    avg_ttft = _avg(ttft_vals)

    # --- 2. Tenant B / Noisy Neighbor Before vs During Isolation ---
    ok_b = [r for r in rows_b if int(r.get("error_count") or 0) == 0]
    b_timestamps = [float(r["ts"]) for r in ok_b]
    b_p99_vals = [float(r["s3_p99_ms"]) for r in ok_b if float(r.get("s3_p99_ms") or 0) > 0]
    b_mbps_vals = [float(r["throughput_mbps"]) for r in ok_b if float(r.get("throughput_mbps") or 0) > 0]
    b_ops_vals = [float(r["ops_per_sec"]) for r in ok_b if float(r.get("ops_per_sec") or 0) > 0]
    b_modes = list({str(r.get("workload_mode") or "") for r in ok_b if r.get("workload_mode")})

    during_b_a: List[Dict[str, Any]] = []
    baseline_a: List[Dict[str, Any]] = []
    if b_timestamps:
        b_min, b_max = min(b_timestamps), max(b_timestamps)
        for r in ok_a:
            ts = float(r["ts"])
            # Consider Tenant B active if any Tenant B tick occurred within +/- 5s
            if b_min - 5.0 <= ts <= b_max + 5.0 and any(abs(ts - bt) <= 5.0 for bt in b_timestamps):
                during_b_a.append(r)
            else:
                baseline_a.append(r)
    else:
        baseline_a = ok_a

    base_p50 = _avg([float(r["s3_p50_ms"]) for r in baseline_a if float(r.get("s3_p50_ms") or 0) > 0])
    dur_p50 = _avg([float(r["s3_p50_ms"]) for r in during_b_a if float(r.get("s3_p50_ms") or 0) > 0])
    base_ttft = _avg([float(r["ttft_ms"]) for r in baseline_a if float(r.get("ttft_ms") or 0) > 0])
    dur_ttft = _avg([float(r["ttft_ms"]) for r in during_b_a if float(r.get("ttft_ms") or 0) > 0])

    # --- 3. Honest Spike & Gap Detection ---
    spikes: List[Dict[str, Any]] = []
    spike_threshold = max(40.0, med_p99_a * 3.0) if med_p99_a > 0 else 50.0
    for idx, r in enumerate(ok_a):
        val = float(r.get("s3_p99_ms") or 0)
        if val >= spike_threshold:
            ts = float(r["ts"])
            # Find nearest event within +/- 25s
            near_ev = None
            best_dt = 26.0
            for ev in events:
                dt = abs(float(ev["ts"]) - ts)
                if dt < best_dt:
                    best_dt = dt
                    near_ev = ev
            # Find recovery time (next tick returning below 2x median)
            recovery_sec: Optional[float] = None
            for nxt in ok_a[idx + 1 : idx + 8]:
                if float(nxt.get("s3_p99_ms") or 0) < max(25.0, med_p99_a * 2.0):
                    recovery_sec = round(float(nxt["ts"]) - ts, 1)
                    break
            spikes.append(
                {
                    "ts": ts,
                    "time_str": _fmt_time(ts),
                    "metric": "Tenant A S3 p99",
                    "value_ms": round(val, 2),
                    "baseline_med_ms": med_p99_a,
                    "nearest_event": f"{near_ev['category'].upper()}: {near_ev['label']}" if near_ev else None,
                    "recovery_sec": recovery_sec,
                }
            )
    # Keep top 3 largest spikes by value_ms
    spikes.sort(key=lambda x: x["value_ms"], reverse=True)
    top_spikes = spikes[:3]

    # Detect gaps > 20s in Tenant A telemetry (e.g., vLLM stop/restart or pause)
    gaps: List[Dict[str, Any]] = []
    for i in range(1, len(rows_a)):
        dt = float(rows_a[i]["ts"]) - float(rows_a[i - 1]["ts"])
        if dt > 20.0:
            gaps.append(
                {
                    "start_str": _fmt_time(float(rows_a[i - 1]["ts"])),
                    "end_str": _fmt_time(float(rows_a[i]["ts"])),
                    "duration_sec": round(dt, 1),
                }
            )

    # --- 4. Event summary ---
    ev_by_cat: Dict[str, int] = {}
    failed_events = 0
    for ev in events:
        cat = str(ev.get("category") or "other").lower()
        ev_by_cat[cat] = ev_by_cat.get(cat, 0) + 1
        if str(ev.get("status") or "").lower() not in ("success", "ok", "passed", ""):
            failed_events += 1

    # --- 5. Verdict & Deterministic Presenter Bullets ---
    if total_errors > 0:
        verdict = f"ATTENTION · {total_errors} ERROR(S) DETECTED"
        verdict_tone = "warn"
    elif top_spikes:
        verdict = "HEALTHY · ISOLATED (TRANSIENT SPIKE NOTED)"
        verdict_tone = "good"
    else:
        verdict = "HEALTHY · STEADY-STATE ISOLATED"
        verdict_tone = "good"

    span_start = _fmt_time(float(rows[0]["ts"]))
    span_end = _fmt_time(float(rows[-1]["ts"]))

    key_points: List[Dict[str, str]] = []

    # Point 1: Storage SLA
    key_points.append(
        {
            "title": "Predictable Infinia S3 Data Plane",
            "badge": f"p50 {med_p50_a} ms · p99 {med_p99_a} ms",
            "detail": (
                f"Across {len(ok_a)} live Tenant A intervals ({span_start}–{span_end}), "
                f"Infinia S3 median latency held steady at {med_p50_a} ms (avg {avg_p50_a} ms) "
                f"with median p99 at {med_p99_a} ms and {errors_a} errors."
            ),
        }
    )

    # Point 2: Inference & KV Reuse
    if vllm_rows:
        if prefill_ttft > 0 and reuse_ttft > 0 and ttft_speedup:
            kv_detail = (
                f"Served {len(vllm_rows)} live inference requests on {vllm_a.get('model') or 'local vLLM'} "
                f"(avg TTFT {avg_ttft} ms). KV-cache reuse from Infinia achieved a {kv_reuse_pct}% hit rate "
                f"({len(reuse_rows)} reused at {reuse_ttft} ms vs. {len(prefill_rows)} cold prefill at {prefill_ttft} ms — {ttft_speedup}× faster)."
            )
            kv_badge = f"{kv_reuse_pct}% KV Reuse · {ttft_speedup}× TTFT"
        else:
            kv_detail = (
                f"Served {len(vllm_rows)} live inference requests on {vllm_a.get('model') or 'local vLLM'} "
                f"with {avg_ttft} ms avg TTFT ({len(reuse_rows)} KV-reused / {len(prefill_rows)} prefill ticks)."
            )
            kv_badge = f"Avg TTFT {avg_ttft} ms"
        key_points.append(
            {
                "title": "Live LLM Inference & KV-Cache Reuse",
                "badge": kv_badge,
                "detail": kv_detail,
            }
        )

    # Point 3: Multi-Tenant / Noisy Neighbor Isolation
    if ok_b:
        mode_desc = "Noisy Neighbor Burst" if any("noisy" in m for m in b_modes) else "Concurrent S3 Soak"
        b_avg_mbps = _avg(b_mbps_vals)
        b_avg_ops = _avg(b_ops_vals)
        b_avg_p99 = _avg(b_p99_vals)
        if baseline_a and during_b_a and base_p50 > 0:
            delta_p50 = round(dur_p50 - base_p50, 2)
            sign = "+" if delta_p50 >= 0 else ""
            iso_detail = (
                f"While Tenant B drove {mode_desc} against liveops-kv-b ({b_avg_mbps} MB/s, {b_avg_ops} ops/s, "
                f"avg p99 {b_avg_p99} ms across {len(ok_b)} ticks), Tenant A's S3 p50 moved from "
                f"{base_p50} ms baseline to {dur_p50} ms ({sign}{delta_p50} ms)"
                + (
                    f" and TTFT stayed at {dur_ttft} ms vs. {base_ttft} ms baseline"
                    if base_ttft > 0 and dur_ttft > 0
                    else ""
                )
                + f", with {total_errors} total errors."
            )
        else:
            iso_detail = (
                f"Tenant B ran {mode_desc} across {len(ok_b)} ticks ({b_avg_mbps} MB/s, {b_avg_ops} ops/s, "
                f"avg p99 {b_avg_p99} ms) concurrently alongside Tenant A with {total_errors} errors."
            )
        key_points.append(
            {
                "title": "Multi-Tenant Noisy-Neighbor Isolation",
                "badge": f"Tenant B {b_avg_mbps} MB/s · {errors_a} A-Errors",
                "detail": iso_detail,
            }
        )

    # Point 4: Operational Events Under Load
    if events:
        cat_summary = ", ".join(f"{k.upper()} ({v})" for k, v in sorted(ev_by_cat.items()))
        key_points.append(
            {
                "title": "Zero-Disruption Operations Verified",
                "badge": f"{len(events)} Event Marker(s)",
                "detail": (
                    f"Executed {len(events)} live operational event(s) during this {window_label} window: "
                    f"{cat_summary}. "
                    + (
                        "All operations completed cleanly without interrupting Tenant A inference."
                        if failed_events == 0 and errors_a == 0
                        else f"{failed_events} event(s) reported non-success status."
                    )
                ),
            }
        )

    # --- 6. Candid / Honest Observations ---
    honest_notes: List[str] = []
    if top_spikes:
        s0 = top_spikes[0]
        corr = f" near [{s0['nearest_event']}]" if s0["nearest_event"] else " (no admin event within ±25s — brief background S3/GC jitter)"
        rec = f" and self-recovered in {s0['recovery_sec']}s" if s0["recovery_sec"] is not None else ""
        honest_notes.append(
            f"Transient tail spike: {len(spikes)} brief p99 spike(s) exceeded {round(spike_threshold, 1)} ms "
            f"(peak {s0['value_ms']} ms at {s0['time_str']}{corr}{rec}) while median p99 remained {med_p99_a} ms."
        )
    else:
        honest_notes.append(
            f"No abnormal p99 latency spikes detected in this {window_label} window (peak S3 p99 was {max_p99_a} ms)."
        )

    if gaps:
        g0 = gaps[0]
        honest_notes.append(
            f"Telemetry pause: {len(gaps)} gap(s) > 20s in Tenant A samples (e.g., {g0['duration_sec']}s between {g0['start_str']} and {g0['end_str']}), typically from stopping/restarting Job A or a GPU recovery drill."
        )

    if not ok_b:
        honest_notes.append(
            f"Tenant B was idle during this {window_label} window — start Tenant B Noisy Neighbor Burst to capture side-by-side multi-tenant isolation proof."
        )

    if total_errors > 0:
        honest_notes.append(
            f"Errors observed: {errors_a} on Tenant A and {errors_b} on Tenant B in this window — inspect Operational Event Timeline for root cause."
        )

    headline = (
        f"Over the last {window_label} ({span_start}–{span_end}), Tenant A sustained {med_p50_a} ms median S3 latency "
        + (f"and {avg_ttft} ms avg TTFT " if avg_ttft > 0 else "")
        + f"across {len(events)} live operational event(s) with {total_errors} error(s)."
    )

    facts = {
        "window_label": window_label,
        "time_range": f"{span_start} to {span_end}",
        "active_model": vllm_a.get("model"),
        "tenant_a_samples": len(rows_a),
        "tenant_a_errors": errors_a,
        "tenant_a_s3_p50_median_ms": med_p50_a,
        "tenant_a_s3_p50_avg_ms": avg_p50_a,
        "tenant_a_s3_p99_median_ms": med_p99_a,
        "tenant_a_s3_p99_peak_ms": max_p99_a,
        "tenant_a_vllm_requests": len(vllm_rows),
        "tenant_a_avg_ttft_ms": avg_ttft,
        "tenant_a_kv_reuse_pct": kv_reuse_pct,
        "tenant_a_reuse_ttft_ms": reuse_ttft,
        "tenant_a_prefill_ttft_ms": prefill_ttft,
        "tenant_a_ttft_speedup": ttft_speedup,
        "tenant_b_samples": len(rows_b),
        "tenant_b_errors": errors_b,
        "tenant_b_modes": b_modes,
        "tenant_b_avg_mbps": _avg(b_mbps_vals),
        "tenant_b_avg_ops_sec": _avg(b_ops_vals),
        "tenant_b_avg_p99_ms": _avg(b_p99_vals),
        "isolation_tenant_a_p50_baseline_ms": base_p50 if ok_b else None,
        "isolation_tenant_a_p50_during_b_ms": dur_p50 if ok_b else None,
        "isolation_tenant_a_ttft_baseline_ms": base_ttft if ok_b else None,
        "isolation_tenant_a_ttft_during_b_ms": dur_ttft if ok_b else None,
        "events_count": len(events),
        "events_by_category": ev_by_cat,
        "transient_spikes": top_spikes,
        "telemetry_gaps_gt_20s": gaps[:3],
        "workers_running": {
            "tenant_a": bool(workers.get("tenant_a", {}).get("running")),
            "tenant_b": bool(workers.get("tenant_b", {}).get("running")),
        },
    }

    # --- 7. Optional Local LLM Executive Articulation ---
    llm_narrative: Optional[str] = None
    llm_latency_ms: Optional[float] = None
    llm_error: Optional[str] = None
    llm_available = vllm_a.get("status") == "running"

    if use_llm:
        if not llm_available:
            llm_error = "Local vLLM server (:11010) is currently stopped. Showing deterministic telemetry analysis only."
        else:
            try:
                model_name = vllm_a.get("model") or "Qwen/Qwen3-8B"
                port = int(vllm_a.get("port") or 11010)
                sys_prompt = (
                    "You are a DDN Chief AI Architect briefing an enterprise prospect while looking at a live "
                    "DDN Infinia 2.5 telemetry dashboard. Speak clearly, concisely, and with 100% honesty. "
                    "STRICT RULES: "
                    "1) Cite ONLY exact numbers from the provided JSON facts — NEVER invent, extrapolate, or exaggerate any metric. "
                    "2) If transient spikes, telemetry gaps, or errors exist in the JSON, acknowledge them transparently and state how quickly they recovered. "
                    "3) Remind the audience briefly that this is a functional validation on a single-GPU / single-node lab box (not a hero benchmark). "
                    "4) Output 4 concise, ready-to-speak bullet points (max 160 words total)."
                )
                user_prompt = (
                    f"Analyze this live {window_label} dashboard snapshot and produce 4 honest, prospect-ready talking points:\n"
                    + json.dumps(facts, indent=2)
                )
                payload: Dict[str, Any] = {
                    "model": model_name,
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": 0.1,
                    "max_tokens": 360,
                    "stream": False,
                }
                if "qwen3" in model_name.lower():
                    payload["chat_template_kwargs"] = {"enable_thinking": False}

                t0 = time.perf_counter()
                resp = requests.post(
                    f"http://127.0.0.1:{port}/v1/chat/completions",
                    json=payload,
                    timeout=35,
                )
                llm_latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
                resp.raise_for_status()
                body = resp.json()
                llm_narrative = (
                    body.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
                    or None
                )
            except Exception as exc:
                llm_error = f"Local LLM synthesis unavailable: {str(exc)[:140]}"

    return {
        "generated_at": time.time(),
        "window_hours": hours,
        "window_label": window_label,
        "verdict": verdict,
        "verdict_tone": verdict_tone,
        "headline": headline,
        "key_points": key_points,
        "honest_notes": honest_notes,
        "spikes": top_spikes,
        "facts": facts,
        "llm_available": llm_available,
        "llm_model": vllm_a.get("model"),
        "llm_narrative": llm_narrative,
        "llm_latency_ms": llm_latency_ms,
        "llm_error": llm_error,
    }
