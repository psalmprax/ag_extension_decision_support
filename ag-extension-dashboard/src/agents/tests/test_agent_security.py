"""
Who may call the agent services, and what they may make the services do.

The rules live in agent_security.py and are shared by Agent Zero (main.py), Crew AI
(crew_main.py) and OpenClaw (openclaw_main.py); the endpoint tests below check that each
service actually applies them.
"""
import asyncio
import hashlib
import logging
import os
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jwt
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("NODE_ENV", "test")
os.environ.setdefault("JWT_SECRET", "test_jwt_secret_32_characters_minimum!!")

import agent_security as sec  # noqa: E402

SECRET = "test_jwt_secret_32_characters_minimum!!"


def sign(claims, secret=SECRET):
    return jwt.encode(claims, secret, algorithm="HS256")


def bearer(claims):
    return f"Bearer {sign(claims)}"


def in_one_hour():
    return datetime.now(timezone.utc) + timedelta(hours=1)


class FakeSessions:
    """A user_sessions table: rows by token hash; `error` makes every lookup fail."""

    def __init__(self, rows=None, error=None):
        self.rows = rows or {}
        self.error = error
        self.asked = []

    async def lookup(self, hashed):
        self.asked.append(hashed)
        if self.error:
            raise self.error
        return self.rows.get(hashed)


def run_auth(authorization, sessions=None, environ=None):
    sessions = sessions or FakeSessions()
    return asyncio.run(sec.authenticate(authorization, jwt_secret=SECRET, lookup=sessions.lookup,
                                        environ=environ if environ is not None else {"NODE_ENV": "production"}))


def status_of(call):
    with pytest.raises(HTTPException) as caught:
        call()
    return caught.value.status_code


ADMIN = {"userId": "admin-1", "role": "admin", "email": "a@example.test"}


# ── Who may call ────────────────────────────────────────────────────────────────

class TestRoles:
    def test_header_problems_are_401(self):
        assert status_of(lambda: run_auth(None)) == 401
        assert status_of(lambda: run_auth("Basic abc")) == 401
        assert status_of(lambda: run_auth("Bearer ")) == 401

    def test_a_forged_token_is_401(self):
        forged = f"Bearer {sign(ADMIN, secret='another_secret_that_is_32_chars_long!!')}"
        assert status_of(lambda: run_auth(forged)) == 401

    def test_an_expired_token_is_401(self):
        expired = bearer({**ADMIN, "exp": datetime.now(timezone.utc) - timedelta(minutes=1)})
        assert status_of(lambda: run_auth(expired)) == 401

    @pytest.mark.parametrize("role", ["farmer", "extension_officer", "viewer", None, "Admin"])
    def test_roles_the_backend_would_refuse_are_403(self, role):
        claims = {"userId": "u-1", "exp": in_one_hour()}
        if role is not None:
            claims["role"] = role
        sessions = FakeSessions()
        assert status_of(lambda: run_auth(bearer(claims), sessions)) == 403
        assert sessions.asked == []  # Refused before any database work.

    def test_the_ingestion_worker_token_is_accepted_without_a_session(self):
        token = bearer({"userId": "backend-ingestion-worker", "role": "service", "email": "ingestion@system.local",
                        "exp": datetime.now(timezone.utc) + timedelta(minutes=10)})
        sessions = FakeSessions()
        principal = run_auth(token, sessions)
        assert principal == {"user_id": "backend-ingestion-worker", "role": "service", "email": "ingestion@system.local"}
        assert sessions.asked == []

    def test_a_service_token_that_never_expires_is_refused(self):
        assert status_of(lambda: run_auth(bearer({"userId": "svc", "role": "service"}))) == 401

    @pytest.mark.parametrize("claims", [
        {"userId": "d-1", "role": "admin", "isDemo": True},
        {"userId": "d-1", "role": "admin", "email": "Demo@AgriDemo.com"},
        {"userId": "d-1", "role": "service", "email": "demo@agridemo.com", "exp": 4102444800},
    ])
    def test_the_demo_account_is_403(self, claims):
        sessions = FakeSessions()
        assert status_of(lambda: run_auth(bearer(claims), sessions, {"NODE_ENV": "development"})) == 403
        assert sessions.asked == []

    def test_older_tokens_name_the_user_as_user_id_or_sub(self):
        env = {"NODE_ENV": "development"}
        assert run_auth(bearer({"user_id": "old", "role": "admin"}), environ=env)["user_id"] == "old"
        assert run_auth(bearer({"sub": "subject", "role": "admin"}), environ=env)["user_id"] == "subject"


