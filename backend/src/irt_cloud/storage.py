"""Pluggable object storage backends (memory, local filesystem, GCS) with path-traversal protection."""

from __future__ import annotations

import json
import os
import tempfile
import threading
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Optional

from irt_cloud.config import Settings


class InvalidStoragePathError(ValueError):
    """Raised when a storage path violates safety constraints."""


def validate_storage_path(path: str) -> str:
    """Validate and return a normalized relative POSIX storage path.

    Rejects empty paths, leading slashes, backslashes, null/control bytes,
    empty segments (`//`), and `.` or `..` segments.
    """
    if not path or not isinstance(path, str):
        raise InvalidStoragePathError("Storage path must be a non-empty string.")
    if path.startswith("/") or "\\" in path:
        raise InvalidStoragePathError(f"Invalid storage path: {path!r}")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in path):
        raise InvalidStoragePathError(f"Storage path contains control characters: {path!r}")
    parts = path.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise InvalidStoragePathError(f"Unsafe path segment in storage path: {path!r}")
    return "/".join(parts)


def validate_storage_prefix(prefix: str) -> str:
    """Validate a storage listing prefix.

    Empty string matches all objects. Non-empty prefixes disallow leading `/`,
    backslashes, control bytes, `.` and `..` segments, while allowing a single
    trailing `/` to constrain directory matches.
    """
    if prefix == "":
        return ""
    if not isinstance(prefix, str):
        raise InvalidStoragePathError("Storage prefix must be a string.")
    if prefix.startswith("/") or "\\" in prefix:
        raise InvalidStoragePathError(f"Invalid storage prefix: {prefix!r}")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in prefix):
        raise InvalidStoragePathError(f"Storage prefix contains control characters: {prefix!r}")
    trailing_slash = prefix.endswith("/")
    stripped = prefix[:-1] if trailing_slash else prefix
    if not stripped:
        raise InvalidStoragePathError(f"Invalid storage prefix: {prefix!r}")
    parts = stripped.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise InvalidStoragePathError(f"Unsafe path segment in storage prefix: {prefix!r}")
    normalized = "/".join(parts)
    return f"{normalized}/" if trailing_slash else normalized


