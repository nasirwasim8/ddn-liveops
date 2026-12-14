"""
DDN Infinia Live Ops — FastAPI Backend (Port 8010)
Completely isolated from KV Cache Observatory (11000), Object Store Validator (8003), and RAG demos.
"""
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers import admin_ops, checkpoint, explorer, health, metrics, rag_chat, reset, tags, tenants, workloads
from app.services.load_generator import load_manager


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: do not auto-start workloads without operator action; keep clean state
    yield
    # Shutdown: gracefully stop any running soak threads
    for worker in load_manager.workers.values():
        if worker.running:
            worker.stop()


app = FastAPI(
    title="DDN Infinia Live Ops",
    description="Live multi-tenant AI operations, 24h soak telemetry, admin-under-load, and inference checkpoint/restore.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router, prefix="/api", tags=["health"])
app.include_router(metrics.router, prefix="/api", tags=["metrics"])
app.include_router(tenants.router, prefix="/api", tags=["tenants"])
app.include_router(admin_ops.router, prefix="/api", tags=["admin-ops"])
app.include_router(workloads.router, prefix="/api", tags=["workloads"])
app.include_router(checkpoint.router, prefix="/api", tags=["checkpoint"])
app.include_router(explorer.router, prefix="/api", tags=["explorer"])
app.include_router(tags.router, prefix="/api", tags=["unlimited-tags"])
app.include_router(rag_chat.router, prefix="/api", tags=["rag-chat"])
app.include_router(reset.router, prefix="/api", tags=["reset"])


@app.get("/")
def root():
    return {
        "service": "DDN Infinia Live Ops",
        "port": 8010,
        "docs": "/docs",
        "health": "/api/health",
    }
