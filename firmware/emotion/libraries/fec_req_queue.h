#ifndef FEC_REQ_QUEUE_H__
#define FEC_REQ_QUEUE_H__

#include <stdbool.h>
#include <stdint.h>

#define FEC_REQ_QUEUE_SIZE      16u                         /* Power-of-2 ring size */
#define FEC_REQ_QUEUE_MASK      (FEC_REQ_QUEUE_SIZE - 1u)   /* & 15 index mask */
#define FEC_REQ_MAX_TX_COUNT    3u                          /* Clamped Page 70 tx_count */
#define FEC_REQ_MAX_CONSECUTIVE 3u                          /* Yield after 3 responses */
#define FEC_REQ_MAX_TX_ERRORS   3u                          /* Evict after 3 TX errors */
#define FEC_REQ_CMD_DATA_PAGE   0x01u                       /* Page 70 command_type */

typedef struct {
    uint8_t page_number;
    uint8_t tx_remaining;
    uint8_t tx_errors;
} fec_req_entry_t; /* 3 B */

typedef struct {
    fec_req_entry_t entries[FEC_REQ_QUEUE_SIZE]; /* 48 B */
    uint8_t head;        /* Index of oldest entry (0..15) */
    uint8_t count;       /* Active entries (0..16) */
    uint8_t consecutive; /* Consecutive request responses sent (0..3) */
    uint8_t dropped;     /* Overflow counter (no assert on full) */
} fec_req_queue_t; /* 52 B total */

void fec_req_queue_init(fec_req_queue_t *q);
bool fec_req_page_is_supported(uint8_t page_number);
bool fec_req_queue_enqueue(fec_req_queue_t *q, uint8_t page_number, uint8_t tx_count);
bool fec_req_queue_enqueue_page70(fec_req_queue_t *q, const uint8_t payload[8]);
bool fec_req_queue_peek(fec_req_queue_t *q, uint8_t *out_page);
void fec_req_queue_complete(fec_req_queue_t *q, bool tx_ok);

#endif /* FEC_REQ_QUEUE_H__ */
