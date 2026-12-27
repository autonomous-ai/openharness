#include "pro_cable.h"

#include <limits.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <ctype.h>
#include <string.h>

#include "board/board.h"
#include "board/power.h"
#include "cJSON.h"
#include "cable_features.h"
#include "cable_frame.h"
#include "cable_json_guard.h"
#include "cable_link.h"
#include "cable_machines.h"
#include "cable_scroll.h"
#include "display/terminal.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hello_pace.h"
#include "app/pro_voice.h"
#include "pod/pod_mem.h"
#include "pod/pod_model.h"
#include "pro_app_api.h"
#include "sys/config_store.h"
#include "sys/device_mac.h"
#include "sys/fw_update.h"
#include "sys/last_words.h"
#include "esp_task_wdt.h"
#include "task_stacks.h"

// The hello's board and whether it offers the update path; another device that builds this file sets them (Harness
// Max: CABLE_BOARD="max", CABLE_HELLO_OTA=1). The Pro's build sets neither.
#ifndef CABLE_BOARD
#define CABLE_BOARD "pro"
#define PRO_CHIEF 1
#endif
#ifndef CABLE_HELLO_OTA
#define CABLE_HELLO_OTA 1
#endif

static const char *TAG = "pro_cable";

// ── session timing ──────────────────────────────────────────────────────────────────────────────────
// Over a cable the daemon quitting looks exactly like the daemon having nothing to say: both are silence. The daemon
// pings on a fixed cadence while it is alive, and a gap reads as absence. The device greets on a cadence of its own
// (hello_pace.h).
#define SILENCE_MS       15000
// The host gone (no USB start-of-frame) on every reader tick for this long ends the link at once; the screen holds what
// it showed until SILENCE_MS. A single absent read can be a delayed tick on a live bus, and an end aborts a transfer.
#define HOST_GONE_MS     300
// Self re-plug (replug_tick). After a cold start beside a booting Mac the link could stay dead both ways until a hand
// replugged the Pro; a fresh enumeration is that replug. A daemon greets within a hello or two, so a host driving the port
// with no session for 30 s is stuck or has no daemon; the waits double to 10 min so the second case sees it rarely.
#define REPLUG_ALONE_MS  30000
#define REPLUG_MAX_MS    600000
// A host with no welcome for this long has no daemon answering (a daemon greets within a hello or two): the first screen
// asks for the app, as the round dial does.
#define OPEN_APP_HINT_MS 5000
#define NOTIF_ROWS       16   // notif.replace items kept (the daemon sends at most 8)

// Everything below runs on the cable_link task (12 KB stack) unless the comment says otherwise. Parsing therefore
// goes into static scratch, never into a stack local over 1 KB (the host test caps every frame at 1024 B).
_Static_assert(POD_RECAP_BYTES == PRO_RECAP_BYTES, "the recap buffers of pro_cable and Pod must agree");

static atomic_bool s_session;
static atomic_uint s_features;
static bool supports(uint32_t features) { return (atomic_load(&s_features) & features) == features; }
static bool        s_started;
// Only the cable_link task touches these after start.
static int64_t     s_last_rx_us;
// pro_app still shows a session's state: from a welcome until the silence, through a link that dropped with the host.
static bool        s_shown;
static int64_t     s_gone_since_us = -1;   // the first tick of the host's current absence; -1: the host is there
static bool        s_host_seen;            // the host on the last tick
static bool        s_host_away = true;     // the host gone by HOST_GONE_MS, or never seen: its next sighting is an arrival
static int64_t     s_host_at_us = -1;      // the host's last arrival with no session; -1: none waits for a welcome
static int64_t     s_alone_since_us;       // the host's last arrival or the session's last tick: the open-app hint's clock
static pod_link_hint_t s_link_hint;        // the hint pro_app last heard
static uint32_t    s_bad, s_unknown;
static char        s_machine_name[CABLE_NAME_MAX];
static char        s_machine_id[MACHINE_ID_MAX];
static cable_machines_t s_machines;
// The daemon numbers every JSON frame it sends us (`seq`, reset by each welcome); a hole means a frame was lost on the way in.
static int64_t     s_seq_last = -1;   // -1: none seen this session
static uint32_t    s_seq_gaps;
static bool        s_resync_pending;
// The seqs the gaps skipped since the last resync, lowest to highest: the daemon replays only what it knows was lost
// (#4771: a lost restore summary left an agent on "z z z"). -1: none.
static int64_t     s_lost_from = -1, s_lost_to;
static unsigned    s_replugs;         // self re-plugs since the last session
static bool        s_seq_on;          // the welcome carried a seq
// A frame with no seq inside a numbered session comes from a daemon that never sent this session's welcome: a restarted
// devices process pings before the next hello. Ended on the tick: link_down resets the decoder, which must not happen in
// its own callback.
static bool        s_forgotten;
// A list not heard whole is not installed: its missing row may be the open room's agent, and the room would close.
static bool        s_agents_building; // between agents.begin and agents.end
static uint32_t    s_agents_gaps;     // s_seq_gaps at agents.begin
static bool        s_agents_torn;     // link_resync asks until a whole list lands

// The id of the recording in flight: written by the voice task, read by the cable_link task to match a reply.
static SemaphoreHandle_t s_upload_lock;
static char s_upload[24];
// The latest player.library request. Written before the request is sent, so a fast reply cannot beat it.
static atomic_uint s_lib_request;
static atomic_bool s_lib_requested;

// ── text helpers ────────────────────────────────────────────────────────────────────────────────────

// Copy at most cap-1 bytes of src, never splitting a UTF-8 character.
static void copy_cut(char *dst, size_t cap, const char *src)
{
    size_t n = strnlen(src, cap);
    if (n >= cap) {
        n = cap - 1;
        while (n > 0 && ((unsigned char)src[n] & 0xC0) == 0x80) n--;   // src[n] would start mid-character
    }
    memcpy(dst, src, n);
    dst[n] = 0;
}

static const char *str_of(const cJSON *o, const char *key)
{
    const cJSON *v = o ? cJSON_GetObjectItemCaseSensitive(o, key) : NULL;
    return cJSON_IsString(v) && v->valuestring ? v->valuestring : NULL;
}

// The field cut into `buf`, or NULL when the daemon did not send it.
static const char *cut_of(const cJSON *o, const char *key, char *buf, size_t cap)
{
    const char *s = str_of(o, key);
    if (!s) return NULL;
    copy_cut(buf, cap, s);
    return buf;
}

// ── outbound ────────────────────────────────────────────────────────────────────────────────────────

// Serialise and send with `send`, one of cable_link's kinds. Takes ownership of `root`, so an early return cannot leak a tree.
static bool send_json_with(cJSON *root, bool (*send)(uint8_t, const uint8_t *, size_t))
{
    if (!root) return false;
    char *text = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!text) return false;
    const bool ok = send(CABLE_TYPE_JSON, (const uint8_t *)text, strlen(text));
    cJSON_free(text);
    return ok;
}
// A reply the daemon waits on or a person's action: never shed (cable_link.h).
static bool send_json(cJSON *root) { return send_json_with(root, cable_link_send); }
// A re-ask the device makes again, or a read receipt: never waits, and may be shed for a reply the daemon waits on
// (#5472, #5475). False: dropped, never shown as not sent.
static bool send_update(cJSON *root) { return send_json_with(root, cable_link_send_update); }
// The voice sender's messages go on its own path, with its PCM, so none overtakes another (#5475).
static bool send_voice_json(cJSON *root) { return send_json_with(root, cable_link_send_voice); }

static cJSON *msg(const char *t)
{
    cJSON *root = cJSON_CreateObject();
    if (root && !cJSON_AddStringToObject(root, "t", t)) {
        cJSON_Delete(root);
        return NULL;
    }
    return root;
}

// One allocation failure invalidates the whole command: a voice.begin that lost its agentId would route differently.
// The failure is sticky: the tree is released and the caller's pointer cleared, so later fields are no-ops and
// send_json(NULL) emits nothing.
static bool msg_check(cJSON **root, bool ok)
{
    if (!ok) { cJSON_Delete(*root); *root = NULL; }
    return ok;
}
static bool msg_string(cJSON **root, const char *key, const char *value)
{
    return *root && msg_check(root, cJSON_AddStringToObject(*root, key, value) != NULL);
}
static bool msg_number(cJSON **root, const char *key, double value)
{
    return *root && msg_check(root, cJSON_AddNumberToObject(*root, key, value) != NULL);
}

bool pro_cable_chief(const char *op, uint32_t id)
{
    cJSON *root = msg("chief.control");
    msg_string(&root, "op", op);
    msg_number(&root, "id", id);
    return send_json(root);
}

bool pro_cable_chief_question(const char *row)
{
    cJSON *root = msg("chief.control");
    msg_string(&root, "op", "news");
    msg_string(&root, "id", row);
    return send_json(root);
}

const char *pro_cable_fw_version(void)
{
    // Read from the running image, so the daemon's version comparison cannot be lied to.
    return esp_app_get_description()->version;
}

// ── settings ────────────────────────────────────────────────────────────────────────────────────────
// The app's per-device card (Sound, Brightness, Voice language). The wire brightness is a percent, like the round
// dial's; NVS and the panel keep 0..255. The round-only fields are fixed: the app parses the object only when every key
// is present, and a set that names one of them differently is refused. face is the glass, in pixels across (HT_WIDTH:
// the Pro's 720, a Max's 1920), for the app's facts line; no host sets it.
static int bright_pct(void) { return (config_load_brightness() * 100 + 127) / 255; }

static bool msg_settings(cJSON **root)
{
    if (!*root) return false;
    char lang[CFG_VLANG_MAX];
    config_load_voicelang(lang, sizeof lang);
    cJSON *o = cJSON_CreateObject();
    if (!o || !cJSON_AddItemToObject(*root, "settings", o)) { cJSON_Delete(o); return msg_check(root, false); }
    return msg_check(root, cJSON_AddNumberToObject(o, "brightness", bright_pct()) &&
                           cJSON_AddNumberToObject(o, "character", 0) && cJSON_AddNumberToObject(o, "face", HT_WIDTH) &&
                           cJSON_AddStringToObject(o, "voiceLang", lang) &&
                           cJSON_AddBoolToObject(o, "muted", config_load_muted()) &&
                           cJSON_AddBoolToObject(o, "quiet", false) && cJSON_AddBoolToObject(o, "straightTitle", false) &&
                           cJSON_AddBoolToObject(o, "focusFace", false) && cJSON_AddBoolToObject(o, "scrollReversed", false) &&
                           cJSON_AddBoolToObject(o, "round", false));
}

