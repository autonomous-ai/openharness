// gt911_config.c (#5613, #5697): the Pro's GT911 block tuned to the hardware team's maximum sensitivity, checked on the block
// the module ships with (devices/harness-pro/docs/gt911-config-shipped.txt, argv[1]): only the five values move, the
// high nibbles and the version stay, the checksum is redone, and a block already tuned or misread is never written.
// A chip with no config at all gets the shipped block, tuned (#5697).
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "display/gt911_config.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { SHAKE = 8, TOUCH_LEVEL = 12, LEAVE_LEVEL = 13, IDLE = 14, REPORT = 15, CHECKSUM = 184, FRESH = 185 };

static void read_shipped(const char *path, uint8_t cfg[GT911_CONFIG_LEN])
{
    FILE *f = fopen(path, "r");
    CHECK(f != NULL);
    char line[256];
    int n = 0;
    while (fgets(line, sizeof line, f)) {
        if (line[0] == '#') continue;
        for (char *p = strtok(line, " \n"); p; p = strtok(NULL, " \n")) {
            CHECK(n < GT911_CONFIG_LEN);
            cfg[n++] = (uint8_t)strtoul(p, NULL, 16);
        }
    }
    fclose(f);
    CHECK(n == GT911_CONFIG_LEN);
}

// The block as shipped: its own checksum holds, and it carries the values the hardware team read off it.
static void shipped(const uint8_t *cfg)
{
    CHECK(cfg[0] == 0x43);                                   // the config version touch_edge.c was measured on
    CHECK(gt911_config_checksum(cfg) == cfg[CHECKSUM]);
    CHECK(cfg[TOUCH_LEVEL] == 90 && cfg[LEAVE_LEVEL] == 60);
    CHECK((cfg[SHAKE] & 0x0F) == 3 && (cfg[IDLE] & 0x0F) == 3 && (cfg[REPORT] & 0x0F) == 5);
    CHECK(!gt911_config_has(cfg, &GT911_TUNING));
}

// What the Pro writes: the hardware team's numbers, with the report period kept at the shipped 10 ms (#5613: at 5 ms
// the report reads timed out about once a minute, against none before).
static void the_tuning(void)
{
    CHECK(GT911_TUNING.touch_level == 35 && GT911_TUNING.leave_level == 20);
    CHECK(GT911_TUNING.shake == 0 && GT911_TUNING.report == 5 && GT911_TUNING.idle_s == 15);
}

// A chip 0.1.56 tuned holds a 5 ms report period: the next open writes it back to 10 ms, the rest as it is.
static void a_chip_at_5_ms_goes_back_to_10(const uint8_t *shipped_cfg)
{
    uint8_t cfg[GT911_CONFIG_LEN];
    memcpy(cfg, shipped_cfg, sizeof cfg);
    cfg[TOUCH_LEVEL] = 35;
    cfg[LEAVE_LEVEL] = 20;
    cfg[SHAKE] = 0x00;
    cfg[IDLE] = 0x0F;
    cfg[REPORT] = 0x00;
    cfg[CHECKSUM] = gt911_config_checksum(cfg);
    uint8_t before[GT911_CONFIG_LEN];
    memcpy(before, cfg, sizeof before);
    CHECK(!gt911_config_has(cfg, &GT911_TUNING));
    CHECK(gt911_config_tune(cfg, &GT911_TUNING));
    CHECK(cfg[REPORT] == 0x05 && gt911_config_checksum(cfg) == cfg[CHECKSUM] && cfg[FRESH] == 1);
    for (int i = 0; i < CHECKSUM; i++) if (i != REPORT) CHECK(cfg[i] == before[i]);   // only the period moves
}

// Tuned once: the five values, a checksum the chip takes, Config_Fresh, and nothing else changed.
static void tuned_once(const uint8_t *shipped_cfg)
{
    uint8_t cfg[GT911_CONFIG_LEN];
    memcpy(cfg, shipped_cfg, sizeof cfg);
    CHECK(gt911_config_tune(cfg, &GT911_TUNING));
    CHECK(gt911_config_has(cfg, &GT911_TUNING));
    CHECK(cfg[TOUCH_LEVEL] == 35 && cfg[LEAVE_LEVEL] == 20);
    CHECK(cfg[SHAKE] == 0x00 && cfg[IDLE] == 0x0F && cfg[REPORT] == 0x05);
    CHECK(gt911_config_checksum(cfg) == cfg[CHECKSUM] && cfg[FRESH] == 1);
    for (int i = 0; i < CHECKSUM; i++) {
        if (i == SHAKE || i == TOUCH_LEVEL || i == LEAVE_LEVEL || i == IDLE || i == REPORT) continue;
        CHECK(cfg[i] == shipped_cfg[i]);                     // the version (byte 0) among them
    }
    // A block that carries the values already is never written again: the chip keeps them across boots.
    uint8_t again[GT911_CONFIG_LEN];
    memcpy(again, cfg, sizeof again);
    again[FRESH] = 0;                                        // as the chip reads it back
    CHECK(!gt911_config_tune(again, &GT911_TUNING));
    CHECK(again[FRESH] == 0);
}

