#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "accelerometer.h"
#include "raw_stream.h"

/* MMA8652FC register addresses & bits mirrored from datasheet for assertions */
#define REG_STATUS              0x00u
#define REG_OUT_X_MSB           0x01u
#define REG_F_SETUP             0x09u
#define REG_SYSMOD              0x0Bu
#define REG_INT_SOURCE          0x0Cu
#define REG_WHO_AM_I            0x0Du
#define REG_XYZ_DATA_CFG        0x0Eu
#define REG_HP_FILTER_CUTOFF    0x0Fu
#define REG_FF_MT_CFG           0x15u
#define REG_FF_MT_SRC           0x16u
#define REG_FF_MT_THS           0x17u
#define REG_TRANSIENT_CFG       0x1Du
#define REG_TRANSIENT_SRC       0x1Eu
#define REG_TRANSIENT_THS       0x1Fu
#define REG_TRANSIENT_COUNT     0x20u
#define REG_ASLP_COUNT          0x29u
#define REG_CTRL_REG1           0x2Au
#define REG_CTRL_REG2           0x2Bu
#define REG_CTRL_REG3           0x2Cu
#define REG_CTRL_REG4           0x2Du
#define REG_CTRL_REG5           0x2Eu

#define BIT_ACTIVE              0x01u
#define BIT_F_READ              0x02u
#define BIT_SLPE                0x04u
#define BIT_RST                 0x40u
#define BIT_INT_FF_MT           0x04u
#define BIT_INT_TRANS           0x20u
#define BIT_INT_ASLP            0x80u
#define FMODE_MASK              0xC0u

/* ---------------------------------------------------------------------------
 * Stateful virtual MMA8652FC + TWI mock (tests real accelerometer.c logic)
 * ---------------------------------------------------------------------------*/

typedef struct {
    uint8_t  regs[0x32];
    uint8_t  sysmod;                /* 0=STANDBY, 1=WAKE, 2=SLEEP */
    bool     src_aslp;              /* Latched on SYSMOD transitions, cleared by reading SYSMOD */
    bool     src_ff_mt;
    bool     src_trans;
    bool     hpf_unsettled;         /* True after STANDBY->ACTIVE until >=150 ms settle delay */
    uint32_t settle_delay_ms;       /* Accumulated delay since entering ACTIVE */
    uint32_t total_delay_ms;

    /* TWI / bare-metal instrumentation */
    uint32_t sd_twi_write_count;
    uint32_t sd_twi_read_count;
    uint32_t bare_clear_bus_count;
    uint32_t bare_init_count;
    uint32_t bare_deinit_count;
    uint32_t bare_write_count;
    uint32_t bare_read_count;
    bool     bare_bus_open;
    bool     saw_dirty_on_first_sd_write;
    bool     first_sd_write_captured;
    uint32_t f_read_rule_violations;
    uint32_t active_reg_write_violations;
    uint32_t app_error_count;

    /* Fault / behavior injection */
    int      fail_sd_write_at;      /* 1-based write index to fail, or 0 */
    int      fail_bare_write_at;    /* 1-based non-reset bare write index to fail, or 0 */
    bool     nack_software_reset;   /* MMA8652FC quirk: NACK CTRL_REG2=0x40 */
    uint8_t  reset_polls_remaining; /* Number of CTRL_REG2 reads still returning RST=1 */
    bool     force_pin_shake_low;   /* Simulate stuck PIN_SHAKE=0 */
    uint8_t  pending_reg_addr;      /* For twi_master_transfer write-then-read */
    bool     fifo_mock_enabled;
    uint8_t  fifo_count;
    bool     fifo_ovr;
    int8_t   fifo_samples[32];
    uint8_t  fifo_read_idx;
    bool     fail_sd_read;
} mock_mma_t;

static mock_mma_t s_mma;