// Absent means unchanged. The whole set is checked before any of it is applied.
static void handle_settings_set(const cJSON *p)
{
    const char *error = NULL;
    static const char *const flags[] = {"quiet", "straightTitle", "focusFace", "scrollReversed", "round"};
    for (unsigned i = 0; i < sizeof flags / sizeof flags[0]; i++) {
        const cJSON *v = cJSON_GetObjectItemCaseSensitive(p, flags[i]);
        if (cJSON_IsTrue(v)) error = "Not on this device.";
    }
    // The fixed numbers as msg_settings reports them: a set that repeats one is taken, one that differs is refused.
    static const struct { const char *key; double held; } fixed[] = {{"character", 0}, {"face", HT_WIDTH}};
    for (unsigned i = 0; i < sizeof fixed / sizeof fixed[0]; i++) {
        const cJSON *v = cJSON_GetObjectItemCaseSensitive(p, fixed[i].key);
        if (cJSON_IsNumber(v) && v->valuedouble != fixed[i].held) error = "Not on this device.";
    }
    const cJSON *bright = cJSON_GetObjectItemCaseSensitive(p, "brightness");
    const cJSON *muted = cJSON_GetObjectItemCaseSensitive(p, "muted");
    const cJSON *lang = cJSON_GetObjectItemCaseSensitive(p, "voiceLang");
    if (cJSON_IsString(lang) && (!lang->valuestring || !lang->valuestring[0] || strlen(lang->valuestring) >= CFG_VLANG_MAX))
        error = "Language code is not valid.";
    if (!error) {
        if (cJSON_IsNumber(bright)) {
            const double pct = bright->valuedouble < 0 ? 0 : bright->valuedouble > 100 ? 100 : bright->valuedouble;
            const uint8_t level = (uint8_t)((pct * 255 + 50) / 100);
            config_save_brightness(level);
            pro_app_set_brightness(level);
        }
        if (cJSON_IsBool(muted) && !config_save_muted(cJSON_IsTrue(muted))) error = "Could not save.";
        if (cJSON_IsString(lang) && !config_save_voicelang(lang->valuestring)) error = "Could not save.";
    }
    ESP_LOGI(TAG, "settings.set ok=%d muted=%d", error == NULL, (int)config_load_muted());
    cJSON *root = msg("settings.state");
    if (!root) return;
    cJSON_AddBoolToObject(root, "ok", error == NULL);
    if (error) msg_string(&root, "error", error);
    msg_settings(&root);   // the values read back, never the ones asked for
    send_json(root);
}

static void send_hello(void)
{
    cJSON *root = msg("hello");
    if (!root) return;
    msg_string(&root, "fw", pro_cable_fw_version());
    msg_string(&root, "product", CABLE_PRODUCT);
    msg_number(&root, "proto", CABLE_PROTO_VERSION);
    msg_string(&root, "hw", board()->name);
    msg_string(&root, "board", CABLE_BOARD);
    msg_string(&root, "swarms", "members-v1");
    msg_string(&root, "recap", "long-v1");
    msg_string(&root, "activity", "steps-v1");
    msg_string(&root, "stats", "turn-v1");
    msg_string(&root, "player", "library-v1");
    if (CABLE_HELLO_OTA) msg_string(&root, "ota", "v1");
    msg_string(&root, "appFilter", "v1");
    msg_string(&root, "questionTier", "v1");
    msg_string(&root, "appCards", "v1");
    char mac[24] = "";
    device_mac_str(mac, sizeof(mac));
    msg_string(&root, "mac", mac);
    msg_settings(&root);
    msg_string(&root, "needs", "v1");
    msg_string(&root, "needsPick", "v1");   // the card draws a menu row's choices and sends needs.pick (#5326)
    msg_string(&root, "needsRows", "v1");   // holds HT_NEEDS_MAX rows, a list in several frames (#5826)
    msg_string(&root, "needsAge", "v1");    // a row's ageS may pass a day, to 99: the card and Notices show it (#5735)
    msg_string(&root, "clock", "v1");
    msg_string(&root, "wake", "v1");
    if (!strcmp(CABLE_BOARD, "pro")) msg_string(&root, "chief", "v2");
    msg_string(&root, "glass", "v1");   // dark only after `sleep`, the button's hold or the locked minute (#5553)
    send_json(root);
}

// ── firmware update, the wire half (fw_update.c decides, this sends) ─────────────────────────────────
void fw_update_send_accept(void) { send_json(msg("fw.accept")); }
void fw_update_send_done(void) { send_json(msg("fw.done")); }
void fw_update_send_progress(int written)
{
    cJSON *root = msg("fw.progress");
    msg_number(&root, "written", written);
    send_json(root);
}
void fw_update_send_resend(int written)
{
    cJSON *root = msg("fw.progress");
    msg_number(&root, "written", written);
    if (root && !cJSON_AddTrueToObject(root, "resend")) { cJSON_Delete(root); root = NULL; }
    send_json(root);
}
void fw_update_send_error(const char *message)
{
    uint32_t corrupt = 0, discarded = 0;   // a frame lost on the way in is the usual cause of a stall
    cable_link_counters(&corrupt, &discarded);
    ESP_LOGW(TAG, "fw.error '%s' (corrupt frames %lu, discarded %lu B)", message ? message : "", (unsigned long)corrupt,
             (unsigned long)discarded);
    cJSON *root = msg("fw.error");
    msg_string(&root, "message", message ? message : "");
    send_json(root);
}

// A Needs you row's id as the daemon sent it: 1..15 B (handle_needs). NULL or "" is no row.
static bool row_fits(const char *id) { return !id || strlen(id) < sizeof ((ht_need_t *)0)->id; }

bool pro_cable_send_open(const char *agent_id, const char *row_id, bool swipe)
{
    // A swipe lands on an agent, never on a card's row: a row id with it would make the daemon read a tap on that row.
    if (!agent_id || !agent_id[0] || !row_fits(row_id) || (swipe && row_id && row_id[0])) return false;
    cJSON *root = msg("agent.open");
    msg_string(&root, "agentId", agent_id);
    if (swipe) msg_string(&root, "reason", "swipe");
    // Absent for a tap on an agent: the daemon reads the frame exactly as before.
    if (row_id && row_id[0]) msg_string(&root, "id", row_id);
    return send_json(root);
}

bool pro_cable_clarify(const char *id, const char *request)
{
    if (!id || !id[0] || !row_fits(id) ||
        !request || !request[0] || strlen(request) >= sizeof ((ht_needs_t *)0)->request) return false;
    cJSON *root = msg("clarify");
    msg_string(&root, "id", id);
    msg_string(&root, "requestId", request);
    return send_json(root);
}

bool pro_cable_needs_text(const char *id)
{
    if (!supports(CABLE_FEATURE_NEEDS | CABLE_FEATURE_NEEDS_TEXT) || !id || !id[0] || !row_fits(id)) return false;
    cJSON *root = msg("needs.text");
    msg_string(&root, "id", id);
    return send_update(root);   // asked again by its own retry
}

bool pro_cable_needs_ignore_supported(void) { return supports(CABLE_FEATURE_NEEDS | CABLE_FEATURE_NEEDS_IGNORE); }

bool pro_cable_needs_ignore(const char *id)
{
    if (!pro_cable_needs_ignore_supported() || !id || !id[0] || !row_fits(id)) return false;
    cJSON *root = msg("needs.ignore");
    msg_string(&root, "id", id);
    return send_json(root);
}

bool pro_cable_needs_pick(const char *id, const char *key)
{
    bool known = false;
    for (int k = 0; key && k < HT_PICK_KEYS; k++) known |= !strcmp(key, ht_need_keys[k]);
    if (!supports(CABLE_FEATURE_NEEDS) || !id || !id[0] || !row_fits(id) || !known) return false;
    cJSON *root = msg("needs.pick");
    msg_string(&root, "id", id);
    msg_string(&root, "key", key);
    return send_json(root);
}

// One of the pet's two asks (#5643) by its wire name, else NULL.
static const char *ask_name(const char *ask)
{
    return ask && (!strcmp(ask, "status") || !strcmp(ask, "needs")) ? ask : NULL;
}
static bool agent_fits(const char *id) { return id && id[0] && strnlen(id, ID_MAX) < ID_MAX; }

bool pro_cable_ask(const char *agent_id, const char *ask)
{
    if (!atomic_load(&s_session) || !supports(CABLE_FEATURE_ASK) || !agent_fits(agent_id) || !ask_name(ask)) return false;
    cJSON *root = msg("ask");
    msg_string(&root, "agentId", agent_id);
    msg_string(&root, "ask", ask);
    return send_json(root);   // a person's action: never shed
}

bool pro_cable_send_app_pick(const char *app)
{
    if (!app || !app[0] || strlen(app) >= CABLE_APP_ID_MAX) return false;
    cJSON *root = msg("app.pick");
    msg_string(&root, "app", app);
    return send_json(root);
}


bool pro_cable_send_scroll(pro_scroll_phase_t phase, int dy, int velocity)
{
    _Static_assert(PRO_SCROLL_DOWN == 0 && PRO_SCROLL_MOVE == 1 && PRO_SCROLL_UP == 2, "scroll phase wire order");
    char wire[CABLE_SCROLL_JSON_MAX];
    const size_t n = cable_scroll_encode(wire, sizeof wire, (int)phase, dy, velocity);
    return n && cable_link_send_nowait(CABLE_TYPE_JSON, (const uint8_t *)wire, n);   // the render/touch tasks must not wait
}

bool pro_cable_request_library(int offset, uint32_t request)
{
    if (offset < 0 || offset > 1000000) return false;
    atomic_store(&s_lib_request, request);
    atomic_store(&s_lib_requested, true);
    cJSON *root = msg("player.library.get");
    msg_number(&root, "offset", offset);
    msg_number(&root, "request", request);
    return send_json_with(root, cable_link_send_nowait);   // a request not sent is asked for again by the sweep
}

static void remember_upload(const char *upload_id)
{
    if (!s_upload_lock) return;
    xSemaphoreTake(s_upload_lock, portMAX_DELAY);
    copy_cut(s_upload, sizeof s_upload, upload_id ? upload_id : "");
    xSemaphoreGive(s_upload_lock);
}

// A reply that names an upload must name the current one. A reply that names none is accepted.
static bool upload_matches(const char *upload_id)
{
    if (!upload_id) return true;
    bool same = false;
    if (s_upload_lock && xSemaphoreTake(s_upload_lock, portMAX_DELAY) == pdTRUE) {
        same = s_upload[0] && !strcmp(upload_id, s_upload);   // none open: no named reply is its
        xSemaphoreGive(s_upload_lock);
    }
    return same;
}

bool pro_cable_voice_begin(const char *agent_id, const char *lang, int sample_rate, const char *upload_id,
                           const char *reply_id)
{
    if (!upload_id || !upload_id[0] || !row_fits(reply_id)) return false;
    remember_upload(upload_id);
    cJSON *root = msg("voice.begin");
    // OMITTED, not empty, without an agent: absence tells the daemon to route the transcript itself.
    if (agent_id && agent_id[0]) msg_string(&root, "agentId", agent_id);
    msg_string(&root, "lang", lang && lang[0] ? lang : "en");
    msg_number(&root, "sr", sample_rate);
    msg_string(&root, "uploadId", upload_id);
    if (reply_id && reply_id[0]) {
        // Dictation to Chief only drafts. A direct card reply is a separate destination.
        if (agent_id && !strcmp(agent_id, "@chief")) msg_number(&root, "focusId", strtoul(reply_id, NULL, 10));
        else msg_string(&root, "replyId", reply_id);
    }
    return send_voice_json(root);
}

