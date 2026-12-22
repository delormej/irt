"""Tests for Phase 13A dual-magnet specs, small-magnet LUT, and coastdown support."""

from __future__ import annotations

import dataclasses
import json

import pytest

np = pytest.importorskip("numpy")

from irt_cli.model import default_params_path
from irt_cli.model.models import (
    LUT_POSITIONS,
    MAGNET_SPECS,
    EddyCurrentModel,
    MagnetSpec,
    get_magnet_spec,
)

EXPECTED_LARGE_LUT_A10 = (
    5997, 5879, 5748, 5601, 5438, 5259, 5062, 4849, 4619, 4374, 4114,
    3843, 3563, 3277, 2989, 2702, 2420, 2146, 1885, 1638, 1408, 1197,
    1004,  832,  678,  543,  425,  323,  235,  161,   98,   45,    0,
)

EXPECTED_SMALL_LUT_A10 = (
    4000, 3947, 3881, 3800, 3701, 3582, 3440, 3274, 3084, 2870,
    2635, 2384, 2124, 1862, 1605, 1362, 1136,  934,  755,  601,
     471,  362,  272,  199,  140,   92,   54,   24,    0,
)

EXISTING_TOP_LEVEL_KEYS = {
    "base",
    "inertia",
    "eddy_smythe",
    "eddy_free",
    "selected_no_thermal",
    "selected_with_thermal",
    "thermal_soak",
    "filter_sweep",
    "bakeoff",
}


def test_fitted_params_small_magnet_provisional_parity():
    data = json.loads(default_params_path().read_text())
    assert EXISTING_TOP_LEVEL_KEYS.issubset(data.keys())
    assert "small_magnet_provisional" in data

    sm = data["small_magnet_provisional"]
    assert sm["magnet_type"] == "small"
    assert sm["max_res_pos"] == 900
    assert sm["min_res_pos"] == 1600
    assert sm["step"] == 25
    assert sm["v_pk0"] == pytest.approx(8.458)
    assert sm["target_time_mag_on_ms"] == 2230
    assert sm["logistic_params"] == [400.002, 1206.343, 102.083, 1.0]
    assert sm["lut_positions"] == list(range(900, 1601, 25))

    lut_a10 = sm["lut_a10"]
    assert len(lut_a10) == 29
    assert tuple(lut_a10) == EXPECTED_SMALL_LUT_A10
    assert lut_a10[-1] == 0
    assert all(a > b for a, b in zip(lut_a10, lut_a10[1:]))
    assert min(a - b for a, b in zip(lut_a10, lut_a10[1:])) == 24

    assert sm["lut_a"] == pytest.approx([v * 0.1 for v in lut_a10])
    assert isinstance(sm["source"], str) and "2014" in sm["source"]
    assert "Jennifer" in sm["source"]


def test_magnet_specs_and_get_magnet_spec():
    assert set(MAGNET_SPECS.keys()) == {"large", "small"}

    large = get_magnet_spec()
    assert isinstance(large, MagnetSpec)
    assert large == get_magnet_spec("large")
    assert large.magnet_type == "large"
    assert large.max_res_pos == 800
    assert large.min_res_pos == 1600
    assert large.step == 25
    assert large.v_pk0 == pytest.approx(7.195)
    assert large.target_time_mag_on_ms == 1830
    assert large.lut_a10 == EXPECTED_LARGE_LUT_A10
    assert len(large.lut_a10) == 33
    np.testing.assert_array_equal(large.lut_positions, LUT_POSITIONS)
    np.testing.assert_allclose(large.lut_a, [v * 0.1 for v in EXPECTED_LARGE_LUT_A10])

    small = get_magnet_spec("small")
    assert isinstance(small, MagnetSpec)
    assert small.magnet_type == "small"
    assert small.max_res_pos == 900
    assert small.min_res_pos == 1600
    assert small.step == 25
    assert small.v_pk0 == pytest.approx(8.458)
    assert small.target_time_mag_on_ms == 2230
    assert small.lut_a10 == EXPECTED_SMALL_LUT_A10
    assert len(small.lut_a10) == 29
    np.testing.assert_array_equal(small.lut_positions, np.arange(900, 1601, 25, dtype=float))
    np.testing.assert_allclose(small.lut_a, [v * 0.1 for v in EXPECTED_SMALL_LUT_A10])

    with pytest.raises(dataclasses.FrozenInstanceError):
        small.v_pk0 = 7.0  # type: ignore[misc]

    with pytest.raises(ValueError, match="magnet_type"):
        get_magnet_spec("medium")


