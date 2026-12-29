"""Unit tests for shared bearer API token auth, rotation, fail-closed config, rate limiting, and WS auth."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from irt_cloud.app import WS_CLOSE_UNAUTHORIZED, create_app
from irt_cloud.auth import AuthError, RateLimiter, extract_bearer_token, verify_api_token
from irt_cloud.config import Settings, load_settings
from irt_cloud.storage import InMemoryStorageBackend


def _make_settings(**overrides) -> Settings:
    defaults = dict(
        storage_backend="memory",
        api_tokens=("primary-secret-token", "rotated-secondary-token"),
        allowed_origins=("https://delormej.github.io", "http://localhost:5173"),
        auth_rate_limit_requests=5,
        auth_rate_limit_window_seconds=60,
    )
    defaults.update(overrides)
    return Settings(**defaults)


def test_verify_api_token_primary_rotated_wrong_and_empty_fail_closed() -> None:
    cfg = _make_settings()
    assert verify_api_token("primary-secret-token", cfg) is True
    assert verify_api_token("rotated-secondary-token", cfg) is True
    assert verify_api_token("wrong-token", cfg) is False
    assert verify_api_token("", cfg) is False

    empty_cfg = _make_settings(api_tokens=())
    assert verify_api_token("primary-secret-token", empty_cfg) is False
    assert verify_api_token("", empty_cfg) is False


def test_extract_bearer_token() -> None:
    assert extract_bearer_token("Bearer abc123") == "abc123"
    assert extract_bearer_token("bearer   abc123  ") == "abc123"

    for bad in (None, "", "Basic abc123", "Bearer", "Bearer   ", "abc123"):
        with pytest.raises(AuthError):
            extract_bearer_token(bad)


def test_cloud_run_fail_closed_on_missing_api_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("K_SERVICE", "irt-emotion-api")
    monkeypatch.setenv("IRT_STORAGE_BACKEND", "memory")
    monkeypatch.delenv("IRT_API_TOKEN", raising=False)

    with pytest.raises(RuntimeError, match="IRT_API_TOKEN"):
        load_settings()

    monkeypatch.setenv("IRT_API_TOKEN", "  ,  , ")
    with pytest.raises(RuntimeError, match="IRT_API_TOKEN"):
        load_settings()

    monkeypatch.setenv("IRT_API_TOKEN", " tok_a , tok_b ")
    loaded = load_settings()
    assert loaded.api_tokens == ("tok_a", "tok_b")


def test_rate_limiter_sliding_window() -> None:
    limiter = RateLimiter(max_requests=3, window_seconds=10)
    assert limiter.is_limited("ip1", now=100.0) is False
    assert limiter.record_failure("ip1", now=100.0) is False
    assert limiter.record_failure("ip1", now=101.0) is False
    assert limiter.record_failure("ip1", now=102.0) is True
    assert limiter.is_limited("ip1", now=103.0) is True
    assert limiter.is_limited("ip2", now=103.0) is False
    assert limiter.is_limited("ip1", now=111.0) is False


def test_http_auth_verify_headers_rotation_and_rate_limiting() -> None:
    cfg = _make_settings(auth_rate_limit_requests=3, auth_rate_limit_window_seconds=60)
    store = InMemoryStorageBackend()
    client = TestClient(create_app(settings=cfg, storage=store))

    health = client.get("/healthz")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    # Valid primary and rotated secondary tokens both work with Cache-Control: no-store.
    for tok in ("primary-secret-token", "rotated-secondary-token"):
        resp = client.get("/api/v1/auth/verify", headers={"Authorization": f"Bearer {tok}"})
        assert resp.status_code == 200
        assert resp.json()["ok"] is True
        assert resp.headers.get("cache-control") == "no-store"
        assert resp.headers.get("x-content-type-options") == "nosniff"

    # Missing, malformed, and wrong tokens return 401; after 3 failures returns 429.
    r1 = client.get("/api/v1/auth/verify")
    assert r1.status_code == 401
    assert r1.headers.get("cache-control") == "no-store"

    r2 = client.get("/api/v1/auth/verify", headers={"Authorization": "Basic abc"})
    assert r2.status_code == 401

    r3 = client.get("/api/v1/auth/verify", headers={"Authorization": "Bearer wrong"})
    assert r3.status_code == 401

    r4 = client.get("/api/v1/auth/verify", headers={"Authorization": "Bearer primary-secret-token"})
    assert r4.status_code == 429


def test_empty_server_api_tokens_fails_closed_http() -> None:
    cfg = _make_settings(api_tokens=())
    client = TestClient(create_app(settings=cfg, storage=InMemoryStorageBackend()))

    resp = client.get("/api/v1/auth/verify", headers={"Authorization": "Bearer anything"})
    assert resp.status_code == 401


def test_rides_and_websocket_first_frame_auth() -> None:
    cfg = _make_settings()
    store = InMemoryStorageBackend()
    client = TestClient(create_app(settings=cfg, storage=store))
    headers = {"Authorization": "Bearer primary-secret-token"}

    ride_resp = client.post(
        "/api/v1/rides",
        headers=headers,
        json={"transport": "ant", "magnet_type": "large", "client_name": "macbook-pwa"},
    )
    assert ride_resp.status_code == 200
    ride_id = ride_resp.json()["ride_id"]
    assert ride_resp.json()["manifest"]["client_name"] == "macbook-pwa"

    list_resp = client.get("/api/v1/rides", headers=headers)
    assert list_resp.status_code == 200
    assert [r["ride_id"] for r in list_resp.json()["rides"]] == [ride_id]

    # Query-string token MUST be rejected when first frame is not valid auth.
    with client.websocket_connect(f"/api/v1/rides/{ride_id}/stream?token=primary-secret-token") as ws:
        ws.send_json({"type": "ping"})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "unauthorized"
        close_msg = ws.receive()
        assert close_msg["type"] == "websocket.close"
        assert close_msg["code"] == WS_CLOSE_UNAUTHORIZED

    # Valid first-frame auth succeeds and returns auth_ok without device_id.
    with client.websocket_connect(f"/api/v1/rides/{ride_id}/stream") as ws:
        ws.send_json({"type": "auth", "token": "rotated-secondary-token"})
        ok = ws.receive_json()
        assert ok == {"type": "auth_ok", "ride_id": ride_id}
        ws.send_json({"type": "ping"})
        pong = ws.receive_json()
        assert pong["type"] == "pong"
