#ifndef BOOT_DIAG_H__
#define BOOT_DIAG_H__

#include <stdint.h>
#include <stdbool.h>

#define BOOT_DIAG_MAGIC             0x49525442UL /* "IRTB" */
#define BOOT_DIAG_GPREG_ERROR       0x02UL       /* Matches IRT_GPREG_ERROR in main.c */
#define BOOT_DIAG_PAGE_NUMBER       0xF4u        /* Matches ANT_IRT_PAGE_DIAGNOSTICS */
#define BOOT_DIAG_EXT_PAGE_NUMBER   0xFAu        /* Matches ANT_IRT_PAGE_DIAGNOSTICS_EXT (BLE Admin) */
#define BOOT_DIAG_MAX_UPTIME_S      255u
#define BOOT_DIAG_HARDFAULT_CODE    0xDEADUL     /* Matches FATAL_FAULT in PWA bootDiagnosticsInfo.ts */
#define BOOT_DIAG_RAPID_FAULT_LIMIT 3u           /* Enter SYSTEMOFF after N consecutive rapid fault boots */
#define BOOT_DIAG_STABLE_UPTIME_S   10u          /* Clear rapid_fault_count after 10 s of healthy uptime */

#define BOOT_REASON_RESETPIN    (1u << 0)
#define BOOT_REASON_DOG         (1u << 1)
#define BOOT_REASON_SREQ        (1u << 2)
#define BOOT_REASON_LOCKUP      (1u << 3)
#define BOOT_REASON_OFF         (1u << 4)
#define BOOT_REASON_LPCOMP      (1u << 5)
#define BOOT_REASON_DIF         (1u << 6)
#define BOOT_REASON_APP_ERROR   (1u << 7)

typedef struct {
    uint32_t magic;             /* 4 B: BOOT_DIAG_MAGIC when valid */
    uint32_t last_error_code;   /* 4 B: full 32-bit error code (low 16b sent on 0xF4) */
    uint16_t last_line_num;     /* 2 B: __LINE__ (or fault PC >> 2 on HardFault) */
    uint16_t last_file_hash;    /* 2 B: 16-bit FNV-1a of basename(p_file_name) */
    uint8_t  boot_count;        /* 1 B: 1..255 saturating */
    uint8_t  reset_reason;      /* 1 B: condensed RESETREAS + APP_ERROR */
    uint8_t  pending_error;     /* 1 B: 1 when latched by app_error_handler()/HardFault before reset */
    uint8_t  rapid_fault_count; /* 1 B: consecutive rapid fault boots (total 16 B) */
} irt_boot_diag_t;

/* Compile-time verification that irt_boot_diag_t stays exactly 16 bytes in .NoInit RAM2. */
typedef char boot_diag_size_check_t[(sizeof(irt_boot_diag_t) == 16u) ? 1 : -1];

/* Encode a 256 KB nRF51 flash PC (0x00000000..0x0003FFFF) into 16 bits without 0xFFFF clamping (decode: val * 4). */
static inline uint16_t boot_diag_encode_pc16(uint32_t pc)
{
    return (uint16_t)((pc >> 2) & 0xFFFFu);
}

/* Pure injectable core API (unit-testable on host gcc). */
uint8_t  boot_diag_condense_reason(uint32_t raw_resetreas, uint32_t raw_gpregret, bool pending_error);
uint16_t boot_diag_hash_filename(const char *file_name);
void     boot_diag_on_boot(irt_boot_diag_t *diag, uint32_t raw_resetreas, uint32_t raw_gpregret);
void     boot_diag_latch_error(irt_boot_diag_t *diag, uint32_t error_code, uint32_t line_num, const char *file_name);
void     boot_diag_encode_page_f4(const irt_boot_diag_t *diag, uint8_t uptime_s, uint8_t out_page[8]);
void     boot_diag_encode_page_fa(const irt_boot_diag_t *diag, uint8_t out_page[8]);
bool     boot_diag_is_rapid_fault_loop(const irt_boot_diag_t *diag);

/* Firmware singleton wrappers (.NoInit storage + 4 Hz uptime counter). */
void     boot_diag_init(uint32_t raw_resetreas, uint32_t raw_gpregret);
void     boot_diag_record_error(uint32_t error_code, uint32_t line_num, const char *file_name);
void     boot_diag_tick_4hz(void);
uint8_t  boot_diag_uptime_s(void);
const irt_boot_diag_t *boot_diag_get(void);
void     boot_diag_fill_page_f4(uint8_t out_page[8]);
void     boot_diag_fill_page_fa(uint8_t out_page[8]);
bool     boot_diag_rapid_fault_limit_reached(void);

#endif /* BOOT_DIAG_H__ */