// The high nibbles of the shared registers are the chip's own settings: kept.
static void high_nibbles_kept(const uint8_t *shipped_cfg)
{
    uint8_t cfg[GT911_CONFIG_LEN];
    memcpy(cfg, shipped_cfg, sizeof cfg);
    cfg[SHAKE] = 0xA3;
    cfg[IDLE] = 0x53;
    cfg[REPORT] = 0xC0;
    cfg[CHECKSUM] = gt911_config_checksum(cfg);
    CHECK(gt911_config_tune(cfg, &GT911_TUNING));
    CHECK(cfg[SHAKE] == 0xA0 && cfg[IDLE] == 0x5F && cfg[REPORT] == 0xC5);
}

// A block misread (its checksum wrong) is left alone: writing it back would put the misread bytes in the chip.
static void misread_left_alone(const uint8_t *shipped_cfg)
{
    uint8_t cfg[GT911_CONFIG_LEN];
    memcpy(cfg, shipped_cfg, sizeof cfg);
    cfg[40] ^= 0x10;
    uint8_t before[GT911_CONFIG_LEN];
    memcpy(before, cfg, sizeof before);
    CHECK(!gt911_config_tune(cfg, &GT911_TUNING));
    CHECK(memcmp(cfg, before, sizeof cfg) == 0);
}

// The shipped block lives once in code (#5697), byte for byte the module's as the hardware team read it.
static void shipped_in_code(const uint8_t *shipped_cfg)
{
    CHECK(memcmp(GT911_SHIPPED, shipped_cfg, GT911_CONFIG_LEN) == 0);
}

// A chip with no config (#5697) does not scan: version, x max, y max and touch count (0x8047..0x804C) all 0. The
// hardware team's app writes its sensitivity onto such a block, so the rest may hold anything.
static void blank(const uint8_t *shipped_cfg)
{
    uint8_t cfg[GT911_CONFIG_LEN] = { 0 };
    CHECK(gt911_config_blank(cfg));                          // all zeros
    cfg[TOUCH_LEVEL] = 35;                                   // zeros plus their app's 35 / 20 / idle 15
    cfg[LEAVE_LEVEL] = 20;
    cfg[IDLE] = 15;
    cfg[CHECKSUM] = gt911_config_checksum(cfg);
    CHECK(cfg[CHECKSUM] == 0xBA);                            // the checksum their note reports on a "blank" chip
    CHECK(gt911_config_blank(cfg));
    for (int i = 1; i <= 5; i++) {                           // a block zero only in part is left alone
        uint8_t part[GT911_CONFIG_LEN] = { 0 };
        part[i] = 1;
        CHECK(!gt911_config_blank(part));
    }
    CHECK(!gt911_config_blank(shipped_cfg));                 // v0x43: today's path
    memcpy(cfg, shipped_cfg, sizeof cfg);
    cfg[0] = 0x44;                                           // another module's version: its own
    CHECK(!gt911_config_blank(cfg));
}

// What a blank chip gets: the shipped block with today's tuning, a checksum the chip takes, Config_Fresh.
static void filled(const uint8_t *shipped_cfg)
{
    uint8_t cfg[GT911_CONFIG_LEN] = { 0 };
    gt911_config_fill(cfg, &GT911_TUNING);
    CHECK(cfg[0] == 0x43 && gt911_config_has(cfg, &GT911_TUNING));
    CHECK(cfg[CHECKSUM] == 0xD7 && gt911_config_checksum(cfg) == cfg[CHECKSUM] && cfg[FRESH] == 1);
    uint8_t tuned[GT911_CONFIG_LEN];
    memcpy(tuned, shipped_cfg, sizeof tuned);
    CHECK(gt911_config_tune(tuned, &GT911_TUNING));
    CHECK(memcmp(cfg, tuned, sizeof cfg) == 0);              // the same block a v0x43 chip is tuned to
}

int main(int argc, char **argv)
{
    CHECK(argc == 2);
    uint8_t cfg[GT911_CONFIG_LEN];
    read_shipped(argv[1], cfg);
    shipped(cfg);
    the_tuning();
    a_chip_at_5_ms_goes_back_to_10(cfg);
    tuned_once(cfg);
    high_nibbles_kept(cfg);
    misread_left_alone(cfg);
    shipped_in_code(cfg);
    blank(cfg);
    filled(cfg);
    printf("test_gt911_config: ok (%d checks)\n", checks);
    return 0;
}
