"""Shared bearer API token authentication, ride ID validation, and brute-force rate limiting."""

from __future__ import annotations

import hmac
import re
import threading
import time
from collections import OrderedDict, deque
from typing import Optional

from irt_cloud.config import Settings

RIDE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$")


class AuthError(Exception):
    """Authentication/authorization error carrying an HTTP status code."""

    def __init__(self, detail: str, status_code: int = 401) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def validate_ride_id(ride_id: str) -> bool:
    """Return True if `ride_id` is safe for use as a storage path segment."""
    return bool(RIDE_ID_RE.match(ride_id))


def extract_bearer_token(authorization: Optional[str]) -> str:
    """Extract bearer token from an HTTP `Authorization` header."""
    if not authorization or not isinstance(authorization, str):
        raise AuthError("Missing Authorization header.", status_code=401)
    parts = authorization.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise AuthError("Malformed Authorization header; expected 'Bearer <token>'.", status_code=401)
    token = parts[1].strip()
    if not token:
        raise AuthError("Empty bearer token.", status_code=401)
    return token


def verify_api_token(token: str, settings: Settings) -> bool:
    """Constant-time check of `token` against all configured `settings.api_tokens`.

    Fails closed when `settings.api_tokens` is empty or `token` is empty.
    Checks every configured token without early return.
    """
    if not token or not settings.api_tokens:
        return False
    provided = token.encode("utf-8")
    matched = False
    for expected in settings.api_tokens:
        if expected and hmac.compare_digest(provided, expected.encode("utf-8")):
            matched = True
    return matched


class RateLimiter:
    """Bounded sliding-window in-memory rate limiter for failed auth attempts."""

    def __init__(self, max_requests: int = 30, window_seconds: int = 60, max_keys: int = 20_000) -> None:
        self._lock = threading.Lock()
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._max_keys = max_keys
        self._buckets: OrderedDict[str, deque[float]] = OrderedDict()

    def is_limited(self, key: str, *, now: Optional[float] = None) -> bool:
        """Return `True` if `key` has already reached the failure limit in the current window."""
        ts = time.monotonic() if now is None else now
        cutoff = ts - self._window_seconds
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                return False
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if not bucket:
                self._buckets.pop(key, None)
                return False
            return len(bucket) >= self._max_requests

    def record_failure(self, key: str, *, now: Optional[float] = None) -> bool:
        """Record a failed attempt for `key`. Returns `True` if the caller is now rate-limited."""
        ts = time.monotonic() if now is None else now
        cutoff = ts - self._window_seconds
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                bucket = deque()
                self._buckets[key] = bucket
            else:
                self._buckets.move_to_end(key)
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            bucket.append(ts)
            while len(self._buckets) > self._max_keys:
                self._buckets.popitem(last=False)
            return len(bucket) >= self._max_requests

    def allow(self, key: str, *, now: Optional[float] = None) -> bool:
        """Sliding-window allow helper: returns `True` and records attempt if under limit."""
        ts = time.monotonic() if now is None else now
        if self.is_limited(key, now=ts):
            return False
        self.record_failure(key, now=ts)
        return True
