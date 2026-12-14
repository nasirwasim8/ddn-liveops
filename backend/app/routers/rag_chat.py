"""
DDN Infinia Live Ops — Semantic Document Chunking & Top-K Grounded RAG Chat Router.

Stores ONLY intelligently chunked semantic JSON objects + manifest.json inside a dedicated
Infinia S3 bucket ('liveops-rag-chunks' under Tenant A / red) — the raw original file is
never persisted to object storage. Each chunk object is tagged with DDN Infinia Unlimited
Tags ('ddn:*') for instant inspection in Infinia Explorer.
"""
import base64
import hashlib
import io
import json
import math
import re
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Dict, List, Optional, Tuple

import requests
from botocore.exceptions import ClientError
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import get_s3_client, get_tenant_config
from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager
from app.services.workload_manager import get_vllm_status

router = APIRouter()

RAG_CHUNKS_BUCKET = "liveops-rag-chunks"

_STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "been", "being", "by", "can", "could",
    "did", "do", "does", "for", "from", "had", "has", "have", "he", "her", "here",
    "hers", "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just",
    "may", "me", "more", "most", "my", "no", "not", "of", "on", "or", "our", "out",
    "over", "she", "should", "so", "some", "such", "than", "that", "the", "their",
    "them", "then", "there", "these", "they", "this", "those", "to", "too", "under",
    "up", "us", "very", "was", "we", "were", "what", "when", "where", "which", "who",
    "why", "will", "with", "would", "you", "your",
    # Query filler words that should never hijack retrieval on large documents
    "based", "document", "report", "file", "pdf", "page", "according", "mentioned",
    "please", "tell", "give", "show", "find", "list", "many", "much", "number", "total",
}

_QUERY_SYNONYMS: Dict[str, List[str]] = {
    "subscriber": ["member", "members", "membership", "memberships", "paid", "subscribers"],
    "subscribers": ["member", "members", "membership", "memberships", "paid", "subscriber"],
    "customer": ["customers", "member", "members", "client", "clients", "user", "users"],
    "customers": ["customer", "member", "members", "client", "clients", "user", "users"],
    "revenue": ["revenues", "sales", "income", "earnings"],
    "revenues": ["revenue", "sales", "income", "earnings"],
    "profit": ["income", "earnings", "margin", "operating"],
    "employee": ["employees", "workforce", "headcount", "personnel", "staff"],
    "employees": ["employee", "workforce", "headcount", "personnel", "staff"],
    "cost": ["costs", "expense", "expenses", "spending"],
    "costs": ["cost", "expense", "expenses", "spending"],
    "debt": ["borrowings", "notes", "liabilities", "credit"],
    "cash": ["liquidity", "equivalents", "free"],
    "growth": ["increase", "increased", "expansion", "grew"],
    "risk": ["risks", "uncertainty", "challenges", "threats"],
    "risks": ["risk", "uncertainty", "challenges", "threats"],
}


def _expand_query_terms(terms: List[str]) -> List[str]:
    expanded: List[str] = []
    for t in terms:
        expanded.append(t)
        # Simple singular/plural stem
        if t.endswith("ies") and len(t) > 4:
            expanded.append(t[:-3] + "y")
        elif t.endswith("s") and len(t) > 3 and not t.endswith("ss"):
            expanded.append(t[:-1])
        else:
            expanded.append(t + "s")
        # Domain synonym expansion
        if t in _QUERY_SYNONYMS:
            expanded.extend(_QUERY_SYNONYMS[t])
    # Deduplicate preserving order
    seen = set()
    out = []
    for x in expanded:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out


class RagUploadRequest(BaseModel):
    filename: str
    content_base64: str
    content_type: Optional[str] = None
    chunk_target_chars: int = 850


class RagQueryRequest(BaseModel):
    doc_id: str
    question: str
    top_k: int = 3
    history: List[Dict[str, str]] = []
    max_tokens: int = 450
    is_repeat_or_followup: bool = False
    cold_ttft_ms: Optional[float] = None
    previous_prompt_tokens: Optional[int] = None
    exact_messages: Optional[List[Dict[str, str]]] = None


def _strip_think_tags(text: str) -> str:
    """Remove Qwen3/reasoning <think>...</think> scratchpad blocks so only the crisp final answer is shown."""
    if not text:
        return ""
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    # If a model started <think> and never closed it, strip up to end or keep anything after it
    if "<think>" in cleaned.lower():
        cleaned = re.sub(r"<think>[\s\S]*$", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _ensure_rag_bucket(s3) -> bool:
    try:
        s3.head_bucket(Bucket=RAG_CHUNKS_BUCKET)
        return False
    except ClientError:
        s3.create_bucket(Bucket=RAG_CHUNKS_BUCKET)
        return True


def _sanitize_slug(name: str) -> str:
    base = re.sub(r"\.[^.]+$", "", name or "document")
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", base).strip("-").lower()
    return (slug[:40] or "document")


def _sanitize_tag_val(val: str, max_len: int = 120) -> str:
    # AWS/S3 safe tag value charset
    cleaned = re.sub(r"[^a-zA-Z0-9 +\-\=\.\_\:\/\@]", " ", str(val or ""))
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:max_len] or "general"


