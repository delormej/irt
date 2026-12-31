/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief Pure SoftDevice-free Phase 19B + 20.3 raw dynamics capture ring buffer
 *        and wire packet encoders for Pages 0xF8 (flywheel ticks) and 0xF9 (accel FIFO).
 */

#ifndef RAW_STREAM_H__
#define RAW_STREAM_H__

#include <stdbool.h>
#include <stdint.h>

#define RAW_STREAM_PAGE_F8              0xF8u
#define RAW_STREAM_PAGE_F9              0xF9u
#define RAW_STREAM_MAX_PKT_LEN          20u

/* 0xF8 flywheel RTC1 interval ring (48 entries = 96 B; 47 usable slots > 200 ms @ 45 km/h) */
#define RAW_TICK_RING_CAPACITY          48u
#define RAW_TICK_MAX_PER_PKT            8u
#define RAW_TICK_DT_SATURATED           0xFFFFu

/* 0xF9 MMA8652FC FIFO batch constants */
#define RAW_ACCEL_MAX_PER_PKT           16u
#define RAW_ACCEL_DRAIN_MIN_SAMPLES     12u
#define RAW_ACCEL_QUIET_DRAIN_MAX_PKTS  2u
#define RAW_ACCEL_ODR_50HZ              0u
#define RAW_ACCEL_ODR_100HZ             1u
#define RAW_ACCEL_FS_2G                 0u
#define RAW_ACCEL_FS_4G                 1u
#define RAW_ACCEL_AXIS_X                0u
#define RAW_ACCEL_AXIS_Y                1u
#define RAW_ACCEL_AXIS_Z                2u

/* 0xF0:0x67:0x25 flags mask (byte 3) */
#define RAW_STREAM_FLAG_TICKS           0x01u
#define RAW_STREAM_FLAG_ACCEL           0x02u
#define RAW_STREAM_FLAGS_VALID_MASK     (RAW_STREAM_FLAG_TICKS | RAW_STREAM_FLAG_ACCEL)

/* 4-Hz zero-speed idle auto-stop timeout: 120 s (480 ticks), well before 300 s WDT */
#define RAW_STREAM_IDLE_TIMEOUT_TICKS   480u

/**@brief Lock-free SPSC (GPIOTE ISR -> main loop) flywheel tick interval ring (108 B RAM). */
typedef struct
{
    uint16_t          entries[RAW_TICK_RING_CAPACITY];
    volatile uint32_t prev_rtc;
    volatile uint8_t  head;
    volatile uint8_t  tail;
    volatile uint8_t  isr_overflow_count;
    volatile bool     have_prev;
    volatile bool     enabled;
    uint8_t           last_isr_overflow;
    uint8_t           pending_drop_count;
    uint8_t           seq;
} raw_tick_ring_t;

/* ---- Pure Wire Encoders ---- */

/**@brief Encodes a 0xF8 flywheel tick batch packet (4..20 bytes).
 * @return Encoded length in bytes (4 + 2 * count), or 0 if out == NULL.
 */
uint8_t raw_stream_encode_f8(uint8_t          seq,
                             bool             overflow,
                             uint8_t          overflow_count,
                             const uint16_t * p_dt_rtc,
                             uint8_t          count,
                             uint8_t          out[RAW_STREAM_MAX_PKT_LEN]);

/**@brief Encodes a 0xF9 accelerometer FIFO batch packet (4..20 bytes).
 * @return Encoded length in bytes (4 + count), or 0 if out == NULL.
 */
uint8_t raw_stream_encode_f9(uint8_t        seq,
                             bool           overrun,
                             uint8_t        odr_code,
                             uint8_t        fs_code,
                             uint8_t        axis_code,
                             const int8_t * p_samples,
                             uint8_t        count,
                             uint8_t        out[RAW_STREAM_MAX_PKT_LEN]);

/* ---- SPSC Tick Ring Operations ---- */

void    raw_tick_ring_start(raw_tick_ring_t * p_ring);
void    raw_tick_ring_stop(raw_tick_ring_t * p_ring);
bool    raw_tick_ring_is_enabled(const raw_tick_ring_t * p_ring);

/**@brief ISR-safe push of raw 24-bit RTC1 counter value (32,768 Hz). */
void    raw_tick_ring_push_isr(raw_tick_ring_t * p_ring, uint32_t rtc1_now_24bit);

/**@brief Returns number of intervals currently queued in the ring. */
uint8_t raw_tick_ring_count(const raw_tick_ring_t * p_ring);

/**@brief Pops up to 8 intervals and encodes a 0xF8 packet.
 * @param[in]  allow_partial  If false, requires >= 8 queued intervals before emitting.
 * @param[out] out            Destination buffer (up to 20 bytes).
 * @param[out] p_sample_count Optional: number of intervals popped into packet.
 * @param[out] p_ovr_reported Optional: overflow_count value embedded in packet.
 * @return Packet length in bytes (4..20), or 0 if nothing ready to emit.
 */
uint8_t raw_tick_ring_pop_packet(raw_tick_ring_t * p_ring,
                                 bool              allow_partial,
                                 uint8_t           out[RAW_STREAM_MAX_PKT_LEN],
                                 uint8_t *         p_sample_count,
                                 uint8_t *         p_ovr_reported);

/**@brief Records dropped ticks (e.g. BLE TX buffer full) saturating at 255 for next packet. */
void    raw_tick_ring_record_drop(raw_tick_ring_t * p_ring, uint16_t dropped_ticks);

/**@brief Returns true on quiet 4-Hz sub-ticks (1 and 3) between 1-Hz bursts on 0 and 2. */
static inline bool raw_stream_is_quiet_subtick(uint8_t div_4hz)
{
    return (div_4hz == 1u) || (div_4hz == 3u);
}

/**@brief Returns the minimum MMA8652FC FIFO count required for pass index (0 or 1)
 *        on a quiet sub-tick so 50 Hz (25 samples / 500 ms) drains as <= 2 packets without overflow.
 */
static inline uint8_t raw_accel_drain_min_for_pass(uint8_t pass_idx)
{
    return (pass_idx == 0u) ? RAW_ACCEL_DRAIN_MIN_SAMPLES : 1u;
}

/**@brief Advances 4-Hz zero-speed idle timeout while raw streaming is active.
 * @return true once idle timeout (120 s) expires so caller auto-stops streams before WDT.
 */
bool    raw_stream_idle_tick_4hz(uint16_t * p_idle_ticks, bool stream_active, bool moving);

#endif /* RAW_STREAM_H__ */
