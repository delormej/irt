#include <stddef.h>
#include <string.h>
#include "fec_req_queue.h"

static uint8_t clamp_tx_count(uint8_t tx_count)
{
    if (tx_count == 0u) {
        return 1u;
    }
    if (tx_count > FEC_REQ_MAX_TX_COUNT) {
        return FEC_REQ_MAX_TX_COUNT;
    }
    return tx_count;
}

void fec_req_queue_init(fec_req_queue_t *q)
{
    if (q == NULL) {
        return;
    }
    memset(q, 0, sizeof(*q));
}

bool fec_req_page_is_supported(uint8_t page_number)
{
    switch (page_number) {
        case 80u:
        case 81u:
        case 54u:
        case 55u:
        case 50u:
        case 51u:
        case 71u:
        case 82u:
        case 0xF2u:
        case 0xF3u:
        case 0xF4u:
        case 0xF5u:
        case 0xF6u:
        case 0xF7u:
            return true;
        default:
            return false;
    }
}

bool fec_req_queue_enqueue(fec_req_queue_t *q, uint8_t page_number, uint8_t tx_count)
{
    if (q == NULL || !fec_req_page_is_supported(page_number)) {
        return false;
    }

    tx_count = clamp_tx_count(tx_count);

    for (uint8_t i = 0u; i < q->count; i++) {
        uint8_t idx = (uint8_t)((q->head + i) & FEC_REQ_QUEUE_MASK);
        if (q->entries[idx].page_number == page_number) {
            if (tx_count > q->entries[idx].tx_remaining) {
                q->entries[idx].tx_remaining = tx_count;
            }
            return true;
        }
    }

    if (q->count >= FEC_REQ_QUEUE_SIZE) {
        q->dropped++;
        return false;
    }

    uint8_t tail = (uint8_t)((q->head + q->count) & FEC_REQ_QUEUE_MASK);
    q->entries[tail].page_number = page_number;
    q->entries[tail].tx_remaining = tx_count;
    q->entries[tail].tx_errors = 0u;
    q->count++;
    return true;
}

bool fec_req_queue_enqueue_page70(fec_req_queue_t *q, const uint8_t payload[8])
{
    if (q == NULL || payload == NULL || payload[7] != FEC_REQ_CMD_DATA_PAGE) {
        return false;
    }

    uint8_t raw = (uint8_t)(payload[5] & 0x7Fu);
    uint8_t tx_count = clamp_tx_count(raw);
    return fec_req_queue_enqueue(q, payload[6], tx_count);
}

bool fec_req_queue_peek(fec_req_queue_t *q, uint8_t *out_page)
{
    if (q == NULL) {
        return false;
    }

    if (q->count == 0u || q->consecutive >= FEC_REQ_MAX_CONSECUTIVE) {
        q->consecutive = 0u;
        return false;
    }

    if (out_page != NULL) {
        *out_page = q->entries[q->head].page_number;
    }
    return true;
}

void fec_req_queue_complete(fec_req_queue_t *q, bool tx_ok)
{
    if (q == NULL || q->count == 0u) {
        return;
    }

    q->consecutive++;

    if (tx_ok) {
        fec_req_entry_t entry = q->entries[q->head];
        if (entry.tx_remaining > 1u) {
            entry.tx_remaining--;
            entry.tx_errors = 0u;
            if (q->count > 1u) {
                q->head = (uint8_t)((q->head + 1u) & FEC_REQ_QUEUE_MASK);
                uint8_t tail = (uint8_t)((q->head + q->count - 1u) & FEC_REQ_QUEUE_MASK);
                q->entries[tail] = entry;
            } else {
                q->entries[q->head] = entry;
            }
        } else {
            q->head = (uint8_t)((q->head + 1u) & FEC_REQ_QUEUE_MASK);
            q->count--;
        }
    } else {
        q->entries[q->head].tx_errors++;
        if (q->entries[q->head].tx_errors >= FEC_REQ_MAX_TX_ERRORS) {
            q->head = (uint8_t)((q->head + 1u) & FEC_REQ_QUEUE_MASK);
            q->count--;
        }
    }
}