static void mock_mma_por_regs(void)
{
    memset(s_mma.regs, 0, sizeof(s_mma.regs));
    s_mma.regs[REG_WHO_AM_I] = 0x4Au;
    s_mma.sysmod        = 0u; /* STANDBY */
    s_mma.src_aslp      = false;
    s_mma.src_ff_mt     = false;
    s_mma.src_trans     = false;
    s_mma.hpf_unsettled = false;
    s_mma.settle_delay_ms = 0u;
}

static void mock_mma_reset_all(void)
{
    memset(&s_mma, 0, sizeof(s_mma));
    mock_mma_por_regs();
}

static bool mock_mma_int1_pin_high(void)
{
    if (s_mma.force_pin_shake_low)
    {
        return false;
    }
    uint8_t en  = s_mma.regs[REG_CTRL_REG4];
    uint8_t cfg = s_mma.regs[REG_CTRL_REG5];

    bool aslp_active  = ((en & BIT_INT_ASLP) != 0u)  && ((cfg & BIT_INT_ASLP) != 0u)  && s_mma.src_aslp;
    bool ff_mt_active = ((en & BIT_INT_FF_MT) != 0u) && ((cfg & BIT_INT_FF_MT) != 0u) && s_mma.src_ff_mt;
    bool trans_active = ((en & BIT_INT_TRANS) != 0u) && ((cfg & BIT_INT_TRANS) != 0u) &&
                        (s_mma.src_trans || s_mma.hpf_unsettled);

    /* Active-LOW default polarity (IPOL=0 in CTRL_REG3) */
    return !(aslp_active || ff_mt_active || trans_active);
}

static void mock_mma_apply_write(uint8_t reg, uint8_t val)
{
    if (reg >= sizeof(s_mma.regs))
    {
        return;
    }

    if (reg == REG_CTRL_REG2 && ((val & BIT_RST) != 0u))
    {
        mock_mma_por_regs();
        s_mma.regs[REG_CTRL_REG2] = BIT_RST; /* cleared after reset_polls_remaining */
        return;
    }

    uint8_t old_ctrl1 = s_mma.regs[REG_CTRL_REG1];
    bool    was_active = (old_ctrl1 & BIT_ACTIVE) != 0u;
    uint8_t old_fmode  = s_mma.regs[REG_F_SETUP] & FMODE_MASK;

    /* Datasheet rule: F_READ can ONLY change when ACTIVE==0 AND FMODE==00 */
    if (reg == REG_CTRL_REG1)
    {
        bool f_read_changed = ((old_ctrl1 ^ val) & BIT_F_READ) != 0u;
        if (f_read_changed && (was_active || (old_fmode != 0u)))
        {
            s_mma.f_read_rule_violations++;
        }
    }
    else if (was_active && reg != REG_CTRL_REG2)
    {
        /* Most config registers cannot be changed while ACTIVE=1 */
        s_mma.active_reg_write_violations++;
    }

    s_mma.regs[reg] = val;

    if (reg == REG_CTRL_REG1)
    {
        bool now_active = (val & BIT_ACTIVE) != 0u;
        uint8_t new_sysmod = now_active ? 1u : 0u; /* WAKE or STANDBY */
        if (new_sysmod != s_mma.sysmod)
        {
            /* Model MMA8652FC latching SRC_ASLP on SYSMOD transitions when ASLP enabled */
            if ((s_mma.regs[REG_CTRL_REG4] & BIT_INT_ASLP) != 0u)
            {
                s_mma.src_aslp = true;
            }
            if (now_active)
            {
                /* Entering ACTIVE starts HPF startup transient spike until settled */
                s_mma.hpf_unsettled   = true;
                s_mma.settle_delay_ms = 0u;
                if ((s_mma.regs[REG_TRANSIENT_CFG] & 0x0Eu) != 0u)
                {
                    s_mma.src_trans = true;
                }
            }
            else
            {
                s_mma.hpf_unsettled = false;
                s_mma.src_trans     = false;
            }
            s_mma.sysmod = new_sysmod;
        }
    }
}

