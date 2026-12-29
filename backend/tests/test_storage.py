"""Unit tests for IRT cloud storage backends and path-traversal protection."""

from __future__ import annotations

import threading
import types
import sys
from pathlib import Path

import pytest

from irt_cloud.storage import (
    GCSStorageBackend,
    InMemoryStorageBackend,
    InvalidStoragePathError,
    LocalStorageBackend,
    StorageBackend,
    validate_storage_path,
    validate_storage_prefix,
)


@pytest.fixture(params=["memory", "local"])
def store(request: pytest.FixtureRequest, tmp_path: Path) -> StorageBackend:
    if request.param == "memory":
        return InMemoryStorageBackend()
    return LocalStorageBackend(tmp_path / "storage")


def test_bytes_and_json_crud(store: StorageBackend) -> None:
    assert store.get_bytes("rides/2026/12/29/r1/raw.jsonl") is None
    assert store.exists("rides/2026/12/29/r1/raw.jsonl") is False
    assert store.delete("rides/2026/12/29/r1/raw.jsonl") is False

    store.put_bytes("rides/2026/12/29/r1/raw.jsonl", b'{"a":1}\n', content_type="application/x-ndjson")
    assert store.exists("rides/2026/12/29/r1/raw.jsonl") is True
    assert store.get_bytes("rides/2026/12/29/r1/raw.jsonl") == b'{"a":1}\n'

    store.put_json("rides/2026/12/29/r1/manifest.json", {"ride_id": "r1", "chunk_count": 2})
    assert store.get_json("rides/2026/12/29/r1/manifest.json") == {"ride_id": "r1", "chunk_count": 2}

    # Overwrite works cleanly.
    store.put_json("rides/2026/12/29/r1/manifest.json", {"ride_id": "r1", "chunk_count": 3})
    assert store.get_json("rides/2026/12/29/r1/manifest.json") == {"ride_id": "r1", "chunk_count": 3}

    assert store.delete("rides/2026/12/29/r1/raw.jsonl") is True
    assert store.exists("rides/2026/12/29/r1/raw.jsonl") is False


def test_list_paths_prefix_and_limit(store: StorageBackend) -> None:
    for i in range(5):
        store.put_bytes(f"rides/2026/12/29/r1/chunks/chunk-{i:06d}.jsonl.gz", b"gz")
    store.put_bytes("rides/2026/12/29/r2/manifest.json", b"{}")
    store.put_bytes("_auth/devices/dev_0123456789abcdef.json", b"{}")

    chunks = store.list_paths("rides/2026/12/29/r1/chunks/")
    assert len(chunks) == 5
    assert chunks == sorted(chunks)
    assert chunks[0] == "rides/2026/12/29/r1/chunks/chunk-000000.jsonl.gz"

    limited = store.list_paths("rides/2026/12/29/r1/chunks/", limit=2)
    assert limited == chunks[:2]

    assert store.list_paths("rides/2026/12/29/r1/chunks/", limit=0) == []
    assert len(store.list_paths("")) == 7


def test_create_exclusive_json_atomic(store: StorageBackend) -> None:
    path = "_auth/pairings/abc.json"
    assert store.create_exclusive_json(path, {"winner": "first"}) is True
    assert store.create_exclusive_json(path, {"winner": "second"}) is False
    assert store.get_json(path) == {"winner": "first"}


def test_create_exclusive_json_concurrent_race(store: StorageBackend) -> None:
    path = "_auth/pairings/race.used.json"
    barrier = threading.Barrier(8)
    results: list[bool] = []
    lock = threading.Lock()

    def worker(idx: int) -> None:
        barrier.wait()
        won = store.create_exclusive_json(path, {"thread": idx})
        with lock:
            results.append(won)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert results.count(True) == 1
    assert results.count(False) == 7


@pytest.mark.parametrize(
    "bad_path",
    [
        "",
        "/",
        "/etc/passwd",
        "../secret",
        "rides/../../secret",
        "rides/./manifest.json",
        "rides//manifest.json",
        "rides/a/",
        r"rides\win\path",
        "rides/bad\x00name",
        "rides/bad\nname",
    ],
)
def test_path_traversal_rejected(bad_path: str, store: StorageBackend) -> None:
    with pytest.raises(InvalidStoragePathError):
        validate_storage_path(bad_path)
    with pytest.raises(InvalidStoragePathError):
        store.put_bytes(bad_path, b"x")
    with pytest.raises(InvalidStoragePathError):
        store.get_bytes(bad_path)
    with pytest.raises(InvalidStoragePathError):
        store.exists(bad_path)
    with pytest.raises(InvalidStoragePathError):
        store.delete(bad_path)
    with pytest.raises(InvalidStoragePathError):
        store.create_exclusive_json(bad_path, {})


@pytest.mark.parametrize(
    "bad_prefix",
    [
        "/",
        "/rides/",
        "../",
        "rides/../other/",
        "rides/./",
        "rides//chunks/",
        r"rides\chunks",
        "rides/\x00",
    ],
)
def test_prefix_traversal_rejected(bad_prefix: str, store: StorageBackend) -> None:
    with pytest.raises(InvalidStoragePathError):
        validate_storage_prefix(bad_prefix)
    with pytest.raises(InvalidStoragePathError):
        store.list_paths(bad_prefix)


def test_gcs_backend_uses_if_generation_match_zero(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeNotFound(Exception):
        pass

    class FakePreconditionFailed(Exception):
        pass

    objects: dict[str, bytes] = {}

    class FakeBlob:
        def __init__(self, name: str) -> None:
            self.name = name

        def upload_from_string(
            self, data: bytes, content_type: str = "", if_generation_match: int | None = None
        ) -> None:
            del content_type
            if if_generation_match == 0 and self.name in objects:
                raise FakePreconditionFailed("already exists")
            objects[self.name] = data

        def download_as_bytes(self) -> bytes:
            if self.name not in objects:
                raise FakeNotFound(self.name)
            return objects[self.name]

        def exists(self) -> bool:
            return self.name in objects

        def delete(self) -> None:
            if self.name not in objects:
                raise FakeNotFound(self.name)
            del objects[self.name]

    class FakeBucket:
        def blob(self, name: str) -> FakeBlob:
            return FakeBlob(name)

    class FakeClient:
        def bucket(self, name: str) -> FakeBucket:
            assert name == "test-bucket"
            return FakeBucket()

        def list_blobs(self, bucket: FakeBucket, prefix: str = "", max_results: int = 500):
            del bucket
            return [FakeBlob(k) for k in sorted(objects) if k.startswith(prefix)][:max_results]

    api_core_exc = types.ModuleType("google.api_core.exceptions")
    api_core_exc.NotFound = FakeNotFound
    api_core_exc.PreconditionFailed = FakePreconditionFailed
    google_storage = types.ModuleType("google.cloud.storage")
    google_storage.Client = FakeClient

    monkeypatch.setitem(sys.modules, "google.api_core.exceptions", api_core_exc)
    monkeypatch.setitem(sys.modules, "google.cloud.storage", google_storage)

    gcs = GCSStorageBackend("test-bucket", client=FakeClient())
    assert gcs.get_bytes("missing.json") is None
    assert gcs.delete("missing.json") is False
    assert gcs.create_exclusive_json("_auth/pairings/x.json", {"ok": True}) is True
    assert gcs.create_exclusive_json("_auth/pairings/x.json", {"ok": False}) is False
    assert gcs.get_json("_auth/pairings/x.json") == {"ok": True}
    assert gcs.list_paths("_auth/") == ["_auth/pairings/x.json"]