bool pro_cable_voice_pcm(const uint8_t *pcm, size_t len)
{
    return cable_link_send_voice(CABLE_TYPE_PCM, pcm, len);
}

bool pro_cable_voice_end(const char *upload_id)
{
    cJSON *root = msg("voice.end");
    msg_string(&root, "uploadId", upload_id ? upload_id : "");
    return send_voice_json(root);
}

// A discarded upload is the open one no more: its late replies are dropped (#5666). One that is not the open one (an
// older clip's cancel) leaves it.
static void forget_upload(const char *upload_id)
{
    if (!s_upload_lock || !upload_id || !upload_id[0]) return;
    xSemaphoreTake(s_upload_lock, portMAX_DELAY);
    if (!strcmp(s_upload, upload_id)) s_upload[0] = 0;
    xSemaphoreGive(s_upload_lock);
}

bool pro_cable_voice_abort(const char *upload_id, const char *why)
{
    forget_upload(upload_id);
    cJSON *root = msg("voice.abort");
    if (why && why[0]) msg_string(&root, "why", why);
    msg_string(&root, "uploadId", upload_id ? upload_id : "");
    return send_voice_json(root);
}

bool pro_cable_voice_cancel(const char *upload_id)
{
    if (!upload_id || !upload_id[0]) return false;
    forget_upload(upload_id);
    cJSON *root = msg("voice.abort");
    msg_string(&root, "uploadId", upload_id);
    msg_string(&root, "why", "discarded");
    return send_voice_json(root);
}

bool pro_cable_connected(void) { return atomic_load(&s_session); }

bool pro_cable_library_supported(void)
{
    return atomic_load(&s_session) && supports(CABLE_FEATURE_PLAYER_LIBRARY);
}

void pro_cable_counters(uint32_t *bad, uint32_t *unknown)
{
    if (bad) *bad = s_bad;
    if (unknown) *unknown = s_unknown;
}

uint32_t pro_cable_seq_gaps(void) { return s_seq_gaps; }

// A frame with a `seq` that does not follow the last one means frames in between never arrived (the USB path drops
// whole packets, and a small frame vanishes without a trace). Count it and ask for a snapshot (link_resync).
static void track_seq(const cJSON *root, bool welcome)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(root, "seq");
    const bool ok = cJSON_IsNumber(v) && v->valuedouble >= 0 && v->valuedouble < 4294967296.0;
    if (welcome) {
        s_seq_on = ok;   // a daemon that does not number its frames is not checked at all
        s_lost_from = -1;   // the count restarts: the old numbers name nothing now
        if (!ok) { s_agents_gaps = s_seq_gaps; s_agents_torn = false; }
    }
    if (s_seq_on && !ok && atomic_load(&s_session)) s_forgotten = true;
    if (!s_seq_on || !ok) return;
    const int64_t seq = (int64_t)v->valuedouble;
    if (!welcome && s_seq_last >= 0 && seq != s_seq_last + 1) {
        s_seq_gaps++;
        s_resync_pending = true;
        if (seq > s_seq_last) {   // one that went backwards skipped nothing
            const int64_t from = s_seq_last + 1, to = seq - 1;
            const bool none = s_lost_from < 0;
            if (none || from < s_lost_from) s_lost_from = from;
            if (none || to > s_lost_to) s_lost_to = to;
        }
        if (s_agents_building) s_agents_torn = true;   // here, not at agents.end: that may be the frame that was lost
    }
    s_seq_last = seq;   // a welcome restarts the count
}

// ── the agent list ──────────────────────────────────────────────────────────────────────────────────
// It arrives streamed (begin, one `agent` per agent, end) because a frame is capped and a list is not. The Pro
// holds it in static scratch and hands pro_app the whole roster once, at `agents.end`, unless the list is torn.

typedef struct {
    char id[ID_MAX], name[CABLE_NAME_MAX], engine[12], machine_id[ID_MAX], machine[CABLE_NAME_MAX], host[16];
    uint8_t caps_off;
} agent_store_t;
static EXT_RAM_BSS_ATTR agent_store_t s_agent_store[POD_AGENTS_MAX];
static pro_agent_row_t s_agent_rows[POD_AGENTS_MAX];
static int  s_agent_count;

// As the round dial's caps_of: no `caps` grants all four; a string grants exactly its letters (s v f a, others nothing).
static uint8_t caps_of(const char *letters)
{
    if (!letters) return POD_CAPS_ALL;
    uint8_t caps = 0;
    for (const char *c = letters; *c; c++)
        caps |= *c == 's' ? POD_CAP_S : *c == 'v' ? POD_CAP_V : *c == 'f' ? POD_CAP_F : *c == 'a' ? POD_CAP_A : 0;
    return caps;
}

static void handle_agent(const cJSON *p)
{
    if (!s_agents_building) { s_agents_torn = s_seq_on; return; }   // its agents.begin was lost
    const char *id = str_of(p, "id");
    // Ids are opaque routing targets: a cut or duplicated one would make a name point at another pane.
    if (!id || !id[0] || strlen(id) >= ID_MAX || s_agent_count >= POD_AGENTS_MAX) return;
    for (int i = 0; i < s_agent_count; i++)
        if (!strcmp(s_agent_store[i].id, id)) return;
    agent_store_t *a = &s_agent_store[s_agent_count];
    memset(a, 0, sizeof *a);
    snprintf(a->id, sizeof a->id, "%s", id);
    const char *name = str_of(p, "name");
    copy_cut(a->name, sizeof a->name, name && name[0] ? name : id);
    const char *engine = str_of(p, "engine");
    if (engine) copy_cut(a->engine, sizeof a->engine, engine);
    const char *machine_id = str_of(p, "machineId");
    if (machine_id && strlen(machine_id) < sizeof a->machine_id) snprintf(a->machine_id, sizeof a->machine_id, "%s", machine_id);
    const char *machine = str_of(p, "machine");
    if (machine) copy_cut(a->machine, sizeof a->machine, machine);
    // A host names an app to look up, so a cut one would name another: kept only whole.
    const char *host = str_of(p, "host");
    if (host && strlen(host) < sizeof a->host) snprintf(a->host, sizeof a->host, "%s", host);
    a->caps_off = POD_CAPS_ALL & ~caps_of(str_of(p, "caps"));
    s_agent_count++;
}

static void handle_agents_end(const cJSON *p)
{
    if (!s_agents_building) { s_agents_torn = s_seq_on; return; }
    s_agents_building = false;
    s_agents_torn = s_seq_gaps != s_agents_gaps;
    if (s_agents_torn) { ESP_LOGW(TAG, "agents: torn %d", s_agent_count); return; }
    for (int i = 0; i < s_agent_count; i++) {
        const agent_store_t *a = &s_agent_store[i];
        s_agent_rows[i] = (pro_agent_row_t){ a->id, a->name, a->engine, a->machine_id, a->machine, a->host, a->caps_off };
    }
    // An older daemon sends neither field: no machine view, no window.
    const char *view = str_of(p, "view"), *tab = str_of(p, "tab");
    const bool machine_view = view && !strcmp(view, "machine"), tab_open = tab && tab[0];
    ESP_LOGI(TAG, "agents: %d%s", s_agent_count, machine_view ? " (machine)" : !tab_open ? " (no window)" : "");
    pro_app_agents(s_agent_rows, s_agent_count, machine_view, tab_open);
}

// ── tabs ────────────────────────────────────────────────────────────────────────────────────────────

// 24 x 24 x 48 B = 27 KB: PSRAM, not internal RAM.
static EXT_RAM_BSS_ATTR cable_swarm_members_t s_swarm_members;
static cable_swarm_t s_swarm_rows[SWARMS_MAX];
static cable_tile_t  s_tiles[SWARM_TILES_MAX];

static void read_members(const cJSON *it, int n)
{
    // Optional (an older daemon omits it). Row n keeps its ids in slot n; a bad entry is skipped, not fatal.
    const cJSON *ids_raw = cJSON_GetObjectItemCaseSensitive(it, "agentIds");
    const cJSON *ids = cJSON_IsArray(ids_raw) ? ids_raw : NULL;
    const cJSON *aid = NULL;
    cJSON_ArrayForEach(aid, ids) {
        if (s_swarm_members.count[n] >= SWARM_MEMBERS_MAX) break;
        if (!cJSON_IsString(aid) || !aid->valuestring[0] || strlen(aid->valuestring) >= ID_MAX) continue;
        snprintf(s_swarm_members.id[n][s_swarm_members.count[n]++], ID_MAX, "%s", aid->valuestring);
    }
    // `members` says who each id is, for the ones nobody else lists (an offline machine's agent). Matched to the ids
    // above by id; an entry whose id is not among them, or that is malformed, is skipped.
    const cJSON *mem = NULL, *raw = cJSON_GetObjectItemCaseSensitive(it, "members");
    const cJSON *mem_list = cJSON_IsArray(raw) ? raw : NULL;
    cJSON_ArrayForEach(mem, mem_list) {
        const char *mid = str_of(mem, "id");
        if (!mid) continue;
        for (int k = 0; k < s_swarm_members.count[n]; k++) {
            if (strcmp(s_swarm_members.id[n][k], mid)) continue;
            cable_swarm_member_meta_t *mm = &s_swarm_members.meta[n][k];
            const char *nm = str_of(mem, "name"), *en = str_of(mem, "engine"), *ma = str_of(mem, "machine");
            const cJSON *on = cJSON_GetObjectItemCaseSensitive(mem, "online");
            copy_cut(mm->name, sizeof mm->name, nm ? nm : "");
            copy_cut(mm->engine, sizeof mm->engine, en ? en : "");
            copy_cut(mm->machine, sizeof mm->machine, ma ? ma : "");
            mm->online = !cJSON_IsBool(on) || cJSON_IsTrue(on);
            mm->has = true;
            break;
        }
    }
}

static int read_tiles(const cJSON *p)
{
    int tn = 0;
    const cJSON *ti = NULL;
    cJSON_ArrayForEach(ti, cJSON_GetObjectItemCaseSensitive(p, "tiles")) {
        if (tn >= SWARM_TILES_MAX) break;
        const cJSON *c[4] = { cJSON_GetObjectItemCaseSensitive(ti, "x1"), cJSON_GetObjectItemCaseSensitive(ti, "y1"),
                              cJSON_GetObjectItemCaseSensitive(ti, "x2"), cJSON_GetObjectItemCaseSensitive(ti, "y2") };
        bool ok = true;
        for (int i = 0; i < 4; i++)   // reject out-of-range, NaN and infinite coordinates before converting
            ok = ok && cJSON_IsNumber(c[i]) && c[i]->valuedouble >= 0 && c[i]->valuedouble <= 1000;
        if (!ok) continue;
        cable_tile_t *t = &s_tiles[tn];
        t->x1 = (int16_t)c[0]->valuedouble; t->y1 = (int16_t)c[1]->valuedouble;
        t->x2 = (int16_t)c[2]->valuedouble; t->y2 = (int16_t)c[3]->valuedouble;
        // The daemon already refuses an empty rectangle, so one here is a wire fault: drop it.
        if (t->x2 <= t->x1 || t->y2 <= t->y1) continue;
        const cJSON *a = cJSON_GetObjectItemCaseSensitive(ti, "a");
        copy_cut(t->agent_id, sizeof t->agent_id, cJSON_IsString(a) ? a->valuestring : "");
        tn++;
    }
    return tn;
}

