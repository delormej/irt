"""Inside Ride e-Motion eddy-current, inertia, and thermal modeling package."""

from __future__ import annotations

import os
from pathlib import Path


def find_repo_root(start: Path | None = None) -> Path:
    """Locate the mono-repo root containing ``firmware/`` and ``cli/`` (or ``.git``)."""
    origin = (start or Path(__file__)).resolve()
    candidates = [origin, *origin.parents]
    for parent in candidates:
        if (parent / "firmware").is_dir() and (parent / "cli").is_dir():
            return parent
    for parent in candidates:
        if (parent / ".git").exists():
            return parent
    return Path.cwd()


def default_bench_data_dir() -> Path:
    """Default directory for 2026 bench & calibration logs."""
    override = os.environ.get("IRT_BENCH_DATA_DIR")
    if override:
        return Path(override)
    return find_repo_root() / "data" / "bench_2026"


def default_research_dir() -> Path:
    """Default directory for the 2014 historical research corpus."""
    override = os.environ.get("IRT_RESEARCH_DIR")
    if override:
        return Path(override)
    return find_repo_root() / "data" / "research"


def default_output_dir() -> Path:
    """Default directory for model-v2 research plots/reports (``plans/research/model-v2/``)."""
    return find_repo_root() / "plans" / "research" / "model-v2"


def default_params_path() -> Path:
    """Default path to bundled ``fitted_params.json`` inside ``irt_cli.model``."""
    return Path(__file__).resolve().parent / "fitted_params.json"


__all__ = [
    "find_repo_root",
    "default_bench_data_dir",
    "default_research_dir",
    "default_output_dir",
    "default_params_path",
]
