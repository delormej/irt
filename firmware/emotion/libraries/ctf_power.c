/* Copyright (c) 2017 Inside Ride Technologies, LLC. All Rights Reserved.
*/
#include <stdbool.h>
#include <stddef.h>
#include "string.h"
#include "app_util.h"
#include "ctf_power.h"
#include "speed_event_fifo.h"

#ifndef MATH_PI
#define MATH_PI                     3.14159f
#endif

#define CTF_DEFINED_MESSAGE         0x10
#define CTF_ZERO_OFFSET             0x01
#define EVENTS_PER_SECOND           4
#define CTF_TS_HZ                   2000u
#define CTF_WINDOW_TOL_2000         125u                // +62.5 ms tolerance in 1/2000 s
#define CTF_CADENCE_TIMEOUT_UNITS	6000				// 3 seconds * 1/2000 of a second.
#define GET_TIMESTAMP(p_ctf)        ((uint16_t)((p_ctf)->timestamp_msb << 8 | (p_ctf)->timestamp_lsb))
#define GET_TICKS(p_ctf)            ((uint16_t)((p_ctf)->torque_ticks_msb << 8 | (p_ctf)->torque_ticks_lsb))
#define GET_SLOPE(p_ctf)            ((uint16_t)((p_ctf)->slope_msb << 8 | (p_ctf)->slope_lsb))
#define DELTA_ROLLOVER_16(prior, current)	((uint16_t)((uint16_t)(current) - (uint16_t)(prior)))
#define DELTA_ROLLOVER_8(prior, current)	((uint8_t)((uint8_t)(current) - (uint8_t)(prior)))
#define ANT_BP_PAGE_CALIBRATION			0x01	// Calibration page
#define ANT_BP_PAGE_CTF_MAIN            0x20    // Crank Torque Frequency Main Data Page

static uint16_t page_count;
static ant_bp_ctf_t ctf_main_page[SPEED_EVENT_CACHE_SIZE];
static event_fifo_t ctf_main_page_fifo;
static bool ctf_in_use = false;
static bool in_calibration = false;

typedef struct
{
    uint8_t events;
    uint16_t time;
    uint16_t ticks;
} ctf_power_delta_t;

static float get_torque(ctf_power_delta_t delta, uint16_t slope)
{
    if (delta.ticks == 0 || delta.time == 0)
        return 0.0f;

    // The average torque per revolution of the pedal is calculated using the calibrated Offset parameter.
    float torque_frequency = (1.0f / ( (delta.time * 0.0005f) / delta.ticks)) - getCtfOffset(); // hz

    // Torque in Nm is calculated from torque rate (Torque Frequency) using the calibrated sensitivity Slope
    float torque = torque_frequency / (slope/10);    

    return torque;
}

static uint8_t get_cadence(ctf_power_delta_t delta)
{
    if (delta.events == 0 || delta.time == 0)
        return 0;

    float cadence_period = (delta.time / delta.events) * 0.0005f; // Seconds
    return (uint8_t) ROUNDED_DIV(60, cadence_period); // Revs per minute (RPM)
}

static int16_t get_watts(ant_bp_ctf_t* p_current, ctf_power_delta_t delta)
{
    uint8_t cadence;
    float torque;
    int16_t watts = 0;

    cadence = get_cadence(delta);
    if (cadence > 0)
    {
        torque = get_torque(delta, GET_SLOPE(p_current));
        float w = torque * cadence * (MATH_PI / 30.0f); // watts
        if (w > 0.0f)
        {
            watts = (int16_t)(uint16_t)(w + 0.5f);
        }
    }

    return watts;
}

static ctf_power_delta_t get_ctf_delta_from_current(ant_bp_ctf_t* p_current, uint8_t events)
{
    ant_bp_ctf_t* p_previous = (ant_bp_ctf_t*)speed_event_fifo_oldest(&ctf_main_page_fifo, events);

    ctf_power_delta_t delta = {
        .events = DELTA_ROLLOVER_8(p_previous->event_count, p_current->event_count),
        .time = DELTA_ROLLOVER_16(GET_TIMESTAMP(p_previous), GET_TIMESTAMP(p_current)),
        .ticks = DELTA_ROLLOVER_16(GET_TICKS(p_previous), GET_TICKS(p_current))
    };
    return delta;
}

static ant_bp_ctf_t* get_current_ctf_main()
{
    return (ant_bp_ctf_t*) speed_event_fifo_get(&ctf_main_page_fifo);
}

static void ctf_reset()
{
    ctf_in_use = true;
    in_calibration = false;
    page_count = 0;
    ctf_main_page_fifo = speed_event_fifo_init((uint8_t*)ctf_main_page, 
        sizeof(ant_bp_ctf_t)); 
}

static void ctf_offset_reset()
{ 
    in_calibration = true;
    ctf_in_use = true;
    resetCtfOffsetSamples();
}

static void add_ctf_page(ant_bp_ctf_t* p_page)
{
    //TODO: do we want to put events that don't have net new data? i.e. timestamp hasn't advanced?
    page_count++;
    speed_event_fifo_put(&ctf_main_page_fifo, (uint8_t*)p_page);   
}