// `swarms`: the whole list, replaced on arrival. Rows without an id are dropped; a name is optional. Rows past
// SWARMS_MAX are ignored (the loop ends there, it does not spin on the rest).
static void handle_swarms(const cJSON *p)
{
    const cJSON *items = cJSON_GetObjectItemCaseSensitive(p, "items");
    if (!cJSON_IsArray(items)) return;
    memset(s_swarm_members.count, 0, sizeof s_swarm_members.count);
    memset(s_swarm_members.meta, 0, sizeof s_swarm_members.meta);
    bool has_ids = false;
    int n = 0;
    const cJSON *it = NULL;
    cJSON_ArrayForEach(it, items) {
        if (n >= SWARMS_MAX) break;
        const char *id = str_of(it, "id");
        if (!id || !id[0] || strlen(id) >= sizeof s_swarm_rows[n].id) continue;
        bool duplicate = false;
        for (int i = 0; i < n; i++) if (!strcmp(s_swarm_rows[i].id, id)) duplicate = true;
        if (duplicate) continue;
        cable_swarm_t *row = &s_swarm_rows[n];
        memset(row, 0, sizeof *row);
        snprintf(row->id, sizeof row->id, "%s", id);
        const char *name = str_of(it, "name");
        copy_cut(row->name, sizeof row->name, name ? name : "");
        const cJSON *agents = cJSON_GetObjectItemCaseSensitive(it, "agents");
        row->agents = cJSON_IsNumber(agents) && agents->valueint > 0 ? agents->valueint : 0;
        // Absent from an older daemon: the agent count, which is what this row meant before tiles were counted.
        const cJSON *panes = cJSON_GetObjectItemCaseSensitive(it, "panes");
        row->panes = cJSON_IsNumber(panes) ? (panes->valueint > 0 ? panes->valueint : 0) : row->agents;
        has_ids = has_ids || cJSON_IsArray(cJSON_GetObjectItemCaseSensitive(it, "agentIds"));
        read_members(it, n);
        n++;
    }
    const char *selected = str_of(p, "selected");
    if (selected && strlen(selected) >= ID_MAX) selected = NULL;
    // The selected tab's grid rides the same frame so the rows and the rectangles can never be read half updated.
    const int tn = read_tiles(p);
    ESP_LOGI(TAG, "swarms: %d (%d tiles)%s", n, tn, has_ids ? " with ids" : "");
    pro_app_swarms(s_swarm_rows, n, has_ids ? &s_swarm_members : NULL, selected, s_tiles, tn);
}

// ── apps ────────────────────────────────────────────────────────────────────────────────────────────

static cable_app_t s_apps[CABLE_APPS_MAX];

// As the round dial's count_of: a whole number 0..255; absent, negative, NaN or not a number is 0.
static uint8_t count_of(const cJSON *row, const char *key)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(row, key);
    const double d = cJSON_IsNumber(v) ? v->valuedouble : 0;
    return !(d > 0) ? 0 : d >= 255 ? 255 : (uint8_t)d;
}

// `apps`: the whole list, as the round dial's handle_apps. A list that is not an array keeps the last one; an empty
// one is a real list. An id goes back in app.pick, so one that does not fit is dropped, never cut.
static void handle_apps(const cJSON *p)
{
    const cJSON *apps = cJSON_GetObjectItemCaseSensitive(p, "apps");
    if (!cJSON_IsArray(apps)) return;
    int n = 0;
    const cJSON *it = NULL;
    cJSON_ArrayForEach(it, apps) {
        if (n >= CABLE_APPS_MAX) break;
        const char *id = str_of(it, "id");
        if (!id || !id[0] || strlen(id) >= CABLE_APP_ID_MAX) continue;
        bool duplicate = false;
        for (int i = 0; i < n; i++) if (!strcmp(s_apps[i].id, id)) duplicate = true;
        if (duplicate) continue;
        cable_app_t *row = &s_apps[n++];
        memset(row, 0, sizeof *row);
        memcpy(row->id, id, strlen(id) + 1);
        const char *name = str_of(it, "name");
        copy_cut(row->name, sizeof row->name, name ? name : "");
        row->count = count_of(it, "count");
        const uint8_t waiting = count_of(it, "waiting"), working = count_of(it, "working");
        row->waiting = waiting < row->count ? waiting : row->count;
        row->working = working < row->count ? working : row->count;
    }
    const char *shown = str_of(p, "shown");
    if (!shown || strlen(shown) >= CABLE_APP_ID_MAX) shown = "";
    ESP_LOGI(TAG, "apps: %d", n);
    pro_app_apps(s_apps, n, shown);
}

// ── the machine list ────────────────────────────────────────────────────────────────────────────────
// Streamed like the agents. cable_machines_end() answers "did anything change" before pro_app is touched, so the
// daemon re-sending an identical list (its own diff key resets on every port reopen) costs one comparison.

static void stage_machine(const cJSON *p)
{
    const cJSON *local = cJSON_GetObjectItemCaseSensitive(p, "local");
    if (!cable_machines_add(&s_machines, str_of(p, "id"), str_of(p, "name"), str_of(p, "state"), cJSON_IsTrue(local)))
        ESP_LOGW(TAG, "machine row dropped");   // the two halves disagree about the caps
}

static void handle_machines_end(const cJSON *p)
{
    const char *selected = str_of(p, "selected");
    if (!cable_machines_end(&s_machines, selected)) return;
    pro_app_machines(s_machines.rows, s_machines.count, s_machines.applied_selected);
}

static void handle_machine_updated(const cJSON *p)
{
    const cJSON *local = cJSON_GetObjectItemCaseSensitive(p, "local");
    if (!cable_machines_update(&s_machines, str_of(p, "id"), str_of(p, "name"), str_of(p, "state"), cJSON_IsTrue(local)))
        return;
    pro_app_machines(s_machines.rows, s_machines.count, s_machines.applied_selected);
}

// ── turns, recaps, questions ────────────────────────────────────────────────────────────────────────

static char s_verb[PRO_VERB_BYTES], s_action[PRO_ACTION_BYTES], s_step[PRO_STEP_BYTES];
static EXT_RAM_BSS_ATTR char s_text[PRO_RECAP_BYTES], s_recap[PRO_RECAP_BYTES], s_full[PRO_RECAP_BYTES];

// elapsedSeconds is an integer 0..2592000; anything else (absent, fractional, negative, NaN) is -1: keep the model's.
static int elapsed_of(const cJSON *p)
{
    const cJSON *e = cJSON_GetObjectItemCaseSensitive(p, "elapsedSeconds");
    if (!cJSON_IsNumber(e) || !(e->valuedouble >= 0 && e->valuedouble <= 2592000)) return -1;
    const int seconds = (int)e->valuedouble;
    return (double)seconds == e->valuedouble ? seconds : -1;
}

static void handle_turn_activity(const char *id, const cJSON *p)
{
    // In this order: the spinner word, the progress sentence (with the clock), then the tool card.
    const char *verb = cut_of(p, "text", s_verb, sizeof s_verb);
    if (verb && verb[0]) pro_app_turn(id, "verb", verb, -1);
    const char *action = cut_of(p, "action", s_action, sizeof s_action);
    const int elapsed = elapsed_of(p);
    if (action || elapsed >= 0) pro_app_turn(id, "activity", action ? action : "", elapsed);
    const char *step = cut_of(p, "step", s_step, sizeof s_step);
    if (step && step[0]) pro_app_turn(id, "step", step, -1);
}

// One optional count: absent is -1 (unknown); present must be a whole number 0..max, else the message is refused.
static bool stat_of(const cJSON *p, const char *key, int max, int *out)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(p, key);
    *out = -1;
    if (!v) return true;
    if (!cJSON_IsNumber(v) || !(v->valuedouble >= 0 && v->valuedouble <= max) ||
        v->valuedouble != (double)(int)v->valuedouble) return false;
    *out = (int)v->valuedouble;
    return true;
}

static bool account_pool(const cJSON *frame, const char *key, struct pod_pool *pool)
{
    const cJSON *p = cJSON_GetObjectItemCaseSensitive(frame,key);
    if (!p) return true;
    if (!cJSON_IsObject(p) || !stat_of(p,"total",POD_ALLOWANCES_MAX,&pool->total) || pool->total<=0 ||
        !stat_of(p,"ready",pool->total,&pool->ready) || pool->ready<0 ||
        !stat_of(p,"limited",pool->total-pool->ready,&pool->limited) || pool->limited<0 ||
        !stat_of(p,"low",pool->ready,&pool->low) || pool->low<0) return false;
    const char *reset=str_of(p,"reset");
    if (reset) copy_cut(pool->reset,sizeof pool->reset,reset);
    memset(pool->left,-1,sizeof pool->left);
    const cJSON *left=cJSON_GetObjectItemCaseSensitive(p,"left");
    if (left) {
        if (!cJSON_IsArray(left) || cJSON_GetArraySize(left)!=pool->total) return false;
        const cJSON *value;
        int i=0;
        cJSON_ArrayForEach(value,left) {
            if (!cJSON_IsNumber(value) || value->valueint!=value->valuedouble || value->valueint < -1 ||
                value->valueint > 100) return false;
            pool->left[i++]=(int8_t)value->valueint;
        }
    }
    return true;
}

static void handle_turn_stats(const char *id, const cJSON *p)
{
    int passed, failed, commits, tin, tout;
    if (!stat_of(p, "testsPassed", 1000000, &passed) || !stat_of(p, "testsFailed", 1000000, &failed) ||
        !stat_of(p, "commits", 1000000, &commits) || !stat_of(p, "tokensIn", 50000000, &tin) ||
        !stat_of(p, "tokensOut", 50000000, &tout)) {
        s_bad++;
        return;
    }
    pro_app_turn_stats(id, passed, failed, commits, tin, tout);
}

static bool flag(const cJSON *p, const char *key) { return cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, key)); }

// The recap is always applied; how loud the end is comes from `tier` (alert / list / silent). restore is history filled back
// in: never news. A summary with no (or an unknown) tier is from an older daemon: quiet ("the desktop already shows this agent")
// and silent (a sub-agent's turn) drop the entry as before, anything else is an alert. Absent flags are false.
static pod_tier_t tier_of(const cJSON *p)
{
    if (flag(p, "restore")) return POD_TIER_SILENT;
    const char *tier = str_of(p, "tier");
    if (tier && !strcmp(tier, "alert")) return POD_TIER_ALERT;
    if (tier && !strcmp(tier, "list")) return POD_TIER_LIST;
    if (tier && !strcmp(tier, "silent")) return POD_TIER_SILENT;
    return flag(p, "quiet") || flag(p, "silent") ? POD_TIER_SILENT : POD_TIER_ALERT;
}