static uint8_t mock_mma_apply_read(uint8_t reg)
{
    if (reg == REG_STATUS && s_mma.fifo_mock_enabled)
    {
        return (uint8_t)((s_mma.fifo_ovr ? 0x80u : 0u) | (s_mma.fifo_count & 0x3Fu));
    }
    if (reg == REG_CTRL_REG2)
    {
        if ((s_mma.regs[REG_CTRL_REG2] & BIT_RST) != 0u)
        {
            if (s_mma.reset_polls_remaining > 0u)
            {
                s_mma.reset_polls_remaining--;
            }
            else
            {
                s_mma.regs[REG_CTRL_REG2] &= (uint8_t)~BIT_RST;
            }
        }
        return s_mma.regs[REG_CTRL_REG2];
    }
    if (reg == REG_INT_SOURCE)
    {
        uint8_t src = 0u;
        if (s_mma.src_aslp)  src |= BIT_INT_ASLP;
        if (s_mma.src_trans) src |= BIT_INT_TRANS;
        if (s_mma.src_ff_mt) src |= BIT_INT_FF_MT;
        return src;
    }
    if (reg == REG_SYSMOD)
    {
        uint8_t m = s_mma.sysmod;
        s_mma.src_aslp = false; /* Reading SYSMOD clears SRC_ASLP */
        return m;
    }
    if (reg == REG_FF_MT_SRC)
    {
        s_mma.src_ff_mt = false;
        return 0u;
    }
    if (reg == REG_TRANSIENT_SRC)
    {
        s_mma.src_trans = false;
        return 0u;
    }
    if (reg < sizeof(s_mma.regs))
    {
        return s_mma.regs[reg];
    }
    return 0u;
}

/* ---------------------------------------------------------------------------
 * Firmware stubs linked with accelerometer.c under -DUNIT_TEST
 * ---------------------------------------------------------------------------*/

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
    s_mma.app_error_count++;
}

bool twi_master_init(void)
{
    return true;
}

bool twi_master_transfer(uint8_t address, uint8_t *data, uint8_t data_length, bool issue_stop_condition)
{
    (void)issue_stop_condition;
    if ((address & 0x01u) == 0u)
    {
        /* Write */
        if (data_length == 2u)
        {
            s_mma.sd_twi_write_count++;
            if (!s_mma.first_sd_write_captured)
            {
                s_mma.first_sd_write_captured     = true;
                s_mma.saw_dirty_on_first_sd_write = accelerometer_stream_was_dirty();
            }
            if (s_mma.fail_sd_write_at > 0 && (int)s_mma.sd_twi_write_count == s_mma.fail_sd_write_at)
            {
                return false;
            }
            mock_mma_apply_write(data[0], data[1]);
            return true;
        }
        if (data_length == 1u)
        {
            s_mma.pending_reg_addr = data[0];
            return true;
        }
        return false;
    }
    else
    {
        /* Read */
        s_mma.sd_twi_read_count++;
        if (s_mma.fail_sd_read)
        {
            return false;
        }
        if (s_mma.fifo_mock_enabled && s_mma.pending_reg_addr == REG_OUT_X_MSB)
        {
            uint8_t n = (uint8_t)(data_length / 3u);
            for (uint8_t i = 0u; i < n; i++)
            {
                int8_t s = s_mma.fifo_samples[(s_mma.fifo_read_idx + i) & 31u];
                data[(uint8_t)(3u * i)]      = (uint8_t)s;       /* X (BOARD_IRT_V2_REV_A1 / IRT_REV_2A1_H) */
                data[(uint8_t)(3u * i + 1u)] = (uint8_t)(s + 1); /* Y */
                data[(uint8_t)(3u * i + 2u)] = (uint8_t)(s - 1); /* Z */
            }
            s_mma.fifo_read_idx = (uint8_t)((s_mma.fifo_read_idx + n) & 31u);
            if (n >= s_mma.fifo_count)
            {
                s_mma.fifo_count = 0u;
            }
            else
            {
                s_mma.fifo_count = (uint8_t)(s_mma.fifo_count - n);
            }
            return true;
        }
        for (uint8_t i = 0u; i < data_length; i++)
        {
            data[i] = mock_mma_apply_read((uint8_t)(s_mma.pending_reg_addr + i));
        }
        return true;
    }
}

