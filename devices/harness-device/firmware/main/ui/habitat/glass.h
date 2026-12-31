// When the lit glass rests on the clock or goes dark by itself (#6433), as the Harness Pro's does (pod_wake.h). Pure C11:
// every time is the caller's milliseconds of uptime (wrapping); no task, no timer, no I/O. habitat_tick asks
// ht_glass_due on every pass, at least once a second, under the display lock.
//
// The computer tells of its lock with `sleep` and `wake`. A dial that has heard neither since its session began (no app
// tells this computer's lock) keeps the 5-minute idle sleep it always had; the first of them starts these rules.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define HT_GLASS_REST_MS 600000u    // nothing new and no touch for this long: the clock, or the card that waits
#define HT_GLASS_LOCKED_MS 60000u   // lit while the computer is locked: dark again this long after the last touch or alert
#define HT_GLASS_IDLE_MS 300000u    // the computer gone, or never heard of its lock: dark past this long

typedef enum { HT_GLASS_STAY, HT_GLASS_REST, HT_GLASS_SLEEP } ht_glass_due_t;
typedef struct {
    bool linked;     // the computer is there
    bool heard;      // a `wake` or `sleep` came since the session began
    bool locked;     // the last of them was `sleep`
    bool off;        // the person turned the glass off with the button
    bool rest;       // the clock is up, or the card in its place: the panel is dim
    bool chief;      // Chief's face is up: no clock takes its place, and nothing dims it
    uint32_t news;   // the last something new
    uint32_t lit;    // the last alert, or the moment the link went or came back: counts as a touch
    uint32_t gone;   // when the computer went
} ht_glass_t;

void ht_glass_link(ht_glass_t *g, bool up, uint32_t now);
// A session began: its lock is unheard until the daemon says it again.
void ht_glass_session(ht_glass_t *g, uint32_t now);
// `wake` came. True: light the glass. Not one the person turned off, when this only repeats the state at a session's
// start: nothing was unlocked.
bool ht_glass_wake(ht_glass_t *g, bool dark);
// `sleep` came: the caller turns the glass off, once a voice or an update has ended.
void ht_glass_lock(ht_glass_t *g);
void ht_glass_alert(ht_glass_t *g, uint32_t now);
// What the glass does now. `idle` is the time since the last touch, press or wake.
ht_glass_due_t ht_glass_due(ht_glass_t *g, uint32_t now, uint32_t idle, bool dark);
// Where the resting clock sits this minute, up to 12 px each way from its place: a digit's stroke is about 12 px wide, so
// no pixel of the panel stays lit for hours.
void ht_glass_shift(uint32_t minute, int *dx, int *dy);