static void handle_summary(const char *id, const cJSON *p)
{
    pro_app_summary(id, cut_of(p, "text", s_text, sizeof s_text), cut_of(p, "recap", s_recap, sizeof s_recap),
                    cut_of(p, "full", s_full, sizeof s_full), flag(p, "restore"), tier_of(p));
}

// The fixed field the daemon sizes a readToken by: [A-Za-z0-9_-]{1,63}. Anything else is not a token.
static bool token_ok(const char *t)
{
    size_t n = t ? strlen(t) : 0;
    if (n < 1 || n > 63) return false;
    for (size_t i = 0; i < n; i++)
        if (!((t[i] >= 'a' && t[i] <= 'z') || (t[i] >= 'A' && t[i] <= 'Z') || (t[i] >= '0' && t[i] <= '9') || t[i] == '_' || t[i] == '-')) return false;
    return true;
}

bool pro_cable_send_notif_read(const char *agent_id, const char *read_token)
{
    if (!agent_id || !agent_id[0] || strlen(agent_id) >= ID_MAX || !token_ok(read_token)) return false;
    cJSON *root = msg("notif.read");
    msg_string(&root, "agentId", agent_id);
    msg_string(&root, "readToken", read_token);
    return send_update(root);   // a read receipt, no person's action
}

// notif.replace {items:[{agentId, name, machine, summary, question, readToken?}]}: the whole unread list. The rows point into
// the parsed message and are valid until pro_app_notif_replace returns.
static void handle_notif_replace(const cJSON *p)
{
    const cJSON *items = cJSON_GetObjectItemCaseSensitive(p, "items");
    if (!cJSON_IsArray(items)) return;
    pro_notif_row_t rows[NOTIF_ROWS];
    int n = 0;
    const cJSON *it = NULL;
    cJSON_ArrayForEach(it, items) {
        if (n >= NOTIF_ROWS) break;
        const char *aid = str_of(it, "agentId");
        if (!aid || !aid[0] || strnlen(aid, ID_MAX) >= ID_MAX) continue;
        const char *name = str_of(it, "name"), *summary = str_of(it, "summary"), *token = str_of(it, "readToken");
        rows[n++] = (pro_notif_row_t){aid, name ? name : "", summary ? summary : "", token_ok(token) ? token : ""};
    }
    pro_app_notif_replace(rows, n);
}

// notif.seen {agentId, readToken?}: read elsewhere. A readToken that is present but not valid drops the message (as the round does).
static void handle_notif_seen(const cJSON *p)
{
    const char *id = str_of(p, "agentId");
    if (!id || !id[0] || strnlen(id, ID_MAX) >= ID_MAX) return;
    const cJSON *token = cJSON_GetObjectItemCaseSensitive(p, "readToken");
    if (token && !(cJSON_IsString(token) && token_ok(token->valuestring))) return;
    pro_app_notif_seen(id, token ? token->valuestring : NULL);
}

// question {agentId, id, questions:[{q}]}.
static void handle_question(const char *id, const cJSON *p)
{
    const char *request = str_of(p, "id");   // the request this question belongs to
    if (!request) return;
    const cJSON *questions = cJSON_GetObjectItemCaseSensitive(p, "questions");
    const char *prompt = str_of(cJSON_GetArrayItem(questions, 0), "q");
    copy_cut(s_text, PRO_QUESTION_BYTES, prompt ? prompt : "Needs your answer");
    // Only a daemon that said question.tier means "told again" by it; anything else stays an alert.
    const char *tier = str_of(p, "tier");
    const bool list = supports(CABLE_FEATURE_QUESTION_TIER) && tier && !strcmp(tier, "list");
    pro_app_question(id, request, s_text, list);
}

static void handle_question_close(const char *id, const cJSON *p)
{
    const char *request = str_of(p, "id");
    if (!request || !request[0] || strlen(request) >= 64) return;
    pro_app_question_close(id, request);
}

// ── the Needs you rows, named by `needs: "v1"` in the hello (cable.md section 2), read as the round reads them ──────
// A row is a claim that a card is open and that a press reaches its agent: an id that was cut would name another one, and
// words that were cut would ask something else. So a row with a field that does not fit is dropped whole.

// False: the field does not fit `cap`, or is no text. Only one that is not `must` may be empty or absent. `out` NULL: the
// field is checked and not kept.
static bool need_text(const cJSON *row, const char *key, char *out, size_t cap, bool must)
{
    const char *value = str_of(row, key);
    if (!value) return !must && !cJSON_GetObjectItemCaseSensitive(row, key);
    const size_t len = strlen(value);
    if (len >= cap || (must && !len)) return false;
    if (out) memcpy(out, value, len);
    return true;
}

// An `m` row's `opts` (cable.md needs.pick): 1..3 choices, each a key of ht_need_keys and a label of 1..41 B, into
// `row`. Any other shape is no menu: false, nothing kept, and the row stays the pane row it is without them.
static bool need_opts(const cJSON *it, ht_need_t *row)
{
    const cJSON *opts = cJSON_GetObjectItemCaseSensitive(it, "opts"), *o = NULL;
    const int count = cJSON_IsArray(opts) ? cJSON_GetArraySize(opts) : 0;
    if (count < 1 || count > HT_NEED_OPTS) return false;
    cJSON_ArrayForEach(o, opts) {
        ht_need_opt_t *opt = &row->opt[row->opts];
        const char *key = str_of(o, "key");
        int k = 0;
        while (k < HT_PICK_KEYS && (!key || strcmp(key, ht_need_keys[k]))) k++;
        if (k == HT_PICK_KEYS || !need_text(o, "label", opt->label, sizeof opt->label, true)) {
            memset(row->opt, 0, sizeof row->opt);
            row->opts = 0;
            return false;
        }
        opt->key = (uint8_t)k;
        row->opts++;
    }
    return true;
}

// The `needs` list its frames are building, by its number; -1: none.
static int s_needs_list = -1;

// `needs` {items}: the whole list, replaced on arrival. A list that is not an array keeps the Pro's rows, as every
// other malformed list does.
static void handle_needs(const cJSON *p)
{
    const cJSON *items = cJSON_GetObjectItemCaseSensitive(p, "items"), *it = NULL;
    if (!supports(CABLE_FEATURE_NEEDS) || !cJSON_IsArray(items)) return;
    static EXT_RAM_BSS_ATTR ht_need_t rows[HT_NEEDS_MAX];   // 10.6 KB: too much for a stack, or for internal RAM
    // A list of more rows than a frame holds comes in several (#5826): each names its list and its first row's place, and
    // all but the last say `more`. The rows shown stay until the last lands. One of another list, or after a lost one, is
    // left out, and so is all that follows it.
    static int seen, n;   // the items read of this list, and the rows kept of them
    const cJSON *at = cJSON_GetObjectItemCaseSensitive(p, "offset"), *of = cJSON_GetObjectItemCaseSensitive(p, "list");
    const int offset = cJSON_IsNumber(at) ? at->valueint : 0, list = cJSON_IsNumber(of) ? of->valueint : 0;
    if (!offset) { seen = n = 0; s_needs_list = list; }
    else if (list != s_needs_list || offset != seen) { s_needs_list = -1; return; }
    seen += cJSON_GetArraySize(items);
    cJSON_ArrayForEach(it, items) {
        if (n >= HT_NEEDS_MAX) break;
        ht_need_t *row = &rows[n];
        memset(row, 0, sizeof *row);
        // Nothing shows the machine, but a row whose `ageS` is not 0..99 days (needsAge, #5735) or whose `machine` does
        // not fit is malformed and dropped whole, as the round's.
        const cJSON *age = cJSON_GetObjectItemCaseSensitive(it, "ageS");
        const char *kind = str_of(it, "kind");
        if (!need_text(it, "id", row->id, sizeof row->id, true) ||
            !need_text(it, "agentId", row->agent, sizeof row->agent, true) ||
            !need_text(it, "name", row->name, sizeof row->name, false) ||
            !need_text(it, "machine", NULL, sizeof row->name, false) ||
            !need_text(it, "engine", row->engine, sizeof row->engine, false) ||
            !need_text(it, "text", row->text, sizeof row->text, true) ||
            !need_text(it, "where", row->where, sizeof row->where, false) || !kind ||
            !cJSON_IsNumber(age) || !(age->valuedouble >= 0 && age->valuedouble <= HT_NEEDS_AGE_MAX_S)) continue;
        row->age_s = (uint32_t)age->valuedouble;
        if (!strcmp(kind, "card")) row->kind = HT_NEED_CARD;
        else if (!strcmp(kind, "wait")) row->kind = HT_NEED_WAIT;
        else if (!strcmp(kind, "pane")) row->kind = HT_NEED_PANE;
        else continue;
        // An unknown letter is a button of a later daemon's.
        bool menu = false;
        for (const char *act = str_of(it, "act"); act && *act; act++) {
            if (*act == 'v') row->act |= HT_NEED_VOICE;
            else if (*act == 'c') row->act |= HT_NEED_CLARIFY;
            else if (*act == 'm') menu = true;
        }
        // `m`: Claude Code's usage-limit menu, a pane row (#5326). Its choices are drawn only when they came whole.
        if (menu && row->kind == HT_NEED_PANE && need_opts(it, row)) row->act |= HT_NEED_PICK;
        row->ring = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(it, "ring"));
        row->take = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(it, "take"));
        n++;
    }
    if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "more"))) return;
    s_needs_list = -1;
    pro_app_needs(rows, n);
}

// `needs.text` {id, text}: a card's whole text. One that was cut would ask something else, so it is dropped whole.
static void handle_needs_text(const cJSON *p)
{
    const char *id = str_of(p, "id"), *text = str_of(p, "text");
    if (!supports(CABLE_FEATURE_NEEDS | CABLE_FEATURE_NEEDS_TEXT) ||
        !id || !id[0] || strlen(id) >= sizeof ((ht_need_t *)0)->id ||
        !text || !text[0] || strlen(text) >= HT_NEEDS_TEXT_BYTES) return;
    pro_app_needs_text(id, text);
}