class StorageBackend(ABC):
    """Abstract object storage interface used by auth, rides, and calibration APIs."""

    @abstractmethod
    def put_bytes(self, path: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        """Write raw bytes to `path`, overwriting any existing object."""

    def put_json(self, path: str, obj: Any) -> None:
        """Serialize `obj` as UTF-8 JSON and store it at `path`."""
        payload = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
        self.put_bytes(path, payload, content_type="application/json")

    @abstractmethod
    def get_bytes(self, path: str) -> Optional[bytes]:
        """Return raw bytes at `path`, or `None` if not found."""

    def get_json(self, path: str) -> Optional[dict[str, Any]]:
        """Return parsed JSON dict at `path`, or `None` if not found."""
        raw = self.get_bytes(path)
        if raw is None:
            return None
        return json.loads(raw.decode("utf-8"))

    @abstractmethod
    def exists(self, path: str) -> bool:
        """Return `True` if an object exists at `path`."""

    @abstractmethod
    def delete(self, path: str) -> bool:
        """Delete object at `path`; return `True` if deleted, `False` if absent."""

    @abstractmethod
    def list_paths(self, prefix: str, limit: int = 500) -> list[str]:
        """List sorted storage paths beginning with `prefix`, bounded by `limit`."""

    @abstractmethod
    def create_exclusive_json(self, path: str, obj: Any) -> bool:
        """Atomically create JSON object at `path` only if it does not already exist.

        Returns `True` if created, `False` if an object already existed.
        """


class InMemoryStorageBackend(StorageBackend):
    """Thread-safe in-memory storage backend for unit tests and ephemeral dev."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._objects: dict[str, tuple[bytes, str]] = {}

    def put_bytes(self, path: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        key = validate_storage_path(path)
        with self._lock:
            self._objects[key] = (bytes(data), content_type)

    def get_bytes(self, path: str) -> Optional[bytes]:
        key = validate_storage_path(path)
        with self._lock:
            entry = self._objects.get(key)
            return bytes(entry[0]) if entry is not None else None

    def exists(self, path: str) -> bool:
        key = validate_storage_path(path)
        with self._lock:
            return key in self._objects

    def delete(self, path: str) -> bool:
        key = validate_storage_path(path)
        with self._lock:
            return self._objects.pop(key, None) is not None

    def list_paths(self, prefix: str, limit: int = 500) -> list[str]:
        norm = validate_storage_prefix(prefix)
        if limit <= 0:
            return []
        with self._lock:
            matches = [k for k in self._objects if k.startswith(norm)]
        matches.sort()
        return matches[:limit]

    def create_exclusive_json(self, path: str, obj: Any) -> bool:
        key = validate_storage_path(path)
        payload = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
        with self._lock:
            if key in self._objects:
                return False
            self._objects[key] = (payload, "application/json")
            return True


class LocalStorageBackend(StorageBackend):
    """Local filesystem storage backend with atomic writes and exclusive creation."""

    def __init__(self, root_dir: str | Path) -> None:
        self._root = Path(root_dir).resolve()
        self._root.mkdir(parents=True, exist_ok=True)

    @property
    def root_dir(self) -> Path:
        return self._root

    def _resolve(self, path: str) -> Path:
        rel = validate_storage_path(path)
        target = (self._root / rel).resolve()
        try:
            target.relative_to(self._root)
        except ValueError as exc:
            raise InvalidStoragePathError(f"Path escapes storage root: {path!r}") from exc
        return target

    def put_bytes(self, path: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        del content_type  # Local backend does not persist MIME metadata.
        target = self._resolve(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=str(target.parent), prefix=".tmp_", suffix=".part")
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
            os.replace(tmp_name, target)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def get_bytes(self, path: str) -> Optional[bytes]:
        target = self._resolve(path)
        if not target.is_file():
            return None
        return target.read_bytes()

    def exists(self, path: str) -> bool:
        target = self._resolve(path)
        return target.is_file()

    def delete(self, path: str) -> bool:
        target = self._resolve(path)
        try:
            target.unlink()
            return True
        except FileNotFoundError:
            return False

    def list_paths(self, prefix: str, limit: int = 500) -> list[str]:
        norm = validate_storage_prefix(prefix)
        if limit <= 0:
            return []
        results: list[str] = []
        for dirpath, _, filenames in os.walk(self._root):
            base = Path(dirpath)
            for name in filenames:
                if name.startswith(".tmp_") and name.endswith(".part"):
                    continue
                full = (base / name).resolve()
                try:
                    rel = full.relative_to(self._root).as_posix()
                except ValueError:
                    continue
                if rel.startswith(norm):
                    results.append(rel)
        results.sort()
        return results[:limit]

    def create_exclusive_json(self, path: str, obj: Any) -> bool:
        target = self._resolve(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
        try:
            fd = os.open(str(target), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            return False
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(payload)
        except BaseException:
            try:
                target.unlink()
            except OSError:
                pass
            raise
        return True


class GCSStorageBackend(StorageBackend):
    """Google Cloud Storage backend using lazy SDK imports."""

    def __init__(self, bucket_name: str, client: Any = None) -> None:
        if not bucket_name:
            raise ValueError("GCS bucket name must be non-empty.")
        from google.api_core.exceptions import NotFound, PreconditionFailed  # type: ignore[import-untyped]
        from google.cloud import storage  # type: ignore[import-untyped]

        self._not_found = NotFound
        self._precondition_failed = PreconditionFailed
        self._client = client if client is not None else storage.Client()
        self._bucket = self._client.bucket(bucket_name)

    def put_bytes(self, path: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        key = validate_storage_path(path)
        blob = self._bucket.blob(key)
        blob.upload_from_string(data, content_type=content_type)

    def get_bytes(self, path: str) -> Optional[bytes]:
        key = validate_storage_path(path)
        blob = self._bucket.blob(key)
        try:
            return blob.download_as_bytes()
        except self._not_found:
            return None

    def exists(self, path: str) -> bool:
        key = validate_storage_path(path)
        blob = self._bucket.blob(key)
        return bool(blob.exists())

    def delete(self, path: str) -> bool:
        key = validate_storage_path(path)
        blob = self._bucket.blob(key)
        try:
            blob.delete()
            return True
        except self._not_found:
            return False

    def list_paths(self, prefix: str, limit: int = 500) -> list[str]:
        norm = validate_storage_prefix(prefix)
        if limit <= 0:
            return []
        blobs = self._client.list_blobs(self._bucket, prefix=norm, max_results=limit)
        paths = [str(blob.name) for blob in blobs]
        paths.sort()
        return paths[:limit]

    def create_exclusive_json(self, path: str, obj: Any) -> bool:
        key = validate_storage_path(path)
        payload = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
        blob = self._bucket.blob(key)
        try:
            blob.upload_from_string(
                payload,
                content_type="application/json",
                if_generation_match=0,
            )
            return True
        except self._precondition_failed:
            return False


def build_storage_backend(settings: Settings) -> StorageBackend:
    """Instantiate the configured storage backend from settings."""
    if settings.storage_backend == "memory":
        return InMemoryStorageBackend()
    if settings.storage_backend == "local":
        return LocalStorageBackend(settings.local_storage_dir)
    if settings.storage_backend == "gcs":
        return GCSStorageBackend(settings.gcs_bucket)
    raise ValueError(f"Unsupported storage backend: {settings.storage_backend!r}")