class TestSessions:
    def token(self):
        return sign({**ADMIN, "exp": in_one_hour()})

    def check(self, row, environ=None):
        token = self.token()
        sessions = FakeSessions({hashlib.sha256(token.encode()).hexdigest(): row})
        return run_auth(f"Bearer {token}", sessions, environ)

    def test_an_admin_with_a_live_session_is_accepted(self):
        token = self.token()
        hashed = hashlib.sha256(token.encode()).hexdigest()
        sessions = FakeSessions({hashed: sec.SessionRow(False, in_one_hour(), True)})
        assert run_auth(f"Bearer {token}", sessions)["user_id"] == "admin-1"
        assert sessions.asked == [hashed]  # Looked up by the hash the backend stores.

    def test_a_revoked_session_is_401(self):
        assert status_of(lambda: self.check(sec.SessionRow(True, in_one_hour(), True))) == 401

    def test_a_deactivated_or_missing_user_is_401(self):
        assert status_of(lambda: self.check(sec.SessionRow(False, in_one_hour(), False))) == 401
        assert status_of(lambda: self.check(sec.SessionRow(False, in_one_hour(), None))) == 401

    def test_an_expired_session_is_401_with_or_without_a_time_zone(self):
        past = datetime.now(timezone.utc) - timedelta(seconds=5)
        assert status_of(lambda: self.check(sec.SessionRow(False, past, True))) == 401
        assert status_of(lambda: self.check(sec.SessionRow(False, past.replace(tzinfo=None), True))) == 401

    def test_a_demo_session_is_403(self):
        assert status_of(lambda: self.check(sec.SessionRow(False, in_one_hour(), True, True))) == 403

    def test_the_session_query_reads_the_demo_flag(self):
        class Cursor:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, query, params):
                self.query = query

            def fetchone(self):
                return (False, None, True, True)

        class Conn:
            def cursor(self):
                return Cursor()

            def rollback(self):
                pass

        class Pool:
            def getconn(self):
                return Conn()

            def putconn(self, conn):
                pass

        store = sec.PostgresSessions("postgresql://unused", {"NODE_ENV": "production"})
        store._pool = Pool()
        assert store._fetch("h") == sec.SessionRow(False, None, True, True)
        assert "u.is_demo" in sec.PostgresSessions.QUERY

    def test_lookups_beyond_the_pool_wait_for_a_connection(self):
        busy, peak, lock = [0], [0], threading.Lock()

        class Cursor:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, query, params):
                pass

            def fetchone(self):
                time.sleep(0.02)
                return (False, None, True, False)

        class Conn:
            def cursor(self):
                return Cursor()

            def rollback(self):
                pass

        class Pool:  # Like psycopg2's: more than POOL_SIZE connections out at once is an error.
            def getconn(self):
                with lock:
                    busy[0] += 1
                    peak[0] = max(peak[0], busy[0])
                    if busy[0] > sec.PostgresSessions.POOL_SIZE:
                        raise RuntimeError("connection pool exhausted")
                return Conn()

            def putconn(self, conn):
                with lock:
                    busy[0] -= 1

        store = sec.PostgresSessions("postgresql://unused", {"NODE_ENV": "production"})
        store._pool = Pool()
        results = []
        workers = [threading.Thread(target=lambda: results.append(store._fetch("h"))) for _ in range(12)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()
        assert results == [sec.SessionRow(False, None, True, False)] * 12
        assert peak[0] == sec.PostgresSessions.POOL_SIZE

    def test_a_lookup_that_cannot_get_a_connection_is_refused(self, monkeypatch):
        store = sec.PostgresSessions("postgresql://unused", {"NODE_ENV": "production"})
        monkeypatch.setattr(store, "WAIT_SECONDS", 0.01)
        for _ in range(store.POOL_SIZE):
            store._slots.acquire()
        with pytest.raises(TimeoutError):
            store._fetch("h")
        token = sign({**ADMIN, "exp": in_one_hour()})
        assert status_of(lambda: run_auth(f"Bearer {token}", store, {"NODE_ENV": "production"})) == 401

    def test_a_session_without_an_expiry_is_accepted(self):
        assert self.check(sec.SessionRow(False, None, True))["role"] == "admin"

    def test_a_token_with_no_session_row_is_refused_in_production(self):
        assert status_of(lambda: run_auth(bearer(ADMIN), FakeSessions(), {"NODE_ENV": "production"})) == 401

    def test_legacy_tokens_follow_the_backend_flag(self):
        token = bearer(ADMIN)
        assert run_auth(token, FakeSessions(), {"NODE_ENV": "production",
                                                "SESSION_ALLOW_LEGACY_NO_ROW_TOKENS": "true"})["role"] == "admin"
        assert run_auth(token, FakeSessions(), {"NODE_ENV": "development"})["role"] == "admin"
        assert status_of(lambda: run_auth(token, FakeSessions(), {"NODE_ENV": "development",
                                                                  "SESSION_ALLOW_LEGACY_NO_ROW_TOKENS": "false"})) == 401
        # Like the backend, only the exact word "true" turns it on.
        assert status_of(lambda: run_auth(token, FakeSessions(), {"NODE_ENV": "development",
                                                                  "SESSION_ALLOW_LEGACY_NO_ROW_TOKENS": "1"})) == 401

    def test_an_unknown_revocation_state_is_401(self):
        failing = FakeSessions(error=ConnectionError("database down"))
        env = {"NODE_ENV": "development"}  # Even where legacy tokens would pass.
        assert status_of(lambda: run_auth(bearer(ADMIN), failing, env)) == 401

    def test_without_a_database_only_development_and_tests_skip_the_check(self):
        assert asyncio.run(sec.PostgresSessions("", {"NODE_ENV": "test"}).lookup("h")) is None
        assert asyncio.run(sec.PostgresSessions("", {"NODE_ENV": "development"}).lookup("h")) is None
        for env in ({"NODE_ENV": "production"}, {"NODE_ENV": "staging"}, {}):
            with pytest.raises(RuntimeError):
                asyncio.run(sec.PostgresSessions("", env).lookup("h"))


class TestDevToken:
    def test_only_development_with_the_flag_accepts_it(self):
        assert run_auth("Bearer dev-token", environ={"NODE_ENV": "development", "ALLOW_DEV_TOKEN": "true"})["role"] == "admin"
        assert status_of(lambda: run_auth("Bearer dev-token", environ={"NODE_ENV": "development"})) == 401
        assert status_of(lambda: run_auth("Bearer dev-token",
                                          environ={"NODE_ENV": "production", "ALLOW_DEV_TOKEN": "true"})) == 401


# ── Callbacks ───────────────────────────────────────────────────────────────────

class TestCallbacks:
    ENV = {"NODE_ENV": "production", "AGENT_CALLBACK_ALLOWED_HOSTS": "hooks.example.test, Other.Example.test"}

    def test_listed_https_hosts_are_allowed(self):
        assert sec.callback_problem("https://hooks.example.test/done?x=1", self.ENV) is None
        assert sec.callback_problem("https://other.example.test:8443/done", self.ENV) is None

    @pytest.mark.parametrize("url", [
        "https://169.254.169.254/latest/meta-data/",
        "https://localhost/admin",
        "https://hooks.example.test.evil.test/",
        "https://evil.test/#@hooks.example.test",
        "https://evil.test\\@hooks.example.test/",
    ])
    def test_other_hosts_are_refused(self, url):
        assert sec.callback_problem(url, self.ENV) is not None

    def test_credentials_in_the_url_are_refused(self):
        assert "credentials" in sec.callback_problem("https://user:pw@hooks.example.test/", self.ENV)

    def test_plain_http_only_in_development(self):
        assert sec.callback_problem("http://hooks.example.test/", self.ENV) is not None
        assert sec.callback_problem("http://hooks.example.test/", {**self.ENV, "NODE_ENV": "development"}) is None
        assert sec.callback_problem("file:///etc/passwd", {**self.ENV, "NODE_ENV": "development"}) is not None

    def test_a_malformed_port_is_refused(self):
        assert sec.callback_problem("https://hooks.example.test:99999/", self.ENV) is not None

    def test_with_no_list_callbacks_are_off(self):
        assert "disabled" in sec.callback_problem("https://hooks.example.test/", {"NODE_ENV": "production"})

    def test_require_raises_400_and_ignores_no_callback(self):
        sec.require_callback_allowed(None, self.ENV)
        sec.require_callback_allowed("", self.ENV)
        assert status_of(lambda: sec.require_callback_allowed("https://evil.test/", self.ENV)) == 400

    def test_delivery_does_not_follow_redirects_and_logs_only_the_host(self, monkeypatch, caplog):
        import httpx

        seen = {}

        class Client:
            def __init__(self, **kwargs):
                seen["kwargs"] = kwargs

            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc):
                return False

            async def post(self, url, json):
                seen["url"] = url
                raise httpx.ConnectError("refused")

        monkeypatch.setattr(httpx, "AsyncClient", Client)
        url = "https://hooks.example.test/done?token=s3cret-value"
        with caplog.at_level(logging.WARNING):
            asyncio.run(sec.post_callback(url, {"ok": True}, logging.getLogger("t")))
        assert seen["kwargs"]["follow_redirects"] is False
        assert seen["url"] == url
        assert "hooks.example.test" in caplog.text and "s3cret-value" not in caplog.text