// `clarify.result` {id, requestId, ok, message?}. A message that does not fit is left out: the page has its own words.
static void handle_clarify_result(const cJSON *p)
{
    const char *id = str_of(p, "id"), *request = str_of(p, "requestId"), *message = str_of(p, "message");
    if (!supports(CABLE_FEATURE_NEEDS) ||
        !id || !id[0] || strlen(id) >= sizeof ((ht_need_t *)0)->id ||
        !request || !request[0] || strlen(request) >= sizeof ((ht_needs_t *)0)->request) return;
    if (message && strlen(message) >= sizeof ((ht_needs_t *)0)->line) message = NULL;
    pro_app_clarify_result(id, request, cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok")), message);
}

// `ask.done` {agentId, ask, ok} (#5643): the answer to one of the pet's asks, whole or not at all.
static void handle_ask_done(const cJSON *p)
{
    const char *agent = str_of(p, "agentId"), *ask = ask_name(str_of(p, "ask"));
    const cJSON *ok = cJSON_GetObjectItemCaseSensitive(p, "ok");
    if (!agent_fits(agent) || !ask || !cJSON_IsBool(ok)) { s_bad++; return; }
    pro_app_ask_done(agent, ask, cJSON_IsTrue(ok));
}

// ── the player library ──────────────────────────────────────────────────────────────────────────────

#define LIB_ROWS 6   // the page size
typedef struct { char id[ID_MAX], machine_id[ID_MAX], name[96], engine[16], status[16]; int32_t age; } lib_store_t;
static lib_store_t s_lib_store[LIB_ROWS];
static pro_library_row_t s_lib_rows[LIB_ROWS];

static bool whole_number(const cJSON *p, const char *key, double min, double max, double *value)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(p, key);
    if (!cJSON_IsNumber(v) || !(v->valuedouble >= min && v->valuedouble <= max) ||
        v->valuedouble != (double)(long long)v->valuedouble) return false;
    *value = v->valuedouble;
    return true;
}
static bool exact_string(const cJSON *p, const char *key, char *dst, size_t cap)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(p, key);
    if (!cJSON_IsString(v) || strlen(v->valuestring) >= cap) return false;
    memcpy(dst, v->valuestring, strlen(v->valuestring) + 1);
    return true;
}

// A page is taken whole or not at all: one bad field rejects it.
static void handle_library(const cJSON *p)
{
    double n;
    if (!whole_number(p, "request", 0, UINT32_MAX, &n)) return;
    const uint32_t request = (uint32_t)n;
    if (!whole_number(p, "offset", 0, 1000000, &n)) return;
    const int offset = (int)n;
    if (!whole_number(p, "total", 0, 1000000, &n)) return;
    const int total = (int)n;
    if (!whole_number(p, "machines", 0, 1000000, &n)) return;
    // Only the answer to the latest request: an older reply is a page nobody is waiting for.
    if (!atomic_load(&s_lib_requested) || request != atomic_load(&s_lib_request)) return;
    if (offset > (total > LIB_ROWS ? total - LIB_ROWS : 0)) return;
    const cJSON *rows = cJSON_GetObjectItemCaseSensitive(p, "rows");
    if (!cJSON_IsArray(rows) || cJSON_GetArraySize(rows) > LIB_ROWS) return;
    static const char *const states[] = { "idle", "working", "question", "finished", "failed", "paused", "offline" };
    int count = 0;
    const cJSON *r;
    cJSON_ArrayForEach(r, rows) {
        lib_store_t *row = &s_lib_store[count];
        if (!exact_string(r, "id", row->id, sizeof row->id) || !row->id[0] ||
            !exact_string(r, "machineId", row->machine_id, sizeof row->machine_id) || !row->machine_id[0] ||
            !exact_string(r, "name", row->name, sizeof row->name) ||
            !exact_string(r, "engine", row->engine, sizeof row->engine) ||
            !exact_string(r, "status", row->status, sizeof row->status) ||
            !whole_number(r, "ageSeconds", -1, 315360000, &n)) return;
        row->age = (int32_t)n;
        bool known = false;
        for (unsigned i = 0; i < sizeof states / sizeof states[0]; i++) known = known || !strcmp(row->status, states[i]);
        if (!known) return;
        for (int i = 0; i < count; i++) if (!strcmp(s_lib_store[i].id, row->id)) return;
        count++;
    }
    if (count != (total - offset < LIB_ROWS ? total - offset : LIB_ROWS)) return;
    for (int i = 0; i < count; i++) {
        const lib_store_t *row = &s_lib_store[i];
        const cable_machine_t *m = cable_machines_find(&s_machines, row->machine_id);
        s_lib_rows[i] = (pro_library_row_t){ row->id, row->name, row->engine, m ? m->name : "", row->status, row->age };
    }
    pro_app_library(s_lib_rows, count, offset, total);
}

static void handle_context(const cJSON *p)
{
    const char *id = str_of(p, "id");
    if (!id || !id[0] || strlen(id) >= ID_MAX) return;
    static char machine[64], project[80], branch[96], engine[16];
    pro_app_context(id, cut_of(p, "machine", machine, sizeof machine) ? machine : "",
                    cut_of(p, "project", project, sizeof project) ? project : "",
                    cut_of(p, "branch", branch, sizeof branch) ? branch : "",
                    cut_of(p, "engine", engine, sizeof engine) ? engine : "");
}

// ── the wall clock (cable.md section 2: `clock`) ─────────────────────────────────────────────────

// `clock` {epochS, offsetMin, h24}: the computer's wall clock, taken whole or not at all. Pets' holiday look reads it
// (pod_xmas_on): a wrong date would be shown as true, so none keeps the last one (or no holiday look before the first). h24
// is checked though the Pro shows no time, as on the round: a frame wrong anywhere is not believed. A drop names the first
// field that failed.
static void handle_clock(const cJSON *p)
{
    double epoch = 0, offset = 0;
    const cJSON *h24 = cJSON_GetObjectItemCaseSensitive(p, "h24");
    const char *bad = !whole_number(p, "epochS", 0, UINT32_MAX, &epoch)       ? "epochS"
                      : !whole_number(p, "offsetMin", -720, 840, &offset) ? "offsetMin"
                      : !cJSON_IsBool(h24)                                 ? "h24"
                                                                           : NULL;
    if (bad) { ESP_LOGI(TAG, "clock dropped: %s", bad); return; }
    pro_app_wall((uint32_t)epoch, (int)offset);
}

// ── voice replies ───────────────────────────────────────────────────────────────────────────────────

static void handle_voice_transcript(const char *agent_id, const cJSON *p)
{
    if (!upload_matches(str_of(p, "uploadId"))) return;
    // A route the daemon was unsure of waits for us to say yes. The Pod has nothing to ask, so it confirms.
    const char *route = str_of(p, "routeId");
    if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "needsConfirm")) && route && agent_id) {
        cJSON *root = msg("voice.confirm");
        msg_string(&root, "routeId", route);
        msg_string(&root, "agentId", agent_id);
        send_json(root);
    }
    pro_app_voice_result(PRO_VOICE_OK, agent_id ? agent_id : "", str_of(p, "uploadId"));
}

static void handle_voice_error(const cJSON *p)
{
    if (!upload_matches(str_of(p, "uploadId"))) return;
    const char *message = cut_of(p, "message", s_verb, sizeof s_verb);
    pro_app_voice_result(PRO_VOICE_ERROR, message ? message : "", str_of(p, "uploadId"));
}

// A toast with no words has nothing to show: refused and counted.
static void handle_toast(const cJSON *p)
{
    const char *text = cut_of(p, "text", s_verb, sizeof s_verb);
    if (!text || !text[0]) { s_bad++; return; }
    pro_app_toast(text);
}

// ── session ─────────────────────────────────────────────────────────────────────────────────────────

static void session_up(const cJSON *p)
{
    atomic_store(&s_features, cable_features_parse(p));
    // On every welcome, the keepalive one too: a daemon that restarted inside the silence window may say otherwise now.
    pro_app_apps_switch(supports(CABLE_FEATURE_APPS_SWITCH));
    pro_app_needs_on(supports(CABLE_FEATURE_NEEDS), supports(CABLE_FEATURE_NEEDS | CABLE_FEATURE_NEEDS_TEXT));
    pro_app_asks_on(supports(CABLE_FEATURE_ASK));
    const cJSON *machine = p ? cJSON_GetObjectItemCaseSensitive(p, "machine") : NULL;
    const char *name = str_of(machine, "name");
    copy_cut(s_machine_name, sizeof s_machine_name, name ? name : "Machine");
    // The CABLED computer's identity. A welcome that names another one is a changed host on a live link.
    const char *mid = str_of(machine, "id");
    char previous[MACHINE_ID_MAX];
    snprintf(previous, sizeof previous, "%s", s_machine_id);
    if (mid) copy_cut(s_machine_id, sizeof s_machine_id, mid); else s_machine_id[0] = 0;
    const bool was = atomic_load(&s_session);
    // Against what the screen shows, so the same computer's welcome after an unplug is not another host.
    const bool moved = s_shown && strcmp(previous, s_machine_id) != 0;
    atomic_store(&s_session, true);
    if (!was) {
        // Route the log through the link only once a peer is listening. Unplugged, the port stays an ordinary
        // console and `idf.py monitor` behaves as it always has.
        cable_link_set_log_framing(true);
        ESP_LOGI(TAG, "session up: %s", s_machine_name);
        if (s_host_at_us >= 0) {   // the replug's target is under 1 s; this reads it from the field
            ESP_LOGI(TAG, "session up %lld ms after host", (long long)((esp_timer_get_time() - s_host_at_us) / 1000));
            s_host_at_us = -1;
        }
        if (s_replugs) ESP_LOGW(TAG, "usb: came back after %u self re-plug(s)", s_replugs);
        s_replugs = 0;
        fw_confirm_session_up((uint32_t)(esp_timer_get_time() / 1000));   // starts the clock a fresh image is confirmed on (fw_update.h)
    }
    if (was && !moved) return;
    // Anything held belonged to another host. Drop a half-streamed roster before its end can make it current.
    cable_machines_clear(&s_machines);
    s_agents_building = false;
    s_agents_torn = false;
    s_agent_count = 0;
    atomic_store(&s_lib_requested, false);
    // The same computer back inside the hold: pro_app would read another link-up as a new host and empty the app ring.
    // It relinks instead, asking again for the library whose request the unplug dropped.
    if (!s_shown || moved) pro_app_link(true, s_machine_name);
    else pro_app_relink();
    s_shown = true;
    // ASK FOR BOTH, EXPLICITLY: a rebooted device greets with the same mac and version, which the daemon reads as a
    // keepalive and answers with nothing.
    send_json(msg("machines.list"));
    send_json(msg("agents.list"));
    if (!was) {   // now that someone is listening: why this boot happened
        last_words_report();
        power_report();
    }
}

// The link half: the session and what was in flight on it. The screen keeps what it shows (session_down clears it), so a
// replug inside the silence window loses nothing, and the next welcome is a new session.
static void link_down(const char *why)
{
    if (!atomic_load(&s_session)) return;
    atomic_store(&s_session, false);
    atomic_store(&s_lib_requested, false);
    s_agents_building = false;
    s_agents_torn = false;
    s_needs_list = -1;
    s_seq_last = -1;
    s_seq_on = false;
    s_forgotten = false;
    s_resync_pending = false;
    s_lost_from = -1;
    cable_link_reset_decoder();   // runs on the tick: whatever is half-received belonged to the session that ended
    cable_link_set_log_framing(false);   // first: what follows should be readable on a plain monitor
    ESP_LOGI(TAG, "session down (%s)", why);
    fw_confirm_session_down();   // an unplug never counts toward a fresh image's 30 s session
    fw_update_abort("session down");
}