void test_bare_twi1_clear_bus(void)
{
    s_mma.bare_clear_bus_count++;
}

void test_bare_twi1_init(void)
{
    s_mma.bare_init_count++;
    s_mma.bare_bus_open = true;
}

void test_bare_twi1_deinit(void)
{
    s_mma.bare_deinit_count++;
    s_mma.bare_bus_open = false;
}

bool test_bare_twi1_write2(uint8_t reg, uint8_t val)
{
    if (reg == REG_CTRL_REG2 && ((val & BIT_RST) != 0u))
    {
        mock_mma_apply_write(reg, val);
        return !s_mma.nack_software_reset;
    }

    s_mma.bare_write_count++;
    if (s_mma.fail_bare_write_at > 0 && (int)s_mma.bare_write_count == s_mma.fail_bare_write_at)
    {
        return false;
    }
    mock_mma_apply_write(reg, val);
    return true;
}

bool test_bare_twi1_read1(uint8_t reg, uint8_t *p_val)
{
    s_mma.bare_read_count++;
    *p_val = mock_mma_apply_read(reg);
    return true;
}

void test_bare_delay_ms(uint32_t ms)
{
    s_mma.total_delay_ms += ms;
    if (s_mma.hpf_unsettled)
    {
        s_mma.settle_delay_ms += ms;
        if (s_mma.settle_delay_ms >= 150u)
        {
            s_mma.hpf_unsettled = false;
            /* With ELE=0 (unlatched), HPF settling clears the real-time transient output */
            if ((s_mma.regs[REG_TRANSIENT_CFG] & 0x10u) == 0u)
            {
                s_mma.src_trans = false;
            }
        }
    }
}

bool test_bare_pin_shake_read(void)
{
    return mock_mma_int1_pin_high();
}

/* ---------------------------------------------------------------------------
 * Unit tests
 * ---------------------------------------------------------------------------*/

static void test_accel_init_clears_dirty_and_releases_pin_shake(CuTest *tc)
{
    mock_mma_reset_all();
    test_accel_set_dirty_magic_raw(0x41435354UL);
    CuAssertTrue(tc, accelerometer_stream_was_dirty());

    accelerometer_init();

    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, mock_mma_int1_pin_high());
    CuAssertIntEquals(tc, 0, (int)s_mma.app_error_count);
    CuAssertIntEquals(tc, 0, (int)s_mma.f_read_rule_violations);
}

static void test_accel_corrupt_noinit_not_dirty(CuTest *tc)
{
    mock_mma_reset_all();

    test_accel_set_dirty_magic_raw(0x00000000UL);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());

    test_accel_set_dirty_magic_raw(0xFFFFFFFFUL);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());

    test_accel_set_dirty_magic_raw(0xA5A5A5A5UL);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());

    test_accel_set_dirty_magic_raw(0x00000001UL);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
}

