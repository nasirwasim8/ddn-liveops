"""
DDN Infinia 2.5.1 — Unlimited Object Tags & Live Tag Search Router.

Uses a dedicated S3 bucket ('liveops-tags-demo' under Tenant A / red) so KV-cache
inference objects in 'liveops-kv-a' stay completely untouched.

Showcases DDN Infinia 2.5.1's two tag classes on the same object:
  - AWS-compliant tags (no prefix): strict 10-tag AWS limit, visible to standard S3 clients.
  - DDN-unlimited tags ('ddn:' prefix): unlimited count, up to 64 KB/value,
    queried via 'x-ddn-tagging-unlimited: true' and 'x-ddn-tagging-prefix'.
"""
import base64
import time
from typing import Any, Dict, List, Optional

from botocore.exceptions import ClientError
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.core.config import get_s3_client, get_tenant_config, load_config
from app.core.metrics_store import metrics_store

router = APIRouter()

TAGS_BUCKET = "liveops-tags-demo"

# Minimal valid 1x1 PNG binary (for real image object seeding)
_SAMPLE_PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def _ensure_tags_bucket(s3) -> bool:
    """Create dedicated 'liveops-tags-demo' bucket if it does not exist. Returns True if newly created."""
    try:
        s3.head_bucket(Bucket=TAGS_BUCKET)
        return False
    except ClientError:
        s3.create_bucket(Bucket=TAGS_BUCKET)
        return True


def _get_tags_with_headers(
    s3,
    bucket: str,
    key: str,
    unlimited: bool = False,
    tag_prefix: str = "",
    max_tags: int = 1000,
) -> Dict[str, Any]:
    """Call S3 GetObjectTagging with optional DDN Infinia 2.5.1 extension headers."""
    def _inject(request, **kwargs):
        if unlimited:
            request.headers["x-ddn-tagging-unlimited"] = "true"
            request.headers["x-ddn-tagging-max-tags"] = str(max(1, min(1000, max_tags)))
            if tag_prefix and tag_prefix.startswith("ddn:"):
                request.headers["x-ddn-tagging-prefix"] = tag_prefix

    if unlimited:
        s3.meta.events.register("before-sign.s3.GetObjectTagging", _inject)
    t0 = time.perf_counter()
    try:
        resp = s3.get_object_tagging(Bucket=bucket, Key=key)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        tag_set = resp.get("TagSet", [])
        return {"tags": tag_set, "count": len(tag_set), "latency_ms": latency_ms}
    finally:
        if unlimited:
            s3.meta.events.unregister("before-sign.s3.GetObjectTagging", _inject)


