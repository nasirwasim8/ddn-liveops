#!/usr/bin/env python3
"""CLI reset script for repeat sessions."""
import argparse
import json
import sys
import urllib.request


def main() -> int:
    parser = argparse.ArgumentParser(description="Reset DDN Infinia Live Ops for next customer session.")
    parser.add_argument("--api", default="http://127.0.0.1:8010", help="Backend URL")
    parser.add_argument("--clear-tenant-a", action="store_true", help="Also wipe Tenant A 24h soak data")
    args = parser.parse_args()

    payload = json.dumps(
        {
            "clear_tenant_a_metrics": args.clear_tenant_a,
            "delete_tenant_b_objects": True,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        f"{args.api}/api/reset",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        result = json.loads(resp.read().decode("utf-8"))
        print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