# ── Sessions, errors, ids ───────────────────────────────────────────────────────

def test_session_visibility():
    admin = {"user_id": "admin-1", "role": "admin"}
    worker = {"user_id": "backend-ingestion-worker", "role": "service"}
    nobody = {"user_id": None, "role": "service"}
    assert sec.can_see_session(admin, {"user_id": "someone-else"})
    assert sec.can_see_session(worker, {"user_id": "backend-ingestion-worker"})
    assert not sec.can_see_session(worker, {"user_id": "admin-1"})
    assert not sec.can_see_session(nobody, {"user_id": None})
    assert not sec.can_see_session(nobody, {})


def test_internal_errors_keep_the_cause_in_the_log(caplog):
    with caplog.at_level(logging.ERROR):
        error = sec.internal_error(logging.getLogger("t"), "Task failed", RuntimeError("password=hunter2"))
    assert error.status_code == 500
    assert "hunter2" not in error.detail and error.detail.startswith("Task failed. Reference: ")
    reference = error.detail.rsplit(" ", 1)[1]
    assert reference in caplog.text and "hunter2" in caplog.text
    assert sec.internal_error(logging.getLogger("t"), "x", ValueError(), status=502).status_code == 502


def test_task_ids_do_not_collide_within_a_second():
    ids = {sec.new_task_id("analysis") for _ in range(2000)}
    assert len(ids) == 2000 and all(i.endswith("-analysis") for i in ids)