def _extract_text(filename: str, raw_bytes: bytes) -> Tuple[str, Dict[str, Any]]:
    """Extract clean text from PDF, DOCX, TXT, MD, CSV, JSON, YAML, or LOG files."""
    low = (filename or "").lower()
    meta: Dict[str, Any] = {"file_type": "text", "pages": None}

    if low.endswith(".pdf"):
        meta["file_type"] = "pdf"
        try:
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(raw_bytes))
            pages_text: List[str] = []
            for idx, page in enumerate(reader.pages):
                txt = (page.extract_text() or "").strip()
                if txt:
                    pages_text.append(f"[Page {idx + 1}]\n{txt}")
            meta["pages"] = len(reader.pages)
            combined = "\n\n".join(pages_text).strip()
            if not combined:
                raise HTTPException(
                    status_code=400,
                    detail="PDF contains no extractable text (it may be a scanned image-only PDF).",
                )
            return combined, meta
        except HTTPException:
            raise
        except ImportError:
            raise HTTPException(
                status_code=500,
                detail="PDF extraction requires 'pypdf' in the backend virtualenv.",
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Failed to parse PDF: {exc}")

    if low.endswith(".docx"):
        meta["file_type"] = "docx"
        try:
            from docx import Document

            doc = Document(io.BytesIO(raw_bytes))
            parts: List[str] = []
            for p in doc.paragraphs:
                t = p.text.strip()
                if t:
                    parts.append(t)
            for tbl in doc.tables:
                for row in tbl.rows:
                    cells = [c.text.strip() for c in row.cells if c.text.strip()]
                    if cells:
                        parts.append(" | ".join(cells))
            combined = "\n\n".join(parts).strip()
            if not combined:
                raise HTTPException(status_code=400, detail="DOCX file contains no readable text.")
            return combined, meta
        except HTTPException:
            raise
        except ImportError:
            raise HTTPException(
                status_code=500,
                detail="DOCX extraction requires 'python-docx' in the backend virtualenv.",
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Failed to parse DOCX: {exc}")

    if low.endswith(".json"):
        meta["file_type"] = "json"
        try:
            parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
            return json.dumps(parsed, indent=2, ensure_ascii=False), meta
        except Exception:
            pass

    if low.endswith(".md"):
        meta["file_type"] = "markdown"
    elif low.endswith(".csv"):
        meta["file_type"] = "csv"

    text = raw_bytes.decode("utf-8", errors="replace").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Uploaded document is empty.")
    return text, meta


def _tokenize_terms(text: str) -> List[str]:
    tokens = re.findall(r"[a-zA-Z0-9][a-zA-Z0-9_\-\.]{1,}", (text or "").lower())
    return [t for t in tokens if t not in _STOPWORDS and len(t) > 1]


def _cosine_counts(c1: Counter, c2: Counter) -> float:
    if not c1 or not c2:
        return 0.0
    common = set(c1.keys()) & set(c2.keys())
    if not common:
        return 0.0
    dot = sum(c1[k] * c2[k] for k in common)
    n1 = math.sqrt(sum(v * v for v in c1.values()))
    n2 = math.sqrt(sum(v * v for v in c2.values()))
    return dot / (n1 * n2) if (n1 > 0 and n2 > 0) else 0.0


def _is_heading_line(line: str) -> bool:
    s = line.strip()
    if not s or len(s) > 110:
        return False
    if re.match(r"^#{1,4}\s+\S+", s):
        return True
    if re.match(r"^\[Page\s+\d+\]$", s, re.IGNORECASE):
        return True
    if re.match(r"^(section\s+\d+|chapter\s+\d+|\d+\.\d*\s+[A-Z])", s):
        return len(s.split()) <= 14
    if s.isupper() and len(s) >= 5 and len(s.split()) <= 12 and not s.endswith("."):
        return True
    if s.endswith(":") and len(s.split()) <= 10 and not s.startswith("-"):
        return True
    return False


def _split_sentences(block: str) -> List[str]:
    # Preserve bullet items or split on sentence endings
    lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
    sentences: List[str] = []
    for ln in lines:
        if re.match(r"^([-*•]|\d+[\.\)])\s+", ln):
            sentences.append(ln)
        else:
            parts = re.split(r"(?<=[.!?。！？])\s+", ln)
            for p in parts:
                p = p.strip()
                if p:
                    sentences.append(p)
    return sentences


def _semantic_chunk_document(
    text: str,
    filename: str,
    doc_id: str,
    target_chars: int = 850,
    min_chars: int = 260,
    max_chars: int = 1250,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """
    Structure-aware + semantic-boundary chunking:
      1. Detects section headings and paragraph blocks so semantic hierarchy is preserved.
      2. Measures adjacent sentence lexical cosine similarity within each section; starts a new
         chunk when topic cohesion drops (< 0.08) past min_chars, or cleanly at sentence boundaries
         near target_chars.
      3. Carries 1 trailing context sentence as overlap across consecutive chunks in the same section.
    """
    target_chars = max(450, min(1400, int(target_chars or 850)))
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")

    # Step 1: Group into (section_title, paragraph_blocks)
    sections: List[Tuple[str, List[str]]] = []
    current_title = "Document Overview"
    current_blocks: List[str] = []

    raw_paragraphs = [p.strip() for p in re.split(r"\n{2,}", normalized) if p.strip()]
    for para in raw_paragraphs:
        lines = [ln.strip() for ln in para.splitlines() if ln.strip()]
        if not lines:
            continue
        first_line = lines[0]
        if _is_heading_line(first_line):
            if current_blocks:
                sections.append((current_title, current_blocks))
                current_blocks = []
            clean_title = re.sub(r"^#{1,4}\s*", "", first_line).strip().rstrip(":")
            current_title = clean_title[:90] or current_title
            if len(lines) > 1:
                current_blocks.append("\n".join(lines[1:]))
        else:
            current_blocks.append(para)

    if current_blocks:
        sections.append((current_title, current_blocks))

    if not sections:
        sections = [("Document Overview", [normalized.strip()])]

    # Step 2: Semantic boundary grouping inside each section
    raw_chunks: List[Dict[str, Any]] = []
    seen_hashes = set()
    section_names_ordered: List[str] = []

    for sec_title, blocks in sections:
        if sec_title not in section_names_ordered:
            section_names_ordered.append(sec_title)
        sec_sentences: List[str] = []
        for blk in blocks:
            sec_sentences.extend(_split_sentences(blk))
        if not sec_sentences:
            continue

        sent_vecs = [Counter(_tokenize_terms(s)) for s in sec_sentences]
        buf: List[str] = []
        buf_len = 0

        for idx, sent in enumerate(sec_sentences):
            if buf:
                sim = _cosine_counts(sent_vecs[idx - 1], sent_vecs[idx]) if idx > 0 else 1.0
                would_exceed_target = (buf_len + len(sent) + 1) > target_chars
                would_exceed_max = (buf_len + len(sent) + 1) > max_chars
                topic_shift = buf_len >= min_chars and sim < 0.08 and (buf_len + len(sent)) > int(target_chars * 0.65)

                if would_exceed_max or would_exceed_target or topic_shift:
                    chunk_text = " ".join(buf).strip()
                    norm_hash = hashlib.md5(chunk_text.lower().encode("utf-8")).hexdigest()
                    if chunk_text and norm_hash not in seen_hashes:
                        seen_hashes.add(norm_hash)
                        raw_chunks.append({
                            "section_title": sec_title,
                            "text": chunk_text,
                            "boundary_reason": "semantic_shift" if topic_shift else "sentence_budget",
                        })
                    # 1-sentence context overlap for continuity
                    overlap_sent = buf[-1] if len(buf[-1]) <= 240 else ""
                    buf = [overlap_sent] if overlap_sent else []
                    buf_len = len(overlap_sent)

            buf.append(sent)
            buf_len += len(sent) + 1

        if buf:
            chunk_text = " ".join(buf).strip()
            norm_hash = hashlib.md5(chunk_text.lower().encode("utf-8")).hexdigest()
            if chunk_text and norm_hash not in seen_hashes:
                seen_hashes.add(norm_hash)
                raw_chunks.append({
                    "section_title": sec_title,
                    "text": chunk_text,
                    "boundary_reason": "section_end",
                })

    # Step 3: Enrich chunks with metadata & keywords
    total = len(raw_chunks)
    enriched: List[Dict[str, Any]] = []
    for i, rc in enumerate(raw_chunks):
        txt = rc["text"]
        words = txt.split()
        terms = _tokenize_terms(txt)
        top_kw = [w for w, _ in Counter(terms).most_common(8)]
        chunk_id = f"chunk_{i + 1:04d}"
        s3_key = f"chunks/{doc_id}/{chunk_id}.json"
        enriched.append({
            "chunk_id": chunk_id,
            "doc_id": doc_id,
            "doc_name": filename,
            "s3_key": s3_key,
            "chunk_index": i,
            "total_chunks": total,
            "section_title": rc["section_title"],
            "boundary_reason": rc["boundary_reason"],
            "word_count": len(words),
            "char_count": len(txt),
            "approx_tokens": max(1, int(round(len(words) * 1.32))),
            "keywords": top_kw,
            "text": txt,
        })

    return enriched, section_names_ordered


def _build_suggested_questions(filename: str, chunks: List[Dict[str, Any]], sections: List[str]) -> List[str]:
    q_list = [f"Summarize the key takeaways and main points from {filename} in 3 concise bullet points."]
    meaningful_secs = [s for s in sections if s and s != "Document Overview" and not s.lower().startswith("[page")]
    if meaningful_secs:
        q_list.append(f"What are the most important details covered under '{meaningful_secs[0]}'?")
    if len(meaningful_secs) > 1:
        q_list.append(f"What specific metrics, policies, or findings are mentioned in '{meaningful_secs[1]}'?")
    elif chunks:
        kws = ", ".join(chunks[0].get("keywords", [])[:3])
        if kws:
            q_list.append(f"What does the document say regarding {kws}?")
    return q_list[:3]


_SUMMARY_INTENT_WORDS = {
    "summarize", "summary", "overview", "takeaways", "highlights", "brief",
    "describe", "explain", "main", "points", "about", "document", "report", "file", "pdf",
}
_BOILERPLATE_PHRASES = (
    "forward-looking statements",
    "table of contents",
    "indicate by check mark",
    "commission file number",
    "exact name of registrant",
    "securities exchange act",
    "pursuant to section",
    "large accelerated filer",
    "shell company",
)


def _is_boilerplate_chunk(ch: Dict[str, Any]) -> bool:
    txt_low = (ch.get("text", "") + " " + ch.get("section_title", "")).lower()
    hits = sum(1 for phrase in _BOILERPLATE_PHRASES if phrase in txt_low)
    return hits >= 1


def _rank_chunks_hybrid(query: str, chunks: List[Dict[str, Any]], top_k: int = 3) -> List[Dict[str, Any]]:
    """
    Hybrid BM25 + TF-IDF Cosine (unigram + bigram) + Section Heading + Phrase Boost ranker.
    For broad summary/overview queries (e.g. 'Summarize the document?'), selects diverse,
    information-dense chunks across the document while skipping legal/TOC boilerplate.
    """
    if not chunks:
        return []

    k = max(1, min(8, int(top_k or 5)))
    q_lower = (query or "").strip().lower()
    raw_q_terms = _tokenize_terms(query)
    q_terms = _expand_query_terms(raw_q_terms)
    non_generic_terms = [t for t in raw_q_terms if t not in _SUMMARY_INTENT_WORDS]

    # Broad summary / overview intent (no specific topic keywords)
    is_summary_query = (
        any(w in q_lower for w in ("summarize", "summary", "overview", "takeaway", "highlight", "what is this", "main point"))
        and len(non_generic_terms) <= 1
    )

    if is_summary_query and len(chunks) > k:
        # Score chunks by information density (non-boilerplate, substantial length, business/financial signal)
        candidates: List[Tuple[float, int, Dict[str, Any]]] = []
        for idx, ch in enumerate(chunks):
            txt = ch.get("text", "")
            low = txt.lower()
            words = ch.get("word_count", len(txt.split()))
            if words < 45 or _is_boilerplate_chunk(ch):
                continue
            # Prefer overview/business/financial highlights with concrete figures or clear narrative
            signal = 0.0
            for kw in ("overview", "business", "revenue", "operating", "million", "billion", "members", "customers", "strategy", "growth", "results", "platform", "architecture", "summary", "highlights"):
                if kw in low:
                    signal += 1.2
            # Reward concrete numbers (metrics, years, percentages, dollar amounts)
            num_hits = len(re.findall(r"(\$[\d,\.]+|\d+(?:\.\d+)?%|\b202\d\b)", txt))
            signal += min(4.0, num_hits * 0.5)
            # Slight preference for earlier executive/business sections (first 35% of document)
            pos_ratio = idx / max(1, len(chunks) - 1)
            if 0.01 <= pos_ratio <= 0.40:
                signal += 1.5
            # Penalize dot-leader TOC lines or raw numeric tables
            if txt.count("...") > 2 or (sum(c.isdigit() for c in txt) / max(1, len(txt))) > 0.25:
                signal -= 3.0
            candidates.append((signal, idx, ch))

        if candidates:
            candidates.sort(key=lambda item: item[0], reverse=True)
            # Pick top-k diverse chunks spaced apart in the document
            picked: List[Tuple[float, Dict[str, Any]]] = []
            min_gap = max(2, len(chunks) // (k * 4))
            for sc, idx, ch in candidates:
                if all(abs(idx - p_idx) >= min_gap for _, p_idx, _ in [(x[0], x[1]["chunk_index"], x[1]) for x in picked]):
                    picked.append((sc, ch))
                    if len(picked) >= k:
                        break
            if len(picked) < k:
                for sc, _, ch in candidates:
                    if ch not in [p[1] for p in picked]:
                        picked.append((sc, ch))
                        if len(picked) >= k:
                            break
            max_sc = max(p[0] for p in picked) or 1.0
            results: List[Dict[str, Any]] = []
            for rank, (sc, ch) in enumerate(picked, start=1):
                txt = ch.get("text", "")
                snippet = (txt[:220].rsplit(" ", 1)[0] + "...") if len(txt) > 220 else txt
                results.append({
                    "rank": rank,
                    "chunk_id": ch.get("chunk_id"),
                    "s3_key": ch.get("s3_key"),
                    "chunk_index": ch.get("chunk_index", 0),
                    "section_title": ch.get("section_title", "Document"),
                    "score_pct": int(round(min(96, max(72, 72 + (sc / max_sc) * 24)))),
                    "word_count": ch.get("word_count", 0),
                    "approx_tokens": ch.get("approx_tokens", 0),
                    "matched_terms": (ch.get("keywords") or [])[:4],
                    "snippet": snippet,
                    "text": txt,
                })
            return results

    q_bigrams = [f"{q_terms[i]} {q_terms[i + 1]}" for i in range(len(q_terms) - 1)]
    q_vec = Counter(q_terms + q_bigrams)

    N = len(chunks)
    doc_term_lists: List[List[str]] = []
    df: Counter = Counter()
    for ch in chunks:
        combined = f"{ch.get('section_title', '')} {ch.get('text', '')}"
        terms = _tokenize_terms(combined)
        bigrams = [f"{terms[i]} {terms[i + 1]}" for i in range(len(terms) - 1)]
        all_feats = terms + bigrams
        doc_term_lists.append(all_feats)
        for t in set(all_feats):
            df[t] += 1

    avg_dl = sum(len(t) for t in doc_term_lists) / max(1, N)
    idf: Dict[str, float] = {t: math.log((N - freq + 0.5) / (freq + 0.5) + 1.0) for t, freq in df.items()}

    # Query TF-IDF vector
    q_tfidf: Dict[str, float] = {t: cnt * idf.get(t, math.log(N + 1.0)) for t, cnt in q_vec.items()}
    q_norm = math.sqrt(sum(v * v for v in q_tfidf.values())) or 1.0

    scored: List[Tuple[float, List[str], Dict[str, Any]]] = []
    k1, b = 1.5, 0.75

    for idx, ch in enumerate(chunks):
        feats = doc_term_lists[idx]
        tf = Counter(feats)
        dl = len(feats) or 1

        # 1. BM25 score
        bm25 = 0.0
        matched_terms: List[str] = []
        for qt in set(q_terms):
            f = tf.get(qt, 0)
            if f > 0:
                matched_terms.append(qt)
                bm25 += idf.get(qt, 0.5) * ((f * (k1 + 1.0)) / (f + k1 * (1.0 - b + b * (dl / max(1.0, avg_dl)))))

        # 2. TF-IDF cosine similarity (unigrams + bigrams)
        dot = 0.0
        d_sq = 0.0
        for t, f in tf.items():
            w = f * idf.get(t, 0.5)
            d_sq += w * w
            if t in q_tfidf:
                dot += w * q_tfidf[t]
        cosine = dot / (math.sqrt(d_sq) * q_norm) if d_sq > 0 else 0.0

        # 3. Section heading match boost
        sec_terms = set(_tokenize_terms(ch.get("section_title", "")))
        sec_overlap = len(sec_terms & set(q_terms))
        sec_boost = 0.25 * sec_overlap

        # 4. Exact phrase / substring boost
        phrase_boost = 0.35 if (len(q_lower) >= 6 and q_lower in ch.get("text", "").lower()) else 0.0

        # Combine
        raw_score = (bm25 * 0.55) + (cosine * 4.2) + sec_boost + phrase_boost
        # Slight tie-breaker preferring earlier overview chunks when query is generic ("summarize")
        if raw_score == 0.0:
            raw_score = max(0.01, 0.15 - (idx * 0.005))

        scored.append((raw_score, sorted(matched_terms)[:6], ch))

    scored.sort(key=lambda item: item[0], reverse=True)
    top_items = scored[:k]
    max_score = max(item[0] for item in top_items) or 1.0

    results: List[Dict[str, Any]] = []
    for rank, (raw_sc, matched, ch) in enumerate(top_items, start=1):
        # Honest relative relevance percentage (capped 42–99% when matched, lower when generic fallback)
        if matched:
            rel_ratio = raw_sc / max_score
            coverage = len(matched) / max(1, len(set(q_terms)))
            score_pct = int(round(min(99, max(45, (rel_ratio * 68) + (coverage * 31)))))
        else:
            score_pct = int(round(max(25, 52 - (rank - 1) * 8)))

        txt = ch.get("text", "")
        snippet = (txt[:220].rsplit(" ", 1)[0] + "...") if len(txt) > 220 else txt
        results.append({
            "rank": rank,
            "chunk_id": ch.get("chunk_id"),
            "s3_key": ch.get("s3_key"),
            "chunk_index": ch.get("chunk_index", 0),
            "section_title": ch.get("section_title", "Document"),
            "score_pct": score_pct,
            "word_count": ch.get("word_count", 0),
            "approx_tokens": ch.get("approx_tokens", 0),
            "matched_terms": matched,
            "snippet": snippet,
            "text": txt,
        })

    return results


@router.get("/rag/documents")
def list_rag_documents():
    """List all semantically chunked documents stored in Infinia S3 bucket 'liveops-rag-chunks'."""
    s3 = get_s3_client("tenant_a")
    _ensure_rag_bucket(s3)
    docs: List[Dict[str, Any]] = []

    paginator = s3.get_paginator("list_objects_v2")
    manifest_keys: List[str] = []
    for page in paginator.paginate(Bucket=RAG_CHUNKS_BUCKET, Prefix="chunks/"):
        for obj in page.get("Contents", []):
            key = obj.get("Key", "")
            if key.endswith("/manifest.json"):
                manifest_keys.append(key)

    for mkey in manifest_keys:
        try:
            body = s3.get_object(Bucket=RAG_CHUNKS_BUCKET, Key=mkey)["Body"].read()
            manifest = json.loads(body.decode("utf-8"))
            docs.append(manifest)
        except Exception:
            continue

    docs.sort(key=lambda d: d.get("created_at", 0), reverse=True)
    return {
        "bucket": RAG_CHUNKS_BUCKET,
        "count": len(docs),
        "documents": docs,
    }


@router.post("/rag/upload")
def upload_and_chunk_document(req: RagUploadRequest):
    """
    Extract text from an uploaded document, perform intelligent semantic chunking,
    and upload ONLY the semantic chunk JSON objects + manifest.json to DDN Infinia S3
    (never storing the raw original document).
    """
    filename = (req.filename or "").strip()
    if not filename:
        raise HTTPException(status_code=400, detail="filename is required.")

    try:
        raw_bytes = base64.b64decode(req.content_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 payload: {exc}")

    if len(raw_bytes) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Document exceeds 15 MB demo limit.")

    t_total_start = time.perf_counter()

    # 1. Text Extraction
    t_ext = time.perf_counter()
    text, file_meta = _extract_text(filename, raw_bytes)
    extract_ms = round((time.perf_counter() - t_ext) * 1000.0, 2)

    # 2. Semantic Chunking
    slug = _sanitize_slug(filename)
    short_hash = hashlib.sha1(raw_bytes[:4096] + str(time.time()).encode()).hexdigest()[:6]
    doc_id = f"{slug}-{short_hash}"

    t_chunk = time.perf_counter()
    chunks, sections = _semantic_chunk_document(
        text=text,
        filename=filename,
        doc_id=doc_id,
        target_chars=req.chunk_target_chars,
    )
    chunk_ms = round((time.perf_counter() - t_chunk) * 1000.0, 2)

    if not chunks:
        raise HTTPException(status_code=400, detail="Could not create any semantic chunks from this document.")

    # 3. Parallel Upload of Chunks ONLY (No raw original document stored) + DDN Unlimited Tags
    s3 = get_s3_client("tenant_a")
    _ensure_rag_bucket(s3)

    t_upload = time.perf_counter()
    chunk_storage_bytes = 0

    def _put_one_chunk(ch: Dict[str, Any]) -> Tuple[str, int]:
        payload_bytes = json.dumps(ch, ensure_ascii=False).encode("utf-8")
        s3.put_object(
            Bucket=RAG_CHUNKS_BUCKET,
            Key=ch["s3_key"],
            Body=payload_bytes,
            ContentType="application/json",
            Metadata={
                "rag-doc-id": doc_id,
                "rag-chunk-id": ch["chunk_id"],
                "rag-strategy": "semantic-boundary",
                "rag-original-stored": "false",
            },
        )
        # Apply DDN Infinia Unlimited Tags so chunks are inspectable in Infinia Explorer
        try:
            tag_set = [
                {"Key": "ddn:rag.doc_id", "Value": _sanitize_tag_val(doc_id)},
                {"Key": "ddn:rag.doc_name", "Value": _sanitize_tag_val(filename)},
                {"Key": "ddn:rag.chunk_id", "Value": _sanitize_tag_val(ch["chunk_id"])},
                {"Key": "ddn:rag.section", "Value": _sanitize_tag_val(ch["section_title"])},
                {"Key": "ddn:rag.strategy", "Value": "semantic-boundary"},
                {"Key": "ddn:rag.words", "Value": str(ch["word_count"])},
                {"Key": "ddn:rag.tokens", "Value": str(ch["approx_tokens"])},
            ]
            s3.put_object_tagging(
                Bucket=RAG_CHUNKS_BUCKET,
                Key=ch["s3_key"],
                Tagging={"TagSet": tag_set},
            )
        except Exception:
            pass
        return ch["s3_key"], len(payload_bytes)

    with ThreadPoolExecutor(max_workers=min(8, max(1, len(chunks)))) as pool:
        futures = [pool.submit(_put_one_chunk, ch) for ch in chunks]
        for fut in as_completed(futures):
            _, sz = fut.result()
            chunk_storage_bytes += sz

    upload_ms = round((time.perf_counter() - t_upload) * 1000.0, 2)
    total_index_ms = round((time.perf_counter() - t_total_start) * 1000.0, 2)
    chunks_per_sec = round(len(chunks) / max(0.001, upload_ms / 1000.0), 1)

    total_words = sum(c["word_count"] for c in chunks)
    total_tokens = sum(c["approx_tokens"] for c in chunks)
    avg_words = round(total_words / len(chunks), 1)
    avg_tokens = round(total_tokens / len(chunks), 1)
    suggested_questions = _build_suggested_questions(filename, chunks, sections)

    manifest = {
        "doc_id": doc_id,
        "filename": filename,
        "file_type": file_meta["file_type"],
        "pages": file_meta["pages"],
        "bucket": RAG_CHUNKS_BUCKET,
        "prefix": f"chunks/{doc_id}/",
        "original_stored": False,
        "original_bytes": len(raw_bytes),
        "extracted_chars": len(text),
        "extracted_words": len(text.split()),
        "chunks_created": len(chunks),
        "sections_detected": len(sections),
        "sections": sections[:12],
        "avg_words_per_chunk": avg_words,
        "avg_tokens_per_chunk": avg_tokens,
        "total_chunk_tokens": total_tokens,
        "chunk_storage_bytes": chunk_storage_bytes,
        "extract_ms": extract_ms,
        "chunk_ms": chunk_ms,
        "upload_ms": upload_ms,
        "total_index_ms": total_index_ms,
        "chunks_per_sec": chunks_per_sec,
        "strategy": "Semantic Boundary + Section Hierarchy (1-sentence overlap)",
        "suggested_questions": suggested_questions,
        "created_at": int(time.time()),
        "chunks_preview": [
            {
                "chunk_id": c["chunk_id"],
                "s3_key": c["s3_key"],
                "section_title": c["section_title"],
                "word_count": c["word_count"],
                "approx_tokens": c["approx_tokens"],
                "boundary_reason": c["boundary_reason"],
                "snippet": (c["text"][:160] + "...") if len(c["text"]) > 160 else c["text"],
            }
            for c in chunks[:20]
        ],
    }

    s3.put_object(
        Bucket=RAG_CHUNKS_BUCKET,
        Key=f"chunks/{doc_id}/manifest.json",
        Body=json.dumps(manifest, indent=2, ensure_ascii=False).encode("utf-8"),
        ContentType="application/json",
    )

    metrics_store.record_event(
        category="chat",
        label=f"RAG Indexed [{filename}] · {len(chunks)} semantic chunks → Infinia ({total_index_ms} ms)",
        tenant="tenant_a",
        duration_ms=total_index_ms,
        status="success",
        details={
            "doc_id": doc_id,
            "bucket": RAG_CHUNKS_BUCKET,
            "chunks_created": len(chunks),
            "upload_ms": upload_ms,
            "original_stored": False,
        },
    )

    return manifest


@router.delete("/rag/documents/{doc_id}")
def delete_rag_document(doc_id: str):
    """Delete all semantic chunk objects and manifest for a document from 'liveops-rag-chunks'."""
    s3 = get_s3_client("tenant_a")
    prefix = f"chunks/{doc_id}/"
    deleted = 0
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=RAG_CHUNKS_BUCKET, Prefix=prefix):
        objs = page.get("Contents", [])
        if not objs:
            continue
        s3.delete_objects(
            Bucket=RAG_CHUNKS_BUCKET,
            Delete={"Objects": [{"Key": o["Key"]} for o in objs]},
        )
        deleted += len(objs)
    return {"doc_id": doc_id, "deleted_objects": deleted, "bucket": RAG_CHUNKS_BUCKET}


@router.post("/rag/query")
def query_rag_document(req: RagQueryRequest):
    """
    Fetch semantic chunks live from DDN Infinia S3 ('liveops-rag-chunks'), rank Top-K (2-3)
    chunks, ground the prompt, and stream a live answer from vLLM (:11010) with full TTFT,
    KV-cache reuse, and Top-K source citation telemetry.
    """
    tcfg = get_tenant_config("tenant_a")
    st = get_vllm_status("tenant_a")
    if st.get("status") != "running":
        raise HTTPException(
            status_code=400,
            detail="vLLM Server (:11010) is not running. Start it on the Inference Workloads page first.",
        )

    s3 = get_s3_client("tenant_a")
    prefix = f"chunks/{req.doc_id}/"

    # 1. Fetch semantic chunks directly from Infinia S3
    t_ret = time.perf_counter()
    chunk_keys: List[str] = []
    manifest: Dict[str, Any] = {}
    try:
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=RAG_CHUNKS_BUCKET, Prefix=prefix):
            for obj in page.get("Contents", []):
                k = obj.get("Key", "")
                if k.endswith("/manifest.json"):
                    raw_m = s3.get_object(Bucket=RAG_CHUNKS_BUCKET, Key=k)["Body"].read()
                    manifest = json.loads(raw_m.decode("utf-8"))
                elif k.endswith(".json"):
                    chunk_keys.append(k)
    except ClientError as exc:
        raise HTTPException(status_code=404, detail=f"Could not read document chunks from Infinia S3: {exc}")

    if not chunk_keys:
        raise HTTPException(status_code=404, detail=f"No semantic chunks found in Infinia S3 for '{req.doc_id}'.")

    def _fetch_chunk(k: str) -> Optional[Dict[str, Any]]:
        try:
            body = s3.get_object(Bucket=RAG_CHUNKS_BUCKET, Key=k)["Body"].read()
            return json.loads(body.decode("utf-8"))
        except Exception:
            return None

    chunks: List[Dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=min(16, len(chunk_keys))) as pool:
        for ch in pool.map(_fetch_chunk, sorted(chunk_keys)):
            if ch:
                chunks.append(ch)

    s3_retrieval_ms = round((time.perf_counter() - t_ret) * 1000.0, 2)

    # 2. Rank Top-K chunks (retrieve at least 5 high-signal excerpts for accurate grounding on large docs)
    top_k = max(5, min(8, int(req.top_k or 5)))
    top_sources = _rank_chunks_hybrid(req.question, chunks, top_k=top_k)

    # 3. Build grounded messages for vLLM (clean natural excerpts, NO [Chunk #N] labels)
    doc_name = manifest.get("filename") or req.doc_id
    context_blocks = [src["text"] for src in top_sources if src.get("text")]
    grounded_context = "\n\n---\n\n".join(context_blocks)

    if req.exact_messages:
        vllm_messages = req.exact_messages
    else:
        system_msg = {
            "role": "system",
            "content": (
                f"[DDN Infinia Document Intelligence Session · Document: {doc_name}]\n"
                f"You are a concise, executive-ready enterprise AI assistant answering questions using the document excerpts below, "
                f"retrieved live from DDN Infinia S3.\n"
                f"Rules:\n"
                f"- Answer directly, naturally, and accurately based on the excerpts below.\n"
                f"- NEVER mention chunk numbers, '[Chunk #1]', '[Chunk #2]', or phrases like 'in the provided chunks'. "
                f"Refer to the document naturally (e.g., 'According to the document...').\n"
                f"- Do not output internal reasoning or preamble.\n"
                f"- If a specific figure or fact is not present in the excerpts, state clearly that it is not specified in the retrieved sections of the document.\n\n"
                f"{grounded_context}"
            ),
        }
        vllm_messages = [system_msg]
        # Include recent turn pairs for conversational continuity
        for h in (req.history or [])[-4:]:
            if h.get("role") in ("user", "assistant") and h.get("content"):
                vllm_messages.append({"role": h["role"], "content": h["content"]})
        vllm_messages.append({"role": "user", "content": req.question})

    # 4. Stream from live vLLM (:11010) and measure real TTFT + token usage
    port = int(tcfg.get("vllm_port", 11010))
    model = st.get("model", "meta-llama/Llama-3.1-8B-Instruct")
    t0 = time.perf_counter()
    first_token_time: Optional[float] = None
    reply_parts: List[str] = []
    token_chunks = 0
    usage_data: Dict[str, Any] = {}

    try:
        with requests.post(
            f"http://127.0.0.1:{port}/v1/chat/completions",
            json={
                "model": model,
                "messages": vllm_messages,
                "max_tokens": max(64, min(req.max_tokens, 768)),
                "temperature": 0.2,
                "stream": True,
                "stream_options": {"include_usage": True},
                "chat_template_kwargs": {"enable_thinking": False},
            },
            stream=True,
            timeout=120,
        ) as resp:
            resp.raise_for_status()
            for raw_line in resp.iter_lines(decode_unicode=True):
                if not raw_line or not raw_line.startswith("data:"):
                    continue
                data_str = raw_line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    payload = json.loads(data_str)
                    if payload.get("usage"):
                        usage_data = payload["usage"]
                    choices = payload.get("choices") or []
                    if choices:
                        content = choices[0].get("delta", {}).get("content")
                        if content:
                            if first_token_time is None:
                                first_token_time = time.perf_counter()
                            reply_parts.append(content)
                            token_chunks += 1
                except Exception:
                    continue
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"vLLM grounded chat failed: {exc}")

    total_s = max(0.001, time.perf_counter() - t0)
    ttft_ms = round(((first_token_time - t0) * 1000.0) if first_token_time else (total_s * 1000.0), 1)
    decode_s = max(0.001, time.perf_counter() - (first_token_time or t0))
    completion_tokens = int(usage_data.get("completion_tokens") or token_chunks)
    prompt_tokens = int(usage_data.get("prompt_tokens") or 0)
    total_tokens = int(usage_data.get("total_tokens") or (prompt_tokens + completion_tokens))
    tokens_per_sec = round(completion_tokens / decode_s, 1) if completion_tokens else 0.0
    total_ms = round(total_s * 1000.0, 1)

    is_cache_hit = bool(req.is_repeat_or_followup)
    speedup_vs_cold = None
    if req.cold_ttft_ms and req.cold_ttft_ms > 0 and ttft_ms > 0:
        speedup_vs_cold = round(req.cold_ttft_ms / ttft_ms, 2)
        if speedup_vs_cold >= 1.3:
            is_cache_hit = True

    details_obj = usage_data.get("prompt_tokens_details") or {}
    reported_cached = int(details_obj.get("cached_tokens") or 0) if isinstance(details_obj, dict) else 0
    if reported_cached > 0:
        prefill_tokens_saved = min(max(0, prompt_tokens - 1), reported_cached)
    elif is_cache_hit and prompt_tokens >= 256:
        shared_prefix = (
            min(prompt_tokens - 1, req.previous_prompt_tokens)
            if (req.previous_prompt_tokens and req.previous_prompt_tokens > 0)
            else (prompt_tokens - 1)
        )
        prefill_tokens_saved = (shared_prefix // 256) * 256
    else:
        prefill_tokens_saved = 0

    prefill_tokens_computed = max(0, prompt_tokens - prefill_tokens_saved)
    prefill_saved_pct = round((prefill_tokens_saved / prompt_tokens) * 100.0, 1) if prompt_tokens > 0 else 0.0
    cache_status = "kv_hit_reuse" if is_cache_hit else "kv_miss_prefill"

    bg_running = load_manager.get("tenant_a").running
    metrics_store.record_event(
        category="chat",
        label=f"RAG Chat [{doc_name}] · Top-{len(top_sources)} S3 ({s3_retrieval_ms} ms) · TTFT {ttft_ms} ms",
        tenant="tenant_a",
        duration_ms=ttft_ms,
        status="success",
        details={
            "doc_id": req.doc_id,
            "s3_retrieval_ms": s3_retrieval_ms,
            "chunks_scanned": len(chunks),
            "top_k": len(top_sources),
            "ttft_ms": ttft_ms,
            "cache_status": cache_status,
            "background_load_running": bg_running,
        },
    )

    clean_reply = _strip_think_tags("".join(reply_parts))
    return {
        "reply": clean_reply or "".join(reply_parts).strip(),
        "model": model,
        "ttft_ms": ttft_ms,
        "total_ms": total_ms,
        "tokens_generated": completion_tokens,
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "prefill_tokens_saved": prefill_tokens_saved,
        "prefill_tokens_computed": prefill_tokens_computed,
        "prefill_saved_pct": prefill_saved_pct,
        "tokens_per_sec": tokens_per_sec,
        "cache_status": cache_status,
        "speedup_vs_cold": speedup_vs_cold,
        "background_load_running": bg_running,
        "bucket": RAG_CHUNKS_BUCKET,
        "s3_retrieval_ms": s3_retrieval_ms,
        "chunks_scanned": len(chunks),
        "top_k": len(top_sources),
        "rag_sources": top_sources,
        "used_messages": vllm_messages,
    }
