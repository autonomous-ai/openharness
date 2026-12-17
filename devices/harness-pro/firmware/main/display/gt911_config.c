#include "gt911_config.h"

// Each value's place in the block (from 0x8047).
enum { SHAKE = 8, TOUCH_LEVEL = 12, LEAVE_LEVEL = 13, IDLE = 14, REPORT = 15, CHECKSUM = 184, FRESH = 185 };

// The hardware team's maximum sensitivity (2026-12-17): the Pro is on mains power, so a light touch counts, with no
// debounce frames, a report every 5 ms and the longest wait before low-power scanning. Shipped: 90 / 60, 3, 5 (10 ms),
// 3 s. If ghost touches show on cable or charger power, their fallback is thresholds 55 / 38, or shake 1-3.
const gt911_tuning_t GT911_TUNING = { .touch_level = 35, .leave_level = 20, .shake = 0, .report = 0, .idle_s = 15 };

uint8_t gt911_config_checksum(const uint8_t cfg[GT911_CONFIG_LEN])
{
    uint8_t sum = 0;
    for (int i = 0; i < CHECKSUM; i++) sum = (uint8_t)(sum + cfg[i]);
    return (uint8_t)(~sum + 1);
}

static uint8_t nibble(uint8_t byte, uint8_t low) { return (uint8_t)((byte & 0xF0) | (low & 0x0F)); }

bool gt911_config_has(const uint8_t cfg[GT911_CONFIG_LEN], const gt911_tuning_t *t)
{
    return cfg[TOUCH_LEVEL] == t->touch_level && cfg[LEAVE_LEVEL] == t->leave_level
        && cfg[SHAKE] == nibble(cfg[SHAKE], t->shake) && cfg[IDLE] == nibble(cfg[IDLE], t->idle_s)
        && cfg[REPORT] == nibble(cfg[REPORT], t->report);
}

bool gt911_config_tune(uint8_t cfg[GT911_CONFIG_LEN], const gt911_tuning_t *t)
{
    if (gt911_config_checksum(cfg) != cfg[CHECKSUM] || gt911_config_has(cfg, t)) return false;
    cfg[TOUCH_LEVEL] = t->touch_level;
    cfg[LEAVE_LEVEL] = t->leave_level;
    cfg[SHAKE] = nibble(cfg[SHAKE], t->shake);
    cfg[IDLE] = nibble(cfg[IDLE], t->idle_s);
    cfg[REPORT] = nibble(cfg[REPORT], t->report);
    cfg[CHECKSUM] = gt911_config_checksum(cfg);
    cfg[FRESH] = 1;
    return true;
}