# ── Agent Zero (main.py) applies the rules ──────────────────────────────────────

@pytest.fixture
def agent_zero(monkeypatch):
    import main

    store = {}

    async def save_session(task_id, data):
        store[task_id] = data
        return True

    async def load_session(task_id):
        return store.get(task_id)

    async def list_sessions(limit=20):
        return list(store.values())[:limit]

    monkeypatch.setattr(main.redis_sessions, "save_session", save_session)
    monkeypatch.setattr(main.redis_sessions, "load_session", load_session)
    monkeypatch.setattr(main.redis_sessions, "list_sessions", list_sessions)
    monkeypatch.setattr(main.session_store, "lookup", FakeSessions().lookup)  # No rows: legacy path in tests.
    monkeypatch.setenv("NODE_ENV", "test")
    monkeypatch.delenv("AGENT_CALLBACK_ALLOWED_HOSTS", raising=False)
    calls = []

    async def handle_analysis(params):
        calls.append(params)
        return {"ok": True}

    monkeypatch.setattr(main, "handle_analysis", handle_analysis)
    return main, store, calls


def headers(claims):
    return {"Authorization": bearer({"exp": in_one_hour(), **claims})}


ADMIN_H = {"userId": "admin-1", "role": "admin"}
WORKER_H = {"userId": "backend-ingestion-worker", "role": "service"}


