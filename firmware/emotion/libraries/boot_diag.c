#include <stddef.h>
#include <string.h>
#include "boot_diag.h"

#if defined(__arm__) && !defined(UNIT_TEST)
static irt_boot_diag_t m_boot_diag __attribute__((section(".NoInit")));
#else
static irt_boot_diag_t m_boot_diag;
#endif

static uint16_t m_uptime_4hz_ticks;

uint8_t boot_diag_condense_reason(uint32_t raw_resetreas, uint32_t raw_gpregret, bool pending_error)
{
    bool app_error = ((raw_gpregret & BOOT_DIAG_GPREG_ERROR) != 0UL) || pending_error;
    uint8_t low  = (uint8_t)(raw_resetreas & 0x0FUL);
    uint8_t high = (uint8_t)((raw_resetreas >> 12) & 0x70UL);
    return (uint8_t)(low | high | (app_error ? BOOT_REASON_APP_ERROR : 0x00u));
}

uint16_t boot_diag_hash_filename(const char *file_name)
{
    if (file_name == NULL) {
        return 0u;
    }

    const char *base = file_name;
    for (const char *p = file_name; *p != '\0'; p++) {
        if (*p == '/' || *p == '\\') {
            base = p + 1;
        }
    }

    if (*base == '\0') {
        return 0u;
    }

    /* 32-bit FNV-1a folded to 16 bits via XOR. */
    uint32_t h = 2166136261UL;
    for (const unsigned char *p = (const unsigned char *)base; *p != '\0'; p++) {
        h ^= (uint32_t)(*p);
        h *= 16777619UL;
    }

    return (uint16_t)((h >> 16) ^ (h & 0xFFFFu));
}

void boot_diag_on_boot(irt_boot_diag_t *diag, uint32_t raw_resetreas, uint32_t raw_gpregret)
{
    if (diag == NULL) {
        return;
    }

    if (diag->magic != BOOT_DIAG_MAGIC) {
        memset(diag, 0, sizeof(*diag));
        diag->magic        = BOOT_DIAG_MAGIC;
        diag->boot_count   = 1u;
        diag->reset_reason = boot_diag_condense_reason(raw_resetreas, raw_gpregret, false);
        if ((diag->reset_reason & (BOOT_REASON_APP_ERROR | BOOT_REASON_LOCKUP)) != 0u) {
            diag->rapid_fault_count = 1u;
        }
    } else {
        if (diag->boot_count == 0u) {
            diag->boot_count = 1u;
        } else if (diag->boot_count < 255u) {
            diag->boot_count++;
        }
        diag->reset_reason  = boot_diag_condense_reason(raw_resetreas, raw_gpregret, diag->pending_error != 0u);
        diag->pending_error = 0u;
        if ((diag->reset_reason & (BOOT_REASON_APP_ERROR | BOOT_REASON_LOCKUP)) != 0u) {
            if (diag->rapid_fault_count < 255u) {
                diag->rapid_fault_count++;
            }
        } else {
            diag->rapid_fault_count = 0u;
        }
    }
}

void boot_diag_latch_error(irt_boot_diag_t *diag, uint32_t error_code, uint32_t line_num, const char *file_name)
{
    if (diag == NULL) {
        return;
    }

    if (diag->magic != BOOT_DIAG_MAGIC) {
        diag->magic             = BOOT_DIAG_MAGIC;
        diag->boot_count        = 1u;
        diag->reset_reason      = 0u;
        diag->rapid_fault_count = 0u;
    }

    diag->last_error_code = error_code;
    diag->last_line_num   = (uint16_t)(line_num > 0xFFFFUL ? 0xFFFFu : line_num);
    diag->last_file_hash  = boot_diag_hash_filename(file_name);
    diag->pending_error   = 1u;
}

bool boot_diag_is_rapid_fault_loop(const irt_boot_diag_t *diag)
{
    return (diag != NULL) &&
           (diag->magic == BOOT_DIAG_MAGIC) &&
           (diag->rapid_fault_count >= BOOT_DIAG_RAPID_FAULT_LIMIT);
}

void boot_diag_encode_page_f4(const irt_boot_diag_t *diag, uint8_t uptime_s, uint8_t out_page[8])
{
    if (out_page == NULL) {
        return;
    }

    if (diag == NULL) {
        memset(out_page, 0, 8u);
        out_page[0] = BOOT_DIAG_PAGE_NUMBER;
        out_page[7] = uptime_s;
        return;
    }

    out_page[0] = BOOT_DIAG_PAGE_NUMBER;
    out_page[1] = diag->boot_count;
    out_page[2] = diag->reset_reason;
    out_page[3] = (uint8_t)(diag->last_error_code & 0xFFUL);
    out_page[4] = (uint8_t)((diag->last_error_code >> 8) & 0xFFUL);
    out_page[5] = (uint8_t)(diag->last_line_num & 0xFFu);
    out_page[6] = (uint8_t)((diag->last_line_num >> 8) & 0xFFu);
    out_page[7] = uptime_s;
}

void boot_diag_encode_page_fa(const irt_boot_diag_t *diag, uint8_t out_page[8])
{
    if (out_page == NULL) {
        return;
    }

    if (diag == NULL) {
        memset(out_page, 0, 8u);
        out_page[0] = BOOT_DIAG_EXT_PAGE_NUMBER;
        return;
    }

    uint16_t err_hi = (uint16_t)((diag->last_error_code >> 16) & 0xFFFFu);

    out_page[0] = BOOT_DIAG_EXT_PAGE_NUMBER;
    out_page[1] = diag->boot_count;
    out_page[2] = (uint8_t)(diag->last_file_hash & 0xFFu);
    out_page[3] = (uint8_t)((diag->last_file_hash >> 8) & 0xFFu);
    out_page[4] = (uint8_t)(err_hi & 0xFFu);
    out_page[5] = (uint8_t)((err_hi >> 8) & 0xFFu);
    out_page[6] = (uint8_t)(diag->last_line_num & 0xFFu);
    out_page[7] = (uint8_t)((diag->last_line_num >> 8) & 0xFFu);
}

void boot_diag_init(uint32_t raw_resetreas, uint32_t raw_gpregret)
{
    boot_diag_on_boot(&m_boot_diag, raw_resetreas, raw_gpregret);
    m_uptime_4hz_ticks = 0u;
}

void boot_diag_record_error(uint32_t error_code, uint32_t line_num, const char *file_name)
{
    boot_diag_latch_error(&m_boot_diag, error_code, line_num, file_name);
}

void boot_diag_tick_4hz(void)
{
    if (m_uptime_4hz_ticks < (uint16_t)(BOOT_DIAG_MAX_UPTIME_S * 4u)) {
        m_uptime_4hz_ticks++;
    }
    if (m_uptime_4hz_ticks >= (uint16_t)(BOOT_DIAG_STABLE_UPTIME_S * 4u)) {
        m_boot_diag.rapid_fault_count = 0u;
    }
}

uint8_t boot_diag_uptime_s(void)
{
    return (uint8_t)(m_uptime_4hz_ticks >> 2);
}

const irt_boot_diag_t *boot_diag_get(void)
{
    return &m_boot_diag;
}

void boot_diag_fill_page_f4(uint8_t out_page[8])
{
    boot_diag_encode_page_f4(&m_boot_diag, boot_diag_uptime_s(), out_page);
}

void boot_diag_fill_page_fa(uint8_t out_page[8])
{
    boot_diag_encode_page_fa(&m_boot_diag, out_page);
}

bool boot_diag_rapid_fault_limit_reached(void)
{
    return boot_diag_is_rapid_fault_loop(&m_boot_diag);
}
