#!/usr/bin/env python3
"""
Efficient multi-stage finder for historical Inside Ride (IRT) e-Motion logs,
ride traces, calibration files, and heat/thermal spreadsheets on large (including
SMB/GVFS) directory trees.

Design for fast SMB/GVFS execution:
  Stage 1: Concurrent `os.scandir` walk with directory pruning. Filters by
           extension BEFORE calling `stat()`, minimizing SMB RPCs.
  Stage 2: Targeted minimal-byte content sniffing using Python stdlib only:
           - CSV/TXT/LOG/JSONL: reads head (4 KB) + tail (2 KB) to capture both
             column headers and IRT config footers (FirmwareRev, GapOffset, RR, Drag).
           - XLSX/XLSM: reads `xl/workbook.xml` (sheet names) and
             `xl/sharedStrings.xml` (capped) via `zipfile`.
           - XLS: extracts ASCII & UTF-16LE strings from up to 256 KB.
           - ZIP: inspects archive member names without extracting.
  Stage 3: Deduplicates identical (basename, size) copies across dated backups,
           categorizes hits, and writes JSON + Markdown reports.

Usage:
  python3 irt/python/model_v2/find_historical_data.py \\
      --root /home/delormej/share \\
      --out-dir irt/python/model_v2/output
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import queue
import re
import sys
import threading
import time
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Iterable

# Extensions of interest
TEXT_EXTS = {".csv", ".tsv", ".log", ".txt", ".jsonl"}
XLSX_EXTS = {".xlsx", ".xlsm"}
XLS_EXTS = {".xls", ".ods"}
ARCHIVE_EXTS = {".zip"}
CYCLING_EXTS = {".fit", ".tcx", ".gpx", ".pwx"}
ALL_TARGET_EXTS = TEXT_EXTS | XLSX_EXTS | XLS_EXTS | ARCHIVE_EXTS | CYCLING_EXTS

# Directories to skip entirely
PRUNE_DIRS = {
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "__pycache__",
    "$recycle.bin",
    "system volume information",
    "winsxs",
    "ipod photo cache",
    "photos library.photoslibrary",
    ".trashes",
    ".spotlight-v100",
    "windows7 samples",
    "packages",
    "pictures",
    "music",
    "skydrive camera roll",
    "mobile uploads",
    "favorites",
    "p4backup",
    "nordic semiconductor",
    "onenote notebooks",
    "bin",
    "obj",
    "debug",
    "release",
}

# Path / filename regexes
STRONG_PATH_RE = re.compile(
    r"(?:^|[^a-z0-9])("
    r"irt|emotion|e[-_ ]?motion|inside[-_ ]?ride|insideride|"
    r"mag[-_ ]?cal|magcal|coast[-_ ]?down|servo|powertap|quarq|"
    r"trainer[-_ ]?road|pololu|maestro|gap[-_ ]?offset|flywheel|"
    r"wahoo|kickr|eddy[-_ ]?current"
    r")(?:[^a-z0-9]|$)",
    re.IGNORECASE,
)
# Also catch prefix like `irt_2014...` where `_` is a word char
IRT_PREFIX_RE = re.compile(r"(?:^|/|\\)irt[_-]", re.IGNORECASE)

DOMAIN_PATH_RE = re.compile(
    r"(magnet|mag\b|roller|heat|thermal|temp|drum|calibrat|power|watt|"
    r"drag|eddy|resist|ride|bike|cycling|ant\b|fec|curve|slope|intercept|"
    r"decel|inertia|cadence|speed|mph|fit\b)",
    re.IGNORECASE,
)

# Content regexes
STRONG_CONTENT_PATTERNS = [
    ("firmwarerev", re.compile(r"\bfirmwarerev\b", re.IGNORECASE)),
    ("gapoffset", re.compile(r"\bgap[_ ]?offset\b", re.IGNORECASE)),
    ("servooffset", re.compile(r"\bservo[_ ]?offset\b", re.IGNORECASE)),
    ("powermeterwatts", re.compile(r"\bpowermeterwatts\b", re.IGNORECASE)),
    ("targetdata", re.compile(r"\btargetdata\b", re.IGNORECASE)),
    ("servoposition", re.compile(r"\bservo[_ ]?pos(?:ition)?\b", re.IGNORECASE)),
    ("magposition", re.compile(r"\bmag(?:net)?[_ ]?pos(?:ition)?\b", re.IGNORECASE)),
    ("coastdown", re.compile(r"\bcoast[-_ ]?down\b", re.IGNORECASE)),
    ("insideride", re.compile(r"\binside[-_ ]?ride\b", re.IGNORECASE)),
    ("emotion", re.compile(r"\be[-_ ]?motion\b", re.IGNORECASE)),
    ("irt_prefix", re.compile(r"\birt_", re.IGNORECASE)),
    ("powertap", re.compile(r"\bpowertap\b", re.IGNORECASE)),
    ("quarq", re.compile(r"\bquarq\b", re.IGNORECASE)),
    ("trainerroad", re.compile(r"\btrainer\s*road\b", re.IGNORECASE)),
]

DOMAIN_CONTENT_PATTERNS = [
    ("servo", re.compile(r"\bservo\b", re.IGNORECASE)),
    ("magnet", re.compile(r"\bmagnet(?:ic)?\b", re.IGNORECASE)),
    ("drag", re.compile(r"\bdrag\b", re.IGNORECASE)),
    ("rr", re.compile(r"(?:^|[\n\r,])rr(?:[,\s=:]|$)", re.IGNORECASE)),
    ("flywheel", re.compile(r"\bflywheel\b", re.IGNORECASE)),
    ("roller", re.compile(r"\broller[s]?\b", re.IGNORECASE)),
    ("drum", re.compile(r"\bdrum\b", re.IGNORECASE)),
    ("heat", re.compile(r"\bheat(?:ing|ed)?\b", re.IGNORECASE)),
    ("thermal", re.compile(r"\bthermal\b", re.IGNORECASE)),
    ("temp", re.compile(r"\btemp(?:erature)?(?:_?c|_?f)?\b", re.IGNORECASE)),
    ("ambient", re.compile(r"\bambient\b", re.IGNORECASE)),
    ("degc_f", re.compile(r"\bdeg[cf]\b|°[cf]", re.IGNORECASE)),
    ("watts", re.compile(r"\bwatt[s]?\b", re.IGNORECASE)),
    ("power", re.compile(r"\bpower\b", re.IGNORECASE)),
    ("speed", re.compile(r"\bspeed\b", re.IGNORECASE)),
    ("mph_mps", re.compile(r"\b(?:mph|mps|kph|km/h|m/s)\b", re.IGNORECASE)),
    ("rpm_cadence", re.compile(r"\b(?:rpm|cadence)\b", re.IGNORECASE)),
    ("resistance", re.compile(r"\bresist(?:ance)?\b", re.IGNORECASE)),
    ("gap", re.compile(r"\bgap\b", re.IGNORECASE)),
    ("slope", re.compile(r"\bslope\b", re.IGNORECASE)),
    ("intercept", re.compile(r"\bintercept\b", re.IGNORECASE)),
    ("calibrate", re.compile(r"\bcalibrat\w*\b", re.IGNORECASE)),
    ("decel", re.compile(r"\bdecel\w*\b", re.IGNORECASE)),
    ("inertia", re.compile(r"\binertia\b", re.IGNORECASE)),
    ("eddy", re.compile(r"\beddy\b", re.IGNORECASE)),
    ("deviceid", re.compile(r"\bdeviceid\b", re.IGNORECASE)),
    ("torque", re.compile(r"\btorque\b", re.IGNORECASE)),
    ("force", re.compile(r"\bforce\b", re.IGNORECASE)),
]

THERMAL_KEYS = {"heat", "thermal", "temp", "ambient", "degc_f"}
PHYSICS_KEYS = {
    "servo", "servoposition", "servooffset", "magnet", "magposition",
    "roller", "drum", "watts", "power", "coastdown", "drag", "rr",
    "flywheel", "eddy", "gap", "gapoffset", "insideride", "emotion",
    "firmwarerev", "powermeterwatts", "powertap", "quarq", "resistance",
}
CALIBRATION_KEYS = {
    "coastdown", "magnet", "magposition", "servo", "servoposition",
    "servooffset", "drag", "rr", "gap", "gapoffset", "slope", "intercept",
    "calibrate", "decel", "inertia", "eddy", "flywheel", "force", "torque",
}

ASCII_STR_RE = re.compile(rb"[A-Za-z0-9_./% -]{4,80}")
UTF16_STR_RE = re.compile(rb"(?:[A-Za-z0-9_./% -]\x00){4,80}")


@dataclass
class CandidateFile:
    path: str
    rel_path: str
    name: str
    ext: str
    size: int
    mtime: float
    path_score: int
    path_hits: list[str] = field(default_factory=list)


@dataclass
class MatchedFile:
    path: str
    rel_path: str
    name: str
    ext: str
    size: int
    mtime_iso: str
    category: str
    total_score: int
    path_score: int
    content_score: int
    path_hits: list[str]
    strong_content_hits: list[str]
    domain_content_hits: list[str]
    preview: str
    sheets: list[str] = field(default_factory=list)
    zip_matches: list[str] = field(default_factory=list)
    duplicates: list[str] = field(default_factory=list)


def score_path(rel_path: str, name: str) -> tuple[int, list[str]]:
    hits: set[str] = set()
    score = 0
    if IRT_PREFIX_RE.search(rel_path):
        hits.add("irt_prefix")
        score += 15
    for m in STRONG_PATH_RE.finditer(rel_path):
        tok = m.group(1).lower()
        if tok not in hits:
            hits.add(tok)
            score += 10
    for m in DOMAIN_PATH_RE.finditer(rel_path):
        tok = m.group(1).lower()
        if tok not in hits:
            hits.add(tok)
            score += 3
    # Boost if filename itself has strong hit
    if IRT_PREFIX_RE.search(name) or STRONG_PATH_RE.search(name):
        score += 5
    return score, sorted(hits)


def stage1_walk(
    roots: list[Path], base_root: Path, workers: int = 8
) -> tuple[list[CandidateFile], dict[str, int], dict[str, int]]:
    """Concurrent os.scandir walk optimized for SMB/GVFS."""
    base_str = str(base_root.resolve())
    dir_queue: queue.Queue[str | None] = queue.Queue()
    valid_roots = [str(r.resolve()) for r in roots if r.exists()]
    for rs in valid_roots:
        dir_queue.put(rs)

    candidates: list[CandidateFile] = []
    cycling_by_dir: dict[str, int] = Counter()
    stats = {
        "dirs_scanned": 0,
        "dirs_pruned": 0,
        "files_seen": 0,
        "errors": 0,
    }
    lock = threading.Lock()
    active_dirs = len(valid_roots)
    done_event = threading.Event()
    if active_dirs == 0:
        return candidates, {}, stats
    t0 = time.monotonic()

    def worker() -> None:
        nonlocal active_dirs
        local_cands: list[CandidateFile] = []
        local_cycling: dict[str, int] = Counter()
        local_dirs = 0
        local_pruned = 0
        local_files = 0
        local_errs = 0

        while True:
            try:
                cur_dir = dir_queue.get(timeout=0.2)
            except queue.Empty:
                if done_event.is_set():
                    break
                continue
            if cur_dir is None:
                break

            try:
                with os.scandir(cur_dir) as it:
                    local_dirs += 1
                    for entry in it:
                        name = entry.name
                        lower_name = name.lower()
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                if lower_name in PRUNE_DIRS or lower_name.startswith(".trash"):
                                    local_pruned += 1
                                    continue
                                with lock:
                                    active_dirs += 1
                                dir_queue.put(entry.path)
                                continue

                            local_files += 1
                            # Skip Office temp lock files and macOS junk
                            if name.startswith("~$") or name.startswith("._"):
                                continue

                            _, ext = os.path.splitext(lower_name)
                            if ext not in ALL_TARGET_EXTS:
                                continue

                            rel_path = os.path.relpath(entry.path, base_str)
                            if ext in CYCLING_EXTS:
                                parent_rel = os.path.dirname(rel_path) or "."
                                local_cycling[parent_rel] += 1
                                continue

                            st = entry.stat(follow_symlinks=False)
                            if st.st_size == 0:
                                continue
                            pscore, phits = score_path(rel_path, name)
                            local_cands.append(
                                CandidateFile(
                                    path=entry.path,
                                    rel_path=rel_path,
                                    name=name,
                                    ext=ext,
                                    size=st.st_size,
                                    mtime=st.st_mtime,
                                    path_score=pscore,
                                    path_hits=phits,
                                )
                            )
                        except OSError:
                            local_errs += 1
            except OSError:
                local_errs += 1
            finally:
                with lock:
                    active_dirs -= 1
                    if local_dirs >= 50:
                        stats["dirs_scanned"] += local_dirs
                        stats["dirs_pruned"] += local_pruned
                        stats["files_seen"] += local_files
                        stats["errors"] += local_errs
                        local_dirs = local_pruned = local_files = local_errs = 0
                        if stats["dirs_scanned"] % 500 < 50:
                            elapsed = time.monotonic() - t0
                            print(
                                f"[Stage 1] {stats['dirs_scanned']:,} dirs, "
                                f"{stats['files_seen']:,} files ({elapsed:.1f}s)",
                                file=sys.stderr,
                                flush=True,
                            )
                    if active_dirs == 0:
                        done_event.set()
                        for _ in range(workers):
                            dir_queue.put(None)

        with lock:
            candidates.extend(local_cands)
            for k, v in local_cycling.items():
                cycling_by_dir[k] += v
            stats["dirs_scanned"] += local_dirs
            stats["dirs_pruned"] += local_pruned
            stats["files_seen"] += local_files
            stats["errors"] += local_errs

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    return candidates, dict(cycling_by_dir), stats


def sniff_text(path: str, size: int) -> tuple[str, str]:
    """Read head (4 KB) + tail (2 KB) of text/csv/log file."""
    head_bytes = b""
    tail_bytes = b""
    with open(path, "rb") as f:
        head_bytes = f.read(4096)
        if size > 6144:
            try:
                f.seek(max(0, size - 2048))
                tail_bytes = f.read(2048)
            except OSError:
                pass
    head_text = head_bytes.decode("utf-8", errors="ignore")
    tail_text = tail_bytes.decode("utf-8", errors="ignore")
    # Build compact preview from first 3 non-empty lines
    lines = [ln.strip() for ln in head_text.splitlines() if ln.strip()][:3]
    preview = " | ".join(lines)[:220]
    combined = head_text + ("\n---TAIL---\n" + tail_text if tail_text else "")
    return combined, preview


def sniff_xlsx(path: str) -> tuple[str, str, list[str]]:
    """Inspect sheet names and sharedStrings of an .xlsx/.xlsm without openpyxl."""
    sheets: list[str] = []
    strings: list[str] = []
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        if "xl/workbook.xml" in names:
            data = zf.read("xl/workbook.xml")
            try:
                root = ET.fromstring(data)
                for elem in root.iter():
                    if elem.tag.endswith("}sheet") or elem.tag == "sheet":
                        sname = elem.attrib.get("name")
                        if sname:
                            sheets.append(sname)
            except ET.ParseError:
                pass

        if "xl/sharedStrings.xml" in names:
            with zf.open("xl/sharedStrings.xml") as sf:
                raw = sf.read(512 * 1024)
            # Extract text between <t ...>...</t> tags rapidly
            raw_text = raw.decode("utf-8", errors="ignore")
            for m in re.finditer(r"<t(?:\s[^>]*)?>([^<]{1,120})</t>", raw_text):
                s = m.group(1).strip()
                if s:
                    strings.append(s)
                    if len(strings) >= 400:
                        break
        else:
            # Some spreadsheets store inline strings in sheet1.xml
            for candidate_sheet in ("xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"):
                if candidate_sheet in names:
                    with zf.open(candidate_sheet) as sf:
                        raw = sf.read(128 * 1024).decode("utf-8", errors="ignore")
                    for m in re.finditer(r"<t(?:\s[^>]*)?>([^<]{1,120})</t>", raw):
                        s = m.group(1).strip()
                        if s:
                            strings.append(s)
                            if len(strings) >= 200:
                                break

    combined = " ".join(sheets) + "\n" + " ".join(strings)
    preview_parts = []
    if sheets:
        preview_parts.append("Sheets: " + ", ".join(sheets[:6]))
    if strings:
        preview_parts.append("Labels: " + ", ".join(strings[:12]))
    preview = " | ".join(preview_parts)[:220]
    return combined, preview, sheets


def sniff_xls_or_ods(path: str, ext: str) -> tuple[str, str, list[str]]:
    if ext == ".ods":
        with zipfile.ZipFile(path, "r") as zf:
            if "content.xml" in zf.namelist():
                with zf.open("content.xml") as cf:
                    raw = cf.read(256 * 1024).decode("utf-8", errors="ignore")
                texts = re.findall(r"<text:p[^>]*>([^<]{1,100})</text:p>", raw)[:300]
                combined = " ".join(texts)
                preview = "Labels: " + ", ".join(texts[:12])
                return combined, preview[:220], []
        return "", "", []

    # Legacy .xls (OLE2 binary): extract ASCII + UTF-16LE strings from first 256 KB
    with open(path, "rb") as f:
        raw = f.read(256 * 1024)
    ascii_hits = [m.group(0).decode("ascii", errors="ignore").strip() for m in ASCII_STR_RE.finditer(raw)]
    utf16_hits = [m.group(0).decode("utf-16le", errors="ignore").strip() for m in UTF16_STR_RE.finditer(raw)]
    # Deduplicate preserving order
    seen: set[str] = set()
    uniq: list[str] = []
    for s in ascii_hits + utf16_hits:
        if len(s) >= 3 and s not in seen and not s.startswith(("Root Entry", "Workbook", "SummaryInformation")):
            seen.add(s)
            uniq.append(s)
            if len(uniq) >= 500:
                break
    combined = " ".join(uniq)
    preview = "Strings: " + ", ".join(uniq[:12])
    return combined, preview[:220], []


def sniff_zip(path: str) -> tuple[list[str], str]:
    matches: list[str] = []
    with zipfile.ZipFile(path, "r") as zf:
        for name in zf.namelist():
            lower = name.lower()
            _, ext = os.path.splitext(lower)
            if ext in (TEXT_EXTS | XLSX_EXTS | XLS_EXTS | CYCLING_EXTS):
                ps, _ = score_path(name, os.path.basename(name))
                if ps > 0 or ext in (".csv", ".xlsx", ".xls", ".fit"):
                    matches.append(name)
                    if len(matches) >= 50:
                        break
    preview = f"Zip members ({len(matches)} matching): " + ", ".join(matches[:6])
    return matches, preview[:220]


def score_content(text: str) -> tuple[int, list[str], list[str]]:
    strong_hits: list[str] = []
    domain_hits: list[str] = []
    score = 0
    for key, pat in STRONG_CONTENT_PATTERNS:
        if pat.search(text):
            strong_hits.append(key)
            score += 15
    for key, pat in DOMAIN_CONTENT_PATTERNS:
        if pat.search(text):
            domain_hits.append(key)
            score += 4
    return score, strong_hits, domain_hits


def categorize(
    cand: CandidateFile,
    strong_hits: list[str],
    domain_hits: list[str],
    zip_matches: list[str],
) -> str:
    if cand.ext in ARCHIVE_EXTS:
        return "archive_candidate"

    all_keys = set(strong_hits) | set(domain_hits) | set(cand.path_hits)
    lname = cand.name.lower()

    if (
        (lname.startswith("irt_") and cand.ext == ".csv")
        or ("firmwarerev" in all_keys)
        or ("gapoffset" in all_keys)
        or ("irt_prefix" in strong_hits and cand.ext in TEXT_EXTS)
    ):
        return "irt_csv_log"

    has_thermal = bool(all_keys & THERMAL_KEYS)
    has_physics = bool(all_keys & PHYSICS_KEYS)
    if has_thermal and has_physics:
        return "thermal_heat_data"

    if (
        ("powermeterwatts" in all_keys or "targetdata" in all_keys)
        or (
            ("servo" in all_keys or "servoposition" in all_keys)
            and bool(all_keys & {"watts", "power", "speed", "mph_mps"})
            and cand.ext in TEXT_EXTS
        )
    ):
        return "ride_trace_with_servo"

    if bool(all_keys & CALIBRATION_KEYS) and bool(
        all_keys & {"watts", "power", "speed", "mph_mps", "force", "torque", "roller", "magnet", "servo"}
    ):
        return "calibration_power_curve"

    return "other_relevant"


def is_interesting_match(
    cand: CandidateFile,
    content_score: int,
    strong_hits: list[str],
    domain_hits: list[str],
    zip_matches: list[str],
) -> bool:
    if cand.ext in ARCHIVE_EXTS:
        return bool(zip_matches) and (cand.path_score >= 10 or len(zip_matches) >= 2)

    # Any strong IRT content signature is an immediate hit
    if strong_hits:
        return True

    all_domain = set(domain_hits)
    # Require a meaningful physics/cycling/thermal combination to suppress false positives
    if len(all_domain) >= 2:
        if all_domain & {"servo", "magnet", "flywheel", "roller", "drum", "eddy", "drag", "rr"}:
            return True
        if (all_domain & THERMAL_KEYS) and (all_domain & {"watts", "power", "speed", "resistance", "calibrate"}):
            return True
        if (all_domain & {"watts", "power"}) and (all_domain & {"speed", "mph_mps", "rpm_cadence", "torque", "force", "resistance"}):
            return True
        if cand.path_score >= 10 and len(all_domain) >= 2:
            return True

    # Strong path match (e.g., inside an IRT / e-Motion / InsideRide folder) with at least 1 domain hit
    if cand.path_score >= 15 and (len(all_domain) >= 1 or cand.ext in (XLSX_EXTS | XLS_EXTS | {".csv"})):
        return True

    return False


def sniff_one(cand: CandidateFile) -> MatchedFile | None:
    try:
        sheets: list[str] = []
        zip_matches: list[str] = []
        content_score = 0
        strong_hits: list[str] = []
        domain_hits: list[str] = []
        preview = ""

        if cand.ext in TEXT_EXTS:
            text, preview = sniff_text(cand.path, cand.size)
            content_score, strong_hits, domain_hits = score_content(text)
        elif cand.ext in XLSX_EXTS:
            text, preview, sheets = sniff_xlsx(cand.path)
            content_score, strong_hits, domain_hits = score_content(text)
        elif cand.ext in XLS_EXTS:
            text, preview, sheets = sniff_xls_or_ods(cand.path, cand.ext)
            content_score, strong_hits, domain_hits = score_content(text)
        elif cand.ext in ARCHIVE_EXTS:
            # Avoid huge >200MB zips unless path_score is very high
            if cand.size > 200 * 1024 * 1024 and cand.path_score < 15:
                return None
            zip_matches, preview = sniff_zip(cand.path)
            content_score = min(40, len(zip_matches) * 5)

        if not is_interesting_match(cand, content_score, strong_hits, domain_hits, zip_matches):
            return None

        # Mild age boost for 2011-2019 (target 10-13 year window)
        mtime_dt = dt.datetime.fromtimestamp(cand.mtime)
        age_bonus = 5 if 2011 <= mtime_dt.year <= 2019 else 0
        cat = categorize(cand, strong_hits, domain_hits, zip_matches)
        return MatchedFile(
            path=cand.path,
            rel_path=cand.rel_path,
            name=cand.name,
            ext=cand.ext,
            size=cand.size,
            mtime_iso=mtime_dt.strftime("%Y-%m-%d"),
            category=cat,
            total_score=cand.path_score + content_score + age_bonus,
            path_score=cand.path_score,
            content_score=content_score,
            path_hits=cand.path_hits,
            strong_content_hits=strong_hits,
            domain_content_hits=domain_hits,
            preview=preview,
            sheets=sheets,
            zip_matches=zip_matches,
        )
    except Exception:
        return None


def deduplicate(matches: list[MatchedFile]) -> list[MatchedFile]:
    """Group exact (lowercase_name, size) duplicates across backup folders."""
    groups: dict[tuple[str, int], list[MatchedFile]] = defaultdict(list)
    for m in matches:
        groups[(m.name.lower(), m.size)].append(m)

    deduped: list[MatchedFile] = []
    for _, items in groups.items():
        # Prefer non-Backup or shortest rel_path, highest score
        items.sort(
            key=lambda x: (
                1 if x.rel_path.lower().startswith("backup") else 0,
                -x.total_score,
                len(x.rel_path),
            )
        )
        primary = items[0]
        primary.duplicates = [x.rel_path for x in items[1:]]
        deduped.append(primary)

    deduped.sort(key=lambda x: (-x.total_score, x.rel_path))
    return deduped


def write_markdown_report(
    out_md: Path,
    root: Path,
    walk_stats: dict[str, int],
    sniff_count: int,
    elapsed_s: float,
    matches: list[MatchedFile],
    cycling_by_dir: dict[str, int],
) -> None:
    by_cat: dict[str, list[MatchedFile]] = defaultdict(list)
    for m in matches:
        by_cat[m.category].append(m)

    cat_order = [
        ("irt_csv_log", "IRT CSV Ride & Calibration Logs"),
        ("thermal_heat_data", "Heat / Thermal / Temperature Spreadsheets & Logs"),
        ("ride_trace_with_servo", "Ride Traces with Servo / Power Data"),
        ("calibration_power_curve", "Power Curve / Magnet / Coastdown Calibration Files"),
        ("archive_candidate", "Candidate ZIP Archives"),
        ("other_relevant", "Other Relevant Cycling / Power Files"),
    ]

    lines: list[str] = []
    lines.append("# Historical Inside Ride (IRT) Data Inventory\n")
    lines.append(f"- **Root scanned:** `{root}`")
    lines.append(
        f"- **Walk stats:** {walk_stats['dirs_scanned']:,} dirs scanned "
        f"({walk_stats['dirs_pruned']:,} pruned), {walk_stats['files_seen']:,} files seen, "
        f"{sniff_count:,} candidate files content-sniffed in {elapsed_s:.1f}s"
    )
    lines.append(f"- **Unique matches found:** {len(matches):,}\n")

    lines.append("## Summary by Category\n")
    lines.append("| Category | Unique Files | Total incl. Backup Duplicates |")
    lines.append("|---|---:|---:|")
    for key, label in cat_order:
        items = by_cat.get(key, [])
        tot = sum(1 + len(x.duplicates) for x in items)
        lines.append(f"| {label} | {len(items)} | {tot} |")
    lines.append("")

    for key, label in cat_order:
        items = by_cat.get(key, [])
        if not items:
            continue
        lines.append(f"## {label} ({len(items)})\n")
        for m in items[:80]:
            dup_note = f" *(+{len(m.duplicates)} dup)*" if m.duplicates else ""
            size_kb = m.size / 1024.0
            hits = ", ".join(m.strong_content_hits + m.domain_content_hits[:6])
            lines.append(
                f"- **[{m.name}](file://{m.path})** (`{m.rel_path}`) — "
                f"{m.mtime_iso}, {size_kb:.1f} KB, score {m.total_score}{dup_note}"
            )
            if hits:
                lines.append(f"  - Signals: `{hits}`")
            if m.preview:
                clean_prev = m.preview.replace("\n", " ").replace("`", "'")
                lines.append(f"  - Preview: `{clean_prev}`")
        if len(items) > 80:
            lines.append(f"\n*...and {len(items) - 80} more in `share_inventory.json`.*\n")
        lines.append("")

    if cycling_by_dir:
        total_fit = sum(cycling_by_dir.values())
        lines.append(f"## Cycling Activity Files (.fit/.tcx/.gpx/.pwx) — {total_fit:,} total\n")
        top_dirs = sorted(cycling_by_dir.items(), key=lambda kv: -kv[1])[:20]
        for d, c in top_dirs:
            lines.append(f"- `{d}`: {c:,} files")
        lines.append("")

    out_md.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Find historical IRT logs & heat data on ~/share")
    parser.add_argument("--root", type=Path, default=Path("/home/delormej/share"))
    parser.add_argument(
        "--subdirs",
        nargs="*",
        default=None,
        help="Optional relative subdirs under --root to scan instead of the entire --root",
    )
    parser.add_argument("--out-dir", type=Path, default=Path("irt/python/model_v2/output"))
    parser.add_argument("--workers", type=int, default=8, help="Concurrent SMB worker threads")
    parser.add_argument(
        "--max-tier-b",
        type=int,
        default=3000,
        help="Max generically named spreadsheets/CSVs (path_score==0) to content-sniff",
    )
    args = parser.parse_args()

    t0 = time.monotonic()
    scan_roots = [args.root / sd for sd in args.subdirs] if args.subdirs else [args.root]
    print(
        f"[Stage 1] Scanning {len(scan_roots)} root(s) under {args.root}...",
        file=sys.stderr,
        flush=True,
    )
    candidates, cycling_by_dir, walk_stats = stage1_walk(scan_roots, args.root, workers=args.workers)
    t1 = time.monotonic()
    print(
        f"[Stage 1 done in {t1 - t0:.1f}s] {walk_stats['dirs_scanned']:,} dirs, "
        f"{walk_stats['files_seen']:,} files, {len(candidates):,} target-ext candidates.",
        file=sys.stderr,
        flush=True,
    )

    # Select candidates for Stage 2 content sniffing:
    # Tier A: Any file with path_score > 0
    tier_a = [c for c in candidates if c.path_score > 0]
    # Tier B: Generically named .csv/.xlsx/.xlsm/.xls (path_score == 0), prioritizing 2011-2019
    tier_b = [
        c
        for c in candidates
        if c.path_score == 0 and c.ext in (".csv", ".xlsx", ".xlsm", ".xls")
    ]
    tier_b.sort(
        key=lambda c: (
            0 if 2011 <= dt.datetime.fromtimestamp(c.mtime).year <= 2019 else 1,
            -c.mtime,
        )
    )
    tier_b_selected = tier_b[: args.max_tier_b]
    to_sniff = tier_a + tier_b_selected

    print(
        f"[Stage 2] Sniffing {len(to_sniff):,} files "
        f"(Tier A path-matched: {len(tier_a):,}, Tier B generic csv/xls*: {len(tier_b_selected):,}/{len(tier_b):,})...",
        file=sys.stderr,
        flush=True,
    )

    raw_matches: list[MatchedFile] = []
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futures = [ex.submit(sniff_one, c) for c in to_sniff]
        for fut in concurrent.futures.as_completed(futures):
            done += 1
            res = fut.result()
            if res is not None:
                raw_matches.append(res)
            if done % 500 == 0 or done == len(to_sniff):
                print(
                    f"[Stage 2] Sniffed {done:,}/{len(to_sniff):,} -> {len(raw_matches):,} raw hits "
                    f"({time.monotonic() - t1:.1f}s)",
                    file=sys.stderr,
                    flush=True,
                )

    deduped = deduplicate(raw_matches)
    elapsed = time.monotonic() - t0

    args.out_dir.mkdir(parents=True, exist_ok=True)
    out_json = args.out_dir / "share_inventory.json"
    out_md = args.out_dir / "share_inventory.md"

    payload = {
        "root": str(args.root),
        "resolved_root": str(args.root.resolve()),
        "walk_stats": walk_stats,
        "candidates_total": len(candidates),
        "sniffed_total": len(to_sniff),
        "raw_matches_total": len(raw_matches),
        "unique_matches_total": len(deduped),
        "elapsed_seconds": round(elapsed, 2),
        "cycling_files_by_dir": cycling_by_dir,
        "matches": [asdict(m) for m in deduped],
    }
    out_json.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    write_markdown_report(out_md, args.root, walk_stats, len(to_sniff), elapsed, deduped, cycling_by_dir)

    print(
        f"[Done in {elapsed:.1f}s] {len(deduped):,} unique matches ({len(raw_matches):,} raw). "
        f"Wrote {out_md} and {out_json}",
        file=sys.stderr,
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