class TestAgentZero:
    def test_a_farmer_token_is_403(self, agent_zero):
        main, _, calls = agent_zero
        response = TestClient(main.app).post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                                             headers=headers({"userId": "f-1", "role": "farmer"}))
        assert response.status_code == 403 and calls == []

    def test_a_revoked_admin_session_is_401(self, agent_zero, monkeypatch):
        main, _, calls = agent_zero
        token = sign({**ADMIN_H, "exp": in_one_hour()})
        rows = {hashlib.sha256(token.encode()).hexdigest(): sec.SessionRow(True, in_one_hour(), True)}
        monkeypatch.setattr(main.session_store, "lookup", FakeSessions(rows).lookup)
        response = TestClient(main.app).post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                                             headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 401 and calls == []

    def test_a_callback_to_an_unlisted_host_is_refused_before_any_work(self, agent_zero):
        main, store, calls = agent_zero
        response = TestClient(main.app).post(
            "/api/execute", headers=headers(ADMIN_H),
            json={"task_type": "analysis", "parameters": {}, "callback": "http://169.254.169.254/latest/meta-data/"})
        assert response.status_code == 400 and calls == [] and store == {}

    def test_a_listed_callback_is_delivered(self, agent_zero, monkeypatch):
        main, _, _ = agent_zero
        monkeypatch.setenv("AGENT_CALLBACK_ALLOWED_HOSTS", "hooks.example.test")
        delivered = []

        async def post_callback(url, payload, log):
            delivered.append((url, payload["status"]))

        monkeypatch.setattr(main, "post_callback", post_callback)
        response = TestClient(main.app).post(
            "/api/execute", headers=headers(ADMIN_H),
            json={"task_type": "analysis", "parameters": {}, "callback": "https://hooks.example.test/done"})
        assert response.status_code == 200
        assert delivered == [("https://hooks.example.test/done", "completed")]

    def test_sessions_belong_to_their_caller(self, agent_zero):
        main, store, _ = agent_zero
        client = TestClient(main.app)
        assert client.post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                           headers=headers(ADMIN_H)).status_code == 200
        (admin_task,) = store
        assert store[admin_task]["user_id"] == "admin-1"
        assert client.get(f"/api/sessions/{admin_task}", headers=headers(WORKER_H)).status_code == 404
        assert client.get(f"/api/sessions/{admin_task}", headers=headers(ADMIN_H)).status_code == 200
        assert client.get("/api/sessions", headers=headers(WORKER_H)).json()["count"] == 0
        assert client.get("/api/sessions", headers=headers(ADMIN_H)).json()["count"] == 1

    def test_a_failure_does_not_leak_its_cause(self, agent_zero, monkeypatch):
        main, _, _ = agent_zero

        async def explode(params):
            raise RuntimeError("connection to postgresql://user:hunter2@db failed")

        monkeypatch.setattr(main, "handle_analysis", explode)
        response = TestClient(main.app).post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                                             headers=headers(ADMIN_H))
        assert response.status_code == 500
        assert "hunter2" not in response.text and "Reference" in response.json()["detail"]

    def test_outreach_that_is_not_stored_is_not_reported_as_queued(self, agent_zero, monkeypatch):
        main, _, _ = agent_zero

        def write(query, params=None):
            raise RuntimeError("relation outreach_messages does not exist")

        monkeypatch.setattr(main.db, "write", write)
        response = TestClient(main.app).post(
            "/api/outreach", headers=headers(ADMIN_H),
            json={"farmers": [{"id": "f-1", "phone": "+000000000"}], "message": "hello", "channel": "sms"})
        body = response.json()
        assert response.status_code == 200
        assert body["success"] is False and body["queued"] == 0 and body["failed"] == 1
        assert "outreach_messages" not in response.text

    def test_concurrent_first_queries_build_one_pool_and_return_to_it(self, monkeypatch):
        import psycopg2.pool

        import main

        built = []

        class Cursor:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, query, params):
                pass

        class Conn:
            def cursor(self):
                return Cursor()

            def commit(self):
                pass

            def rollback(self):
                pass

        class Pool:
            def __init__(self, **kwargs):
                time.sleep(0.02)  # Wide enough for a race to show.
                built.append(self)
                self.returned = []

            def getconn(self):
                manager.pool = "replaced"  # Whatever happens to db.pool meanwhile...
                return Conn()

            def putconn(self, conn):
                self.returned.append(conn)

        monkeypatch.setattr(psycopg2.pool, "ThreadedConnectionPool", Pool)
        monkeypatch.setattr(main, "DATABASE_URL", "postgresql://unused")
        manager = main.DatabaseManager()
        workers = [threading.Thread(target=manager.connect) for _ in range(8)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()
        assert len(built) == 1
        manager.write("INSERT", ())  # ...the connection goes back to the pool that lent it.
        assert len(built[0].returned) == 1

    def test_stored_outreach_is_written_off_the_event_loop(self, agent_zero, monkeypatch):
        main, _, _ = agent_zero
        threads = []
        monkeypatch.setattr(main.db, "write", lambda query, params=None: threads.append(threading.current_thread()))
        # Run in this thread (a TestClient would run the app in another thread and hide the difference).
        result = asyncio.run(main.OutreachService.send_outreach([{"id": "f-1", "phone": "+000000000"}],
                                                                "hello", "sms", "normal"))
        assert result["success"] is True and result["queued"] == 1
        assert threads and threads[0] is not threading.main_thread()

    def test_the_report_is_stored_off_the_event_loop(self, agent_zero, monkeypatch):
        main, _, _ = agent_zero
        threads = []
        monkeypatch.setattr(main.db, "execute_query", lambda query, params=None: threads.append(threading.current_thread()))
        monkeypatch.setattr(main, "async_client", None)
        report = asyncio.run(main.ReportService.generate_report("Kano", "Q1", ["Crop Status"]))
        assert report["status"] == "generated_without_live_data"
        assert threads and threads[0] is not threading.main_thread()


# ── Crew AI (crew_main.py) applies the rules ────────────────────────────────────

@pytest.fixture
def crew(monkeypatch):
    import crew_main

    monkeypatch.setattr(crew_main.session_store, "lookup", FakeSessions().lookup)
    monkeypatch.setenv("NODE_ENV", "test")
    monkeypatch.delenv("AGENT_CALLBACK_ALLOWED_HOSTS", raising=False)
    return crew_main


class TestCrewAI:
    def test_a_farmer_token_is_403(self, crew):
        response = TestClient(crew.app).post("/api/analyze", json={"region": "Kano"},
                                             headers=headers({"userId": "f-1", "role": "farmer"}))
        assert response.status_code == 403

    def test_a_revoked_admin_session_is_401(self, crew, monkeypatch):
        token = sign({**ADMIN_H, "exp": in_one_hour()})
        rows = {hashlib.sha256(token.encode()).hexdigest(): sec.SessionRow(True, in_one_hour(), True)}
        monkeypatch.setattr(crew.session_store, "lookup", FakeSessions(rows).lookup)
        response = TestClient(crew.app).post("/api/analyze", json={"region": "Kano"},
                                             headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 401

    def test_a_callback_to_an_unlisted_host_is_refused_before_any_work(self, crew, monkeypatch):
        ran = []

        async def workflow(request):
            ran.append(request)

        monkeypatch.setattr(crew.MultiAgentService, "run_analysis_workflow", staticmethod(workflow))
        response = TestClient(crew.app).post("/api/analyze", headers=headers(ADMIN_H),
                                             json={"region": "Kano", "callback": "http://10.0.0.5:6379/"})
        assert response.status_code == 400 and ran == []

    @pytest.mark.parametrize("path, target, body", [
        ("/api/analyze", ("MultiAgentService", "run_analysis_workflow"), {"region": "Kano"}),
        ("/api/research", ("ResearchService", "conduct_research"), {"topic": "maize"}),
        ("/api/generate-report", ("ReportGenerationService", "generate_report"), {"region": "Kano", "period": "Q1"}),
    ])
    def test_failures_do_not_leak_their_cause(self, crew, monkeypatch, path, target, body):
        async def explode(request):
            raise RuntimeError("sk-live-secret-key rejected")

        monkeypatch.setattr(getattr(crew, target[0]), target[1], staticmethod(explode))
        response = TestClient(crew.app).post(path, json=body, headers=headers(ADMIN_H))
        assert response.status_code == 500
        assert "sk-live" not in response.text and "Reference" in response.json()["detail"]

    def test_openai_calls_run_off_the_event_loop(self, crew, monkeypatch):
        threads = []

        class Completions:
            def create(self, **kwargs):
                threads.append(threading.current_thread())
                time.sleep(0.01)
                message = type("M", (), {"content": "Section text."})
                return type("R", (), {"choices": [type("C", (), {"message": message})]})

        fake = type("Client", (), {"chat": type("Chat", (), {"completions": Completions()})()})()
        monkeypatch.setattr(crew, "openai_client", fake)
        text = asyncio.run(crew.ReportGenerationService._generate_section("Kano", "Q1", "Crop Status"))
        assert "Section text" in text
        assert threads and all(t is not threading.main_thread() for t in threads)

    def test_research_falls_back_to_openai_off_the_event_loop(self, crew, monkeypatch):
        # A function-local `import asyncio` in the CrewAI branch once made `asyncio` unbound here.
        threads = []

        class Completions:
            def create(self, **kwargs):
                threads.append(threading.current_thread())
                message = type("M", (), {"content": "Findings."})
                return type("R", (), {"choices": [type("C", (), {"message": message})]})

        monkeypatch.setattr(crew, "CREW_AI_AVAILABLE", False)
        monkeypatch.setattr(crew, "openai_client",
                            type("Client", (), {"chat": type("Chat", (), {"completions": Completions()})()})())
        result = asyncio.run(crew.ResearchService.conduct_research(crew.ResearchRequest(topic="maize")))
        assert result["status"] == "success" and "Findings" in result["findings"]
        assert threads and threads[0] is not threading.main_thread()

    def test_the_report_is_stored_off_the_event_loop(self, crew, monkeypatch):
        threads = []

        class DB:
            pool = object()

            def execute_query(self, query, params=None):
                threads.append(threading.current_thread())

        monkeypatch.setattr(crew, "db", DB())
        monkeypatch.setattr(crew, "openai_client", None)
        report = asyncio.run(crew.ReportGenerationService.generate_report(
            crew.ReportRequest(region="Kano", period="Q1", sections=["Crop Status"])))
        assert report["status"] == "completed"
        assert threads and threads[0] is not threading.main_thread()


# ── OpenClaw (openclaw_main.py) applies the rules ───────────────────────────────

@pytest.fixture
def openclaw(monkeypatch):
    import httpx
    import openclaw_main

    monkeypatch.setattr(openclaw_main.session_store, "lookup", FakeSessions().lookup)
    monkeypatch.setattr(openclaw_main, "OPENCLAW_GATEWAY_URL", "https://gateway.example.test")
    monkeypatch.setenv("NODE_ENV", "test")
    monkeypatch.delenv("AGENT_CALLBACK_ALLOWED_HOSTS", raising=False)
    sent = []
    reply = {"status": 200, "json": {"ok": True}, "text": ""}

    class Response:
        def __init__(self):
            self.status_code = reply["status"]
            self.text = reply["text"]

        def json(self):
            return reply["json"]

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json=None, headers=None):
            sent.append(url)
            return Response()

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    return openclaw_main, sent, reply


class TestOpenClaw:
    def test_a_farmer_token_is_403(self, openclaw):
        app, sent, _ = openclaw
        response = TestClient(app.app).post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                                            headers=headers({"userId": "f-1", "role": "farmer"}))
        assert response.status_code == 403 and sent == []

    def test_a_revoked_admin_session_is_401(self, openclaw, monkeypatch):
        app, sent, _ = openclaw
        token = sign({**ADMIN_H, "exp": in_one_hour()})
        rows = {hashlib.sha256(token.encode()).hexdigest(): sec.SessionRow(True, in_one_hour(), True)}
        monkeypatch.setattr(app.session_store, "lookup", FakeSessions(rows).lookup)
        response = TestClient(app.app).post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                                            headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 401 and sent == []

    def test_a_callback_to_an_unlisted_host_is_refused_before_any_work(self, openclaw):
        app, sent, _ = openclaw
        response = TestClient(app.app).post(
            "/api/execute", headers=headers(ADMIN_H),
            json={"task_type": "analysis", "parameters": {}, "callback": "https://internal.service/"})
        assert response.status_code == 400 and sent == []

    def test_the_gateway_error_body_stays_in_the_log(self, openclaw):
        app, sent, reply = openclaw
        reply.update(status=500, text="Traceback: token=gw-secret-123", json={})
        response = TestClient(app.app).post("/api/execute", json={"task_type": "analysis", "parameters": {}},
                                            headers=headers(ADMIN_H))
        assert response.status_code == 502
        assert "gw-secret-123" not in response.text and "Reference" in response.json()["detail"]
        assert sent == ["https://gateway.example.test/api/execute"]
