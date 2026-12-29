"""Phase 12 hosted calibration API wrappers around ``irt_cli.model``."""

from __future__ import annotations

import json
import math
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple

import numpy as np

from ..schemas import CalibrationAnalyzeResponse, FirmwareRecommendedSettings
from . import ensure_irt_cli_on_path, load_eddy_model


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _json_sanitize(obj: Any) -> Any:
    """Recursively convert numpy scalars/arrays and non-finite floats into JSON-safe primitives."""
    if obj is None or isinstance(obj, (bool, str)):
        return obj
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        val = float(obj)
        return val if math.isfinite(val) else None
    if isinstance(obj, np.bool_):
        return bool(obj)
    if isinstance(obj, np.ndarray):
        return [_json_sanitize(x) for x in obj.tolist()]
    if isinstance(obj, Path):
        return str(obj)
    if isinstance(obj, dict):
        return {str(k): _json_sanitize(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_sanitize(x) for x in obj]
    return obj


def _sanitize_jsonl_bytes(data: bytes) -> Tuple[bytes, int]:
    """Drop blank or malformed JSONL lines so ``load_ant_jsonl`` won't abort on a bad line."""
    text = data.decode("utf-8", errors="replace")
    clean_lines: List[str] = []
    dropped = 0
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except (ValueError, TypeError):
            dropped += 1
            continue
        if not isinstance(obj, dict):
            dropped += 1
            continue
        clean_lines.append(stripped)
    return ("\n".join(clean_lines) + ("\n" if clean_lines else "")).encode("utf-8"), dropped


def _build_recommended_settings(
    coastdown_result: Dict[str, Any],
    ref_k_drag: float,
) -> FirmwareRecommendedSettings:
    bc = coastdown_result.get("base_from_mag_off_coasts") or None
    bp = coastdown_result.get("base_from_pm_warmup_windows") or None
    mi = coastdown_result.get("inertia_check") or None
    kg = coastdown_result.get("k_gap_from_mag_on_coasts") or None

    drag: Optional[float] = None
    rr: Optional[float] = None
    if isinstance(bc, dict):
        rr = _json_sanitize(bc.get("f_rr_1param_n"))
        if (bc.get("n_intervals") or 0) >= 12 and bc.get("k_drag_2param") is not None:
            drag = _json_sanitize(bc.get("k_drag_2param"))
        elif bc.get("f_rr_1param_k_drag_fixed") is not None:
            drag = _json_sanitize(bc.get("f_rr_1param_k_drag_fixed"))
        else:
            drag = _json_sanitize(ref_k_drag)
    elif isinstance(bp, dict):
        rr = _json_sanitize(bp.get("f_rr_1param_n"))
        if (bp.get("n_windows") or 0) >= 6 and bp.get("k_drag_2param") is not None:
            drag = _json_sanitize(bp.get("k_drag_2param"))
        else:
            drag = _json_sanitize(ref_k_drag)

    gap_offset: Optional[int] = None
    k_gap: Optional[float] = None
    if isinstance(kg, dict):
        raw_go = kg.get("gap_offset_steps")
        if raw_go is not None and isinstance(raw_go, (int, float, np.integer, np.floating)) and math.isfinite(float(raw_go)):
            gap_offset = int(round(float(raw_go)))
        k_gap = _json_sanitize(kg.get("k_gap_median"))

    m_eff: Optional[float] = None
    if isinstance(mi, dict):
        m_eff = _json_sanitize(mi.get("m_eff_joint_kg"))

    return FirmwareRecommendedSettings(
        drag=drag,
        rr=rr,
        gap_offset=gap_offset,
        k_gap=k_gap,
        m_eff=m_eff,
    )


def _run_full_eddy_fit(
    tmp_path: Path,
    ref_model: Any,
    warnings: List[str],
) -> Optional[Dict[str, Any]]:
    ensure_irt_cli_on_path()
    from irt_cli.model.analyze import fit_base_curve, fit_eddy_current
    from irt_cli.model.analyze_coastdown import load_session
    from irt_cli.model.ingest import extract_stable_windows

    sess = load_session(tmp_path)
    if len(sess.t) < 4 or not np.any(np.isfinite(sess.pm_watts)):
        warnings.append("Full eddy fit skipped: no external power meter data present.")
        return None
    dt_vals = np.diff(sess.t)
    if len(dt_vals) == 0 or float(np.median(dt_vals)) <= 0.0:
        warnings.append("Full eddy fit skipped: non-positive sample interval.")
        return None

    windows = extract_stable_windows(sess)
    mag_off_w = [w for w in windows if w.servo >= 1600]
    mag_on_w = [w for w in windows if w.servo < 1600]

    eddy_out: Dict[str, Any] = {
        "n_windows_total": int(len(windows)),
        "n_windows_mag_off": int(len(mag_off_w)),
        "n_windows_mag_on": int(len(mag_on_w)),
    }

    fit_k_drag = float(ref_model.k_drag)
    fit_f_rr = float(ref_model.f_rr)
    did_fit = False

    if len(mag_off_w) >= 3:
        try:
            k_drag, f_rr, rmse_w = fit_base_curve(windows, m_eff=float(ref_model.m_eff))
            if math.isfinite(k_drag) and math.isfinite(f_rr):
                fit_k_drag = float(k_drag)
                fit_f_rr = float(f_rr)
                eddy_out["base_fit"] = {
                    "k_drag": round(fit_k_drag, 6),
                    "f_rr_n": round(fit_f_rr, 4),
                    "rmse_w": round(float(rmse_w), 2),
                }
                did_fit = True
        except Exception as exc:
            warnings.append(f"Base curve fit from steady PM windows failed: {exc}")
    else:
        warnings.append(
            f"Insufficient Mag-OFF steady PM windows for base fit ({len(mag_off_w)} < 3)."
        )

    if len(mag_on_w) >= 3:
        try:
            eddy_res = fit_eddy_current(
                windows,
                k_drag=fit_k_drag,
                f_rr=fit_f_rr,
                m_eff=float(ref_model.m_eff),
                fixed_alpha=1.0,
            )
            eddy_out["eddy_smythe"] = _json_sanitize(eddy_res)
            did_fit = True
        except Exception as exc:
            warnings.append(f"Eddy-current fit from steady PM windows failed: {exc}")
    else:
        warnings.append(
            f"Insufficient Mag-ON steady PM windows for eddy fit ({len(mag_on_w)} < 3)."
        )

    if not did_fit:
        return None
    return _json_sanitize(eddy_out)


def analyze_calibration_bytes(
    data: bytes,
    filename: str,
    cal_id: str,
    storage_prefix: str,
    magnet_type: Optional[str] = "large",
    mode: str = "coastdown",
) -> CalibrationAnalyzeResponse:
    """Analyze raw calibration CSV or ANT+ JSONL bytes using ``irt_cli.model.analyze_coastdown``."""
    ensure_irt_cli_on_path()
    from irt_cli.model.analyze_coastdown import analyze_file

    mt_raw = (magnet_type or "large").strip().lower()
    if mt_raw not in ("large", "small"):
        raise ValueError(f"Unsupported magnet_type {magnet_type!r}; expected 'large' or 'small'")
    typed_mt: Literal["large", "small"] = "small" if mt_raw == "small" else "large"

    mode_raw = (mode or "coastdown").strip().lower()
    if mode_raw not in ("coastdown", "full"):
        raise ValueError(f"Unsupported mode {mode!r}; expected 'coastdown' or 'full'")
    typed_mode: Literal["coastdown", "full"] = "full" if mode_raw == "full" else "coastdown"

    suffix = Path(filename).suffix.lower()
    if suffix not in (".csv", ".jsonl"):
        raise ValueError(f"Unsupported calibration file extension {suffix!r}; expected .csv or .jsonl")

    warnings: List[str] = []
    payload = data
    if suffix == ".jsonl":
        payload, dropped = _sanitize_jsonl_bytes(data)
        if dropped > 0:
            warnings.append(f"Skipped {dropped} malformed or non-object JSONL line(s).")

    ref_model = load_eddy_model(typed_mt)
    coastdown_sanitized: Dict[str, Any] = {}
    eddy_fit: Optional[Dict[str, Any]] = None
    recommended = FirmwareRecommendedSettings()

    with tempfile.NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
        tmp.write(payload)
        tmp.flush()
        tmp_path = Path(tmp.name)

        try:
            raw_result = analyze_file(tmp_path, ref_model=ref_model)
            coastdown_sanitized = _json_sanitize(raw_result)
            # Replace temp filename with the caller-provided source name
            coastdown_sanitized["file"] = filename

            coasts = coastdown_sanitized.get("coastdowns") or []
            if not coasts:
                warnings.append("No coastdown segments detected in calibration file.")
            else:
                if coastdown_sanitized.get("base_from_mag_off_coasts") is None:
                    warnings.append("Insufficient Mag-OFF coastdown intervals to fit base resistance.")
                if coastdown_sanitized.get("k_gap_from_mag_on_coasts") is None:
                    warnings.append("Insufficient Mag-ON coastdown intervals to estimate k_gap / gap_offset.")

            recommended = _build_recommended_settings(coastdown_sanitized, float(ref_model.k_drag))

            if typed_mode == "full":
                if coastdown_sanitized.get("has_external_pm"):
                    eddy_fit = _run_full_eddy_fit(tmp_path, ref_model=ref_model, warnings=warnings)
                else:
                    warnings.append("Full mode requested but no external power meter data was found.")
        except (ValueError, KeyError, IndexError, ZeroDivisionError, json.JSONDecodeError) as exc:
            warnings.append(f"Calibration analysis could not complete: {exc}")

    return CalibrationAnalyzeResponse(
        cal_id=cal_id,
        created_at=_utc_now_iso(),
        source_name=filename,
        mode=typed_mode,
        magnet_type=typed_mt,
        storage_prefix=storage_prefix,
        recommended_settings=recommended,
        coastdown=coastdown_sanitized,
        eddy_fit=eddy_fit,
        warnings=warnings,
    )
