// Applying a firmware image that arrives over the cable (the Pro's half; ported from the round dial's receiver).
//
// The daemon pulls the published image (harness/esp32-pro/bin/X.Y.Z.bin) and pushes it as 0x03 frames; this
// file gets those bytes into the inactive OTA slot and refuses to boot into them unless five checks pass.
// The promise underneath: a failed update costs a reboot at worst and leaves the running image untouched.
//
// The cable (pro_cable.c) owns the wire and the app (pro_app.c) owns the glass; both reach this file through
// the hooks below, which are declared here and defined there (no defaults: a missing one fails the link). The
// host test supplies recording versions.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Confirm THIS image if this boot is a freshly installed one. With CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE an
// app booted from an OTA slot starts PENDING_VERIFY and the bootloader REVERTS it at the next reset unless told
// otherwise (an unconfirmed image keeps running until then). Do not call it directly: use the fw_confirm_*
// triggers below, which hold it back until the image has proved itself.
void fw_mark_valid(void);

// When to confirm: never before the first frame is painted; then once the image has run 60 s AND its cable session
// has been up for 30 s without a break, or, if no such session happens, once it has run 180 s. A reset before that
// rolls back to the previous image, so a crash in the first minute of a new image (render, cable, voice) is undone.
// fw_confirm_due is that rule as a pure function (session_since_ms 0: no session); fw_confirm_tick applies it and
// returns true only on the call that did the confirming, so the caller can announce the update once.
bool fw_confirm_due(uint32_t uptime_ms, uint32_t session_since_ms);
void fw_confirm_frame_painted(void);
void fw_confirm_session_up(uint32_t uptime_ms);   // pro_cable's welcome: the session starts now
void fw_confirm_session_down(void);               // the session ended: the 30 s count starts over
bool fw_confirm_tick(uint32_t uptime_ms);
bool fw_confirm_pending(void);   // not confirmed (or decided) yet: keep ticking

// ---- the boot-loop guard (#5470), its pure half ----------------------------------------------------------------
// How many boots in a row ended abnormally before they were ever good, and what to do about it. The count lives in RTC memory (last_words.c) behind a magic, so a power-on, which leaves it as
// garbage, starts it at zero; the boot that becomes good (fw_confirm_due held) sets it to zero at that moment.

#define BG_LIMIT 3u   // three quick abnormal boots in a row: 0.1.36 looped every 1.8 s, and nothing else did so

typedef enum {
    BG_END_CLEAN,      // a restart on purpose: an OTA, esptool's reset, a reflash, a power-on's own boot
    BG_END_ABNORMAL,   // a panic, a watchdog, a CPU lockup, an unknown reset
    BG_END_BROWNOUT,   // the power, not the image: neither counts nor clears
    BG_END_USJ,        // usj.reset, the USB block's fault on every image (#4851): neither counts nor clears; its own streak
} bg_end_t;

typedef enum { BG_STAY, BG_FALLBACK, BG_HOLD } bg_act_t;

// The usj.reset streak, kept beside the count: usj.resets in a row, cleared like the count by a good boot, a clean or an
// abnormal end; a brownout leaves it. Three or more are their own kind in the boot line, so a loop of them shows.
#define BG_USJ_STREAK 3u
static inline bool bg_usj_streak(uint32_t streak) { return streak >= BG_USJ_STREAK; }

// The cable's hold after usj.reset (#4851's wedge): a fault that each reopen's burst sets off again must not come back
// in a storm of re-enumerations, which a Mac stops serving until the Pro is unplugged ("Check the USB cable"). The boot
// after one waits before its cable starts: 1 s, doubling per usj.reset in a row, at most BG_USJ_HOLD_MAX_MS; none
// without a streak. The cap answers the daemon's silent-Pro rule (cli cableSession.ts): a new session that hears no
// frame from a known Pro for DAEMON_SILENT_PRO_MS resets it, and silent again in the next it asks for a replug and never
// reopens the port. So the longest hold plus the boot to the cable's start stays within half of that.
#define DAEMON_SILENT_PRO_MS 20000u      // the daemon's rule, cli/src/cable/cableSession.ts
#define PRO_BOOT_TO_CABLE_MAX_MS 3500u   // reset to pro_cable_start: 2.3 to 3.3 s measured on the Pro and the Max
#define BG_USJ_QUIET_BUDGET_MS 10000u    // the hold plus the boot, at most: half the daemon's 20 s
#define BG_USJ_HOLD_MAX_MS 6000u
_Static_assert(BG_USJ_HOLD_MAX_MS + PRO_BOOT_TO_CABLE_MAX_MS <= BG_USJ_QUIET_BUDGET_MS, "the hold must stay well inside the daemon's silence");
_Static_assert(BG_USJ_QUIET_BUDGET_MS * 2 <= DAEMON_SILENT_PRO_MS, "the budget is half the daemon's 20 s");
static inline uint32_t bg_usj_hold_ms(uint32_t streak)
{
    if (streak == 0) return 0;
    if (streak > 3) return BG_USJ_HOLD_MAX_MS;
    const uint32_t ms = 1000u << (streak - 1);
    return ms < BG_USJ_HOLD_MAX_MS ? ms : BG_USJ_HOLD_MAX_MS;
}

