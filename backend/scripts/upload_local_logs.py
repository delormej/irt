#!/usr/bin/env python3
"""Batch-upload local IRT logs (.jsonl, .jsonl.gz, .csv) to the Cloud Backend.

Stdlib-only helper requiring zero external packages.

Examples:
    export IRT_API_TOKEN="..."
    python3 backend/scripts/upload_local_logs.py ~/Downloads/irt-*.jsonl
    python3 backend/scripts/upload_local_logs.py data/bench_2026/ --magnet-type large
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import secrets
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import List, Optional, Tuple

SUPPORTED_SUFFIXES = (".jsonl", ".jsonl.gz", ".ndjson", ".csv")


def _discover_files(inputs: List[str]) -> List[Path]:
    found: List[Path] = []
    seen = set()
    for raw in inputs:
        p = Path(raw).expanduser()
        if p.is_dir():
            candidates = sorted(p.rglob("*"))
        elif p.is_file():
            candidates = [p]
        else:
            print(f"WARN  skipping missing path: {p}", file=sys.stderr)
            continue
        for item in candidates:
            if not item.is_file():
                continue
            low = item.name.lower()
            if not any(low.endswith(suf) for suf in SUPPORTED_SUFFIXES):
                continue
            resolved = item.resolve()
            if resolved not in seen:
                seen.add(resolved)
                found.append(item)
    return found


def _build_multipart(
    file_path: Path,
    *,
    client_name: str,
    magnet_type: Optional[str],
    deduplicate: bool,
) -> Tuple[bytes, str]:
    boundary = f"----irt-upload-{secrets.token_hex(12)}"
    parts: List[bytes] = []

    def add_field(name: str, value: str) -> None:
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode("utf-8")
        )

    add_field("client_name", client_name)
    add_field("deduplicate", "true" if deduplicate else "false")
    if magnet_type:
        add_field("magnet_type", magnet_type)

    content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
    file_bytes = file_path.read_bytes()
    parts.append(
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{file_path.name}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8")
        + file_bytes
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _fmt_metric(val: Optional[float], suffix: str, *, signed: bool = False) -> str:
    if val is None:
        return "—"
    if signed:
        return f"{val:+.1f}{suffix}"
    return f"{val:.1f}{suffix}"


def _upload_file(
    url: str,
    token: str,
    file_path: Path,
    *,
    client_name: str,
    magnet_type: Optional[str],
    deduplicate: bool,
) -> bool:
    endpoint = f"{url.rstrip('/')}/api/v1/rides/import"
    body, content_type = _build_multipart(
        file_path,
        client_name=client_name,
        magnet_type=magnet_type,
        deduplicate=deduplicate,
    )
    req = urllib.request.Request(
        endpoint,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": content_type,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").strip()
        print(f"ERROR     {file_path.name}: HTTP {exc.code} {detail[:240]}", file=sys.stderr)
        return False
    except Exception as exc:
        print(f"ERROR     {file_path.name}: {exc}", file=sys.stderr)
        return False

    status = "DUPLICATE" if payload.get("deduplicated") else "IMPORTED "
    ride_id = str(payload.get("ride_id", ""))
    summary = payload.get("summary") or {}
    baseline = summary.get("baseline_a0") or {}
    dur_s = summary.get("duration_s")
    dur_str = f"{int(round(dur_s))}s" if isinstance(dur_s, (int, float)) else "—"
    bias = _fmt_metric(baseline.get("steady_bias_w"), "W", signed=True)
    rmse = _fmt_metric(baseline.get("steady_rmse_3s_w"), "W")
    print(f"{status} {file_path.name} -> {ride_id} (dur={dur_str}, bias={bias}, rmse3s={rmse})")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Upload local IRT ride/calibration logs to the Cloud Backend.")
    parser.add_argument("paths", nargs="+", help="Log files or directories (.jsonl, .jsonl.gz, .ndjson, .csv)")
    parser.add_argument(
        "--url",
        default=os.environ.get("IRT_API_URL", "https://irt-emotion.cloud.run"),
        help="Backend base URL (default: $IRT_API_URL or https://irt-emotion.cloud.run)",
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("IRT_API_TOKEN", ""),
        help="Bearer API token (default: $IRT_API_TOKEN)",
    )
    parser.add_argument(
        "--client-name",
        default="cli-upload",
        help="Client name recorded on imported ride manifests (default: cli-upload)",
    )
    parser.add_argument(
        "--magnet-type",
        choices=("large", "small"),
        default=None,
        help="Optional override for magnet type",
    )
    parser.add_argument(
        "--no-deduplicate",
        action="store_true",
        help="Disable SHA-256 deduplication and always create new ride records",
    )
    args = parser.parse_args()

    if not args.token.strip():
        print("Missing API token: pass --token or set IRT_API_TOKEN.", file=sys.stderr)
        return 2

    files = _discover_files(args.paths)
    if not files:
        print("No supported log files found (.jsonl, .jsonl.gz, .ndjson, .csv).", file=sys.stderr)
        return 1

    ok = 0
    failed = 0
    for item in files:
        if _upload_file(
            args.url,
            args.token.strip(),
            item,
            client_name=args.client_name,
            magnet_type=args.magnet_type,
            deduplicate=not args.no_deduplicate,
        ):
            ok += 1
        else:
            failed += 1

    print(f"\nDone: {ok} succeeded, {failed} failed ({len(files)} total).")
    return 1 if failed > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
