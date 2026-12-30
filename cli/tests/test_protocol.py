"""Unit tests for IRT ANT+ FE-C protocol encoding and decoding."""

import math

import pytest

from irt_cli.ant_transport import AntStickError
from irt_cli.cli import _format_mag_cal, build_parser, main
from irt_cli.protocol import (
    ANT_CHANNEL_BIKE_SPEED_MASK,
    ANT_CHANNEL_REMOTE_CTRL_MASK,
    IRT_CMD_BLINK_LED,
    IRT_CMD_SET_PARAMETER,
    IRT_CMD_SET_SERVO,
    IRT_CMD_TOGGLE_BG_SCAN,
    IRT_SUBPAGE_ANT_CHANNELS,
    IRT_SUBPAGE_BLE_CPS,
    IRT_SUBPAGE_CHARGER,
    IRT_SUBPAGE_GAP_OFFSET,
    IRT_SUBPAGE_MAGNET_TYPE,
    IRT_SUBPAGE_PAUSE,
    IRT_SUBPAGE_SLEEP,
    IRT_MSG_SUBPAGE_ANT_ERG_DIAG,
    IRT_MSG_SUBPAGE_RAW_STREAM,
    MIN_ANT_CHANNELS_FW,
    MIN_BLE_CPS_FW,
    MIN_GLOBAL_PAUSE_FW,
    PAGE_BASIC_RESISTANCE,
    PAGE_COMMAND_STATUS,
    PAGE_FE_CAPABILITIES,
    PAGE_GENERAL_FE_DATA,
    PAGE_IRT_ERG_ACTUATION,
    PAGE_IRT_ERG_DIAG,
    PAGE_IRT_EXTRA_INFO,
    PAGE_IRT_MAG_CAL,
    PAGE_IRT_RAW_ACCEL,
    PAGE_IRT_RAW_TICKS,
    PAGE_IRT_SETTINGS,
    PAGE_IRT_SPECIFIC,
    PAGE_PRODUCT_INFO,
    PAGE_REQUEST_DATA,
    PAGE_SPECIFIC_TRAINER_DATA,
    PAGE_TARGET_POWER,
    PAGE_TRACK_RESISTANCE,
    PAGE_TRAINER_TORQUE,
    PAGE_WIND_RESISTANCE,
    SETTING_ANT_BIKE_SPEED_BIT,
    SETTING_ANT_CTRL_BIT,
    SETTING_ANT_ERG_DIAG_ENABLED,
    SETTING_BLE_CPS_BIT,
    AntChannelConfig,
    FeCapabilities,
    IrtErgActuation,
    IrtErgDiag,
    IrtMagCal,
    IrtRawAccelF9,
    IrtRawTicksF8,
    ProductInfo,
    TrackResistance,
    TrainerTorqueData,
    WindResistance,
    decode_ant_channels_from_settings,
    decode_ble_cps_from_settings,
    decode_command_status,
    decode_fe_capabilities,
    decode_general_fe_data,
    decode_irt_erg_actuation,
    decode_irt_erg_diag,
    decode_irt_extra_info,
    decode_irt_mag_cal,
    decode_irt_raw_accel_f9,
    decode_irt_raw_ticks_f8,
    decode_irt_settings,
    decode_product_info,
    decode_specific_trainer_data,
    decode_target_power,
    decode_track_resistance,
    decode_trainer_torque,
    decode_wind_resistance,
    encode_ant_erg_diag_cmd,
    encode_basic_resistance,
    encode_blink_led,
    encode_device_sleep,
    encode_pause_control,
    encode_raw_stream_cmd,
    encode_request_data_page,
    encode_set_ant_channels,
    encode_set_ble_cps,
    encode_set_gap_offset,
    encode_set_magnet_type,
    encode_set_servo_position,
    encode_target_power,
    encode_toggle_bg_scan,
    encode_toggle_charger,
    encode_track_resistance,
    encode_wind_resistance,
    is_fw_at_least,
)


def test_encode_set_servo_position():
    # Position 1200 = 0x04B0 -> LSB 0xB0, MSB 0x04
    payload = encode_set_servo_position(1200)
    assert payload == [PAGE_IRT_SPECIFIC, IRT_CMD_SET_SERVO, 0xFF, 0xB0, 0x04, 0xFF, 0xFF, 0xFF]


def test_encode_set_servo_position_bounds():
    with pytest.raises(ValueError):
        encode_set_servo_position(-1)
    with pytest.raises(ValueError):
        encode_set_servo_position(65536)


def test_encode_blink_led():
    assert encode_blink_led() == [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_BLINK_LED,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def test_decode_irt_extra_info():
    # servo_position = 1500 (0x05DC)
    # target = 250 (0x00FA), resistance_mode = 2 (0b10 << 6 = 0x80)
    # flywheel_revs = 1025 (0x0401)
    # temperature = 32, power_meter_connected = True (0x80 | 32 = 0xA0)
    raw = [PAGE_IRT_EXTRA_INFO, 0xDC, 0x05, 0xFA, 0x80, 0x01, 0x04, 0xA0]
    info = decode_irt_extra_info(raw)
    assert info.servo_position == 1500
    assert info.target == 250
    assert info.resistance_mode == 2
    assert info.flywheel_revs == 1025
    assert info.temperature == 32
    assert info.power_meter_connected is True


def test_decode_irt_extra_info_rejects_legacy_page_0x24():
    raw = [0x24, 0xD0, 0x07, 0x00, 0x40, 0x00, 0x00, 0x15]
    with pytest.raises(ValueError):
        decode_irt_extra_info(raw)


def test_encode_set_gap_offset():
    assert encode_set_gap_offset(0) == [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_GAP_OFFSET,
        0x00,
        0x00,
        0xFF,
        0xFF,
        0xFF,
    ]
    assert encode_set_gap_offset(100) == [0xF0, 0x67, 0x20, 0x64, 0x00, 0xFF, 0xFF, 0xFF]
    assert encode_set_gap_offset(-50) == [0xF0, 0x67, 0x20, 0xCE, 0xFF, 0xFF, 0xFF, 0xFF]
    with pytest.raises(ValueError):
        encode_set_gap_offset(-751)
    with pytest.raises(ValueError):
        encode_set_gap_offset(1501)


def test_decode_irt_extra_info_wrong_page():
    with pytest.raises(ValueError):
        decode_irt_extra_info([0x10, 0, 0, 0, 0, 0, 0, 0])


def test_decode_general_fe_data():
    # speed = 8.500 m/s -> 8500 = 0x2134
    raw = [PAGE_GENERAL_FE_DATA, 0x19, 40, 12, 0x34, 0x21, 0xFF, 0x30]
    fe = decode_general_fe_data(raw)
    assert fe.elapsed_time_raw == 40
    assert fe.distance_raw == 12
    assert fe.speed_mps == pytest.approx(8.5)


def test_decode_specific_trainer_data():
    # instant_power = 260W = 0x104 -> byte5=0x04, byte6 low nibble=0x01
    raw = [PAGE_SPECIFIC_TRAINER_DATA, 7, 85, 0x20, 0x03, 0x04, 0x01, 0x30]
    td = decode_specific_trainer_data(raw)
    assert td.event_count == 7
    assert td.accumulated_power_raw == 0x0320
    assert td.instant_power_w == 260


def test_decode_command_status():
    raw = [PAGE_COMMAND_STATUS, PAGE_IRT_SPECIFIC, 1, 0, 0xFF, 0xFF, 0xFF, 0xFF]
    cs = decode_command_status(raw)
    assert cs.last_command == PAGE_IRT_SPECIFIC
    assert cs.sequence == 1
    assert cs.status_name == "PASS"


def test_decode_irt_settings():
    raw = [PAGE_IRT_SETTINGS, 0xE8, 0x03, 0x04, 0x00, 0x90, 0x01, 0x05]
    s = decode_irt_settings(raw)
    assert s.drag == pytest.approx(0.001)
    assert s.rr == pytest.approx(0.004)
    assert s.servo_offset == 400
    assert s.settings_flags == 0x05


def test_encode_basic_resistance_and_target_power():
    assert encode_basic_resistance(50.0) == [
        PAGE_BASIC_RESISTANCE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        100,
    ]
    # 200W * 4 = 800 = 0x0320
    assert encode_target_power(200.0) == [
        PAGE_TARGET_POWER,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0x20,
        0x03,
    ]


def test_encode_request_data_page():
    assert encode_request_data_page(PAGE_COMMAND_STATUS) == [
        PAGE_REQUEST_DATA,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0x80,
        PAGE_COMMAND_STATUS,
        0x01,
    ]


def test_decode_irt_mag_cal_golden_vectors():
    assert PAGE_IRT_MAG_CAL == 0xF5

    # GV-1: Default nominal (legacy v_pk0 bytes 4–5 ignored)
    gv1 = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF])
    assert gv1 == IrtMagCal(
        gap_offset=0,
        k_gap=1.0,
        uninitialized=False,
        version=2,
        drum_delta_t_c=pytest.approx(0.0),
    )

    # GV-1b: Reserved 0xFFFF in bytes 4–5 (FW >= 2.9.4) decodes identically
    gv1_reserved = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0xFF, 0xFF, 0x00, 0xFF])
    assert gv1_reserved == gv1

    # GV-2: Positive + warm drum
    gv2 = decode_irt_mag_cal([0xF5, 0x78, 0x00, 0x02, 0x1B, 0x1C, 0x1E, 0xFF])
    assert gv2 == IrtMagCal(
        gap_offset=120,
        k_gap=pytest.approx(1.120),
        uninitialized=False,
        version=2,
        drum_delta_t_c=pytest.approx(15.0),
    )

    # GV-3: Negative calibrated
    gv3 = decode_irt_mag_cal([0xF5, 0xCE, 0xFF, 0x02, 0x1B, 0x1C, 0x00, 0xFF])
    assert gv3 == IrtMagCal(
        gap_offset=-50,
        k_gap=pytest.approx(0.950),
        uninitialized=False,
        version=2,
        drum_delta_t_c=pytest.approx(0.0),
    )

    # GV-4: Uninitialized / invalid
    gv4 = decode_irt_mag_cal([0xF5, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF])
    assert gv4 == IrtMagCal(
        gap_offset=-1,
        k_gap=1.0,
        uninitialized=True,
        version=None,
        drum_delta_t_c=None,
    )