def test_eddy_current_model_small_lut_saturation_and_interpolation():
    large = get_magnet_spec("large")
    m_large = EddyCurrentModel(
        k_drag=0.015728,
        f_rr=15.018,
        v_pk0=large.v_pk0,
        alpha=1.0,
        lut_a=large.lut_a,
    )
    assert m_large.max_res_pos == 800
    assert m_large.lut_step == 25
    np.testing.assert_array_equal(m_large.lut_positions, LUT_POSITIONS)
    assert float(m_large.a_of_x(np.array([800.0]))[0]) == pytest.approx(599.7)
    assert float(m_large.a_of_x(np.array([1600.0]))[0]) == 0.0

    small = get_magnet_spec("small")
    m_small = EddyCurrentModel(
        k_drag=0.015728,
        f_rr=15.018,
        v_pk0=small.v_pk0,
        alpha=1.0,
        lut_a=small.lut_a,
        max_res_pos=small.max_res_pos,
        lut_step=small.step,
    )
    assert len(m_small.lut_positions) == 29
    np.testing.assert_array_equal(m_small.lut_positions, small.lut_positions)

    # Flat saturation over 800..900 (and below 800)
    sat_positions = np.array([700.0, 800.0, 825.0, 850.0, 875.0, 899.0, 900.0])
    np.testing.assert_allclose(m_small.a_of_x(sat_positions), 400.0)

    # Exact knot values across 900..1600
    np.testing.assert_allclose(m_small.a_of_x(small.lut_positions), small.lut_a)

    # Midpoint linear interpolation across 900..1600
    midpoints = small.lut_positions[:-1] + 12.5
    expected_mid = 0.5 * (small.lut_a[:-1] + small.lut_a[1:])
    np.testing.assert_allclose(m_small.a_of_x(midpoints), expected_mid, atol=1e-12)

    # Zero at and above 1600
    np.testing.assert_array_equal(m_small.a_of_x(np.array([1600.0, 1650.0, 2000.0])), 0.0)


def test_estimate_k_gap_on_simulated_small_magnet_coastdown():
    pytest.importorskip("scipy")
    from irt_cli.model.analyze_coastdown import estimate_k_gap
    from irt_cli.model.ingest import CoastdownSegment

    small = get_magnet_spec("small")
    k_drag = 0.015728
    f_rr = 15.018
    m_eff = 11.181

    ref_model = EddyCurrentModel(
        k_drag=k_drag,
        f_rr=f_rr,
        v_pk0=small.v_pk0,
        alpha=1.0,
        lut_a=small.lut_a,
        m_eff=m_eff,
        max_res_pos=small.max_res_pos,
        lut_step=small.step,
    )

    def _simulate_coast(index: int, servo: int, true_k_gap: float, v0: float = 12.0) -> CoastdownSegment:
        sim_model = EddyCurrentModel(
            k_drag=k_drag,
            f_rr=f_rr,
            v_pk0=small.v_pk0,
            alpha=1.0,
            lut_a=small.lut_a,
            m_eff=m_eff,
            k_gap=true_k_gap,
            max_res_pos=small.max_res_pos,
            lut_step=small.step,
        )
        dt_sub = 0.005
        sample_every = 50  # 0.25 s samples
        t_vals = [0.0]
        v_vals = [v0]
        v = v0
        step_i = 0
        while v > 2.5 and step_i < 4000:
            p_tot = float(sim_model.power_base(np.array([v]))[0] + sim_model.power_mag(np.array([v]), np.array([float(servo)]))[0])
            dv = -(p_tot / (m_eff * v)) * dt_sub
            v = max(0.5, v + dv)
            step_i += 1
            if step_i % sample_every == 0:
                t_vals.append(step_i * dt_sub)
                v_vals.append(v)
        t_arr = np.asarray(t_vals, dtype=float)
        v_arr = np.asarray(v_vals, dtype=float)
        return CoastdownSegment(
            session="synthetic_small_mag",
            index=index,
            servo=servo,
            t=t_arr,
            t_abs=t_arr,
            speed_mps=v_arr,
            v_start_mph=float(v_arr[0] * 2.23693629),
            v_end_mph=float(v_arr[-1] * 2.23693629),
        )

    for true_k_gap in (1.0, 1.12):
        segs = [
            _simulate_coast(0, 1100, true_k_gap),
            _simulate_coast(1, 1000, true_k_gap),
        ]
        res = estimate_k_gap(segs, ref_model, m_eff=m_eff, k_drag=k_drag, f_rr=f_rr)
        assert res is not None
        assert res["n_segments"] == 2
        assert res["n_intervals"] >= 4
        assert res["k_gap_median"] == pytest.approx(true_k_gap, abs=0.01)
        assert res["k_gap_least_squares"] == pytest.approx(true_k_gap, abs=0.01)
        expected_steps = round((true_k_gap - 1.0) * 1000.0)
        assert abs(res["gap_offset_steps"] - expected_steps) <= 10