static void session_down(const char *why)
{
    if (!atomic_load(&s_session) && !s_shown) return;
    link_down(why);
    s_shown = false;
    atomic_store(&s_features, 0);
    // A row is a claim that something is reachable right now; with the cable gone nothing vouches for it.
    cable_machines_clear(&s_machines);
    s_agent_count = 0;
    s_machine_name[0] = 0;
    s_machine_id[0] = 0;
    pro_app_machines(s_machines.rows, 0, "");
    pro_app_link(false, NULL);
}

static void handle_message(const cJSON *root)
{
    const char *t = str_of(root, "t");
    if (!t) { s_bad++; return; }
    const cJSON *p = cJSON_GetObjectItemCaseSensitive(root, "p");
    if (!p) p = root;   // flat messages are legal; `p` is a convenience

    if (!strcmp(t, "welcome")) { session_up(p); return; }
    if (!strcmp(t, "ping")) { send_json(msg("pong")); return; }
    // Everything else belongs to a session: before the welcome (or after the session ended) there is no link for
    // pro_app to show, so a stray frame must not build a roster or open a question on a screen that says "Not connected".
    if (!atomic_load(&s_session)) { s_unknown++; return; }
#ifdef PRO_CHIEF
    if (!strcmp(t, "chief.ready")) {
        if (pro_app_chief_ready()) (void)pro_cable_chief("hello", 0);
        (void)pro_cable_chief("window", 0);
        return;
    }
    if (!strcmp(t, "chief.keys")) {
        const cJSON *list = cJSON_GetObjectItemCaseSensitive(p, "ids");
        if (!cJSON_IsArray(list)) return;
        const char *ids[POD_FAMILIAR_MAX];
        int n = 0;
        const cJSON *key;
        cJSON_ArrayForEach(key, list) {
            if (n == POD_FAMILIAR_MAX || !cJSON_IsString(key) || !agent_fits(key->valuestring)) return;
            ids[n++] = key->valuestring;
        }
        pro_app_chief_keys(ids, n);
        return;
    }
    if (!strcmp(t, "chief.live")) {
        struct pod_live r = {0};
        if (!account_pool(p,"claudePool",&r.claude_pool) || !account_pool(p,"codexPool",&r.codex_pool)) return;
        if (!stat_of(p, "claudeLeft", 100, &r.claude_left) || !stat_of(p, "codexLeft", 100, &r.codex_left) ||
            !stat_of(p, "merged", 200, &r.merged) || !stat_of(p, "failing", 200, &r.failing) ||
            !stat_of(p, "pending", 200, &r.pending)) return;
        const char *keys[] = {"claude","codex","claudeReset","codexReset","coverage"};
        char *fields[] = {r.claude,r.codex,r.claude_reset,r.codex_reset,r.coverage};
        const size_t caps[] = {sizeof r.claude,sizeof r.codex,sizeof r.claude_reset,sizeof r.codex_reset,
                               sizeof r.coverage};
        for (size_t i=0; i<sizeof keys/sizeof keys[0]; i++) {
            const char *s = str_of(p, keys[i]);
            if (s) copy_cut(fields[i], caps[i], s);
        }
        pro_app_chief_live(&r);
        return;
    }
    if (!strcmp(t, "chief.today")) {
        int turns, commits, passed, failures, tokens, minutes;
        if (!stat_of(p, "turns", 0x7fffffff, &turns) || turns < 0 ||
            !stat_of(p, "commits", 0x7fffffff, &commits) || commits < 0 ||
            !stat_of(p, "passed", 0x7fffffff, &passed) || passed < 0 ||
            !stat_of(p, "failures", 0x7fffffff, &failures) || failures < 0 ||
            !stat_of(p, "tokens", 0x7fffffff, &tokens) || tokens < 0 ||
            !stat_of(p, "minutes", 180, &minutes) || minutes < 0) return;
        pro_app_chief_today(turns, commits, passed, failures, tokens, minutes,
                            str_of(p, "goal"), str_of(p, "review"), cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "armed")));
        return;
    }
    if (!strcmp(t, "chief.focus")) {
        int id, count, watched, finished, group;
        const char *kind = str_of(p, "kind");
        if (!kind || !stat_of(p, "id", 0x7fffffff, &id) || id < 1 ||
            !stat_of(p, "count", 49, &count) || count < 0 || !stat_of(p, "group", 49, &group) ||
            !stat_of(p, "watched", 100, &watched) || watched < 0 ||
            !stat_of(p, "finished", 0x7fffffff, &finished) || finished < 0) return;
        pro_app_chief_focus((uint32_t)id, kind, str_of(p, "name"), str_of(p, "line"),
                            str_of(p, "row"), cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "draft")),
                            count, watched, finished, group);
        return;
    }
    if (!strcmp(t, "chief.end")) {
        pro_app_chief(t, 0, "", "", "", "", "", 0, "", "");
        return;
    }
    if (!strcmp(t, "chief.thinking") || !strcmp(t, "chief.answer") || !strcmp(t, "chief.cue")) {
        const cJSON *id = cJSON_GetObjectItemCaseSensitive(p, "id");
        if (strcmp(t, "chief.thinking") && (!cJSON_IsNumber(id) || id->valueint <= 0 || id->valuedouble != id->valueint)) return;
        int remaining;
        if (!stat_of(p, "remaining", 100, &remaining)) return;
        pro_app_chief(t, id ? (uint32_t)id->valueint : 0, str_of(p, "text"), str_of(p, "target"),
                      str_of(p, "first"), str_of(p, "reviewer"), str_of(p, "next"),
                      remaining, str_of(p, "asker"), str_of(p, "question"));
        return;
    }
#endif
    if (!strcmp(t, "agents.begin")) { s_agent_count = 0; s_agents_building = true; s_agents_gaps = s_seq_gaps; return; }
    if (!strcmp(t, "agent")) { handle_agent(p); return; }
    if (!strcmp(t, "agents.end")) { handle_agents_end(p); return; }
    if (!strcmp(t, "agent.updated")) { send_update(msg("agents.list")); return; }   // cheapest correct answer: re-ask
    if (!strcmp(t, "machines.begin")) { cable_machines_begin(&s_machines); return; }
    if (!strcmp(t, "machine")) { stage_machine(p); return; }
    if (!strcmp(t, "machines.end")) { handle_machines_end(p); return; }
    if (!strcmp(t, "machine.updated")) { handle_machine_updated(p); return; }
    if (!strcmp(t, "swarms")) { handle_swarms(p); return; }
    if (!strcmp(t, "apps")) { handle_apps(p); return; }
    if (!strcmp(t, "player.library")) { handle_library(p); return; }
    if (!strcmp(t, "player.context")) { handle_context(p); return; }
    if (!strcmp(t, "settings.set")) { handle_settings_set(p); return; }
    if (!strcmp(t, "notif.replace")) { handle_notif_replace(p); return; }
    if (!strcmp(t, "notif.seen")) { handle_notif_seen(p); return; }
    if (!strcmp(t, "needs")) { handle_needs(p); return; }
    if (!strcmp(t, "needs.text")) { handle_needs_text(p); return; }
    if (!strcmp(t, "clarify.result")) { handle_clarify_result(p); return; }
    if (!strcmp(t, "ask.done")) { handle_ask_done(p); return; }
    if (!strcmp(t, "clock")) { handle_clock(p); return; }
    if (!strcmp(t, "wake")) { pro_app_host_wake(); return; }
    if (!strcmp(t, "sleep")) { pro_app_host_sleep(); return; }
    if (!strcmp(t, "toast")) { handle_toast(p); return; }

    if (!strcmp(t, "fw.offer")) {
        // A missing or mistyped field becomes NULL/0, which fw_update refuses (and answers with fw.error).
        const cJSON *sz = cJSON_GetObjectItemCaseSensitive(p, "size");
        const int size = cJSON_IsNumber(sz) && sz->valuedouble > 0 && sz->valuedouble < INT_MAX ? (int)sz->valuedouble : 0;
        // The gate (pro_app) refuses while a voice start or recording is open and otherwise holds voice off from then on.
        const bool gate = pro_app_begin_update_gate();
        const bool taken = fw_update_offer(str_of(p, "version"), size, str_of(p, "sha256"), !gate);
        // A refusal with nothing in flight lets voice back in (no screen, no notice); a transfer already running keeps it.
        if (!taken && !fw_update_active()) pro_app_end_update_gate();
        s_last_rx_us = esp_timer_get_time();   // the slot erase blocked this reader for seconds
        return;
    }

    const char *agent_id = str_of(p, "agentId");
    // An oversized identity must not turn into another pane through a bounded copy.
    if (agent_id && strnlen(agent_id, ID_MAX) >= ID_MAX) { s_bad++; return; }
    if (!strcmp(t, "voice.transcript")) { handle_voice_transcript(agent_id, p); return; }
    if (!strcmp(t, "voice.error")) { handle_voice_error(p); return; }

    const bool turn = !strncmp(t, "turn.", 5);
    if (agent_id && agent_id[0] && (turn || !strcmp(t, "summary") || !strcmp(t, "focus") ||
                                    !strcmp(t, "question") || !strcmp(t, "question.close"))) {
        if (!strcmp(t, "focus")) { pro_app_focus(agent_id); return; }
        if (!strcmp(t, "turn.started")) {
            const char *text = cut_of(p, "text", s_verb, sizeof s_verb);
            pro_app_turn(agent_id, "started", text ? text : "", 0);
            return;
        }
        if (!strcmp(t, "turn.activity")) { handle_turn_activity(agent_id, p); return; }
        if (!strcmp(t, "turn.done")) { pro_app_turn(agent_id, "done", "", 0); return; }
        if (!strcmp(t, "turn.error")) {
            const char *message = cut_of(p, "message", s_text, sizeof s_text);
            pro_app_turn(agent_id, "error", message ? message : "", 0);
            return;
        }
        if (!strcmp(t, "turn.stats")) { handle_turn_stats(agent_id, p); return; }
        if (!strcmp(t, "summary")) { handle_summary(agent_id, p); return; }
        if (!strcmp(t, "question")) { handle_question(agent_id, p); return; }
        if (!strcmp(t, "question.close")) { handle_question_close(agent_id, p); return; }
    }

    // Everything else the round dial uses (carry, draft, form, visit, workspace, selection, metrics,
    // models, speech, wifi...). Counted, never fatal.
    s_unknown++;
    ESP_LOGD(TAG, "unhandled message '%s'", t);
}

// A refused frame's type for its measure line (the guard's or cJSON's refusal), from the first 32 bytes only: `{"t":"clock"` as the
// daemon writes it (`t` first), else "other". Never the frame's own words: the line carries no name, id or text.
static const char *refused_type(const uint8_t *payload, size_t payload_len)
{
    static const char head[] = "{\"t\":\"";
    const size_t n = payload_len < 32 ? payload_len : 32, h = sizeof head - 1;
    if (!payload || n <= h || memcmp(payload, head, h)) return "other";
    const uint8_t *name = payload + h, *quote = memchr(name, '"', n - h);
    if (!quote) return "other";
    const size_t len = (size_t)(quote - name);
    if (len == 5 && !memcmp(name, "clock", 5)) return "clock";
    return "other";
}

