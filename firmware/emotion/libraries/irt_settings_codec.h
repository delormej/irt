/* Copyright (c) Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * Pure, single-precision-only codecs for ANT+ FE-C simulation pages (0x32, 0x33)
 * and IRT manufacturer settings page (0xF2) signed 15-bit servo_offset.
 */

#ifndef IRT_SETTINGS_CODEC_H__
#define IRT_SETTINGS_CODEC_H__

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define IRT_SERVO_OFFSET_MIN            (-500)
#define IRT_SERVO_OFFSET_MAX            (500)

#define IRT_FEC_DEFAULT_WIND_COEFF      0.51f
#define IRT_FEC_DEFAULT_DRAFTING_FACTOR 1.0f

/**@brief Decodes signed 15-bit servo_offset and bit-15 persist flag from Page 0xF2 bytes 5-6.
 *
 * Always writes *p_persist (when non-NULL) before validating the offset so callers
 * honor persist on drag/rr-only writes where servo_offset carries the omit sentinel.
 *
 * @retval true  Valid offset in [IRT_SERVO_OFFSET_MIN, IRT_SERVO_OFFSET_MAX] written to *p_offset.
 * @retval false Omit sentinel (0x7FFF / -1) or out-of-range value; *p_offset is not modified.
 */
static inline bool irt_settings_decode_servo_offset(uint8_t lsb,
                                                    uint8_t msb,
                                                    bool *p_persist,
                                                    int16_t *p_offset)
{
    if (p_persist != NULL)
    {
        *p_persist = (msb & 0x80u) != 0u;
    }

    uint16_t raw = (uint16_t)(((uint16_t)(msb & 0x7Fu) << 8) | (uint16_t)lsb);
    if (raw == 0x7FFFu)
    {
        return false;
    }

    int16_t val = (int16_t)((raw & 0x4000u) ? (raw | 0x8000u) : raw);
    if (val < IRT_SERVO_OFFSET_MIN || val > IRT_SERVO_OFFSET_MAX)
    {
        return false;
    }

    if (p_offset != NULL)
    {
        *p_offset = val;
    }
    return true;
}

/**@brief Decodes ANT+ FE-C Page 0x32 (Wind Resistance) fields using standard offset-127 wind speed.
 */
static inline void irt_fec_decode_wind_resistance(uint8_t raw_coeff,
                                                  uint8_t raw_speed,
                                                  uint8_t raw_drafting,
                                                  float *p_coeff,
                                                  int8_t *p_speed_km,
                                                  float *p_drafting)
{
    if (p_coeff != NULL)
    {
        *p_coeff = (raw_coeff <= 186u)
            ? ((float)raw_coeff / 100.0f)
            : IRT_FEC_DEFAULT_WIND_COEFF;
    }

    if (p_speed_km != NULL)
    {
        *p_speed_km = (raw_speed == 0xFFu)
            ? 0
            : (int8_t)((int16_t)raw_speed - 127);
    }

    if (p_drafting != NULL)
    {
        *p_drafting = (raw_drafting <= 100u)
            ? ((float)raw_drafting / 100.0f)
            : IRT_FEC_DEFAULT_DRAFTING_FACTOR;
    }
}

/**@brief Decodes ANT+ FE-C Page 0x33 (Track Resistance) grade into decimal slope (e.g. +3.00% -> 0.03f).
 *
 * Returns 0.0f (flat track) for invalid sentinel 0xFFFF or values > 40000 (+200.00%).
 */
static inline float irt_fec_decode_track_grade(uint8_t lsb, uint8_t msb)
{
    uint16_t raw = (uint16_t)(((uint16_t)msb << 8) | (uint16_t)lsb);
    if (raw == 0xFFFFu || raw > 40000u)
    {
        return 0.0f;
    }

    return (((float)raw * 0.01f) - 200.0f) / 100.0f;
}

#endif // IRT_SETTINGS_CODEC_H__
