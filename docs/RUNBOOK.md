# DDN Infinia Live Ops — Operations Runbook

## Pre-Flight (T-24h)
1. Confirm `ddn-liveops-backend` (`:8010`) and `ddn-liveops-frontend` (`:5180`) are online in PM2.
2. Open **Reset & Config**, set **Operating Mode** to **`Live`**, enter your Infinia 2.5 S3 & management credentials, and click **`Test S3 Connection`**.
3. Open **Inference Workloads**, launch **Live Ops vLLM (`:11010`)**, and start **Job A** (`vLLM + LMCache Inference`).
4. Confirm live TTFT and S3 p50/p99 samples are plotting on the **Runtime Dashboard** with zero errors.

## Live Walkthrough Flow
1. **Inference Workloads**: Show GPU VRAM usage, live `vLLM + LMCache` logs, and Job A running against `liveops-kv-a`.
2. **Runtime Dashboard**: Show uptime, steady TTFT, S3 p50/p99 latency, and zero errors.
3. **Admin Ops Under Load**: Run **Create Temp Bucket**, **Create Tenant User**, **Enable & Verify Versioning**, and **Delete Temp Bucket** — inspect the **Runtime Live CLI Monitor** and vertical red `ADMIN` markers on the chart.
4. **Live Tenant Onboarding**: Click **Onboard Tenant B Live**, verify `liveops-tenant-b` appears in the **Live Infinia Cluster Tenants** tree with storage usage/quota, and click **Verify Isolation** (`AccessDenied`).
5. **Bulk Provisioning**: Provision 5 tenants & subtenants simultaneously under active inference load and verify zero p99 dip.
6. **Infinia Explorer**: Browse live `BFLOAT16` KV-cache tensors in `liveops-kv-a` and live chunks in `liveops-kv-b`.
7. **App Checkpoint & Restore**: Run **S3 Versioning Restore Test** (supported on Infinia 2.5) and clearly note that checkpoint/restore is application-level only.
8. **Reset & Config**: Click **Run Reset** between sessions (clears Tenant B and event markers while keeping Tenant A running).
