# DDN Infinia Live Ops (`ddn-liveops`)

Interactive live operations workbench for **DDN Infinia 2.5**: real `vLLM + LMCache` inference offloading KV-cache blocks to Infinia S3, continuous 24-hour runtime telemetry with event markers, live multi-tenant onboarding, bulk provisioning under load, admin operations with a live CLI monitor, Infinia Explorer, and S3 object versioning restore.

## Architecture & Isolation
- **Backend (FastAPI)**: port `8010` (`ddn-liveops-backend`)
- **Frontend (React + Vite + Tailwind)**: port `5180` (`ddn-liveops-frontend`)
- **Per-tenant vLLM + LMCache**: ports `11010` (Tenant A) and `11011` (Tenant B)
- **Dedicated Infinia buckets**: `liveops-kv-a` (Tenant A) and `liveops-kv-b` (Tenant B)
- **Transparency**: Application-level checkpoint/restore is explicitly labeled as application-level only (not an Infinia 2.5 storage snapshot).

## Quick Start (Linux / WSL GPU Node)

### 1. Clone & Configure
```bash
git clone https://github.com/nasirwasim8/ddn-liveops.git
cd ddn-liveops
cp .env.example .env
mkdir -p logs
```

### 2. Backend Setup (Port `8010`)
```bash
cd backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8010
```

### 3. Frontend Setup (Port `5180`)
```bash
cd frontend
npm install
npm run build
npm run preview -- --port 5180 --host 0.0.0.0
```

### 4. Run Persistent Services with PM2
```bash
pm2 start ecosystem.linux.config.js
pm2 save
```

Open **`http://<host>:5180`**, go to **Reset & Config**, set **Operating Mode** to **`Live`**, enter your Infinia 2.5 management/S3 credentials, and click **`Test S3 Connection`**.

## Documentation
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — Step-by-step operations & live demo runbook