def test_decode_irt_mag_cal_clamping_and_errors():
    # -900 -> 1.0 - 0.9 = 0.1 -> clamped to 0.25 (-900 & 0xFFFF = 0xFC7C)
    low = decode_irt_mag_cal([0xF5, 0x7C, 0xFC, 0x02, 0x1B, 0x1C, 0x00, 0xFF])
    assert low.gap_offset == -900
    assert low.k_gap == pytest.approx(0.25)
    assert low.uninitialized is False

    # +2000 -> 1.0 + 2.0 = 3.0 -> clamped to 2.50 (2000 = 0x07D0)
    high = decode_irt_mag_cal([0xF5, 0xD0, 0x07, 0x02, 0x1B, 0x1C, 0x00, 0xFF])
    assert high.gap_offset == 2000
    assert high.k_gap == pytest.approx(2.50)
    assert high.uninitialized is False

    # Short payload raises ValueError
    with pytest.raises(ValueError, match="at least 8 bytes"):
        decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00])

    # Wrong page raises ValueError
    with pytest.raises(ValueError, match="0xF5"):
        decode_irt_mag_cal([0xF4, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF])


def test_encode_set_gap_offset_rejects_minus_one():
    with pytest.raises(ValueError, match="reserved"):
        encode_set_gap_offset(-1)
    with pytest.raises(ValueError):
        encode_set_gap_offset(True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        encode_set_gap_offset(False)  # type: ignore[arg-type]
    # Adjacent valid values still encode cleanly
    assert encode_set_gap_offset(-2) == [0xF0, 0x67, 0x20, 0xFE, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_set_gap_offset(-750) == [0xF0, 0x67, 0x20, 0x12, 0xFD, 0xFF, 0xFF, 0xFF]
    assert encode_set_gap_offset(1500) == [0xF0, 0x67, 0x20, 0xDC, 0x05, 0xFF, 0xFF, 0xFF]


def test_format_mag_cal():
    cal = decode_irt_mag_cal([0xF5, 0x78, 0x00, 0x02, 0xFF, 0xFF, 0x1E, 0xFF])
    text = _format_mag_cal(cal)
    assert "gap_offset=+120" in text
    assert "k_gap=1.120" in text
    assert "uninitialized=no" in text
    assert "version=2" in text
    assert "v_pk0_mps" not in text
    assert "drum_delta_t_c=15.0 C" in text

    uninit = decode_irt_mag_cal([0xF5, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF])
    uninit_text = _format_mag_cal(uninit)
    assert "gap_offset=-1" in uninit_text
    assert "k_gap=1.000" in uninit_text
    assert "uninitialized=yes" in uninit_text
    assert "version=n/a" in uninit_text
    assert "v_pk0_mps" not in uninit_text
    assert "drum_delta_t_c=n/a" in uninit_text


def test_cli_mag_cal_parser(monkeypatch, capsys):
    parser = build_parser()

    args_read = parser.parse_args(["mag-cal"])
    assert args_read.command == "mag-cal"
    assert args_read.set is None
    assert args_read.no_verify is False
    assert args_read.device_id == 0
    assert args_read.timeout == 10.0

    args_write = parser.parse_args(["mag-cal", "--set", "120", "--device-id", "42", "--timeout", "3.5"])
    assert args_write.command == "mag-cal"
    assert args_write.set == 120
    assert args_write.no_verify is False
    assert args_write.device_id == 42
    assert args_write.timeout == 3.5

    args_neg = parser.parse_args(["mag-cal", "--set", "-50", "--no-verify"])
    assert args_neg.command == "mag-cal"
    assert args_neg.set == -50
    assert args_neg.no_verify is True

    # Ensure --set -1 fails with exit code 2 without ever touching USB hardware
    def _forbid_usb(*_args, **_kwargs):
        raise AssertionError("IrtFecClient must not be opened for invalid gap_offset")

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _forbid_usb)
    rc = main(["mag-cal", "--set", "-1"])
    assert rc == 2
    err = capsys.readouterr().err
    assert "reserved" in err

    rc_oob = main(["mag-cal", "--set", "1501"])
    assert rc_oob == 2


def test_cli_mag_cal_read_and_write_flows(monkeypatch, capsys):
    sent_payloads: list[list[int]] = []
    response_pages: list[list[int]] = []

    class _FakeFecClient:
        def __init__(self, device_id=0, on_page=None):
            self.device_id = device_id
            self.on_page = on_page

        def __enter__(self):
            # Simulate immediate channel lock with a normal FE-C broadcast page
            if self.on_page is not None:
                self.on_page([PAGE_GENERAL_FE_DATA, 0x19, 0, 0, 0, 0, 0xFF, 0x30])
            return self

        def __exit__(self, exc_type, exc, tb):
            return None

        def send_acknowledged(self, payload, retries=5):
            sent_payloads.append(list(payload))
            if payload[0] == PAGE_REQUEST_DATA and payload[6] == PAGE_IRT_MAG_CAL:
                for page in response_pages:
                    if self.on_page is not None:
                        self.on_page(page)

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _FakeFecClient)
    monkeypatch.setattr("irt_cli.cli.time.sleep", lambda _s: None)

    # 1. Read mode success (GV-2)
    sent_payloads.clear()
    response_pages[:] = [[0xF5, 0x78, 0x00, 0x02, 0x1B, 0x1C, 0x1E, 0xFF]]
    rc = main(["mag-cal", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [encode_request_data_page(PAGE_IRT_MAG_CAL)]
    out = capsys.readouterr().out
    assert "gap_offset=+120" in out
    assert "k_gap=1.120" in out

    # 2. Read mode timeout on legacy FW <= 2.1.3
    sent_payloads.clear()
    response_pages.clear()
    rc = main(["mag-cal", "--timeout", "0.05"])
    assert rc == 1
    err = capsys.readouterr().err
    assert "2.1.4" in err
    assert "2.1.3" in err

    # 3. Write mode + verify success
    sent_payloads.clear()
    response_pages[:] = [[0xF5, 0xCE, 0xFF, 0x02, 0x1B, 0x1C, 0x00, 0xFF]]
    rc = main(["mag-cal", "--set", "-50", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [
        encode_set_gap_offset(-50),
        encode_request_data_page(PAGE_IRT_MAG_CAL),
    ]
    out = capsys.readouterr().out
    assert "gap_offset=-50" in out

    # 4. Write mode + --no-verify skips 0xF5 request
    sent_payloads.clear()
    response_pages.clear()
    rc = main(["mag-cal", "--set", "120", "--no-verify", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [encode_set_gap_offset(120)]
    capsys.readouterr()

    # 5. Write mode + verify timeout on legacy FW <= 2.1.3 warns cleanly
    sent_payloads.clear()
    response_pages.clear()
    rc = main(["mag-cal", "--set", "120", "--timeout", "0.05"])
    assert rc == 0
    err = capsys.readouterr().err
    assert "2.1.4" in err

    # 6. Write mode + verify mismatch returns 1
    sent_payloads.clear()
    response_pages[:] = [[0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF]]
    rc = main(["mag-cal", "--set", "120", "--timeout", "0.05"])
    assert rc == 1
    err = capsys.readouterr().err
    assert "does not match" in err


def test_phase9_protocol_constants():
    assert PAGE_WIND_RESISTANCE == 0x32
    assert PAGE_TRACK_RESISTANCE == 0x33
    assert PAGE_FE_CAPABILITIES == 0x36
    assert PAGE_COMMAND_STATUS == 0x47
    assert IRT_CMD_TOGGLE_BG_SCAN == 0x65
    assert IRT_SUBPAGE_CHARGER == 21
    assert IRT_SUBPAGE_SLEEP == 27


def test_wind_resistance_golden_vectors_gv1_to_gv4():
    # GV-1: Nominal Solo
    gv1_bytes = [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0x33, 0x7F, 0x64]
    assert encode_wind_resistance(0.51, 0, 1.00) == gv1_bytes
    assert decode_wind_resistance(gv1_bytes) == WindResistance(
        wind_coeff_kg_per_m=0.51,
        wind_speed_kmh=0,
        drafting_factor=1.0,
    )

    # GV-2: Zero Coeff + Headwind + Pack
    gv2_bytes = [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x93, 0x41]
    assert encode_wind_resistance(0.00, 20, 0.65) == gv2_bytes
    assert decode_wind_resistance(gv2_bytes) == WindResistance(
        wind_coeff_kg_per_m=0.0,
        wind_speed_kmh=20,
        drafting_factor=0.65,
    )

    # GV-3: Max Coeff + Tailwind + Zero Draft
    gv3_bytes = [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xBA, 0x6B, 0x00]
    assert encode_wind_resistance(1.86, -20, 0.00) == gv3_bytes
    assert decode_wind_resistance(gv3_bytes) == WindResistance(
        wind_coeff_kg_per_m=1.86,
        wind_speed_kmh=-20,
        drafting_factor=0.0,
    )

    # GV-4: Extremes & Boot Default
    gv4_min = [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xBB, 0x00, 0x65]
    assert decode_wind_resistance(gv4_min) == WindResistance(
        wind_coeff_kg_per_m=None,
        wind_speed_kmh=-127,
        drafting_factor=None,
    )
    gv4_max = [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, 0xFF]
    assert decode_wind_resistance(gv4_max) == WindResistance(
        wind_coeff_kg_per_m=None,
        wind_speed_kmh=127,
        drafting_factor=None,
    )
    assert encode_wind_resistance(wind_speed_kmh=-127) == [
        0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0xFF
    ]
    assert encode_wind_resistance(wind_speed_kmh=127) == [
        0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, 0xFF
    ]

    gv4_default = [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_wind_resistance() == gv4_default
    assert decode_wind_resistance(gv4_default) == WindResistance(
        wind_coeff_kg_per_m=None,
        wind_speed_kmh=None,
        drafting_factor=None,
    )


def test_wind_resistance_validation_errors():
    with pytest.raises(ValueError, match="at least 8 bytes"):
        decode_wind_resistance([0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0x33, 0x7F])
    with pytest.raises(ValueError, match="0x32"):
        decode_wind_resistance([0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x33, 0x7F, 0x64])

    for bad_coeff in (-0.01, 1.87, math.nan, math.inf, -math.inf, True, False):
        with pytest.raises(ValueError):
            encode_wind_resistance(wind_coeff_kg_per_m=bad_coeff)  # type: ignore[arg-type]

    for bad_speed in (-128, 128, math.nan, math.inf, -math.inf, True, False):
        with pytest.raises(ValueError):
            encode_wind_resistance(wind_speed_kmh=bad_speed)  # type: ignore[arg-type]

    for bad_draft in (-0.01, 1.01, math.nan, math.inf, -math.inf, True, False):
        with pytest.raises(ValueError):
            encode_wind_resistance(drafting_factor=bad_draft)  # type: ignore[arg-type]


def test_track_resistance_golden_vectors_gv5_to_gv7():
    # GV-5: Climb +3.00%, Road Crr (default crr=0.004)
    gv5_bytes = [0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x4C, 0x4F, 0x50]
    assert encode_track_resistance(3.0) == gv5_bytes
    assert encode_track_resistance(3.0, 0.004) == gv5_bytes
    assert decode_track_resistance(gv5_bytes) == TrackResistance(
        grade_pct=3.0,
        crr=0.004,
    )

    # GV-6: Descent -5.50%, Gravel Crr
    gv6_bytes = [0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0xFA, 0x4B, 0x8C]
    assert encode_track_resistance(-5.5, 0.007) == gv6_bytes
    assert decode_track_resistance(gv6_bytes) == TrackResistance(
        grade_pct=-5.5,
        crr=0.007,
    )

    # GV-7: Boot Default / Invalid
    gv7_bytes = [0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_track_resistance(None, None) == gv7_bytes
    assert decode_track_resistance(gv7_bytes) == TrackResistance(
        grade_pct=None,
        crr=None,
    )

    # Boundary extremes & > 40000 invalid grade
    assert encode_track_resistance(-200.0, 0.0) == [
        0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00
    ]
    assert decode_track_resistance([0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00]) == (
        TrackResistance(grade_pct=-200.0, crr=0.0)
    )
    assert encode_track_resistance(200.0, 0.0127) == [
        0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x40, 0x9C, 0xFE
    ]
    assert decode_track_resistance([0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x40, 0x9C, 0xFE]) == (
        TrackResistance(grade_pct=200.0, crr=0.0127)
    )
    # 40001 (0x9C41) > 40000 -> grade_pct None
    assert decode_track_resistance([0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x41, 0x9C, 0x50]) == (
        TrackResistance(grade_pct=None, crr=0.004)
    )


def test_track_resistance_validation_errors():
    with pytest.raises(ValueError, match="at least 8 bytes"):
        decode_track_resistance([0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x4C, 0x4F])
    with pytest.raises(ValueError, match="0x33"):
        decode_track_resistance([0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0x4C, 0x4F, 0x50])

    for bad_grade in (-200.01, 200.01, math.nan, math.inf, -math.inf, True, False):
        with pytest.raises(ValueError):
            encode_track_resistance(grade_pct=bad_grade)  # type: ignore[arg-type]

    for bad_crr in (-0.0001, 0.01271, math.nan, math.inf, -math.inf, True, False):
        with pytest.raises(ValueError):
            encode_track_resistance(grade_pct=0.0, crr=bad_crr)  # type: ignore[arg-type]


def test_fe_capabilities_golden_vector_gv8():
    expected = FeCapabilities(
        max_resistance_n=None,
        basic_resistance_supported=True,
        target_power_supported=True,
        simulation_supported=True,
        raw_capabilities=0x07,
    )
    # v2.1.5 (0xFF reserved bytes)
    assert decode_fe_capabilities([0x36, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x07]) == expected
    # <= v2.1.4 (0x00 reserved bytes)
    assert decode_fe_capabilities([0x36, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0x07]) == expected

    # Concrete max resistance (1500 N = 0x05DC) and partial capabilities (ERG only = 0x02)
    cap = decode_fe_capabilities([0x36, 0xFF, 0xFF, 0xFF, 0xFF, 0xDC, 0x05, 0x02])
    assert cap == FeCapabilities(
        max_resistance_n=1500,
        basic_resistance_supported=False,
        target_power_supported=True,
        simulation_supported=False,
        raw_capabilities=0x02,
    )

    with pytest.raises(ValueError, match="at least 8 bytes"):
        decode_fe_capabilities([0x36, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF])
    with pytest.raises(ValueError, match="0x36"):
        decode_fe_capabilities([0x35, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x07])


def test_command_status_golden_vector_gv9():
    init = decode_command_status([0x47, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF])
    assert init.last_command == 0xFF
    assert init.sequence == 0xFF
    assert init.status_code == 0xFF
    assert init.status_name == "NO_COMMAND"

    after_gv5 = decode_command_status([0x47, 0x33, 0x00, 0x00, 0xFF, 0x4C, 0x4F, 0x50])
    assert after_gv5.last_command == PAGE_TRACK_RESISTANCE
    assert after_gv5.sequence == 0
    assert after_gv5.status_code == 0
    assert after_gv5.status_name == "PASS"


def test_vendor_commands_golden_vector_gv10():
    assert encode_device_sleep() == [0xF0, 0x67, 0x1B, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_toggle_charger() == [0xF0, 0x67, 0x15, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_toggle_bg_scan() == [0xF0, 0x65, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]


def test_decode_irt_settings_signed_15bit_golden_vectors_gv11_to_gv13():
    # GV-11: servo_offset = -150
    ram_rx = decode_irt_settings([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0x6A, 0x7F, 0x00])
    assert ram_rx.servo_offset == -150

    flash_rx = decode_irt_settings([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0x6A, 0xFF, 0x00])
    assert flash_rx.servo_offset == -150

    device_tx = decode_irt_settings([0xF2, 0x70, 0x3D, 0xAA, 0x3A, 0x6A, 0xFF, 0x00])
    assert device_tx.drag == pytest.approx(0.015728)
    assert device_tx.rr == pytest.approx(15.018)
    assert device_tx.servo_offset == -150
    assert device_tx.settings_flags == 0x00

    # GV-12: Signed 15-bit boundaries (persist=1)
    cases = [
        ([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, 0xFF, 0x00], -2),
        ([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0x9B, 0xFF, 0x00], -101),
        ([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0x38, 0xFF, 0x00], -200),
        ([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0x0C, 0xFE, 0x00], -500),
        ([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0xF4, 0x81, 0x00], 500),
    ]
    for raw, expected_offset in cases:
        assert decode_irt_settings(raw).servo_offset == expected_offset

    # GV-13: Reserved omit sentinel (-1) with persist=0 and persist=1
    assert decode_irt_settings([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x7F, 0x00]).servo_offset == -1
    assert decode_irt_settings([0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00]).servo_offset == -1


def test_cli_sleep_charger_sim_parsers():
    parser = build_parser()

    args_sleep = parser.parse_args(["sleep", "--device-id", "123", "--timeout", "4.5"])
    assert args_sleep.command == "sleep"
    assert args_sleep.device_id == 123
    assert args_sleep.timeout == 4.5

    args_charger = parser.parse_args(["charger", "--device-id", "456", "--timeout", "3.0"])
    assert args_charger.command == "charger"
    assert args_charger.device_id == 456
    assert args_charger.timeout == 3.0

    args_sim = parser.parse_args([
        "sim",
        "--grade", "-5.5",
        "--crr", "0.007",
        "--wind-speed", "-20",
        "--wind-coeff", "1.86",
        "--drafting", "0.0",
        "--device-id", "789",
        "--timeout", "5.0",
    ])
    assert args_sim.command == "sim"
    assert args_sim.grade == -5.5
    assert args_sim.crr == 0.007
    assert args_sim.wind_speed == -20.0
    assert args_sim.wind_coeff == 1.86
    assert args_sim.drafting == 0.0
    assert args_sim.device_id == 789
    assert args_sim.timeout == 5.0


def test_cli_sim_pre_usb_validation_exit_code_2(monkeypatch, capsys):
    def _forbid_usb(*_args, **_kwargs):
        raise AssertionError("IrtFecClient must not be opened for invalid sim arguments")

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _forbid_usb)

    for argv in (
        ["sim"],
        ["sim", "--wind-speed", "200"],
        ["sim", "--wind-speed", "-200"],
        ["sim", "--wind-coeff", "2.0"],
        ["sim", "--drafting", "1.5"],
        ["sim", "--grade", "250"],
        ["sim", "--crr", "0.02"],
    ):
        rc = main(argv)
        assert rc == 2, f"Expected exit code 2 for {argv}, got {rc}"
        assert capsys.readouterr().err


def test_cli_sleep_charger_and_sim_flows(monkeypatch, capsys):
    sent_payloads: list[list[int]] = []
    sleep_calls: list[float] = []
    fail_send_with: list[Exception] = []
    lock_channel = [True]

    class _FakeFecClient:
        def __init__(self, device_id=0, on_page=None):
            self.device_id = device_id
            self.on_page = on_page

        def __enter__(self):
            if lock_channel[0] and self.on_page is not None:
                self.on_page([PAGE_GENERAL_FE_DATA, 0x19, 0, 0, 0, 0, 0xFF, 0x30])
            return self

        def __exit__(self, exc_type, exc, tb):
            return None

        def send_acknowledged(self, payload, retries=5):
            sent_payloads.append(list(payload))
            if fail_send_with:
                raise fail_send_with.pop(0)

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _FakeFecClient)
    monkeypatch.setattr("irt_cli.cli.time.sleep", lambda s: sleep_calls.append(s))

    # 1. irt sleep — clean ACK
    sent_payloads.clear()
    rc = main(["sleep", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [encode_device_sleep()]
    out = capsys.readouterr().out
    assert "button" in out.lower()

    # 2. irt sleep — immediate post-send RuntimeError (power-down ACK race) treated as clean exit 0
    sent_payloads.clear()
    fail_send_with[:] = [RuntimeError("ANT+ acknowledged transfer failed after 2 attempts")]
    rc = main(["sleep", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [encode_device_sleep()]
    captured = capsys.readouterr()
    assert "button" in captured.out.lower()
    assert captured.err == ""

    # 3. irt sleep — AntStickError is NOT swallowed (exit code 2)
    sent_payloads.clear()
    fail_send_with[:] = [AntStickError("No ANT+ stick")]
    rc = main(["sleep", "--timeout", "0.05"])
    assert rc == 2
    assert "No ANT+ stick" in capsys.readouterr().err

    # 4. irt sleep — channel lock timeout returns 1
    sent_payloads.clear()
    lock_channel[0] = False
    rc = main(["sleep", "--timeout", "0.02"])
    assert rc == 1
    assert sent_payloads == []
    capsys.readouterr()
    lock_channel[0] = True

    # 5. irt charger — sends toggle command and prints blind-toggle notice
    sent_payloads.clear()
    rc = main(["charger", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [encode_toggle_charger()]
    out = capsys.readouterr().out
    assert "blind" in out.lower()

    # 6. irt sim — track-only (GV-5)
    sent_payloads.clear()
    sleep_calls.clear()
    rc = main(["sim", "--grade", "3.0", "--crr", "0.004", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [[0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x4C, 0x4F, 0x50]]
    assert sleep_calls == []
    capsys.readouterr()

    # 7. irt sim — grade-only leaves crr omitted (0xFF)
    sent_payloads.clear()
    sleep_calls.clear()
    rc = main(["sim", "--grade", "3.0", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [[0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0x4C, 0x4F, 0xFF]]
    assert sleep_calls == []
    capsys.readouterr()

    # 8. irt sim — wind-only (GV-2)
    sent_payloads.clear()
    sleep_calls.clear()
    rc = main([
        "sim", "--wind-coeff", "0.0", "--wind-speed", "20", "--drafting", "0.65", "--timeout", "0.05"
    ])
    assert rc == 0
    assert sent_payloads == [[0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x93, 0x41]]
    assert sleep_calls == []
    capsys.readouterr()

    # 9. irt sim — combined wind (GV-3) + 0.15s delay + track (GV-6)
    sent_payloads.clear()
    sleep_calls.clear()
    rc = main([
        "sim",
        "--grade", "-5.5",
        "--crr", "0.007",
        "--wind-coeff", "1.86",
        "--wind-speed", "-20",
        "--drafting", "0.0",
        "--timeout", "0.05",
    ])
    assert rc == 0
    assert sent_payloads == [
        [0x32, 0xFF, 0xFF, 0xFF, 0xFF, 0xBA, 0x6B, 0x00],
        [0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0xFA, 0x4B, 0x8C],
    ]
    assert sleep_calls == [pytest.approx(0.15)]
    capsys.readouterr()


def test_decode_irt_mag_cal_magnet_type_byte7():
    assert IRT_SUBPAGE_MAGNET_TYPE == 33
    assert IRT_SUBPAGE_MAGNET_TYPE == 0x21

    large = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0x00])
    assert large.magnet_type == "large"

    small = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x0A, 0x21, 0x00, 0x01])
    assert small.magnet_type == "small"
    assert small == decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0xFF, 0xFF, 0x00, 0x01])

    unknown = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0x02])
    assert unknown.magnet_type is None

    legacy = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF])
    assert legacy.magnet_type is None


def test_encode_set_magnet_type():
    assert encode_set_magnet_type("large") == [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_MAGNET_TYPE,
        0x00,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]
    assert encode_set_magnet_type("small") == [
        0xF0,
        0x67,
        0x21,
        0x01,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]

    for bad in ("medium", "", "LARGE", "Small", 0, 1, None, []):
        with pytest.raises(ValueError, match="magnet_type"):
            encode_set_magnet_type(bad)  # type: ignore[arg-type]


def test_format_mag_cal_includes_magnet_type():
    large = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0x00])
    assert "magnet_type=large (30 mm)" in _format_mag_cal(large)

    small = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x0A, 0x21, 0x00, 0x01])
    assert "magnet_type=small (17 mm)" in _format_mag_cal(small)

    legacy = decode_irt_mag_cal([0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF])
    assert "magnet_type=unknown/legacy" in _format_mag_cal(legacy)


def test_cli_mag_cal_magnet_type_parser_and_pre_usb_validation(monkeypatch, capsys):
    parser = build_parser()

    args_small = parser.parse_args(["mag-cal", "--magnet-type", "small"])
    assert args_small.magnet_type == "small"
    assert args_small.set is None

    args_both = parser.parse_args(["mag-cal", "--magnet-type", "large", "--set", "25", "--no-verify"])
    assert args_both.magnet_type == "large"
    assert args_both.set == 25
    assert args_both.no_verify is True

    with pytest.raises(SystemExit):
        parser.parse_args(["mag-cal", "--magnet-type", "tiny"])

    def _forbid_usb(*_args, **_kwargs):
        raise AssertionError("IrtFecClient must not be opened for invalid arguments")

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _forbid_usb)
    assert main(["mag-cal", "--magnet-type", "small", "--set", "-1"]) == 2
    assert "reserved" in capsys.readouterr().err


def test_cli_mag_cal_magnet_type_flows(monkeypatch, capsys):
    sent_payloads: list[list[int]] = []
    response_pages: list[list[int]] = []
    sleep_calls: list[float] = []

    class _FakeFecClient:
        def __init__(self, device_id=0, on_page=None):
            self.device_id = device_id
            self.on_page = on_page

        def __enter__(self):
            if self.on_page is not None:
                self.on_page([PAGE_GENERAL_FE_DATA, 0x19, 0, 0, 0, 0, 0xFF, 0x30])
            return self

        def __exit__(self, exc_type, exc, tb):
            return None

        def send_acknowledged(self, payload, retries=5):
            sent_payloads.append(list(payload))
            if payload[0] == PAGE_REQUEST_DATA and payload[6] == PAGE_IRT_MAG_CAL:
                for page in response_pages:
                    if self.on_page is not None:
                        self.on_page(page)

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _FakeFecClient)
    monkeypatch.setattr("irt_cli.cli.time.sleep", lambda s: sleep_calls.append(s))

    # 1. --magnet-type alone + verify success
    sent_payloads.clear()
    sleep_calls.clear()
    response_pages[:] = [[0xF5, 0x00, 0x00, 0x02, 0x0A, 0x21, 0x00, 0x01]]
    rc = main(["mag-cal", "--magnet-type", "small", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [
        encode_set_magnet_type("small"),
        encode_request_data_page(PAGE_IRT_MAG_CAL),
    ]
    assert sleep_calls == [pytest.approx(0.4)]
    assert "magnet_type=small (17 mm)" in capsys.readouterr().out

    # 2. --magnet-type alone + --no-verify
    sent_payloads.clear()
    sleep_calls.clear()
    response_pages.clear()
    rc = main(["mag-cal", "--magnet-type", "large", "--no-verify", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [encode_set_magnet_type("large")]
    assert sleep_calls == []
    capsys.readouterr()

    # 3. --magnet-type mismatch (legacy 0xFF or wrong type) returns 1
    sent_payloads.clear()
    sleep_calls.clear()
    response_pages[:] = [[0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF]]
    rc = main(["mag-cal", "--magnet-type", "small", "--timeout", "0.05"])
    assert rc == 1
    assert "magnet_type" in capsys.readouterr().err

    response_pages[:] = [[0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0x00]]
    rc = main(["mag-cal", "--magnet-type", "small", "--timeout", "0.05"])
    assert rc == 1
    assert "does not match" in capsys.readouterr().err

    # 4. Combined --magnet-type + --set: magnet_type first, gap_offset second, single 0.4s settle + readback
    sent_payloads.clear()
    sleep_calls.clear()
    response_pages[:] = [[0xF5, 0xCE, 0xFF, 0x02, 0x0A, 0x21, 0x00, 0x01]]
    rc = main(["mag-cal", "--magnet-type", "small", "--set", "-50", "--timeout", "0.05"])
    assert rc == 0
    assert sent_payloads == [
        encode_set_magnet_type("small"),
        encode_set_gap_offset(-50),
        encode_request_data_page(PAGE_IRT_MAG_CAL),
    ]
    assert sleep_calls == [pytest.approx(0.4)]
    out = capsys.readouterr().out
    assert "magnet_type=small (17 mm)" in out
    assert "gap_offset=-50" in out

    # 5. Combined mismatch on gap_offset only returns 1
    sent_payloads.clear()
    response_pages[:] = [[0xF5, 0x00, 0x00, 0x02, 0x0A, 0x21, 0x00, 0x01]]
    rc = main(["mag-cal", "--magnet-type", "small", "--set", "-50", "--timeout", "0.05"])
    assert rc == 1
    assert "gap_offset" in capsys.readouterr().err

    # 6. Combined mismatch on magnet_type only returns 1
    sent_payloads.clear()
    response_pages[:] = [[0xF5, 0xCE, 0xFF, 0x02, 0x1B, 0x1C, 0x00, 0x00]]
    rc = main(["mag-cal", "--magnet-type", "small", "--set", "-50", "--timeout", "0.05"])
    assert rc == 1
    assert "magnet_type" in capsys.readouterr().err


def test_phase17_ant_channel_constants():
    assert IRT_SUBPAGE_ANT_CHANNELS == 34
    assert IRT_SUBPAGE_ANT_CHANNELS == 0x22
    assert SETTING_ANT_CTRL_BIT == 0x04
    assert SETTING_ANT_BIKE_SPEED_BIT == 0x40
    assert ANT_CHANNEL_BIKE_SPEED_MASK == 0x01
    assert ANT_CHANNEL_REMOTE_CTRL_MASK == 0x02
    assert MIN_ANT_CHANNELS_FW == (2, 5, 0)


def test_decode_product_info():
    # FW 2.4.1, serial 0x12345678
    assert decode_product_info([PAGE_PRODUCT_INFO, 0xFF, 0x01, 0x24, 0x78, 0x56, 0x34, 0x12]) == (
        ProductInfo(sw_revision="2.4.1", serial_number=0x12345678)
    )
    # FW 2.5.0, serial 0xFFFFFFFF (unsigned 32-bit)
    assert decode_product_info([PAGE_PRODUCT_INFO, 0xFF, 0x00, 0x25, 0xFF, 0xFF, 0xFF, 0xFF]) == (
        ProductInfo(sw_revision="2.5.0", serial_number=0xFFFFFFFF)
    )
    # Supplemental 0xFF omits patch byte (matches PWA decodeProductInfo)
    assert decode_product_info([PAGE_PRODUCT_INFO, 0xFF, 0xFF, 0x25, 0x02, 0x00, 0x00, 0x00]) == (
        ProductInfo(sw_revision="2.5", serial_number=2)
    )
    with pytest.raises(ValueError, match="at least 8 bytes"):
        decode_product_info([PAGE_PRODUCT_INFO, 0xFF, 0x00, 0x25, 0x01, 0x00, 0x00])
    with pytest.raises(ValueError, match="0x51"):
        decode_product_info([0x50, 0xFF, 0x00, 0x25, 0x01, 0x00, 0x00, 0x00])


def test_is_fw_at_least():
    for ver in ("2.5.0", "2.5", "2.5.1", "2.6.0", "2.10.0", "3.0.0", " 2.5.0 "):
        assert is_fw_at_least(ver) is True, f"Expected True for {ver!r}"

    for ver in ("2.4.99", "2.4.1", "2.4", "1.9.9", "0.0.0"):
        assert is_fw_at_least(ver) is False, f"Expected False for {ver!r}"

    for bad in (
        None,
        "",
        "   ",
        "2",
        "2.5.0-rc1",
        "v2.5.0",
        "2.5.0.1",
        "2.5.x",
        "2.5.0\x00",
        "abc",
        "2..5",
        123,
    ):
        assert is_fw_at_least(bad) is False, f"Expected False for {bad!r}"  # type: ignore[arg-type]

    assert is_fw_at_least("2.1.5", "2.1.5") is True
    assert is_fw_at_least("2.1.4", "2.1.5") is False
    assert is_fw_at_least("2.5.0", "bad") is False


def test_decode_ant_channels_from_settings():
    assert decode_ant_channels_from_settings(0x00) == AntChannelConfig(
        speed_enabled=False, remote_enabled=False
    )
    assert decode_ant_channels_from_settings(0x04) == AntChannelConfig(
        speed_enabled=False, remote_enabled=True
    )
    assert decode_ant_channels_from_settings(0x40) == AntChannelConfig(
        speed_enabled=True, remote_enabled=False
    )
    assert decode_ant_channels_from_settings(0x44) == AntChannelConfig(
        speed_enabled=True, remote_enabled=True
    )
    assert decode_ant_channels_from_settings(0xFF) == AntChannelConfig(
        speed_enabled=True, remote_enabled=True
    )
    # All retired/reserved bits set, bits 2 and 6 cleared
    assert decode_ant_channels_from_settings(0xBB) == AntChannelConfig(
        speed_enabled=False, remote_enabled=False
    )


def test_encode_set_ant_channels():
    assert encode_set_ant_channels(False, False) == [
        0xF0, 0x67, 0x22, 0x00, 0xFF, 0xFF, 0xFF, 0xFF
    ]
    assert encode_set_ant_channels(True, False) == [
        0xF0, 0x67, 0x22, 0x01, 0xFF, 0xFF, 0xFF, 0xFF
    ]
    assert encode_set_ant_channels(False, True) == [
        0xF0, 0x67, 0x22, 0x02, 0xFF, 0xFF, 0xFF, 0xFF
    ]
    assert encode_set_ant_channels(True, True) == [
        0xF0, 0x67, 0x22, 0x03, 0xFF, 0xFF, 0xFF, 0xFF
    ]

    for bad in (0, 1, "on", "off", None, []):
        with pytest.raises((TypeError, ValueError)):
            encode_set_ant_channels(bad, True)  # type: ignore[arg-type]
        with pytest.raises((TypeError, ValueError)):
            encode_set_ant_channels(True, bad)  # type: ignore[arg-type]


def test_ble_cps_settings_and_encode():
    assert IRT_SUBPAGE_BLE_CPS == 35
    assert SETTING_BLE_CPS_BIT == 0x02
    assert MIN_BLE_CPS_FW == (2, 7, 0)

    assert decode_ble_cps_from_settings(0x00) is False
    assert decode_ble_cps_from_settings(0xFD) is False
    assert decode_ble_cps_from_settings(0x02) is True
    assert decode_ble_cps_from_settings(0xFF) is True

    assert encode_set_ble_cps(False) == [0xF0, 0x67, 0x23, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_set_ble_cps(True) == [0xF0, 0x67, 0x23, 0x01, 0xFF, 0xFF, 0xFF, 0xFF]

    for bad in (0, 1, "on", "off", None, []):
        with pytest.raises(TypeError):
            encode_set_ble_cps(bad)  # type: ignore[arg-type]


def test_phase18_pause_control_protocol():
    assert IRT_SUBPAGE_PAUSE == 36
    assert IRT_SUBPAGE_PAUSE == 0x24
    assert MIN_GLOBAL_PAUSE_FW == (2, 9, 0)

    assert encode_pause_control(False) == [0xF0, 0x67, 0x24, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]
    assert encode_pause_control(True) == [0xF0, 0x67, 0x24, 0x01, 0xFF, 0xFF, 0xFF, 0xFF]

    for bad in (0, 1, "on", "off", None, []):
        with pytest.raises(TypeError):
            encode_pause_control(bad)  # type: ignore[arg-type]


def test_cli_pause_resume_parsers():
    parser = build_parser()

    args_pause = parser.parse_args(["pause"])
    assert args_pause.command == "pause"
    assert args_pause.ant is False
    assert args_pause.ble is False
    assert args_pause.device_id == 0
    assert args_pause.address is None
    assert args_pause.timeout == 10.0

    args_pause_ant = parser.parse_args(
        ["pause", "--ant", "--device-id", "321", "--timeout", "4.0"]
    )
    assert args_pause_ant.command == "pause"
    assert args_pause_ant.ant is True
    assert args_pause_ant.device_id == 321
    assert args_pause_ant.timeout == 4.0

    args_resume_ble = parser.parse_args(
        ["resume", "--ble", "--address", "AA:BB:CC:DD:EE:FF", "--timeout", "5.0"]
    )
    assert args_resume_ble.command == "resume"
    assert args_resume_ble.ble is True
    assert args_resume_ble.address == "AA:BB:CC:DD:EE:FF"
    assert args_resume_ble.timeout == 5.0

    with pytest.raises(SystemExit):
        parser.parse_args(["pause", "--ant", "--ble"])
    with pytest.raises(SystemExit):
        parser.parse_args(["resume", "--ant", "--ble"])


def test_cli_pause_resume_ant_flows(monkeypatch, capsys):
    sent_payloads: list[list[int]] = []
    product_reply: list[list[int]] = []
    lock_channel = [True]

    def _product_page(major: int, minor: int, patch: int) -> list[int]:
        return [
            PAGE_PRODUCT_INFO,
            0xFF,
            patch & 0xFF,
            ((major & 0x0F) << 4) | (minor & 0x0F),
            0x01,
            0x00,
            0x00,
            0x00,
        ]

    class _FakeFecClient:
        def __init__(self, device_id=0, on_page=None):
            self.device_id = device_id
            self.on_page = on_page

        def __enter__(self):
            if lock_channel[0] and self.on_page is not None:
                self.on_page([PAGE_GENERAL_FE_DATA, 0x19, 0, 0, 0, 0, 0xFF, 0x30])
            return self

        def __exit__(self, exc_type, exc, tb):
            return None

        def send_acknowledged(self, payload, retries=5):
            sent_payloads.append(list(payload))
            if payload[0] == PAGE_REQUEST_DATA and payload[6] == PAGE_PRODUCT_INFO:
                for page in product_reply:
                    if self.on_page is not None:
                        self.on_page(page)

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _FakeFecClient)

    # 1. Pause over ANT+ on FW 2.9.0
    sent_payloads.clear()
    product_reply[:] = [_product_page(2, 9, 0)]
    assert main(["pause", "--timeout", "0.05"]) == 0
    assert sent_payloads == [
        encode_request_data_page(PAGE_PRODUCT_INFO),
        encode_pause_control(True),
    ]
    assert "pause" in capsys.readouterr().out.lower()

    # 2. Resume over ANT+ on FW 2.9.1
    sent_payloads.clear()
    product_reply[:] = [_product_page(2, 9, 1)]
    assert main(["resume", "--timeout", "0.05"]) == 0
    assert sent_payloads == [
        encode_request_data_page(PAGE_PRODUCT_INFO),
        encode_pause_control(False),
    ]
    assert "restored" in capsys.readouterr().out.lower()

    # 3. Legacy FW < 2.9.0 fails closed (exit 2, no pause command sent)
    sent_payloads.clear()
    product_reply[:] = [_product_page(2, 8, 1)]
    assert main(["pause", "--timeout", "0.05"]) == 2
    assert sent_payloads == [encode_request_data_page(PAGE_PRODUCT_INFO)]
    assert "2.9.0" in capsys.readouterr().err

    # 4. Unreadable FW fails closed (exit 2, no pause command sent)
    sent_payloads.clear()
    product_reply.clear()
    assert main(["resume", "--timeout", "0.05"]) == 2
    assert sent_payloads == [encode_request_data_page(PAGE_PRODUCT_INFO)]
    assert "2.9.0" in capsys.readouterr().err

    # 5. Channel lock timeout returns 1
    sent_payloads.clear()
    lock_channel[0] = False
    assert main(["pause", "--timeout", "0.02"]) == 1
    assert sent_payloads == []
    capsys.readouterr()


def test_cli_pause_resume_ble_flows(monkeypatch, capsys):
    state = {
        "fw": "2.9.0",
        "commands": [],
        "addresses": [],
        "send_error": None,
    }

    class _FakeBleAdminClient:
        def __init__(self, address=None, timeout=10.0):
            state["addresses"].append(address)
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return None

        async def read_fw_version(self):
            return state["fw"]

        async def send_command(self, payload):
            state["commands"].append(list(payload))
            if state["send_error"] is not None:
                raise state["send_error"]
            return 0x01

    monkeypatch.setattr("irt_cli.cli.BleAdminClient", _FakeBleAdminClient)

    # 1. Pause over BLE Admin on FW 2.9.0
    state["fw"] = "2.9.0"
    state["commands"] = []
    assert main(["pause", "--ble", "--address", "AA:BB:CC:DD:EE:11", "--timeout", "0.5"]) == 0
    assert state["addresses"][-1] == "AA:BB:CC:DD:EE:11"
    assert state["commands"] == [encode_pause_control(True)]
    assert "pause" in capsys.readouterr().out.lower()

    # 2. Resume over BLE Admin on FW 2.9.0
    state["commands"] = []
    assert main(["resume", "--ble", "--timeout", "0.5"]) == 0
    assert state["commands"] == [encode_pause_control(False)]
    assert "restored" in capsys.readouterr().out.lower()

    # 3. Legacy FW < 2.9.0 fails closed (exit 2)
    state["fw"] = "2.8.0"
    state["commands"] = []
    assert main(["pause", "--ble", "--timeout", "0.5"]) == 2
    assert state["commands"] == []
    assert "2.9.0" in capsys.readouterr().err

    # 4. Unreadable FW fails closed (exit 2)
    state["fw"] = None
    state["commands"] = []
    assert main(["resume", "--ble", "--timeout", "0.5"]) == 2
    assert state["commands"] == []
    assert "2.9.0" in capsys.readouterr().err

    # 5. BLE Admin rejection exits 1
    state["fw"] = "2.9.0"
    state["commands"] = []
    state["send_error"] = RuntimeError("BLE Admin command rejected: ERR_BUSY_CAL (0x04)")
    assert main(["pause", "--ble", "--timeout", "0.5"]) == 1
    assert "ERR_BUSY_CAL" in capsys.readouterr().err


def test_phase20_2_setting_ant_erg_diag_constant():
    assert SETTING_ANT_ERG_DIAG_ENABLED == 0x0020
    assert SETTING_ANT_ERG_DIAG_ENABLED == 32
    assert IRT_MSG_SUBPAGE_ANT_ERG_DIAG == 0x26
    assert IRT_MSG_SUBPAGE_ANT_ERG_DIAG == 38
    assert PAGE_IRT_ERG_DIAG == 0xF6
    assert PAGE_IRT_ERG_ACTUATION == 0xF7

    assert encode_ant_erg_diag_cmd(True) == bytes([0xF0, 0x67, 0x26, 0x01, 0xFF, 0xFF, 0xFF, 0xFF])
    assert encode_ant_erg_diag_cmd(False) == bytes([0xF0, 0x67, 0x26, 0x00, 0xFF, 0xFF, 0xFF, 0xFF])
    with pytest.raises(TypeError):
        encode_ant_erg_diag_cmd(1)  # type: ignore[arg-type]


def test_phase20_2_shared_golden_vector_1():
    f6_raw = bytes([0xF6, 0xF8, 0x00, 0xFC, 0x00, 0x06, 0x07, 0x2A])
    f6 = decode_irt_erg_diag(f6_raw)
    assert isinstance(f6, IrtErgDiag)
    assert f6.model_steady_watts == 248
    assert f6.avg_pm_watts == 252
    assert f6.pm_offset_watts == pytest.approx(12.0)
    assert f6.gate_flags == 0x07
    assert f6.adjust_seq == 42
    assert f6.pm_paired is True
    assert f6.pm_valid is True
    assert f6.offset_updated is True
    assert f6.servo_moving is False
    assert f6.accel_reject is False
    assert f6.speed_low is False
    assert f6.deadband_hold is False
    assert f6.power_limited is False

    f7_raw = bytes([0xF7, 0xD3, 0x04, 0x25, 0x02, 0x21, 0x01, 0x2A])
    f7 = decode_irt_erg_actuation(f7_raw)
    assert isinstance(f7, IrtErgActuation)
    assert f7.target_servo_pos == 1235
    assert f7.drum_delta_t_c == pytest.approx(18.5)
    assert f7.adjust_speed_mps == pytest.approx(8.45)
    assert f7.erg_path == "pm_path"
    assert f7.power_limit == 0
    assert f7.standing_freeze is False
    assert f7.adjust_seq == 42


def test_phase20_2_shared_golden_vector_2():
    f6_raw = bytes([0xF6, 0xF6, 0xFF, 0xFF, 0xFF, 0xF4, 0xA1, 0xFF])
    f6 = decode_irt_erg_diag(f6_raw)
    assert f6.model_steady_watts == -10
    assert f6.avg_pm_watts is None
    assert f6.pm_offset_watts == pytest.approx(-24.0)
    assert f6.gate_flags == 0xA1
    assert f6.adjust_seq == 255
    assert f6.pm_paired is True
    assert f6.pm_valid is False
    assert f6.offset_updated is False
    assert f6.servo_moving is False
    assert f6.accel_reject is False
    assert f6.speed_low is True
    assert f6.deadband_hold is False
    assert f6.power_limited is True

    f7_raw = bytes([0xF7, 0xD0, 0x07, 0x00, 0x80, 0x0C, 0x1B, 0xFF])
    f7 = decode_irt_erg_actuation(f7_raw)
    assert f7.target_servo_pos == 2000
    assert f7.drum_delta_t_c == pytest.approx(0.0)
    assert f7.adjust_speed_mps == pytest.approx(3.2)
    assert f7.erg_path == "paused"
    assert f7.power_limit == 2
    assert f7.standing_freeze is True
    assert f7.adjust_seq == 255


def test_phase20_2_erg_diag_page_validation_and_helpers():
    # Wrong page ID or short payload raises ValueError
    with pytest.raises(ValueError):
        decode_irt_erg_diag(bytes([0xF7, 0, 0, 0, 0, 0, 0, 0]))
    with pytest.raises(ValueError):
        decode_irt_erg_actuation(bytes([0xF6, 0, 0, 0, 0, 0, 0, 0]))
    with pytest.raises(ValueError):
        decode_irt_erg_diag(bytes([0xF6, 0, 0]))

    # Target power round-trip & trainer torque decode
    encoded_tgt = encode_target_power(237.5)
    assert decode_target_power(encoded_tgt) == pytest.approx(237.5)

    tq = decode_trainer_torque([PAGE_TRAINER_TORQUE, 12, 5, 0x00, 0x04, 0x40, 0x01, 0x30])
    assert isinstance(tq, TrainerTorqueData)
    assert tq.event_count == 12
    assert tq.wheel_ticks == 5
    assert tq.wheel_period_2048 == 1024
    assert tq.accumulated_torque_raw == 320


def test_phase19b_20_3_raw_stream_command_and_golden_vectors():
    assert IRT_MSG_SUBPAGE_RAW_STREAM == 0x25
    assert IRT_MSG_SUBPAGE_RAW_STREAM == 37
    assert PAGE_IRT_RAW_TICKS == 0xF8
    assert PAGE_IRT_RAW_ACCEL == 0xF9

    assert encode_raw_stream_cmd(False, False) == bytes([0xF0, 0x67, 0x25, 0x00, 0xFF, 0xFF, 0xFF, 0xFF])
    assert encode_raw_stream_cmd(True, False) == bytes([0xF0, 0x67, 0x25, 0x01, 0xFF, 0xFF, 0xFF, 0xFF])
    assert encode_raw_stream_cmd(False, True) == bytes([0xF0, 0x67, 0x25, 0x02, 0xFF, 0xFF, 0xFF, 0xFF])
    assert encode_raw_stream_cmd(True, True) == bytes([0xF0, 0x67, 0x25, 0x03, 0xFF, 0xFF, 0xFF, 0xFF])
    with pytest.raises(TypeError):
        encode_raw_stream_cmd(1, False)  # type: ignore[arg-type]

    # Shared Golden Test Vector: 0xF8 raw ticks
    f8_raw = bytes([0xF8, 0x07, 0x83, 0x03, 0xE1, 0x00, 0xE4, 0x00, 0xFF, 0xFF])
    f8 = decode_irt_raw_ticks_f8(f8_raw)
    assert isinstance(f8, IrtRawTicksF8)
    assert f8.seq == 7
    assert f8.count == 3
    assert f8.overflow is True
    assert f8.overflow_count == 3
    assert f8.intervals_rtc == (225, 228, 65535)

    # Shared Golden Test Vector: 0xF9 raw accel
    f9_raw = bytes([0xF9, 0x13, 0x04, 0x00, 0x00, 0x10, 0xE0, 0x40])
    f9 = decode_irt_raw_accel_f9(f9_raw)
    assert isinstance(f9, IrtRawAccelF9)
    assert f9.seq == 19
    assert f9.count == 4
    assert f9.overrun is False
    assert f9.odr_hz == 50
    assert f9.fs_g == 2
    assert f9.axis == "X"
    assert f9.samples_raw == (0, 16, -32, 64)
    assert f9.samples_g == pytest.approx((0.0, 0.25, -0.5, 1.0))

    # 0xF9 4g / 100 Hz / Y axis / overrun=True
    # cfg = (odr=1 << 4) | (axis=1 << 2) | (fs=1) = 0x15; count=2 + overrun=0x82
    f9_4g = decode_irt_raw_accel_f9(bytes([0xF9, 0x01, 0x82, 0x15, 0x20, 0xE0]))
    assert f9_4g.overrun is True
    assert f9_4g.odr_hz == 100
    assert f9_4g.fs_g == 4
    assert f9_4g.axis == "Y"
    assert f9_4g.samples_raw == (32, -32)
    assert f9_4g.samples_g == pytest.approx((1.0, -1.0))

    # Validation errors
    with pytest.raises(ValueError):
        decode_irt_raw_ticks_f8(bytes([0xF8, 0x00, 0x02]))  # too short
    with pytest.raises(ValueError):
        decode_irt_raw_ticks_f8(bytes([0xF8, 0x00, 0x09, 0x00] + [0] * 16))  # count > 8
    with pytest.raises(ValueError):
        decode_irt_raw_accel_f9(bytes([0xF9, 0x00, 0x02, 0x02, 0x00, 0x00]))  # bad fs_code=2
    with pytest.raises(ValueError):
        decode_irt_raw_accel_f9(bytes([0xF9, 0x00, 0x02, 0x0C, 0x00, 0x00]))  # bad axis_code=3



