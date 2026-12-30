/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include "raw_stream.h"
#include <stddef.h>
#include <string.h>

typedef char raw_tick_ring_size_check[(sizeof(raw_tick_ring_t) <= 112u) ? 1 : -1];

static uint8_t add_sat_u8(uint8_t base, uint16_t add)
{
    uint32_t sum = (uint32_t)base + (uint32_t)add;
    return (sum > 255u) ? 255u : (uint8_t)sum;
}

uint8_t raw_stream_encode_f8(uint8_t          seq,
                             bool             overflow,
                             uint8_t          overflow_count,
                             const uint16_t * p_dt_rtc,
                             uint8_t          count,
                             uint8_t          out[RAW_STREAM_MAX_PKT_LEN])
{
    if (out == NULL)
    {
        return 0u;
    }

    if (p_dt_rtc == NULL)
    {
        count = 0u;
    }
    else if (count > RAW_TICK_MAX_PER_PKT)
    {
        count = RAW_TICK_MAX_PER_PKT;
    }

    out[0] = RAW_STREAM_PAGE_F8;
    out[1] = seq;
    out[2] = (uint8_t)((count & 0x0Fu) | (overflow ? 0x80u : 0x00u));
    out[3] = overflow_count;

    for (uint8_t i = 0u; i < count; i++)
    {
        uint16_t dt = p_dt_rtc[i];
        out[(uint8_t)(4u + (2u * i))]      = (uint8_t)(dt & 0xFFu);
        out[(uint8_t)(4u + (2u * i) + 1u)] = (uint8_t)((dt >> 8u) & 0xFFu);
    }

    return (uint8_t)(4u + (2u * count));
}

uint8_t raw_stream_encode_f9(uint8_t        seq,
                             bool           overrun,
                             uint8_t        odr_code,
                             uint8_t        fs_code,
                             uint8_t        axis_code,
                             const int8_t * p_samples,
                             uint8_t        count,
                             uint8_t        out[RAW_STREAM_MAX_PKT_LEN])
{
    if (out == NULL)
    {
        return 0u;
    }

    if (p_samples == NULL)
    {
        count = 0u;
    }
    else if (count > RAW_ACCEL_MAX_PER_PKT)
    {
        count = RAW_ACCEL_MAX_PER_PKT;
    }

    out[0] = RAW_STREAM_PAGE_F9;
    out[1] = seq;
    out[2] = (uint8_t)((count & 0x1Fu) | (overrun ? 0x80u : 0x00u));
    out[3] = (uint8_t)(((odr_code & 0x0Fu) << 4u) |
                       ((axis_code & 0x03u) << 2u) |
                       (fs_code & 0x03u));

    for (uint8_t i = 0u; i < count; i++)
    {
        out[(uint8_t)(4u + i)] = (uint8_t)p_samples[i];
    }

    return (uint8_t)(4u + count);
}

void raw_tick_ring_start(raw_tick_ring_t * p_ring)
{
    if (p_ring == NULL)
    {
        return;
    }

    p_ring->enabled = false;
    __asm__ volatile("" ::: "memory");

    p_ring->prev_rtc           = 0u;
    p_ring->head               = 0u;
    p_ring->tail               = 0u;
    p_ring->isr_overflow_count = 0u;
    p_ring->have_prev          = false;
    p_ring->last_isr_overflow  = 0u;
    p_ring->pending_drop_count = 0u;
    p_ring->seq                = 0u;

    __asm__ volatile("" ::: "memory");
    p_ring->enabled = true;
    __asm__ volatile("" ::: "memory");
}

void raw_tick_ring_stop(raw_tick_ring_t * p_ring)
{
    if (p_ring == NULL)
    {
        return;
    }

    p_ring->enabled = false;
    __asm__ volatile("" ::: "memory");
    p_ring->head      = 0u;
    p_ring->tail      = 0u;
    p_ring->have_prev = false;
}

bool raw_tick_ring_is_enabled(const raw_tick_ring_t * p_ring)
{
    return (p_ring != NULL) && p_ring->enabled;
}

