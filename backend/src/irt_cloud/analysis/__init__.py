"""Phase 20 live analysis engine and Phase 12 hosted calibration API wrappers."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from irt_cli.model.models import EddyCurrentModel


def ensure_irt_cli_on_path() -> None:
    """Ensure ``cli/src`` is importable when ``irt_cli`` is not installed in site-packages."""
    if importlib.util.find_spec("irt_cli") is not None:
        return
    # backend/src/irt_cloud/analysis/__init__.py -> repo root is parents[4]
    repo_root = Path(__file__).resolve().parents[4]
    cli_src = repo_root / "cli" / "src"
    if cli_src.is_dir():
        cli_src_str = str(cli_src)
        if cli_src_str not in sys.path:
            sys.path.insert(0, cli_src_str)


def load_eddy_model(magnet_type: str = "large") -> "EddyCurrentModel":
    """Load an :class:`EddyCurrentModel` from ``irt_cli.model`` and ``fitted_params.json``.

    Supports ``"large"`` (``selected_with_thermal``) and ``"small"`` (``small_magnet``
    via :func:`irt_cli.model.models.get_magnet_spec`, inheriting base/thermal parameters).
    """
    ensure_irt_cli_on_path()
    from irt_cli.model import default_params_path
    from irt_cli.model.models import (
        ALPHA_AL,
        EddyCurrentModel,
        get_magnet_spec,
    )

    mt = (magnet_type or "large").strip().lower()
    if mt not in ("large", "small"):
        raise ValueError(f"Unsupported magnet_type {magnet_type!r}; expected 'large' or 'small'")

    params_path = default_params_path()
    data = json.loads(params_path.read_text(encoding="utf-8"))
    base = data["base"]
    sel = data["selected_with_thermal"]

    if mt == "large":
        spec = get_magnet_spec("large")
        lut_a = np.asarray(sel["lut_a"], dtype=float)
        v_pk0 = float(sel["v_pk0"])
    else:
        spec = get_magnet_spec("small")
        lut_a = np.asarray(spec.lut_a, dtype=float)
        v_pk0 = float(spec.v_pk0)

    return EddyCurrentModel(
        k_drag=float(base["k_drag"]),
        f_rr=float(base["f_rr"]),
        v_pk0=v_pk0,
        alpha=float(sel.get("alpha", 1.0)),
        lut_a=lut_a,
        m_eff=float(sel.get("m_eff", 11.181)),
        vel_filter_s=float(sel.get("vel_filter_s", 1.5)),
        max_res_pos=int(spec.max_res_pos),
        lut_step=int(spec.step),
        c_drum=float(sel["c_drum"]) if sel.get("c_drum") is not None else None,
        h0=float(sel["h0"]) if sel.get("h0") is not None else None,
        h1=float(sel["h1"]) if sel.get("h1") is not None else None,
        alpha_al=float(sel.get("alpha_al", ALPHA_AL)),
    )


from .calibration_api import analyze_calibration_bytes  # noqa: E402
from .live_phase20 import LivePhase20Analyzer, analyze_ride_jsonl_summary  # noqa: E402

__all__ = [
    "ensure_irt_cli_on_path",
    "load_eddy_model",
    "LivePhase20Analyzer",
    "analyze_ride_jsonl_summary",
    "analyze_calibration_bytes",
]
