#!/usr/bin/env python3
"""Export 24h soak CSV and JSON summary report."""
import argparse
import json
import sys
import urllib.request
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="Export 24h soak metrics and summary.")
    parser.add_argument("--api", default="http://127.0.0.1:8010", help="Backend URL")
    parser.add_argument("--hours", type=float, default=24.0, help="Hours to export")
    parser.add_argument("--out-dir", default="reports", help="Output directory")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    with urllib.request.urlopen(f"{args.api}/api/metrics/summary?hours={args.hours}", timeout=30) as r:
        summary = json.loads(r.read().decode("utf-8"))
    (out_dir / "summary_24h.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    with urllib.request.urlopen(f"{args.api}/api/metrics/export.csv?hours={args.hours}", timeout=30) as r:
        csv_data = r.read().decode("utf-8")
    (out_dir / "metrics_24h.csv").write_text(csv_data, encoding="utf-8")

    print(f"Exported summary_24h.json and metrics_24h.csv to {out_dir.resolve()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
