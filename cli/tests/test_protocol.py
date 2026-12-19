"""Unit tests for IRT ANT+ FE-C protocol encoding and decoding."""

import pytest

from irt_cli.protocol import (
    IRT_CMD_BLINK_LED,
    IRT_CMD_SET_PARAMETER,
    IRT_CMD_SET_SERVO,
    IRT_SUBPAGE_GAP_OFFSET,
    PAGE_BASIC_RESISTANCE,
    PAGE_COMMAND_STATUS,
    PAGE_GENERAL_FE_DATA,
    PAGE_IRT_EXTRA_INFO,
    PAGE_IRT_SETTINGS,
    PAGE_IRT_SPECIFIC,
    PAGE_REQUEST_DATA,
    PAGE_SPECIFIC_TRAINER_DATA,
    PAGE_TARGET_POWER,
    decode_command_status,
    decode_general_fe_data,
    decode_irt_extra_info,
    decode_irt_settings,
    decode_specific_trainer_data,
    encode_basic_resistance,
    encode_blink_led,
    encode_request_data_page,
    encode_set_gap_offset,
    encode_set_servo_position,
    encode_target_power,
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