static void test_accel_stream_start_dirty_before_twi_and_idempotent_double_start(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();

    s_mma.first_sd_write_captured = false;
    s_mma.saw_dirty_on_first_sd_write = false;
    uint32_t writes_before = s_mma.sd_twi_write_count;

    CuAssertTrue(tc, accelerometer_stream_start());
    CuAssertTrue(tc, s_mma.saw_dirty_on_first_sd_write);
    CuAssertTrue(tc, accelerometer_stream_was_dirty());
    CuAssertTrue(tc, accelerometer_stream_is_enabled());
    CuAssertIntEquals(tc, 0xA3, (int)s_mma.regs[REG_CTRL_REG1]);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG4]);
    CuAssertIntEquals(tc, 0x50, (int)s_mma.regs[REG_F_SETUP]);
    CuAssertIntEquals(tc, 0, (int)s_mma.f_read_rule_violations);
    CuAssertTrue(tc, s_mma.sd_twi_write_count > writes_before);

    /* Calling stream_start again while active (e.g. flags 0x02 -> 0x03) must be a zero-TWI no-op */
    uint32_t writes_after_first = s_mma.sd_twi_write_count;
    CuAssertTrue(tc, accelerometer_stream_start());
    CuAssertIntEquals(tc, (int)writes_after_first, (int)s_mma.sd_twi_write_count);
    CuAssertIntEquals(tc, 0, (int)s_mma.f_read_rule_violations);
}

static void test_accel_stream_start_twi_failure_rolls_back_and_clears_dirty(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();

    /* Fail 3rd TWI write inside accelerometer_stream_start() */
    s_mma.sd_twi_write_count = 0u;
    s_mma.fail_sd_write_at   = 3;

    CuAssertTrue(tc, !accelerometer_stream_start());
    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, mock_mma_int1_pin_high());
}

static void test_accel_stream_stop_clears_src_aslp_and_returns_restored_flag(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();

    /* Stopping when not enabled returns false and performs zero TWI traffic */
    uint32_t writes_before = s_mma.sd_twi_write_count;
    CuAssertTrue(tc, !accelerometer_stream_stop());
    CuAssertIntEquals(tc, (int)writes_before, (int)s_mma.sd_twi_write_count);

    /* Start, then stop: must return true, restore normal config, clear SRC_ASLP so INT1 is HIGH, clear dirty */
    CuAssertTrue(tc, accelerometer_stream_start());
    CuAssertTrue(tc, accelerometer_stream_was_dirty());

    CuAssertTrue(tc, accelerometer_stream_stop());
    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertIntEquals(tc, 0x99, (int)s_mma.regs[REG_CTRL_REG1]);
    CuAssertIntEquals(tc, 0x84, (int)s_mma.regs[REG_CTRL_REG4]);
    CuAssertIntEquals(tc, 0x80, (int)s_mma.regs[REG_CTRL_REG5]);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_F_SETUP]);
    CuAssertTrue(tc, !s_mma.src_aslp);
    CuAssertTrue(tc, mock_mma_int1_pin_high());
    CuAssertIntEquals(tc, 0, (int)s_mma.f_read_rule_violations);
}

static void test_accel_stream_mark_stopped_zero_twi_writes(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();
    CuAssertTrue(tc, accelerometer_stream_start());

    uint32_t writes_before = s_mma.sd_twi_write_count;
    accelerometer_stream_mark_stopped();

    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertIntEquals(tc, (int)writes_before, (int)s_mma.sd_twi_write_count);
}

