"""
Who may call the agent services (Agent Zero, Crew AI, OpenClaw), and the request safety rules
they share.

The rules mirror the Node backend's, so an agent service never accepts what the backend would
refuse:
- Roles: the backend's /api/agents routes are admin-only (routes/agents.ts), and its only
  machine caller, the ingestion worker, signs short-lived tokens with role "service"
  (services/stealthScraperService.ts). Any other role is refused.
- Revocation: an admin token is honoured only while its session row in user_sessions is
  neither revoked nor expired and the user is active, matched by the SHA-256 of the token
  (services/sessionService.ts). A token with no session row is refused in production unless
  SESSION_ALLOW_LEGACY_NO_ROW_TOKENS=true; an unknown revocation state is refused.
- Service tokens carry no session row, so they must expire.
- The public demo account is read-only in the backend and may call none of these services,
  whether the token or its session row marks it (services/demoScope.ts).
- Callbacks go only to hosts listed in AGENT_CALLBACK_ALLOWED_HOSTS, never to an address the
  caller chooses (that would let a caller make this service request internal URLs).
- Errors reach the caller as a generic message with a reference; the detail stays in the log.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Mapping, Optional
from urllib.parse import urlsplit

from fastapi import Header, HTTPException

logger = logging.getLogger("agent_security")

AGENT_ROLES = frozenset({"admin", "service"})
DEMO_ACCOUNT_EMAIL = "demo@agridemo.com"  # The backend's demoScope.ts.


@dataclass(frozen=True)
class SessionRow:
    is_revoked: bool
    expires_at: Optional[datetime]
    is_active: Optional[bool]
    is_demo: bool = False


SessionLookup = Callable[[str], Awaitable[Optional[SessionRow]]]


def token_hash(token: str) -> str:
    """The key the backend stores sessions under (sessionService.hashToken)."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def legacy_tokens_allowed(environ: Mapping[str, str]) -> bool:
    flag = environ.get("SESSION_ALLOW_LEGACY_NO_ROW_TOKENS")
    if flag is not None:
        return flag == "true"
    return environ.get("NODE_ENV") != "production"


def principal_of(payload: Mapping[str, Any]) -> dict:
    """The caller, whichever claim names it: the backend signs userId, older tokens user_id."""
    return {
        "user_id": payload.get("userId") or payload.get("user_id") or payload.get("sub"),
        "role": payload.get("role"),
        "email": payload.get("email"),
    }


def token_is_demo(payload: Mapping[str, Any]) -> bool:
    """The backend's tokenIsDemo: flagged in the token, or the public demo account's address."""
    email = payload.get("email")
    return payload.get("isDemo") is True or (isinstance(email, str) and email.lower() == DEMO_ACCOUNT_EMAIL)


DEMO_REFUSED = "The demo account cannot use the agent services"


def _dev_token(environ: Mapping[str, str]) -> dict:
    allowed = environ.get("NODE_ENV") == "development" and \
        environ.get("ALLOW_DEV_TOKEN", "false").strip().lower() == "true"
    if not allowed:
        logger.warning("Rejected dev-token: dev-token login is disabled (set ALLOW_DEV_TOKEN=true for local dev)")
        raise HTTPException(status_code=401, detail="dev-token is not accepted")
    logger.warning("dev-token accepted: development mode with ALLOW_DEV_TOKEN=true")
    return {"user_id": "dev-user", "role": "admin", "email": None}


async def authenticate(authorization: Optional[str], *, jwt_secret: str, lookup: SessionLookup,
                       environ: Mapping[str, str]) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid authorization header")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty token")
    if token == "dev-token":
        return _dev_token(environ)
    try:
        import jwt

        payload = jwt.decode(token, jwt_secret, algorithms=["HS256"])
    except Exception as error:  # PyJWT raises several types; all mean the same to the caller.
        logger.warning(f"Token verification failed: {type(error).__name__}")
        raise HTTPException(status_code=401, detail="Invalid or expired token") from error
    principal = principal_of(payload)
    role = principal["role"]
    if role not in AGENT_ROLES:
        raise HTTPException(status_code=403, detail="The agent services are for administrators and the backend")
    if token_is_demo(payload):
        raise HTTPException(status_code=403, detail=DEMO_REFUSED)
    if role == "service":
        if "exp" not in payload:
            raise HTTPException(status_code=401, detail="Service tokens must expire")
        return principal
    try:
        row = await lookup(token_hash(token))
    except Exception as error:  # Unknown revocation state: deny, as the backend does.
        logger.warning(f"Session lookup failed; denying: {type(error).__name__}: {error}")
        raise HTTPException(status_code=401, detail="Session could not be verified") from error
    if row is None:
        if not legacy_tokens_allowed(environ):
            raise HTTPException(status_code=401, detail="Session has been revoked or expired")
        return principal
    if row.is_revoked or row.is_active is not True:
        raise HTTPException(status_code=401, detail="Session has been revoked or expired")
    if row.is_demo:
        raise HTTPException(status_code=403, detail=DEMO_REFUSED)
    if row.expires_at is not None:
        expires = row.expires_at if row.expires_at.tzinfo else row.expires_at.replace(tzinfo=timezone.utc)
        if expires <= datetime.now(timezone.utc):
            raise HTTPException(status_code=401, detail="Session has been revoked or expired")
    return principal


