"""
OpenClaw Service
Runtime bridge to an OpenClaw gateway for agentic task execution.

Follows the same contract as the Agent Zero (main.py) and Crew AI (crew_main.py)
runtimes: JWT-authenticated /api/execute + /health. Tasks are forwarded to a
configured OpenClaw gateway over HTTP; with no gateway configured the service
fails loud (503) instead of pretending to execute. The gateway execute path and
payload contract are env-configurable because OpenClaw's control API is
version-dependent.
"""

from fastapi import FastAPI, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Optional, Dict, Any
import os
import logging
from datetime import datetime, timezone
from enum import Enum

from agent_security import (PostgresSessions, internal_error, make_verify_token, new_task_id, post_callback,
                            require_callback_allowed)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

NODE_ENV = os.getenv("NODE_ENV", "development")
ALLOWED_ORIGINS = os.getenv("CORS_ORIGINS", "https://www.gpexts.com,https://gpexts.com,http://localhost:7503,http://localhost:5173").split(",")

app = FastAPI(title="OpenClaw Service", version="1.0.0")

# CORS middleware - not wildcard with credentials
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _resolve_jwt_secret() -> str:
    """Resolve the JWT signing secret, failing loud rather than defaulting.

    A baked-in default secret is a signing-key forgery backdoor: anyone who knows it
    can mint tokens for any user. Production requires a strong, provisioned secret.
    """
    secret = os.getenv("JWT_SECRET", "").strip()
    if secret:
        if NODE_ENV == "production" and len(secret) < 32:
            raise RuntimeError("JWT_SECRET must be at least 32 characters in production")
        return secret
    if NODE_ENV == "production":
        raise RuntimeError("JWT_SECRET is required in production; refusing to start with a default")
    logger.warning(
        "JWT_SECRET not set — generating an ephemeral development secret (tokens are invalidated on restart)"
    )
    return os.urandom(48).hex()


JWT_SECRET = _resolve_jwt_secret()

# OpenClaw gateway configuration. The gateway is the only execution backend: with no
# URL configured, /api/execute fails loud instead of fabricating a result.
OPENCLAW_GATEWAY_URL = os.getenv("OPENCLAW_GATEWAY_URL", "").strip().rstrip("/")
OPENCLAW_GATEWAY_TOKEN = os.getenv("OPENCLAW_GATEWAY_TOKEN", "")
# OpenClaw's control API shape is version-dependent: the execute endpoint and payload
# contract are configurable so the bridge can track the deployed gateway version.
OPENCLAW_GATEWAY_EXECUTE_PATH = os.getenv("OPENCLAW_GATEWAY_EXECUTE_PATH", "/api/execute")
OPENCLAW_TIMEOUT_S = int(os.getenv("OPENCLAW_TIMEOUT_S", "30"))


# Authentication: the backend's rules (roles, session revocation), shared by every agent service.
session_store = PostgresSessions(os.getenv("DATABASE_URL", ""))
verify_token = make_verify_token(JWT_SECRET, session_store)


class TaskType(str, Enum):
    OUTREACH = "outreach"
    ANALYSIS = "analysis"
    REPORT = "report"
    STEALTH_SCRAPE = "stealth_scrape"


class TaskRequest(BaseModel):
    task_type: TaskType
    parameters: Dict[str, Any]
    callback: Optional[str] = None


def _require_gateway() -> str:
    """Return the configured gateway base URL, or fail loud if none is set."""
    if not OPENCLAW_GATEWAY_URL:
        raise HTTPException(
            status_code=503,
            detail="OpenClaw gateway is not configured (set OPENCLAW_GATEWAY_URL); the service refuses to fake execution",
        )
    return OPENCLAW_GATEWAY_URL


@app.get("/health")
async def health_check():
    """Health check endpoint — reports the real gateway state, never a fake healthy."""
    return {
        "status": "healthy",
        "service": "openclaw",
        "version": "1.0.0",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "dependencies": {
            "gateway": "configured" if OPENCLAW_GATEWAY_URL else "not_configured",
        },
    }


@app.post("/api/execute")
async def execute_task(request: TaskRequest, current_user: dict = Depends(verify_token)):
    """Execute a task by forwarding it to the configured OpenClaw gateway."""
    task_id = new_task_id(f"openclaw-{request.task_type.value}")
    require_callback_allowed(request.callback)
    gateway_url = _require_gateway()
    logger.info(f"Executing task {task_id} via OpenClaw gateway for user: {current_user.get('user_id')}")

    import httpx

    headers = {"Content-Type": "application/json"}
    if OPENCLAW_GATEWAY_TOKEN:
        headers["Authorization"] = f"Bearer {OPENCLAW_GATEWAY_TOKEN}"

    payload = {
        "task_type": request.task_type.value,
        "parameters": request.parameters,
        # Attribution: the gateway can log which platform user requested the task.
        "requested_by": current_user.get("user_id"),
    }

    try:
        async with httpx.AsyncClient(timeout=OPENCLAW_TIMEOUT_S) as client:
            response = await client.post(
                f"{gateway_url}{OPENCLAW_GATEWAY_EXECUTE_PATH}",
                json=payload,
                headers=headers,
            )
        if response.status_code >= 400:
            # The gateway's body can carry its internals; it goes to the log, not the caller.
            raise RuntimeError(f"gateway returned {response.status_code}: {(response.text or '')[:300]}")
        result = response.json()
    except Exception as e:
        raise internal_error(logger, "OpenClaw gateway task failed", e, status=502) from e

    serialized = result if isinstance(result, dict) else {"result": result}

    if request.callback:
        await post_callback(request.callback, {"task_id": task_id, "status": "completed", "result": serialized}, logger)

    return serialized
