// The Harness Pro's cable client: the daemon's framed JSON in, pro_app_* calls out; the few messages the Pro sends back.
// Only the messages Pod uses are parsed (docs/cable.md); everything else is counted as unknown and ignored.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// The second byte pair of the frame names the product; this names it again in the hello (cable_frame.h).
#define CABLE_PRODUCT "harness"
#define CABLE_PROTO_VERSION 3   // 3: + question.close (a question answered on another client)

// Start the cable_link reader task and the hello task. Idempotent. Without a daemon the Pro just shows "Not connected".
void pro_cable_start(void);

// ---- sends Pod uses ----
// A person's action (open, clarify, ignore, a menu's Send, app pick) returns false too when the link stayed too busy
// to take it (cable_link_send's 200 ms): it is shown as not sent, never lost quietly (#5475). needs.text and
// notif.read never wait: a full queue drops them (tx_shed), and nothing is shown.
// agent.open: the person tapped an agent, or (`row_id`) a Needs you row, which the daemon takes as no move. NULL or "":
// today's frame. False, sending nothing, for a row id of 16 B or more: a cut one would name another row.
// `swipe` ("reason":"swipe"): a sideways swipe to the agent, which the daemon takes as a move and an open, never a
// tap. Never with a row id: false, sending nothing.
bool pro_cable_send_open(const char *agent_id, const char *row_id, bool swipe);
// clarify {id, requestId}: false, sending nothing, unless id is 1..15 B and request 1..23 B (clarify.result's limits).
bool pro_cable_clarify(const char *id, const char *request);
// needs.text {id}: only to a daemon that answers it (welcome.features names needs and needsText), id 1..15 B.
bool pro_cable_needs_text(const char *id);
// needs.ignore {id}: the card's ✕ clears its row on every dial. Only to a daemon that takes it (welcome.features names
// needs and needsIgnore), id 1..15 B; otherwise false, sending nothing.
bool pro_cable_needs_ignore(const char *id);
// needs.pick {id, key}: Send on Claude Code's usage-limit menu (#5326). To any daemon whose welcome names needs: one
// that sends a menu row takes the pick. False, sending nothing, unless id is 1..15 B and key one of ht_need_keys.
bool pro_cable_needs_pick(const char *id, const char *key);
// ask {agentId, ask} (#5643): the pet's Status ("status") or Needs me ("needs") for that agent. Only in a session whose
// welcome names `ask`; false, sending nothing, otherwise, for another ask, or an agent id that is not 1..47 B.
bool pro_cable_ask(const char *agent_id, const char *ask);
// app.pick: the person chose an app's ring. False, sending nothing, for an id that could not have arrived whole
// (NULL, "" or CABLE_APP_ID_MAX bytes or more): a cut id would name another app.
bool pro_cable_send_app_pick(const char *app);
// chief.control (chief.md). what: the decision of a `next`, by what an `over` is; "" or NULL for every other op.
bool pro_cable_chief(const char *op, const char *what);
// notif.read: this notification was read on the Pro. The daemon ignores one without a valid token, so a bad one is not sent (false).
bool pro_cable_send_notif_read(const char *agent_id, const char *read_token);
typedef enum { PRO_SCROLL_DOWN = 0, PRO_SCROLL_MOVE = 1, PRO_SCROLL_UP = 2 } pro_scroll_phase_t;   // the wire order
// Recap scroll echo. Never early-outs on dy 0: the two ends of a stroke are the point. `velocity` rides only on UP.
// Never waits (cable_link_send_nowait): it runs on the touch task, and a busy link loses the echo rather than the finger.
bool pro_cable_send_scroll(pro_scroll_phase_t phase, int dy, int velocity);
// player.library.get. `offset` 0..1000000. `request` is remembered: only the reply to the latest request is delivered.
// Never waits (the render task sends it); false when it could not go out, and pro_app asks again.
bool pro_cable_request_library(int offset, uint32_t request);

// Voice: begin sends voice.begin and remembers `upload_id` (<= 23 chars) to match the reply; pcm is a CABLE_TYPE_PCM
// frame (16-bit mono); end finishes the recording (the reply arrives as pro_app_voice_result); abort/cancel discard it.
// `reply_id` names the card a Reply answers (replyId), NULL or "" for other recordings. 16 B or more is refused.
// All five from the recorder's sender task alone, on its own path (cable_link_send_voice), in its order.
bool pro_cable_voice_begin(const char *agent_id, const char *lang, int sample_rate, const char *upload_id,
                           const char *reply_id);
bool pro_cable_voice_pcm(const uint8_t *pcm, size_t len);
bool pro_cable_voice_end(const char *upload_id, bool heard);   // heard: a voice was in it (pro_rec_heard)
bool pro_cable_voice_abort(const char *upload_id, const char *why);   // why may be NULL
bool pro_cable_voice_cancel(const char *upload_id);                   // voice.abort why:"discarded" (link-side cleanup)

// ---- state ----
bool pro_cable_connected(void);          // a welcome arrived, the host is still there and the daemon has not gone quiet
bool pro_cable_library_supported(void);  // welcome.features names player.library
bool pro_cable_needs_ignore_supported(void);   // welcome.features names needs and needsIgnore

const char *pro_cable_fw_version(void);

// ---- seams ----
// Messages dropped as malformed / ignored as unknown, cumulative (the heartbeat prints them; the host tests read them).
void pro_cable_counters(uint32_t *bad, uint32_t *unknown);
// Frames the daemon's `seq` numbering showed missing (each one asked for a resync), cumulative.
uint32_t pro_cable_seq_gaps(void);
// cable_link's callbacks (also what test_pro_cable.c feeds). on_frame runs on the cable_link task.
void pro_cable_on_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t payload_len, void *ctx);
void pro_cable_tick(void *ctx);

// Sound = !muted, from the app's per-device settings. The beep checks this.
bool pro_settings_muted(void);