void raw_tick_ring_push_isr(raw_tick_ring_t * p_ring, uint32_t rtc1_now_24bit)
{
    if (p_ring == NULL || !p_ring->enabled)
    {
        return;
    }

    uint32_t now = rtc1_now_24bit & 0xFFFFFFu;
    if (!p_ring->have_prev)
    {
        p_ring->prev_rtc = now;
        __asm__ volatile("" ::: "memory");
        p_ring->have_prev = true;
        return;
    }

    uint32_t dt24 = (now - p_ring->prev_rtc) & 0xFFFFFFu;
    p_ring->prev_rtc = now;
    uint16_t dt16 = (dt24 >= (uint32_t)RAW_TICK_DT_SATURATED)
        ? RAW_TICK_DT_SATURATED
        : (uint16_t)dt24;

    uint8_t head = p_ring->head;
    uint8_t next = (uint8_t)(head + 1u);
    if (next >= RAW_TICK_RING_CAPACITY)
    {
        next = 0u;
    }

    if (next == p_ring->tail)
    {
        p_ring->isr_overflow_count++;
        return;
    }

    p_ring->entries[head] = dt16;
    __asm__ volatile("" ::: "memory");
    p_ring->head = next;
}

uint8_t raw_tick_ring_count(const raw_tick_ring_t * p_ring)
{
    if (p_ring == NULL)
    {
        return 0u;
    }
    uint8_t head = p_ring->head;
    uint8_t tail = p_ring->tail;
    if (head >= tail)
    {
        return (uint8_t)(head - tail);
    }
    return (uint8_t)(RAW_TICK_RING_CAPACITY - tail + head);
}

uint8_t raw_tick_ring_pop_packet(raw_tick_ring_t * p_ring,
                                 bool              allow_partial,
                                 uint8_t           out[RAW_STREAM_MAX_PKT_LEN],
                                 uint8_t *         p_sample_count,
                                 uint8_t *         p_ovr_reported)
{
    if (p_sample_count != NULL)
    {
        *p_sample_count = 0u;
    }
    if (p_ovr_reported != NULL)
    {
        *p_ovr_reported = 0u;
    }
    if (p_ring == NULL || out == NULL || !p_ring->enabled)
    {
        return 0u;
    }

    /* Harvest monotonic ISR overflow delta without racing ISR writes. */
    uint8_t cur_isr_ovr = p_ring->isr_overflow_count;
    __asm__ volatile("" ::: "memory");
    uint8_t isr_delta = (uint8_t)(cur_isr_ovr - p_ring->last_isr_overflow);
    p_ring->last_isr_overflow = cur_isr_ovr;
    if (isr_delta > 0u)
    {
        p_ring->pending_drop_count = add_sat_u8(p_ring->pending_drop_count, isr_delta);
    }

    uint8_t queued = raw_tick_ring_count(p_ring);
    if (!allow_partial && queued < RAW_TICK_MAX_PER_PKT)
    {
        return 0u;
    }
    if (queued == 0u && p_ring->pending_drop_count == 0u)
    {
        return 0u;
    }

    uint8_t n = (queued > RAW_TICK_MAX_PER_PKT) ? RAW_TICK_MAX_PER_PKT : queued;
    uint16_t batch[RAW_TICK_MAX_PER_PKT];
    uint8_t tail = p_ring->tail;

    __asm__ volatile("" ::: "memory");
    for (uint8_t i = 0u; i < n; i++)
    {
        batch[i] = p_ring->entries[tail];
        tail++;
        if (tail >= RAW_TICK_RING_CAPACITY)
        {
            tail = 0u;
        }
    }
    __asm__ volatile("" ::: "memory");
    p_ring->tail = tail;

    uint8_t ovr = p_ring->pending_drop_count;
    p_ring->pending_drop_count = 0u;

    if (p_sample_count != NULL)
    {
        *p_sample_count = n;
    }
    if (p_ovr_reported != NULL)
    {
        *p_ovr_reported = ovr;
    }

    return raw_stream_encode_f8(p_ring->seq++, (ovr > 0u), ovr, batch, n, out);
}

void raw_tick_ring_record_drop(raw_tick_ring_t * p_ring, uint16_t dropped_ticks)
{
    if (p_ring == NULL || dropped_ticks == 0u)
    {
        return;
    }
    p_ring->pending_drop_count = add_sat_u8(p_ring->pending_drop_count, dropped_ticks);
}

bool raw_stream_idle_tick_4hz(uint16_t * p_idle_ticks, bool stream_active, bool moving)
{
    if (p_idle_ticks == NULL)
    {
        return false;
    }
    if (!stream_active || moving)
    {
        *p_idle_ticks = 0u;
        return false;
    }
    if (*p_idle_ticks < RAW_STREAM_IDLE_TIMEOUT_TICKS)
    {
        (*p_idle_ticks)++;
    }
    if (*p_idle_ticks >= RAW_STREAM_IDLE_TIMEOUT_TICKS)
    {
        *p_idle_ticks = 0u;
        return true;
    }
    return false;
}
