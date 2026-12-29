"""Tests for optional same-origin PWA static asset hosting in FastAPI."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from irt_cloud.app import create_app
from irt_cloud.config import Settings
from irt_cloud.storage import InMemoryStorageBackend


def _make_dist(tmp_path: Path) -> Path:
    dist = tmp_path / "pwa_dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>IRT PWA</title>", encoding="utf-8")
    (dist / "assets" / "app-abc123.js").write_text("console.log('ok');", encoding="utf-8")
    (dist / "sw.js").write_text("self.addEventListener('fetch', () => {});", encoding="utf-8")
    (dist / "workbox-9999.js").write_text("// workbox", encoding="utf-8")
    (dist / "manifest.webmanifest").write_text('{"name":"IRT"}', encoding="utf-8")
    (dist / "icon.svg").write_text("<svg></svg>", encoding="utf-8")
    # Secret file outside dist root to confirm path traversal never escapes.
    (tmp_path / "secret.txt").write_text("DO_NOT_LEAK", encoding="utf-8")
    return dist


def _make_client(pwa_dist_dir: Path | None) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        api_tokens=("test-token",),
        pwa_dist_dir=str(pwa_dist_dir) if pwa_dist_dir is not None else None,
    )
    return TestClient(create_app(settings=settings, storage=InMemoryStorageBackend()))


def test_serves_index_and_cache_headers(tmp_path: Path) -> None:
    client = _make_client(_make_dist(tmp_path))

    r_root = client.get("/")
    assert r_root.status_code == 200
    assert "IRT PWA" in r_root.text
    assert r_root.headers["cache-control"] == "no-cache"

    r_asset = client.get("/assets/app-abc123.js")
    assert r_asset.status_code == 200
    assert "immutable" in r_asset.headers["cache-control"]

    for path in ("/sw.js", "/workbox-9999.js", "/manifest.webmanifest"):
        r = client.get(path)
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-cache"

    r_icon = client.get("/icon.svg")
    assert r_icon.status_code == 200
    assert r_icon.headers["cache-control"] == "public, max-age=3600"


def test_spa_fallback_and_404_guards(tmp_path: Path) -> None:
    client = _make_client(_make_dist(tmp_path))

    # Unknown extensionless path falls back to SPA index.html
    r_spa = client.get("/bench/cloud")
    assert r_spa.status_code == 200
    assert "IRT PWA" in r_spa.text
    assert r_spa.headers["cache-control"] == "no-cache"

    # Unknown /api/* returns JSON 404, never HTML
    r_api = client.get("/api/v1/nonexistent")
    assert r_api.status_code == 404
    assert r_api.headers["content-type"].startswith("application/json")
    assert r_api.json() == {"detail": "Not Found"}

    # Missing file with extension returns 404
    r_missing = client.get("/missing.js")
    assert r_missing.status_code == 404

    # Path traversal is blocked
    for bad in ("/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"):
        r_bad = client.get(bad)
        assert r_bad.status_code == 404
        assert "DO_NOT_LEAK" not in r_bad.text