static void test_accel_restore_wakeup_for_sleep_non_aslp_hpf_transient_and_nack_tolerance(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();
    CuAssertTrue(tc, accelerometer_stream_start());

    /* Simulate MMA8652FC NACKing CTRL_REG2=SOFTWARE_RESET and taking 2 polls to finish reset */
    s_mma.nack_software_reset   = true;
    s_mma.reset_polls_remaining = 2u;

    bool safe = accelerometer_restore_wakeup_for_sleep();

    CuAssertTrue(tc, safe);
    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, !s_mma.bare_bus_open);
    CuAssertTrue(tc, s_mma.bare_clear_bus_count >= 1u);
    CuAssertTrue(tc, s_mma.bare_deinit_count >= 1u);

    /* Non-ASLP HPF Transient wake invariants:
     * - NO INT_EN_ASLP (prevents 81.6 s WAKE->SLEEP self-wake!)
     * - SLPE == 0 (AUTO_SLEEP disabled)
     * - HPF enabled (HPF_BYP == 0) on all 3 axes with ELE=0 (works flat, tilted, vertical)
     * - INT_EN_TRANS routed to INT1 (INT_CFG_TRANS)
     * - HPF settled (>= 150 ms) and PIN_SHAKE reads HIGH */
    CuAssertIntEquals(tc, 0x00, (int)(s_mma.regs[REG_CTRL_REG4] & BIT_INT_ASLP));
    CuAssertIntEquals(tc, BIT_INT_TRANS, (int)s_mma.regs[REG_CTRL_REG4]);
    CuAssertIntEquals(tc, BIT_INT_TRANS, (int)s_mma.regs[REG_CTRL_REG5]);
    CuAssertIntEquals(tc, 0x00, (int)(s_mma.regs[REG_CTRL_REG2] & BIT_SLPE));
    CuAssertIntEquals(tc, 0x03, (int)s_mma.regs[REG_CTRL_REG2]); /* MODS=11 Low Power */
    CuAssertIntEquals(tc, 0x0E, (int)s_mma.regs[REG_TRANSIENT_CFG]);
    CuAssertIntEquals(tc, 0x04, (int)s_mma.regs[REG_TRANSIENT_THS]);
    CuAssertIntEquals(tc, 0x02, (int)s_mma.regs[REG_TRANSIENT_COUNT]);
    CuAssertIntEquals(tc, 0x19, (int)s_mma.regs[REG_CTRL_REG1]); /* 100 Hz, F_READ=0, ACTIVE=1 */
    CuAssertTrue(tc, s_mma.settle_delay_ms >= 150u);
    CuAssertTrue(tc, mock_mma_int1_pin_high());
    CuAssertIntEquals(tc, 0, (int)s_mma.f_read_rule_violations);
    CuAssertIntEquals(tc, 0, (int)s_mma.active_reg_write_violations);
}

static void test_accel_restore_wakeup_for_sleep_fallback_on_stuck_pin_or_twi_error(CuTest *tc)
{
    /* Case 1: PIN_SHAKE stuck LOW after config -> must silence MMA8652FC and return false */
    mock_mma_reset_all();
    test_accel_set_dirty_magic_raw(0x41435354UL);
    s_mma.force_pin_shake_low = true;

    bool safe = accelerometer_restore_wakeup_for_sleep();
    CuAssertTrue(tc, !safe);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, !s_mma.bare_bus_open);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG1]); /* STANDBY */
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG4]); /* All interrupts disabled */

    /* Case 2: TWI write fails mid-sequence -> must fall back to STANDBY + CTRL_REG4=0 and return false */
    mock_mma_reset_all();
    test_accel_set_dirty_magic_raw(0x41435354UL);
    s_mma.fail_bare_write_at = 5;

    safe = accelerometer_restore_wakeup_for_sleep();
    CuAssertTrue(tc, !safe);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, !s_mma.bare_bus_open);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG1]);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG4]);
}

static void test_accel_bare_standby_for_sleep_silences_all_interrupts(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();
    s_mma.nack_software_reset = true;

    accelerometer_bare_standby_for_sleep();

    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, !s_mma.bare_bus_open);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG1]);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG4]);
    CuAssertTrue(tc, mock_mma_int1_pin_high());
}

static void test_accel_restore_wakeup_soft_reset_timeout_skips_config_and_falls_back(CuTest *tc)
{
    mock_mma_reset_all();
    test_accel_set_dirty_magic_raw(0x41435354UL);
    /* RST stays stuck at 1 across all 10 polls -> bare_mma8652_soft_reset() returns false */
    s_mma.nack_software_reset   = true;
    s_mma.reset_polls_remaining = 20u;

    bool safe = accelerometer_restore_wakeup_for_sleep();

    CuAssertTrue(tc, !safe);
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
    CuAssertTrue(tc, !s_mma.bare_bus_open);
    /* Must NOT have written the 12-step transient wake seq; only the 2 fallback writes (STANDBY + CTRL_REG4=0) */
    CuAssertIntEquals(tc, 2, (int)s_mma.bare_write_count);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG1]);
    CuAssertIntEquals(tc, 0x00, (int)s_mma.regs[REG_CTRL_REG4]);
}