def _infer_asset_type(key: str) -> str:
    low = key.lower()
    if low.endswith((".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".dcm")):
        return "Image"
    if low.endswith((".mp4", ".mov", ".avi", ".mkv", ".webm")):
        return "Video"
    return "Document"


def _build_seed_assets() -> List[Dict[str, Any]]:
    """Build 3 realistic AI assets (Image, Document, Video) with 2 AWS + 60 rich ddn: tags each."""
    # 1. Autonomous Vehicle / Computer Vision Image
    img_tags = [
        {"Key": "Environment", "Value": "Production"},
        {"Key": "AssetType", "Value": "Image"},
        {"Key": "ddn:cv.scene", "Value": "highway-night-rain"},
        {"Key": "ddn:cv.weather", "Value": "rain"},
        {"Key": "ddn:cv.object.pedestrian", "Value": "0.98"},
        {"Key": "ddn:cv.object.vehicle_count", "Value": "14"},
        {"Key": "ddn:cv.object.lane_marking", "Value": "clear"},
        {"Key": "ddn:cv.resolution", "Value": "3840x2160"},
        {"Key": "ddn:sensor.lidar_frame", "Value": "18422"},
        {"Key": "ddn:sensor.camera_id", "Value": "front-wide-01"},
        {"Key": "ddn:sensor.gps_region", "Value": "us-west-bay"},
        {"Key": "ddn:dataset.name", "Value": "av-perception-v4"},
        {"Key": "ddn:dataset.split", "Value": "train"},
        {"Key": "ddn:governance.pii", "Value": "false"},
        {"Key": "ddn:governance.faces_blurred", "Value": "true"},
        {"Key": "ddn:lineage.pipeline", "Value": "infinia-cv-ingest-v2"},
    ]
    for i in range(1, 47):
        img_tags.append({"Key": f"ddn:cv.bbox_{i:03d}", "Value": f"class_car_conf_0.{90 + (i % 9)}"})

    # 2. Enterprise AI Governance & Financial Risk Document
    doc_body = (
        "ENTERPRISE AI GOVERNANCE & RISK FILING (Q4)\n"
        "Tenant: red | Storage Engine: DDN Infinia 2.5.1\n"
        "Summary: All training datasets, RAG documents, and KV-cache checkpoints must carry\n"
        "fine-grained inline lineage, PII classification, and compliance metadata tags\n"
        "without hitting legacy S3 10-tag ceilings.\n"
    ).encode("utf-8")
    doc_tags = [
        {"Key": "Environment", "Value": "Production"},
        {"Key": "AssetType", "Value": "Document"},
        {"Key": "ddn:nlp.doc_type", "Value": "financial-risk-filing"},
        {"Key": "ddn:nlp.language", "Value": "en-US"},
        {"Key": "ddn:nlp.entity.org", "Value": "DDN"},
        {"Key": "ddn:nlp.sentiment", "Value": "neutral-compliant"},
        {"Key": "ddn:rag.chunk_count", "Value": "48"},
        {"Key": "ddn:rag.embedder", "Value": "e5-large-v2"},
        {"Key": "ddn:rag.index_status", "Value": "indexed"},
        {"Key": "ddn:governance.pii", "Value": "false"},
        {"Key": "ddn:governance.classification", "Value": "confidential"},
        {"Key": "ddn:governance.retention", "Value": "7-years"},
        {"Key": "ddn:governance.jurisdiction", "Value": "US-SEC"},
        {"Key": "ddn:lineage.owner", "Value": "ai-risk-engineering"},
        {"Key": "ddn:lineage.reviewed", "Value": "approved"},
        {"Key": "ddn:model.target", "Value": "Qwen3-8B"},
    ]
    for i in range(1, 47):
        doc_tags.append({"Key": f"ddn:nlp.topic_{i:03d}", "Value": f"risk_factor_{i:03d}_verified"})

    # 3. Smart Factory Vision Analytics Video Clip
    vid_body = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + (b"DDN_INFINIA_VIDEO_FRAME_DEMO_" * 64)
    vid_tags = [
        {"Key": "Environment", "Value": "Production"},
        {"Key": "AssetType", "Value": "Video"},
        {"Key": "ddn:video.camera", "Value": "factory-bay-04"},
        {"Key": "ddn:video.fps", "Value": "60"},
        {"Key": "ddn:video.codec", "Value": "h265-hevc"},
        {"Key": "ddn:video.duration_sec", "Value": "120"},
        {"Key": "ddn:video.event.anomaly", "Value": "true"},
        {"Key": "ddn:video.event.type", "Value": "surface-defect-detected"},
        {"Key": "ddn:video.event.confidence", "Value": "0.96"},
        {"Key": "ddn:video.shift", "Value": "shift-b"},
        {"Key": "ddn:governance.pii", "Value": "false"},
        {"Key": "ddn:governance.retention", "Value": "365-days"},
        {"Key": "ddn:lineage.site", "Value": "austin-fab-01"},
        {"Key": "ddn:lineage.model", "Value": "yolov9-industrial"},
        {"Key": "ddn:dataset.split", "Value": "eval"},
        {"Key": "ddn:cv.weather", "Value": "indoor-controlled"},
    ]
    for i in range(1, 47):
        status = "defect_detected" if i in (12, 24, 36) else "normal"
        vid_tags.append({"Key": f"ddn:video.frame_{i:03d}", "Value": status})

    return [
        {
            "key": "samples/av-highway-frame-042.png",
            "asset_type": "Image",
            "content_type": "image/png",
            "body": _SAMPLE_PNG_BYTES,
            "tags": img_tags,
        },
        {
            "key": "samples/q4-ai-governance-policy.txt",
            "asset_type": "Document",
            "content_type": "text/plain",
            "body": doc_body,
            "tags": doc_tags,
        },
        {
            "key": "samples/factory-bay04-clip.mp4",
            "asset_type": "Video",
            "content_type": "video/mp4",
            "body": vid_body,
            "tags": vid_tags,
        },
    ]


@router.get("/tags/status")
def get_tags_bucket_status():
    """List all objects in the dedicated 'liveops-tags-demo' bucket with AWS vs DDN tag counts."""
    cfg = load_config()
    if cfg.get("mode") == "dryrun":
        return {"bucket": TAGS_BUCKET, "exists": False, "objects": [], "total_ddn_tags": 0}

    s3 = get_s3_client("tenant_a")
    try:
        s3.head_bucket(Bucket=TAGS_BUCKET)
    except ClientError:
        return {"bucket": TAGS_BUCKET, "exists": False, "objects": [], "total_ddn_tags": 0}

    resp = s3.list_objects_v2(Bucket=TAGS_BUCKET, MaxKeys=200)
    items = []
    total_ddn_tags = 0
    for obj in resp.get("Contents", []):
        key = obj["Key"]
        aws_info = _get_tags_with_headers(s3, TAGS_BUCKET, key, unlimited=False)
        unlim_info = _get_tags_with_headers(s3, TAGS_BUCKET, key, unlimited=True)
        ddn_only = [t for t in unlim_info["tags"] if t["Key"].startswith("ddn:")]
        total_ddn_tags += len(ddn_only)
        items.append(
            {
                "key": key,
                "asset_type": _infer_asset_type(key),
                "size": int(obj.get("Size", 0)),
                "last_modified": obj["LastModified"].isoformat() if obj.get("LastModified") else "",
                "aws_tag_count": aws_info["count"],
                "ddn_tag_count": len(ddn_only),
                "total_tag_count": unlim_info["count"],
                "get_ms": unlim_info["latency_ms"],
            }
        )
    items.sort(key=lambda x: x["last_modified"], reverse=True)
    return {
        "bucket": TAGS_BUCKET,
        "tenant": get_tenant_config("tenant_a").get("name", "red"),
        "exists": True,
        "count": len(items),
        "total_ddn_tags": total_ddn_tags,
        "objects": items,
    }


@router.post("/tags/seed")
def seed_tagged_assets():
    """Create dedicated 'liveops-tags-demo' bucket and seed 3 realistic AI assets (Image, Document, Video) with 62 tags each."""
    s3 = get_s3_client("tenant_a")
    created_bucket = _ensure_tags_bucket(s3)
    assets = _build_seed_assets()
    results = []
    t_all = time.perf_counter()

    for asset in assets:
        s3.put_object(
            Bucket=TAGS_BUCKET,
            Key=asset["key"],
            Body=asset["body"],
            ContentType=asset["content_type"],
        )
        t0 = time.perf_counter()
        s3.put_object_tagging(
            Bucket=TAGS_BUCKET,
            Key=asset["key"],
            Tagging={"TagSet": asset["tags"]},
        )
        put_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        results.append(
            {
                "key": asset["key"],
                "asset_type": asset["asset_type"],
                "tags_written": len(asset["tags"]),
                "put_ms": put_ms,
            }
        )

    total_ms = round((time.perf_counter() - t_all) * 1000.0, 2)
    total_tags = sum(r["tags_written"] for r in results)
    metrics_store.record_event(
        category="tags",
        label=f"Unlimited Tags: Seeded 3 AI assets ({total_tags} tags) in {TAGS_BUCKET}",
        tenant="tenant_a",
        duration_ms=total_ms,
    )
    return {
        "status": "seeded",
        "bucket": TAGS_BUCKET,
        "created_bucket": created_bucket,
        "total_tags_written": total_tags,
        "total_ms": total_ms,
        "assets": results,
    }


class UploadTaggedFileRequest(BaseModel):
    filename: str
    content_base64: str
    content_type: str = "application/octet-stream"


@router.post("/tags/upload")
def upload_tagged_file(req: UploadTaggedFileRequest):
    """Upload any customer Image, Document, or Video clean (0 tags) to 'liveops-tags-demo'."""
    safe_name = req.filename.strip().replace("\\", "/").split("/")[-1]
    if not safe_name:
        raise HTTPException(status_code=400, detail="Filename is required.")
    try:
        raw_bytes = base64.b64decode(req.content_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid file encoding: {exc}")

    s3 = get_s3_client("tenant_a")
    _ensure_tags_bucket(s3)
    key = f"uploads/{safe_name}"
    asset_type = _infer_asset_type(safe_name)

    t0 = time.perf_counter()
    s3.put_object(Bucket=TAGS_BUCKET, Key=key, Body=raw_bytes, ContentType=req.content_type)
    put_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    metrics_store.record_event(
        category="tags",
        label=f"Tags Upload: {safe_name} ({asset_type}) → {TAGS_BUCKET} ({put_ms} ms)",
        tenant="tenant_a",
        duration_ms=put_ms,
        status="success",
        details={"bucket": TAGS_BUCKET, "key": key, "size": len(raw_bytes)},
    )

    return {
        "status": "uploaded",
        "bucket": TAGS_BUCKET,
        "key": key,
        "asset_type": asset_type,
        "size": len(raw_bytes),
        "tags_written": 0,
        "put_ms": put_ms,
    }


class SeedSampleRequest(BaseModel):
    kind: str = "document"  # "image" | "document" | "video"


@router.post("/tags/sample")
def upload_clean_sample(req: SeedSampleRequest):
    """Upload a single clean (0-tag) sample Image, Document, or Video to 'liveops-tags-demo'."""
    s3 = get_s3_client("tenant_a")
    _ensure_tags_bucket(s3)
    kind = req.kind.lower().strip()
    assets = {a["asset_type"].lower(): a for a in _build_seed_assets()}
    asset = assets.get(kind) or assets["document"]

    t0 = time.perf_counter()
    s3.put_object(
        Bucket=TAGS_BUCKET,
        Key=asset["key"],
        Body=asset["body"],
        ContentType=asset["content_type"],
    )
    put_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    metrics_store.record_event(
        category="tags",
        label=f"Tags Sample Upload: {asset['key']} ({asset['asset_type']}) → {TAGS_BUCKET} ({put_ms} ms)",
        tenant="tenant_a",
        duration_ms=put_ms,
        status="success",
        details={"bucket": TAGS_BUCKET, "key": asset["key"]},
    )
    return {
        "status": "uploaded",
        "bucket": TAGS_BUCKET,
        "key": asset["key"],
        "asset_type": asset["asset_type"],
        "size": len(asset["body"]),
        "put_ms": put_ms,
    }


def _build_domain_tag_pairs(asset_type: str, count: int, exclude_keys: Optional[set] = None) -> List[tuple]:
    """Generate N realistic (key_without_prefix, value) pairs tailored to Image, Document, or Video,
    skipping any key names already present in exclude_keys so successive writes append cleanly."""
    excluded = exclude_keys or set()
    if asset_type == "Image":
        base = [
            ("cv.scene", "highway-night-rain"),
            ("cv.weather", "rain"),
            ("cv.object.pedestrian", "0.98"),
            ("cv.object.vehicle_count", "14"),
            ("cv.resolution", "3840x2160"),
            ("sensor.lidar_frame", "18422"),
            ("sensor.camera_id", "front-wide-01"),
            ("dataset.name", "av-perception-v4"),
            ("dataset.split", "train"),
            ("governance.pii", "false"),
            ("governance.faces_blurred", "true"),
            ("lineage.pipeline", "infinia-cv-ingest-v2"),
        ]
        pfx = "cv.bbox_"
        val_pfx = "car_conf_0."
    elif asset_type == "Video":
        base = [
            ("video.camera", "factory-bay-04"),
            ("video.fps", "60"),
            ("video.codec", "h265-hevc"),
            ("video.duration_sec", "120"),
            ("video.event.anomaly", "true"),
            ("video.event.type", "surface-defect"),
            ("video.event.confidence", "0.96"),
            ("video.shift", "shift-b"),
            ("governance.pii", "false"),
            ("governance.retention", "365-days"),
            ("lineage.site", "austin-fab-01"),
            ("lineage.model", "yolov9-industrial"),
        ]
        pfx = "video.frame_"
        val_pfx = "status_ok_"
    else:
        base = [
            ("nlp.doc_type", "financial-risk-filing"),
            ("nlp.language", "en-US"),
            ("nlp.entity.org", "DDN"),
            ("nlp.sentiment", "neutral-compliant"),
            ("rag.chunk_count", "48"),
            ("rag.embedder", "e5-large-v2"),
            ("rag.index_status", "indexed"),
            ("governance.pii", "false"),
            ("governance.classification", "confidential"),
            ("governance.retention", "7-years"),
            ("lineage.owner", "ai-risk-engineering"),
            ("model.target", "Qwen3-8B"),
        ]
        pfx = "nlp.topic_"
        val_pfx = "risk_factor_"

    pairs: List[tuple] = []
    for k, v in base:
        if len(pairs) >= count:
            break
        if k not in excluded and f"ddn:{k}" not in excluded:
            pairs.append((k, v))

    idx = 1
    while len(pairs) < count:
        cand = f"{pfx}{idx:03d}"
        if cand not in excluded and f"ddn:{cand}" not in excluded:
            pairs.append((cand, f"{val_pfx}{idx:03d}"))
        idx += 1
    return pairs


class CompareWriteRequest(BaseModel):
    key: str
    count: int = 100


@router.post("/tags/compare-write")
def compare_aws_vs_ddn_tags(req: CompareWriteRequest):
    """Live Head-to-Head Showdown: attempt writing N tags via Standard AWS S3 (no prefix) vs DDN Infinia ('ddn:' prefix)."""
    s3 = get_s3_client("tenant_a")
    n = max(1, min(500, int(req.count)))
    asset_type = _infer_asset_type(req.key)

    # Read existing ddn: keys so successive Apply clicks cleanly APPEND new unique tags on Infinia
    pre_existing = _get_tags_with_headers(s3, TAGS_BUCKET, req.key, unlimited=True)
    existing_ddn_keys = {t["Key"] for t in pre_existing["tags"] if t["Key"].startswith("ddn:")}
    pairs = _build_domain_tag_pairs(asset_type, n, exclude_keys=existing_ddn_keys)

    # 1. Standard AWS S3 PutObjectTagging (NO prefix -> subject to AWS 10-tag ceiling)
    aws_tagset = [{"Key": k, "Value": v} for k, v in pairs]
    t0 = time.perf_counter()
    try:
        s3.put_object_tagging(Bucket=TAGS_BUCKET, Key=req.key, Tagging={"TagSet": aws_tagset})
        aws_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        aws_result = {
            "status": "passed",
            "http_status": 200,
            "tags_attempted": n,
            "tags_written": n,
            "latency_ms": aws_ms,
            "message": f"Accepted {n} AWS-compliant tags (within the 10-tag AWS S3 limit).",
        }
    except ClientError as exc:
        aws_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        err = exc.response.get("Error", {})
        http_code = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 400)
        aws_result = {
            "status": "rejected",
            "http_status": http_code,
            "tags_attempted": n,
            "tags_written": 0,
            "latency_ms": aws_ms,
            "error_code": err.get("Code", "BadRequest"),
            "message": err.get("Message", str(exc)),
        }

    # 2. DDN Infinia 2.5.1 Unlimited PutObjectTagging ('ddn:' prefix -> merges & appends!)
    ddn_tagset = [{"Key": f"ddn:{k}", "Value": v} for k, v in pairs]
    t1 = time.perf_counter()
    s3.put_object_tagging(Bucket=TAGS_BUCKET, Key=req.key, Tagging={"TagSet": ddn_tagset})
    ddn_put_ms = round((time.perf_counter() - t1) * 1000.0, 2)
    verified = _get_tags_with_headers(s3, TAGS_BUCKET, req.key, unlimited=True)
    ddn_only_count = len([t for t in verified["tags"] if t["Key"].startswith("ddn:")])

    ddn_result = {
        "status": "passed",
        "http_status": 200,
        "tags_attempted": n,
        "tags_written": n,
        "verified_ddn_tags": ddn_only_count,
        "put_ms": ddn_put_ms,
        "get_ms": verified["latency_ms"],
        "message": f"Appended +{n} ddn: tags in {ddn_put_ms} ms — verified {ddn_only_count} total unlimited tags via x-ddn-tagging-unlimited: true.",
    }

    metrics_store.record_event(
        category="tags",
        label=f"Tags Showdown (+{n} tags on {req.key.split('/')[-1]}): AWS {aws_result['status'].upper()} vs Infinia PASS ({ddn_only_count} total, {ddn_put_ms} ms)",
        tenant="tenant_a",
        duration_ms=ddn_put_ms,
    )
    return {
        "bucket": TAGS_BUCKET,
        "key": req.key,
        "count": n,
        "aws": aws_result,
        "ddn": ddn_result,
    }


@router.post("/tags/aws-add-bulk")
def aws_add_bulk_tags(req: CompareWriteRequest):
    """Attempt to write N standard AWS S3 tags (no ddn: prefix) to prove AWS's 10-tag ceiling live."""
    s3 = get_s3_client("tenant_a")
    n = max(1, min(500, int(req.count)))
    asset_type = _infer_asset_type(req.key)
    pairs = _build_domain_tag_pairs(asset_type, n)
    aws_tagset = [{"Key": k, "Value": v} for k, v in pairs]
    t0 = time.perf_counter()
    try:
        s3.put_object_tagging(Bucket=TAGS_BUCKET, Key=req.key, Tagging={"TagSet": aws_tagset})
        aws_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        metrics_store.record_event(
            category="tags",
            label=f"Tags AWS S3 Test (+{n} tags on {req.key.split('/')[-1]}): PASS ({aws_ms} ms)",
            tenant="tenant_a",
            duration_ms=aws_ms,
            status="success",
            details={"key": req.key, "tags_attempted": n, "aws_status": "passed"},
        )
        return {
            "key": req.key,
            "aws": {
                "status": "passed",
                "http_status": 200,
                "tags_attempted": n,
                "tags_written": n,
                "latency_ms": aws_ms,
                "message": f"Accepted {n} AWS-compliant tags (within the 10-tag AWS S3 limit).",
            },
        }
    except ClientError as exc:
        aws_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        err = exc.response.get("Error", {})
        http_code = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 400)
        metrics_store.record_event(
            category="tags",
            label=f"Tags AWS S3 Limit Proof (+{n} tags on {req.key.split('/')[-1]}): HTTP {http_code} Rejected ({aws_ms} ms)",
            tenant="tenant_a",
            duration_ms=aws_ms,
            status="success",
            details={"key": req.key, "tags_attempted": n, "aws_status": "rejected", "http_status": http_code},
        )
        return {
            "key": req.key,
            "aws": {
                "status": "rejected",
                "http_status": http_code,
                "tags_attempted": n,
                "tags_written": 0,
                "latency_ms": aws_ms,
                "error_code": err.get("Code", "BadRequest"),
                "message": err.get("Message", str(exc)),
            },
        }


@router.get("/tags/inspect")
def inspect_object_tags(
    key: str = Query(...),
    prefix: str = Query(""),
):
    """Compare Standard AWS S3 GetObjectTagging (no header) vs DDN Infinia Unlimited GetObjectTagging."""
    s3 = get_s3_client("tenant_a")
    tcfg = get_tenant_config("tenant_a")
    endpoint = tcfg.get("s3_endpoint", "https://192.168.147.129:8111").rstrip("/")

    aws_res = _get_tags_with_headers(s3, TAGS_BUCKET, key, unlimited=False)
    ddn_res = _get_tags_with_headers(s3, TAGS_BUCKET, key, unlimited=True, tag_prefix=prefix.strip())

    ddn_only = [t for t in ddn_res["tags"] if t["Key"].startswith("ddn:")]
    ddn_only.sort(key=lambda t: t["Key"])

    # Collect unique namespace prefixes (e.g. ddn:cv., ddn:governance., ddn:video.)
    namespaces = sorted(
        {
            ".".join(t["Key"].split(".")[:1]) + "."
            for t in ddn_only
            if "." in t["Key"]
        }
    )

    prefix_hdr = f' \\\n  -H "x-ddn-tagging-prefix: {prefix.strip()}"' if prefix.strip().startswith("ddn:") else ""
    awscurl_cmd = (
        f'awscurl -k --service s3 \\\n'
        f'  -H "x-ddn-tagging-unlimited: true"{prefix_hdr} \\\n'
        f'  -X GET --access_key <ACCESS_KEY> --secret_key <SECRET_KEY> \\\n'
        f'  "{endpoint}/{TAGS_BUCKET}/{key}?tagging"'
    )

    return {
        "bucket": TAGS_BUCKET,
        "key": key,
        "asset_type": _infer_asset_type(key),
        "prefix_applied": prefix.strip() if prefix.strip().startswith("ddn:") else "",
        "aws_view": {
            "count": aws_res["count"],
            "latency_ms": aws_res["latency_ms"],
            "tags": aws_res["tags"],
        },
        "ddn_view": {
            "total_count": ddn_res["count"],
            "ddn_only_count": len(ddn_only),
            "latency_ms": ddn_res["latency_ms"],
            "ddn_tags": ddn_only,
            "namespaces": namespaces,
        },
        "awscurl_cmd": awscurl_cmd,
    }


class AddBulkTagsRequest(BaseModel):
    key: str
    count: int = 100
    namespace: str = "ddn:ai.scale_"
    custom_key: str = ""
    custom_value: str = ""


@router.post("/tags/add-bulk")
def add_bulk_ddn_tags(req: AddBulkTagsRequest):
    """Append N DDN-unlimited tags (or a single custom tag) to an object in 'liveops-tags-demo'."""
    s3 = get_s3_client("tenant_a")
    new_tags: List[Dict[str, str]] = []

    if req.custom_key.strip():
        ck = req.custom_key.strip()
        if not ck.startswith("ddn:"):
            ck = f"ddn:{ck}"
        new_tags.append({"Key": ck, "Value": req.custom_value.strip() or "true"})
    else:
        n = max(1, min(500, int(req.count)))
        ns = req.namespace.strip() or "ddn:ai.scale_"
        if not ns.startswith("ddn:"):
            ns = f"ddn:{ns}"
        stamp = int(time.time()) % 10000
        for i in range(1, n + 1):
            new_tags.append({"Key": f"{ns}{stamp}_{i:03d}", "Value": f"infinia_kv_tag_{i:03d}"})

    # DDN Infinia merges ddn: tags automatically without clearing AWS-compliant tags
    t0 = time.perf_counter()
    s3.put_object_tagging(Bucket=TAGS_BUCKET, Key=req.key, Tagging={"TagSet": new_tags})
    put_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    verified = _get_tags_with_headers(s3, TAGS_BUCKET, req.key, unlimited=True)
    metrics_store.record_event(
        category="tags",
        label=f"Unlimited Tags: Added +{len(new_tags)} ddn: tags to {req.key} (total {verified['count']})",
        tenant="tenant_a",
        duration_ms=put_ms,
    )
    return {
        "status": "added",
        "key": req.key,
        "added_count": len(new_tags),
        "put_ms": put_ms,
        "verified_total_tags": verified["count"],
        "verify_get_ms": verified["latency_ms"],
    }


@router.get("/tags/search")
def search_objects_by_tags(
    q: str = Query("", description="Search by ddn: prefix (e.g. ddn:cv.), key=value (e.g. ddn:governance.pii=false), or keyword"),
):
    """Live tag search across all assets in 'liveops-tags-demo' using x-ddn-tagging-unlimited & x-ddn-tagging-prefix."""
    s3 = get_s3_client("tenant_a")
    try:
        s3.head_bucket(Bucket=TAGS_BUCKET)
    except ClientError:
        return {"bucket": TAGS_BUCKET, "query": q, "matches": [], "search_ms": 0.0, "scanned_objects": 0}

    query = q.strip()
    eq_key: Optional[str] = None
    eq_val: Optional[str] = None
    server_prefix = ""

    if "=" in query:
        parts = query.split("=", 1)
        eq_key = parts[0].strip()
        eq_val = parts[1].strip().lower()
        if eq_key.startswith("ddn:"):
            server_prefix = eq_key
    elif query.startswith("ddn:"):
        server_prefix = query

    t0 = time.perf_counter()
    resp = s3.list_objects_v2(Bucket=TAGS_BUCKET, MaxKeys=200)
    objs = resp.get("Contents", [])
    matches = []

    for obj in objs:
        key = obj["Key"]
        tag_res = _get_tags_with_headers(
            s3,
            TAGS_BUCKET,
            key,
            unlimited=True,
            tag_prefix=server_prefix,
        )
        all_tags = tag_res["tags"]
        ddn_tags = [t for t in all_tags if t["Key"].startswith("ddn:")]

        if not query:
            matched_tags = ddn_tags[:8]
            is_match = True
        elif eq_key is not None:
            matched_tags = [
                t
                for t in all_tags
                if eq_key.lower() in t["Key"].lower() and eq_val in t["Value"].lower()
            ]
            is_match = len(matched_tags) > 0
        elif server_prefix:
            # Server-side x-ddn-tagging-prefix already filtered ddn_tags
            matched_tags = ddn_tags
            is_match = len(matched_tags) > 0
        else:
            ql = query.lower()
            matched_tags = [
                t for t in all_tags if ql in t["Key"].lower() or ql in t["Value"].lower()
            ]
            is_match = len(matched_tags) > 0

        if is_match:
            matches.append(
                {
                    "key": key,
                    "asset_type": _infer_asset_type(key),
                    "size": int(obj.get("Size", 0)),
                    "matched_count": len(matched_tags),
                    "matched_tags": matched_tags[:12],
                    "get_ms": tag_res["latency_ms"],
                }
            )

    search_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    if query:
        metrics_store.record_event(
            category="tags",
            label=f"Tags Search '{query}': {len(matches)}/{len(objs)} assets matched ({search_ms} ms)",
            tenant="tenant_a",
            duration_ms=search_ms,
            status="success",
            details={"query": query, "match_count": len(matches), "scanned_objects": len(objs)},
        )
    return {
        "bucket": TAGS_BUCKET,
        "query": query,
        "server_prefix_used": server_prefix,
        "scanned_objects": len(objs),
        "match_count": len(matches),
        "search_ms": search_ms,
        "matches": matches,
    }


@router.delete("/tags/reset")
def reset_tags_bucket():
    """Empty all objects from 'liveops-tags-demo' for a clean repeat demo."""
    s3 = get_s3_client("tenant_a")
    try:
        s3.head_bucket(Bucket=TAGS_BUCKET)
    except ClientError:
        return {"status": "already_empty", "deleted": 0}
    resp = s3.list_objects_v2(Bucket=TAGS_BUCKET, MaxKeys=1000)
    keys = [{"Key": o["Key"]} for o in resp.get("Contents", [])]
    if keys:
        s3.delete_objects(Bucket=TAGS_BUCKET, Delete={"Objects": keys, "Quiet": True})
    metrics_store.record_event(
        category="tags",
        label=f"Tags Reset: Cleared {len(keys)} objects from {TAGS_BUCKET}",
        tenant="tenant_a",
        duration_ms=0.0,
        status="success",
        details={"bucket": TAGS_BUCKET, "deleted": len(keys)},
    )
    return {"status": "cleared", "bucket": TAGS_BUCKET, "deleted": len(keys)}