class PostgresSessions:
    """Reads the backend's user_sessions table; a thread runs the blocking driver.

    Without a database a session cannot be checked. In development and tests that counts as
    "no session row" (so legacy_tokens_allowed decides); anywhere else the lookup fails, and an
    unknown revocation state is refused.
    """

    POOL_SIZE = 4
    WAIT_SECONDS = 10.0
    QUERY = ("SELECT s.is_revoked, s.expires_at, u.is_active, u.is_demo FROM user_sessions s "
             "LEFT JOIN users u ON u.id = s.user_id WHERE s.token_hash = %s LIMIT 1")

    def __init__(self, dsn: Optional[str], environ: Mapping[str, str] = os.environ):
        self.dsn = dsn
        self.environ = environ
        self._pool = None
        self._pool_lock = threading.Lock()  # Two first lookups must not each build a pool.
        # Lookups beyond the pool's size wait for a free connection instead of failing at once
        # (an exhausted psycopg2 pool raises, which would refuse a valid token).
        self._slots = threading.BoundedSemaphore(self.POOL_SIZE)

    def _fetch(self, hashed: str) -> Optional[SessionRow]:
        if not self.dsn:
            raise RuntimeError("DATABASE_URL is not configured, so sessions cannot be checked")
        if not self._slots.acquire(timeout=self.WAIT_SECONDS):
            raise TimeoutError("No database connection came free to check the session")
        try:
            with self._pool_lock:
                if self._pool is None:
                    import psycopg2.pool

                    self._pool = psycopg2.pool.ThreadedConnectionPool(minconn=1, maxconn=self.POOL_SIZE,
                                                                      dsn=self.dsn)
                pool = self._pool
            conn = pool.getconn()
            try:
                with conn.cursor() as cursor:
                    cursor.execute(self.QUERY, (hashed,))
                    found = cursor.fetchone()
                conn.rollback()  # Read only: end the transaction the driver opened.
            finally:
                pool.putconn(conn)
        finally:
            self._slots.release()
        return SessionRow(bool(found[0]), found[1], found[2], found[3] is True) if found else None

    async def lookup(self, hashed: str) -> Optional[SessionRow]:
        if not self.dsn and self.environ.get("NODE_ENV") in ("development", "test"):
            return None
        return await asyncio.to_thread(self._fetch, hashed)


def make_verify_token(jwt_secret: str, sessions: Any, environ: Mapping[str, str] = os.environ):
    """A FastAPI dependency. `sessions.lookup` is read on every call, so tests can replace it."""

    async def verify_token(authorization: Optional[str] = Header(None)) -> dict:
        return await authenticate(authorization, jwt_secret=jwt_secret, lookup=sessions.lookup, environ=environ)

    return verify_token


def callback_problem(url: str, environ: Mapping[str, str]) -> Optional[str]:
    """Why a callback URL is refused, or None. Only listed hosts are reachable."""
    allowed = {h.strip().lower() for h in environ.get("AGENT_CALLBACK_ALLOWED_HOSTS", "").split(",") if h.strip()}
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        _ = parts.port  # Raises on a malformed port.
    except ValueError:
        return "Callback URL is not a valid URL"
    schemes = {"https", "http"} if environ.get("NODE_ENV") == "development" else {"https"}
    if parts.scheme not in schemes:
        return f"Callback URL must use {' or '.join(sorted(schemes))}"
    if parts.username or parts.password:
        return "Callback URL must not carry credentials"
    if not allowed:
        return "Callbacks are disabled: set AGENT_CALLBACK_ALLOWED_HOSTS to the hosts that may receive them"
    if host not in allowed:
        return "Callback host is not in AGENT_CALLBACK_ALLOWED_HOSTS"
    return None


def require_callback_allowed(url: Optional[str], environ: Mapping[str, str] = os.environ) -> None:
    if url:
        problem = callback_problem(url, environ)
        if problem:
            raise HTTPException(status_code=400, detail=problem)


async def post_callback(url: str, payload: dict, log: logging.Logger) -> None:
    """Deliver a callback without following redirects (a redirect could point anywhere)."""
    try:
        import httpx

        async with httpx.AsyncClient(timeout=5, follow_redirects=False) as client:
            await client.post(url, json=payload)
    except Exception as error:  # A failed callback must not fail the task it reports.
        log.warning(f"Callback POST to {urlsplit(url).hostname} failed: {type(error).__name__}")


def can_see_session(principal: Mapping[str, Any], session: Mapping[str, Any]) -> bool:
    return principal.get("role") == "admin" or (
        principal.get("user_id") is not None and session.get("user_id") == principal.get("user_id"))


def internal_error(log: logging.Logger, message: str, error: BaseException, status: int = 500) -> HTTPException:
    """Log the cause under a reference and tell the caller only the reference."""
    reference = uuid.uuid4().hex[:12]
    log.error(f"{message} [ref {reference}]: {type(error).__name__}: {error}")
    return HTTPException(status_code=status, detail=f"{message}. Reference: {reference}")


def new_task_id(task_type: str) -> str:
    return f"task-{uuid.uuid4().hex}-{task_type}"