static void test_accel_reset_clears_dirty_flag(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();
    CuAssertTrue(tc, accelerometer_stream_start());
    CuAssertTrue(tc, accelerometer_stream_was_dirty());

    CuAssertTrue(tc, accelerometer_reset());
    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    CuAssertTrue(tc, !accelerometer_stream_was_dirty());
}

static void test_accel_stream_stop_preserves_dirty_flag_on_twi_failure(CuTest *tc)
{
    mock_mma_reset_all();
    accelerometer_init();
    CuAssertTrue(tc, accelerometer_stream_start());
    CuAssertTrue(tc, accelerometer_stream_was_dirty());

    /* Fail a TWI write during accelerometer_restore_normal_mode() */
    s_mma.sd_twi_write_count = 0u;
    s_mma.fail_sd_write_at   = 4;

    CuAssertTrue(tc, accelerometer_stream_stop());
    CuAssertTrue(tc, !accelerometer_stream_is_enabled());
    /* Because restore failed, .NoInit dirty marker MUST remain set for WDT bare-metal recovery */
    CuAssertTrue(tc, accelerometer_stream_was_dirty());
}

static void test_accel_stream_poll_min_two_packet_drain_and_errors(CuTest *tc)
{
    uint8_t pkt[RAW_STREAM_MAX_PKT_LEN];
    mock_mma_reset_all();
    accelerometer_init();
    CuAssertTrue(tc, accelerometer_stream_start());

    s_mma.fifo_mock_enabled = true;
    for (int i = 0; i < 32; i++)
    {
        s_mma.fifo_samples[i] = (int8_t)(i - 10);
    }

    /* 50 Hz over 500 ms = 25 samples -> drains cleanly as 16 + 9 leaving 0 (25 < 32 next cycle). */
    s_mma.fifo_count    = 25u;
    s_mma.fifo_ovr      = false;
    s_mma.fifo_read_idx = 0u;

    uint8_t len1 = accelerometer_stream_poll(pkt); /* backward compat: min = 12 */
    CuAssertIntEquals(tc, 20, (int)len1);
    CuAssertIntEquals(tc, RAW_STREAM_PAGE_F9, (int)pkt[0]);
    CuAssertIntEquals(tc, 0, (int)pkt[1]);
    CuAssertIntEquals(tc, 16, (int)(pkt[2] & 0x1Fu));
    CuAssertIntEquals(tc, 0, (int)(pkt[2] & 0x80u));
    CuAssertIntEquals(tc, (int)((RAW_ACCEL_ODR_50HZ << 4u) | (RAW_ACCEL_AXIS_X << 2u) | RAW_ACCEL_FS_2G), (int)pkt[3]);
    CuAssertIntEquals(tc, -10, (int)(int8_t)pkt[4]);
    CuAssertIntEquals(tc, 5, (int)(int8_t)pkt[19]);
    CuAssertIntEquals(tc, 9, (int)s_mma.fifo_count);

    /* Pass 2 with min_samples = 1 drains remaining 9 samples. */
    uint8_t len2 = accelerometer_stream_poll_min(pkt, 1u);
    CuAssertIntEquals(tc, 13, (int)len2);
    CuAssertIntEquals(tc, 1, (int)pkt[1]);
    CuAssertIntEquals(tc, 9, (int)(pkt[2] & 0x1Fu));
    CuAssertIntEquals(tc, 6, (int)(int8_t)pkt[4]);
    CuAssertIntEquals(tc, 14, (int)(int8_t)pkt[12]);
    CuAssertIntEquals(tc, 0, (int)s_mma.fifo_count);

    /* Empty FIFO returns 0 even if min_samples == 0 (never emits 0-sample packet). */
    CuAssertIntEquals(tc, 0, (int)accelerometer_stream_poll_min(pkt, 0u));

    /* Below RAW_ACCEL_DRAIN_MIN_SAMPLES (11 < 12) returns 0. */
    s_mma.fifo_count = 11u;
    CuAssertIntEquals(tc, 0, (int)accelerometer_stream_poll(pkt));
    CuAssertIntEquals(tc, 11, (int)s_mma.fifo_count);

    /* 14 samples drains in 1 packet; 2nd pass sees 0 and returns 0. */
    s_mma.fifo_count    = 14u;
    s_mma.fifo_read_idx = 0u;
    CuAssertIntEquals(tc, 18, (int)accelerometer_stream_poll_min(pkt, RAW_ACCEL_DRAIN_MIN_SAMPLES));
    CuAssertIntEquals(tc, 0, (int)accelerometer_stream_poll_min(pkt, 1u));

    /* Full 32-sample FIFO with F_OVR drains completely as 16 + 16 in one quiet tick. */
    s_mma.fifo_count    = 32u;
    s_mma.fifo_ovr      = true;
    s_mma.fifo_read_idx = 0u;
    CuAssertIntEquals(tc, 20, (int)accelerometer_stream_poll_min(pkt, RAW_ACCEL_DRAIN_MIN_SAMPLES));
    CuAssertIntEquals(tc, 0x90, (int)pkt[2]); /* bit7 F_OVR | 16 */
    CuAssertIntEquals(tc, 20, (int)accelerometer_stream_poll_min(pkt, 1u));
    CuAssertIntEquals(tc, 0, (int)s_mma.fifo_count);

    /* TWI read failure returns 0 cleanly without APP_ERROR_CHECK. */
    s_mma.fifo_count   = 20u;
    s_mma.fail_sd_read = true;
    CuAssertIntEquals(tc, 0, (int)accelerometer_stream_poll_min(pkt, 1u));
    CuAssertIntEquals(tc, 0, (int)s_mma.app_error_count);
    CuAssertIntEquals(tc, 0, (int)accelerometer_stream_poll_min(NULL, 1u));
}