bool ctf_get_average_power_window(uint8_t seconds, float* p_avg_watts, float* p_span_s)
{
    if (p_avg_watts != NULL)
    {
        *p_avg_watts = 0.0f;
    }
    if (p_span_s != NULL)
    {
        *p_span_s = 0.0f;
    }

    if (seconds == 0u || ctf_main_page_fifo.count < 2u)
    {
        return false;
    }

    ant_bp_ctf_t* p_current = get_current_ctf_main();
    uint16_t curr_ts = GET_TIMESTAMP(p_current);

    uint8_t clamped_sec = (seconds > 15u) ? 15u : seconds;
    uint16_t target_2000 = (uint16_t)clamped_sec * CTF_TS_HZ;
    uint16_t max_2000 = (uint16_t)(target_2000 + CTF_WINDOW_TOL_2000);
    uint16_t fallback_max_2000 = (uint16_t)(target_2000 + CTF_TS_HZ);

    ant_bp_ctf_t* p_best = NULL;
    uint16_t best_dt = 0u;

    for (uint8_t i = 1u; i < ctf_main_page_fifo.count; i++)
    {
        ant_bp_ctf_t* p_cand = (ant_bp_ctf_t*)speed_event_fifo_oldest(&ctf_main_page_fifo, i);
        uint16_t dt = DELTA_ROLLOVER_16(GET_TIMESTAMP(p_cand), curr_ts);

        if (dt <= max_2000)
        {
            if (dt >= best_dt)
            {
                best_dt = dt;
                p_best = p_cand;
            }
        }
        else if (i == 1u && dt <= fallback_max_2000)
        {
            best_dt = dt;
            p_best = p_cand;
        }
        else
        {
            break;
        }
    }

    if (p_best == NULL || best_dt == 0u)
    {
        return false;
    }

    ctf_power_delta_t delta = {
        .events = DELTA_ROLLOVER_8(p_best->event_count, p_current->event_count),
        .time   = best_dt,
        .ticks  = DELTA_ROLLOVER_16(GET_TICKS(p_best), GET_TICKS(p_current))
    };

    float watts = (delta.events == 0u) ? 0.0f : (float)get_watts(p_current, delta);

    if (p_avg_watts != NULL)
    {
        *p_avg_watts = watts;
    }
    if (p_span_s != NULL)
    {
        *p_span_s = (float)best_dt / (float)CTF_TS_HZ;
    }

    return true;
}

int16_t ctf_get_average_power(uint8_t seconds)
{
    float avg_watts = 0.0f;
    if (!ctf_get_average_power_window(seconds, &avg_watts, NULL))
    {
        return 0;
    }
    return (int16_t)avg_watts;
}

// returns NO_EVENTS, CADENCE_TIMEOUT, CTF_SUCCESS
uint32_t ctf_get_power(int16_t* p_watts)
{
    uint32_t err = CTF_NO_EVENTS;
    ant_bp_ctf_t* p_current;
    ctf_power_delta_t delta;

    // Must have 2 events in order to calculate power.
    if (page_count < 2)
        return err;

    p_current = get_current_ctf_main();
    delta = get_ctf_delta_from_current(p_current, 1);

    if (delta.events == 0)
    {
        if (delta.time > CTF_CADENCE_TIMEOUT_UNITS)
        {
            // If after 3 seconds there is no cadence update, report 0 cadence/power.
            *p_watts = 0;
            err = CTF_CADENCE_TIMEOUT;
        }
    }
    else 
    {
        *p_watts = get_watts(p_current, delta);
        err = CTF_SUCCESS;
    }
    return err;
}

void ctf_set_calibration_page(ant_bp_ctf_calibration_t* p_page)
{
    if (p_page->page_number == ANT_BP_PAGE_CALIBRATION &&
         p_page->calibration_id == CTF_DEFINED_MESSAGE && 
         p_page->ctf_defined_id == CTF_ZERO_OFFSET)
    {
        if (!in_calibration)
            ctf_offset_reset();       
        addCtfOffsetSample(p_page->offset_msb << 8 | p_page->offset_lsb);
    } 
}

bool ctf_is_new_main_page(const ant_bp_ctf_t* p_page)
{
    if (p_page == NULL || p_page->page_number != ANT_BP_PAGE_CTF_MAIN)
        return false;

    if (!ctf_in_use || in_calibration || ctf_main_page_fifo.count == 0u)
        return true;

    const ant_bp_ctf_t* p_newest = get_current_ctf_main();
    return (p_page->event_count != p_newest->event_count) ||
           (GET_TIMESTAMP(p_page) != GET_TIMESTAMP(p_newest));
}

bool ctf_set_main_page(ant_bp_ctf_t* p_page)
{
    if (p_page == NULL || p_page->page_number != ANT_BP_PAGE_CTF_MAIN)
        return false;

    if (!ctf_in_use || in_calibration)
        ctf_reset();

    if (!ctf_is_new_main_page(p_page))
        return false;

    add_ctf_page(p_page);
    return true;
}

void ctf_avg_power_reset(void)
{
    page_count = 0;
    ctf_main_page_fifo = speed_event_fifo_init((uint8_t*)ctf_main_page,
        sizeof(ant_bp_ctf_t));
}

void ctf_clear(void)
{
    ctf_in_use = false;
    in_calibration = false;
    ctf_avg_power_reset();
}

uint8_t ctf_avg_power_samples(void)
{
    return ctf_main_page_fifo.count;
}

bool ctf_power_in_use()
{
    return ctf_in_use;
}