// The same second after a restart on purpose, as into a new image: the computer's port stays open through it, and what it sent waits in the
// block. Read right behind the first picture, the block gave no answer, and the image on trial was taken back (0.1.6428, 2026-12-30).
static inline uint32_t bg_cable_hold_ms(bool restarted, uint32_t usj_streak)
{
    const uint32_t ms = bg_usj_hold_ms(usj_streak), least = restarted ? bg_usj_hold_ms(1) : 0;
    return ms > least ? ms : least;
}

// The count for this boot: from the stored one (valid: its magic held) and how the boot before it ended.
static inline uint32_t bg_next(bool valid, uint32_t count, bg_end_t prev)
{
    if (!valid || prev == BG_END_CLEAN) return 0;
    if (prev == BG_END_BROWNOUT || prev == BG_END_USJ) return count;
    return count == UINT32_MAX ? count : count + 1;
}

static inline uint32_t bg_usj_next(bool valid, uint32_t streak, bg_end_t prev)
{
    if (!valid) streak = 0;
    if (prev == BG_END_BROWNOUT) return streak;
    if (prev != BG_END_USJ) return 0;
    return streak == UINT32_MAX ? streak : streak + 1;
}

// boot.fallback at BG_LIMIT: the other OTA slot if it holds a valid image, else the hold (one plain screen line).
static inline bg_act_t bg_act(uint32_t count, bool other_valid)
{
    if (count < BG_LIMIT) return BG_STAY;
    return other_valid ? BG_FALLBACK : BG_HOLD;
}

// The boot-loop guard (#5470), first thing in app_main: at BG_LIMIT abnormal boots in a row (last_words counts them),
// boot.fallback, the other OTA slot if it holds a valid image (it restarts into it and does not return); BG_HOLD when it
// holds none (the caller shows its one line and stops); BG_STAY below the limit. The boot that becomes good, the first
// fw_confirm_tick whose rule holds, clears the count.
bg_act_t fw_boot_guard(void);

// The first frame never painted within the wait: if this image is still on trial, revert to the previous one
// now (does not return) instead of leaving a dark, unconfirmed image running.
void fw_no_frame(void);

// True only if fw_mark_valid found PENDING_VERIFY, i.e. this boot is the first of an update. Copies the
// running version into `version`, for the "Updated to X.Y.Z" notice.
bool fw_was_updated(char *version, size_t cap);

// True while this boot runs a fresh install that is not confirmed yet (PENDING_VERIFY): the running partition's state,
// read once, cleared when fw_mark_valid confirms the image. Unlike fw_confirm_pending (true for the first minute of
// every boot), an ordinary boot of an image already valid is never unconfirmed. The beep waits for it (#4851).
bool fw_update_unconfirmed(void);

// An image the daemon is offering. Accepting erases the slot and starts expecting slices; refusing leaves
// the running image and any transfer in flight alone. `busy` is the caller's "do not start now" (a voice
// recording is open). Refusals other than "a transfer is already in flight" tell the daemon with fw.error.
bool fw_update_offer(const char *version, int size, const char *sha256_hex, bool busy);

// One slice: the frame payload, a u32 little-endian offset then 1..8188 bytes of data. Ignored entirely when no
// offer is accepted (a late frame after an abort must never reach flash), and when shorter than 5 bytes. Only a
// slice at offset == written is written and acknowledged with fw.progress, which is what opens the daemon's credit
// window. Any other offset writes nothing: a gap (something was lost) asks for a resend, a duplicate is dropped.
void fw_update_slice(const uint8_t *data, size_t len);

// True while an update is in flight: the UI shows progress and touches do nothing.
bool fw_update_active(void);

// Abandon a transfer in flight (the session dropped). The running image keeps running.
void fw_update_abort(const char *why);

// Called from the cable task's periodic path with a millisecond clock: aborts a transfer that has seen no
// slice for 10 s and, after 1500 ms of silence, asks the daemon to resend from `written` (cable keepalives prove the host is alive, not that an image is still arriving).
void fw_update_tick(uint32_t now_ms);

// ---- hooks: the wire (implemented in pro_cable.c, Task 2) -----------------------------------------------
void fw_update_send_accept(void);
void fw_update_send_progress(int written);
void fw_update_send_resend(int written);   // fw.progress {written, resend:true}: continue from here
void fw_update_send_done(void);
void fw_update_send_error(const char *message);

// ---- hooks: the glass (implemented in pro_app.c, Task 3) ------------------------------------------------
void fw_update_ui_begin(const char *from, const char *to);
void fw_update_ui_pct(int pct);
void fw_update_ui_restarting(const char *to);
void fw_update_ui_failed(void);

// Reboot into the new image: esp_restart after 2 s on the device (so the last frame renders and reaches the
// daemon before the reboot takes the link with it), recorded in the host test.
void fw_update_restart(void);