int main(void)
{
    CuString *output = CuStringNew();
    CuSuite  *suite  = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_accel_init_clears_dirty_and_releases_pin_shake);
    SUITE_ADD_TEST(suite, test_accel_corrupt_noinit_not_dirty);
    SUITE_ADD_TEST(suite, test_accel_stream_start_dirty_before_twi_and_idempotent_double_start);
    SUITE_ADD_TEST(suite, test_accel_stream_start_twi_failure_rolls_back_and_clears_dirty);
    SUITE_ADD_TEST(suite, test_accel_stream_stop_clears_src_aslp_and_returns_restored_flag);
    SUITE_ADD_TEST(suite, test_accel_stream_mark_stopped_zero_twi_writes);
    SUITE_ADD_TEST(suite, test_accel_restore_wakeup_for_sleep_non_aslp_hpf_transient_and_nack_tolerance);
    SUITE_ADD_TEST(suite, test_accel_restore_wakeup_for_sleep_fallback_on_stuck_pin_or_twi_error);
    SUITE_ADD_TEST(suite, test_accel_bare_standby_for_sleep_silences_all_interrupts);
    SUITE_ADD_TEST(suite, test_accel_restore_wakeup_soft_reset_timeout_skips_config_and_falls_back);
    SUITE_ADD_TEST(suite, test_accel_reset_clears_dirty_flag);
    SUITE_ADD_TEST(suite, test_accel_stream_stop_preserves_dirty_flag_on_twi_failure);
    SUITE_ADD_TEST(suite, test_accel_stream_poll_min_two_packet_drain_and_errors);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    int failures = suite->failCount;
    CuStringDelete(output);
    CuSuiteDelete(suite);
    return failures ? 1 : 0;
}