void pro_cable_on_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t payload_len, void *ctx)
{
    (void)version;
    (void)ctx;
    if (type == CABLE_TYPE_FW) {
        // A slice is proof of life like a JSON frame, and the last one blocks this reader (the read-back hash).
        s_last_rx_us = esp_timer_get_time();
        fw_update_slice(payload, payload_len);
        s_last_rx_us = esp_timer_get_time();
        return;
    }
#ifdef PRO_CHIEF
    if (type == CABLE_TYPE_PCM && payload_len > 12 && payload_len <= 4108 && atomic_load(&s_session)) {
        // The P4 is little-endian. Use memcpy because the frame payload may be unaligned.
        uint32_t head[3];
        memcpy(head, payload, sizeof head);
        const int next = pro_app_chief_audio(head[0], head[1], head[2], payload + 12, (unsigned)payload_len - 12);
        cJSON *ack = msg("chief.ack");
        msg_number(&ack, "id", head[0]);
        msg_number(&ack, "offset", next);
        send_json(ack);
        return;
    }
#endif
    if (type != CABLE_TYPE_JSON) {
        s_unknown++;
        return;
    }
    // Parse straight from the bounded frame; the guard caps depth and token count so cJSON fits the cable_link stack.
    // A refusal is a measure: its type, the reason and the size, never the frame's words.
    cable_guard_why_t why;
    if (!cable_json_guard(payload, payload_len, &why)) {
        s_bad++;
        ESP_LOGW(TAG, "frame refused by the guard: %s, %s, %u B", refused_type(payload, payload_len),
                 cable_guard_why_name(why), (unsigned)payload_len);
        return;
    }
    const char *end = NULL;
    cJSON *root = cJSON_ParseWithLengthOpts((const char *)payload, payload_len, &end, false);
    if (root) {
        const char *limit = (const char *)payload + payload_len;
        while (end < limit && (*end == ' ' || *end == '\t' || *end == '\n' || *end == '\r')) end++;
        if (end != limit || !cJSON_IsObject(root)) { cJSON_Delete(root); root = NULL; }
    }
    if (!root) {
        s_bad++;
        ESP_LOGW(TAG, "frame did not parse: %s, %u B", refused_type(payload, payload_len), (unsigned)payload_len);
        return;
    }
    s_last_rx_us = esp_timer_get_time();
    const char *kind = str_of(root, "t");
    track_seq(root, kind && !strcmp(kind, "welcome"));
    handle_message(root);
#ifdef PRO_CHIEF
    const cJSON *receipt = cJSON_GetObjectItemCaseSensitive(root, "receipt");
    if (cJSON_IsNumber(receipt) && receipt->valueint > 0 && receipt->valuedouble == receipt->valueint)
        (void)pro_cable_chief("receipt", (uint32_t)receipt->valueint);
#endif
    cJSON_Delete(root);
}

// A frame lost on the way in (a bad CRC or a seq gap) may have been a roster push; `resync` (when the welcome advertises it, else the
// old swarms.list + agents.list) asks the daemon for the whole snapshot: machines, swarms, agents, notices and open questions. During a transfer the resend logic covers it (the loss
// is consumed, not replayed after). At most once per 2 s. A torn agent list is asked for again until a whole one lands:
// the daemon's own 2 s limit may have dropped the request, and a transfer does not repair it.
static void link_resync(void)
{
    static uint32_t seen;
    static int64_t last_us = -2000000;
    uint32_t corrupt = 0, discarded = 0;
    cable_link_counters(&corrupt, &discarded);
    if ((corrupt == seen && !s_resync_pending && !s_agents_torn) || !atomic_load(&s_session)) return;
    const int64_t now = esp_timer_get_time();
    if (fw_update_active()) { seen = corrupt; s_resync_pending = false; s_lost_from = -1; return; }
    if (now - last_us < 2000000) return;   // keep it pending; the next tick after the window answers
    seen = corrupt;
    s_resync_pending = false;
    last_us = now;
    if (supports(CABLE_FEATURE_RESYNC)) {
        // `lost` names the seqs a gap skipped, so the daemon can replay what they carried (a summary is not in the
        // snapshot). A bad CRC or a torn list alone names none: the bare frame.
        cJSON *m = msg("resync");
        if (m && s_lost_from >= 0) {
            const double range[2] = {(double)s_lost_from, (double)s_lost_to};
            cJSON *lost = cJSON_CreateDoubleArray(range, 2);
            if (!msg_check(&m, lost && cJSON_AddItemToObject(m, "lost", lost))) cJSON_Delete(lost);
        }
        send_json(m);
    } else {   // a daemon that predates `resync`: the old refresh
        send_update(msg("swarms.list"));
        send_update(msg("agents.list"));
    }
    s_lost_from = -1;
}

// Before the silence check, so the clock starts at the session's last tick. Only a host that is there counts, but its
// absence does not reset the wait: the re-plug itself makes the host vanish for a moment, and a reset would loop at 30 s.
static void replug_tick(int64_t now)
{
    static int64_t since, wait = (int64_t)REPLUG_ALONE_MS * 1000;
    if (atomic_load(&s_session)) wait = (int64_t)REPLUG_ALONE_MS * 1000;
    // Never in the middle of an update or a recording: an unplug there loses the transfer.
    if (atomic_load(&s_session) || !cable_link_host_present() || fw_update_active() || pro_voice_open()) {
        since = now;
        return;
    }
    // A frame half in is a link alive mid-message (a welcome spans two reads): wait for it. The reader drops a stale
    // partial after 300 ms, so this defers by that at most, and whole pings in between never hold it off.
    if (now - since < wait || cable_link_rx_pending()) return;
    s_replugs++;
    ESP_LOGW(TAG, "usb: no session for %llds with the host present: self re-plug #%u",
             (long long)((now - since) / 1000000), s_replugs);
    since = now;
    if (wait < (int64_t)REPLUG_MAX_MS * 1000 / 2) wait *= 2; else wait = (int64_t)REPLUG_MAX_MS * 1000;
    cable_link_replug();
}

void pro_cable_tick(void *ctx)
{
    (void)ctx;
    // Under the task watchdog like the render task, so a hang here is a TASK_WDT panic with a backtrace, not a silent
    // hardware reset. Joined on the first tick (this runs on the link's reader task, which this file does not create).
    static bool watched;
    if (!watched) { watched = esp_task_wdt_add(NULL) == ESP_OK; }
    else esp_task_wdt_reset();
    last_words_phase(LW_CABLE, fw_update_active() ? "ota" : "cable.read");
    last_words_rx((uint32_t)(s_last_rx_us / 1000));
    fw_update_tick((uint32_t)(esp_timer_get_time() / 1000));
    config_store_tick();   // a brightness held back by its bound, once its second is up (#5477)
    link_resync();
    replug_tick(esp_timer_get_time());
    const int64_t now = esp_timer_get_time();
    const bool host = cable_link_host_present();
    // Before the silence check, so a session that ends on this tick starts the count here. An arrival by the link's own rule:
    // the host back from the self re-plug or a misread of the bus is the same host, and its 5 s do not start again.
    if (atomic_load(&s_session) || (host && s_host_away)) s_alone_since_us = now;
    // The raw read: the 300 ms rule is for leaving, not arriving. Not under a session: that is a blip the link rode
    // through, and a session started later must not be timed from it.
    if (host && !s_host_seen && !atomic_load(&s_session)) s_host_at_us = now;
    s_host_seen = host;
    if (host) s_gone_since_us = -1;
    else if (s_gone_since_us < 0) s_gone_since_us = now;
    const bool gone = s_gone_since_us >= 0 && now - s_gone_since_us >= (int64_t)HOST_GONE_MS * 1000;
    s_host_away = !host && (s_host_away || gone);
    if (gone) link_down("unplug");
    // The screen holds for the welcome the next hello gets, at most 2 s off (HELLO_ALONE_MS), which relinks. The voice
    // goes now: the new daemon never heard of the clip, and the cable still carries its PCM, so nothing else stops the mic.
    if (s_forgotten) {
        link_down("daemon restarted");
        pro_voice_link_lost();
    }
    if ((atomic_load(&s_session) || s_shown) && now - s_last_rx_us > (int64_t)SILENCE_MS * 1000)
        session_down("silence");
    // No host is the link's own rule (HOST_GONE_MS): the self re-plug and a misread of the bus take the host away for less,
    // and the line on the glass stays through them rather than flash "Check the USB cable.".
    const pod_link_hint_t hint = atomic_load(&s_session) ? POD_HINT_NONE
                               : gone ? POD_HINT_NO_COMPUTER
                               : !host ? s_link_hint
                               : now - s_alone_since_us >= (int64_t)OPEN_APP_HINT_MS * 1000 ? POD_HINT_OPEN_APP
                               : POD_HINT_NONE;
    // Only on a change: this runs on every read and the setter takes pro_app's lock.
    if (hint != s_link_hint) {
        s_link_hint = hint;
        pro_app_link_hint(hint);
    }
}

static void hello_task(void *arg)
{
    (void)arg;
    // Reserve the task before exposing the reader: it must not send until the USB driver is ready.
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    hello_pace_t pace = {0};
    for (;;) {
        // Reads only the host presence and the session flag: the link's state is the reader's to change.
        if (hello_pace_due(&pace, esp_timer_get_time(), cable_link_host_present(), atomic_load(&s_session))) send_hello();
        // A tick past HELLO_BURST_MS: the wake comes 251 ticks after the tick the clock was last read in, so always more
        // than 250 ms after that read. An exact 250 ms lands a few µs either side of it, and an early one skips a turn.
        vTaskDelay(pdMS_TO_TICKS(HELLO_BURST_MS) + 1);
    }
}

void pro_cable_start(void)
{
    if (s_started) return;
    TaskHandle_t hello = NULL;
    cable_machines_init(&s_machines);
    s_upload_lock = xSemaphoreCreateMutex();
    if (!s_upload_lock) { ESP_LOGE(TAG, "no memory for the upload lock - link disabled"); return; }
    s_last_rx_us = esp_timer_get_time();
    if (xTaskCreate(hello_task, "cable_hello", STACK_CABLE_HELLO, NULL, 4, &hello) != pdPASS) {
        ESP_LOGE(TAG, "hello task create failed - no handshake");
        return;
    }
    if (!cable_link_start(pro_cable_on_frame, pro_cable_tick, NULL)) {
        vTaskDelete(hello);
        return;
    }
    s_started = true;
    xTaskNotifyGive(hello);
    ESP_LOGI(TAG, "cable client started (fw %s, proto %d)", pro_cable_fw_version(), CABLE_PROTO_VERSION);
}

bool pro_settings_muted(void) { return config_load_muted(); }
