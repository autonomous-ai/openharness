// The cable's callbacks into the Pod model, by the Pro's rules (PRO/main/app/pro_app.c and pod_glue.c; the R* ids are
// the port inventory's, as there). The Max has no Pod nav or glue: it feeds pod_model_* directly, and the Overview
// reads the model.
#include "max_feed.h"

#include <stdio.h>
#include <string.h>

#include "pod/pod_apps.h"
#include "pod/pod_view.h"   // POD_TOAST_MS

// recap_preview, activity_text, generic_label, held, id_ok, set_find, set_add and set_remove: copied from
// PRO/main/app/pro_app.c (held and set_add take the feed, where the Pro reads its own model).
// TODO(harness-max): share with pro_app.c once the Pro has shipped (PM, 2026-12-07)

// UH recap_preview: collapses whitespace, keeps whole UTF-8 characters, replaces invalid bytes with '?', rewrites a
// trailing U+2026 to '+'. Used for the `action` sentence under the pet (R3).
static void recap_preview(char *dst, size_t cap, const char *src)
{
    if (!cap) return;
    size_t used = 0;
    bool space = false;
    const unsigned char *p = (const unsigned char *)(src ? src : "");
    while (*p) {
        if (*p == ' ' || (*p >= '\t' && *p <= '\r')) {
            space = used > 0;
            p++;
            continue;
        }
        size_t n = *p < 0x80 ? 1 : *p >= 0xc2 && *p <= 0xdf ? 2 : *p >= 0xe0 && *p <= 0xef ? 3 : *p >= 0xf0 && *p <= 0xf4 ? 4 : 0;
        for (size_t i = 1; i < n; i++) {
            if ((p[i] & 0xc0) != 0x80) {
                n = 0;
                break;
            }
        }
        size_t bytes = n ? n : 1;
        if (used + space + bytes >= cap) break;   // keep whole UTF-8 characters, including at the buffer edge
        if (space) dst[used++] = ' ';
        if (n) memcpy(dst + used, p, n);
        else dst[used] = '?';
        used += bytes;
        p += bytes;
        space = false;
    }
    if (used >= 3 && !memcmp(dst + used - 3, "\xe2\x80\xa6", 3)) {
        dst[used - 3] = '+';
        used -= 2;
    }
    if (used > 1 && dst[used - 1] == '+' && dst[used - 2] != '+' && dst[used - 2] != ' ' && used + 1 < cap) {
        dst[used - 1] = ' ';
        dst[used++] = '+';
    }
    dst[used] = 0;
}

// UH activity_text: the engine's word without the spinner dots (R2).
static void activity_text(char *dst, size_t cap, const char *src)
{
    while (src && (*src == ' ' || *src == '\t' || *src == '\r' || *src == '\n')) src++;
    pod_copy_str(dst, cap, src);
    size_t n = strlen(dst);
    while (n && (dst[n - 1] == ' ' || dst[n - 1] == '\t' || dst[n - 1] == '\r' || dst[n - 1] == '\n')) dst[--n] = 0;
    if (n >= 3 && (!memcmp(dst + n - 3, "...", 3) || !memcmp(dst + n - 3, "\xe2\x80\xa6", 3))) {
        n -= 3;
        dst[n] = 0;
    }
    while (n && dst[n - 1] == ' ') dst[--n] = 0;
}

static bool generic_label(const char *text)
{
    return !strcmp(text, "Processing") || !strcmp(text, "Summarizing...") || !strcmp(text, "Summarizing\xe2\x80\xa6");
}

// ---- the busy and question tables, keyed by agent id (pro_app.c) ------------------------------------------

static bool held(const max_feed_t *f, const char *id) { return pod_model_find(f->model, id) != NULL; }

static bool id_ok(const char *id) { return id && id[0] && strnlen(id, ID_MAX) < ID_MAX; }

static int set_find(const char (*set)[ID_MAX], const char *id)
{
    for (int i = 0; i < POD_AGENTS_MAX; i++)
        if (set[i][0] && !strcmp(set[i], id)) return i;
    return -1;
}

// Add `id`; a full table first drops the agents the model no longer holds. False when it is still full.
static bool set_add(const max_feed_t *f, char (*set)[ID_MAX], const char *id)
{
    if (set_find(set, id) >= 0) return true;
    for (int pass = 0; pass < 2; pass++) {
        for (int i = 0; i < POD_AGENTS_MAX; i++) {
            if (!set[i][0]) {
                pod_copy_str(set[i], ID_MAX, id);
                return true;
            }
        }
        for (int i = 0; i < POD_AGENTS_MAX; i++)
            if (!held(f, set[i])) set[i][0] = 0;
    }
    return false;
}

static void set_remove(char (*set)[ID_MAX], const char *id)
{
    const int i = set_find(set, id);
    if (i >= 0) set[i][0] = 0;
}

// ---- states ---------------------------------------------------------------------------------------------

max_state_t max_state_of(const pod_model_t *m, const pod_agent_t *a)
{
    switch (pod_model_eff(m, a)) {
    case POD_ASKING: return MAX_STATE_NEEDS;
    case POD_WORKING: return MAX_STATE_WORKING;
    case POD_DONE: return MAX_STATE_DONE;
    case POD_OFFLINE: return MAX_STATE_OFFLINE;
    case POD_IDLE: break;
    }
    return a && a->failed ? MAX_STATE_FAILED : MAX_STATE_RESTING;
}

// ---- the link (pro_app.c pro_app_link) ------------------------------------------------------------------

// A new recap, a new turn or another page starts the recap's box at its top.
static void scroll_reset(max_feed_t *f) { f->recap_scroll = f->recap_from = 0; }

// The agent's page is open.
static bool on_page(const max_feed_t *f, const char *id) { return f->page_open && !strcmp(f->page_agent, id); }

// The agent is on the list max_feed_list walks: the last list named it and the model holds it.
static bool listed(const max_feed_t *f, const char *id)
{
    for (int i = 0; i < f->order_n; i++)
        if (!strcmp(f->order[i], id)) return held(f, id);
    return false;
}

// The agent's page is what max_feed_screen draws now (its AGENT rule): its agent is still listed and nothing covers
// it, not the update screen, Talk or a card that is not replying.
static bool on_glass(const max_feed_t *f, const char *id)
{
    return f->model->linked && on_page(f, id) && listed(f, id) && !f->update.on && f->talk.phase == MAX_TALK_IDLE &&
           (!f->card.up || f->card.replying);
}

// The page's order goes with it.
static void close_page(max_feed_t *f)
{
    f->page_open = false;
    f->frozen_n = 0;
    scroll_reset(f);
}

// Every timer compares this difference, so it holds across the uint32 clock's wrap.
static int32_t since(uint32_t now_ms, uint32_t then_ms) { return (int32_t)(now_ms - then_ms); }

// What pod_card.c says, applied as pod_glue.c's card_apply: a contact under way reaches nothing, and a redraw the
// revision would not show moves it (max_app.c wakes the render task on the revision). A face is the agent whose page
// the card closed over (pod_glue.c's pod_nav_follow); one the list does not hold, or under Talk, shows nothing new. A
// card on the glass ends the toast: what it announced is there, and it must not come back when the card closes. It
// closes Apps too, so the card closes onto the Overview.
static void card_apply(max_feed_t *f, const pod_card_res_t *r)
{
    if (r->drop) f->dropped = true;
    if (r->redraw) f->model->revision++;
    if (r->face[0] && !f->inbox) max_feed_open(f, r->face);   // the Inbox has no agent page (the Pro passes no face)
    if (f->card.up && !f->card.replying) {
        f->toast[0] = 0;
        f->apps_open = false;
    }
}

// The row the model holds by that id, or NULL.
static const ht_need_t *need_held(const ht_needs_t *n, const char *id)
{
    for (int i = 0; id && i < n->count; i++)
        if (!strcmp(n->row[i].id, id)) return &n->row[i];
    return NULL;
}

// The Max's voice: Talk, a begin still on its way, or a card's Reply. It holds a row back from the glass (card_guard),
// and the toast, the bell and a cell open no card under it: under Talk a stale hit would put the card under it, under
// a Reply another row's card would move the page off the Reply's row, and a begin on its way owns the voice it opens.
static bool voice_in_the_way(const max_feed_t *f)
{
    return f->talk.phase != MAX_TALK_IDLE || f->talk.begin_pending || f->card.replying;
}

// What holds a row back from the glass (pod_glue.c needs_guard): the update screen too, as the Pro's u->ota.
static ht_needs_guard_t card_guard(const max_feed_t *f, uint32_t now_ms)
{
    return pod_card_guard(f->model, f->update.on, voice_in_the_way(f), f->finger, f->touched, f->last_touch_ms,
                          now_ms);
}

void max_feed_init(max_feed_t *f, pod_model_t *m)
{
    memset(f, 0, sizeof *f);
    f->model = m;
    pod_model_reset(m);
}

void max_feed_link(max_feed_t *f, bool up)
{
    pod_model_t *m = f->model;
    if (!up) {
        // The card closes, a Reply or a Clarify with it, and a finger on it reaches nothing (pod_glue.c pod_ui_link),
        // before the model it reads goes.
        pod_card_res_t r;
        pod_card_link_down(m, &f->card, m->clock_ms, &r);
        card_apply(f, &r);
        f->toast[0] = 0;   // the resync's rows come back quiet: nothing announces them again
        // The daemon's toast, waiting or in the pill, was that session's words, as the Pro's drop ends its pill; an
        // update's notice stays for the relink.
        f->toast_wait[0] = 0;
        if (f->notice.kind == MAX_NOTICE_TOAST) f->notice.text[0] = 0;
        // A drop forgets every agent and need (spec "Failures"); the daemon says them again on the next link. The hint
        // is the cable's, not the daemon's. The revision goes on rather than back to 0, so max_app.c, which wakes the
        // render task only when the revision moves, always sees a drop move it.
        const pod_link_hint_t hint = m->hint;
        const uint32_t revision = m->revision;
        pod_model_reset(m);
        m->hint = hint;
        m->revision = revision + 1;
        f->order_n = 0;
        f->page = 0;
        memset(f->busy, 0, sizeof f->busy);
        memset(f->quest, 0, sizeof f->quest);
        // The sweep is abandoned; the next link starts it again from offset 0.
        f->sweep.active = f->sweep.ask = f->sweep.pending = false;
        // The page is forgotten with the model; the next link shows the Overview. The cable is dead, so the talk ends
        // quietly (max_app.c has already called pro_voice_link_lost). Apps goes with the apps it listed.
        close_page(f);
        f->apps_open = false;
        // The Inbox's lists, sent check and calm go too (the Pro's NEEDS_HOME on a drop): the next link starts at its
        // root, and calm draws afresh (D3).
        f->talk_nav.depth = 0;
        f->sent = f->calm_on = false;
        max_talk_link_lost(&f->talk);
        return;
    }
    // Another computer on a live link: the last one's apps are not its, and an older daemon there sends none to replace
    // them. needs_on and apps_switch came with its welcome, before this call, so nothing else is reset here.
    if (m->linked) pod_model_apps(m, NULL, 0, "");
    pod_model_link(m, true);
    // Every link-up looks the library up at once; another computer's abandons the last one's sweep.
    f->sweep.active = f->sweep.ask = f->sweep.pending = false;
    f->sweep.restart = true;
}

// The same computer back inside the cable's hold: what the link knew stays, but the unplug dropped the pending request,
// so a new sweep starts at once.
void max_feed_relink(max_feed_t *f)
{
    f->sweep.active = f->sweep.ask = f->sweep.pending = false;
    f->sweep.restart = true;
}

// Kept for the first screen while no session is up; the Max draws no hint in M1.
void max_feed_link_hint(max_feed_t *f, pod_link_hint_t hint) { f->model->hint = hint; }

// ---- the list (pro_app.c pro_app_agents, pod_glue.c pod_ui_roster) --------------------------------------

void max_feed_agents(max_feed_t *f, const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open, uint32_t now_ms)
{
    pod_model_t *m = f->model;
    pod_model_clock(m, now_ms);
    pod_model_view(m, machine_view, tab_open);
    pod_model_agents_begin(m);
    int kept = 0;
    int row_of[POD_AGENTS_MAX];   // the rows kept, in order
    bool moved = false;   // the order changed: the Overview draws it (ties), and the model's revision cannot see it
    for (int i = 0; i < n && kept < POD_AGENTS_MAX; i++) {
        const pro_agent_row_t *r = &rows[i];
        if (!id_ok(r->id)) continue;
        bool dup = false;
        for (int k = 0; k < kept && !dup; k++) dup = !strcmp(f->order[k], r->id);
        if (dup) continue;
        if (kept >= f->order_n || strcmp(f->order[kept], r->id)) moved = true;
        row_of[kept] = i;
        pod_copy_str(f->order[kept++], ID_MAX, r->id);
        // A library page before this list (or a new ring's agents, after an app change) had no agent to give its
        // status to: the sweep starts over at once rather than at the next 30 s.
        if (!held(f, r->id)) f->sweep.restart = true;
        pod_model_agents_name(m, r->id);
    }
    // Every row named before any is sent: on a full roster a new one then takes the place of one this list does not
    // name (pod_model.c make_room), never of one it names further on, which would come back blank.
    for (int k = 0; k < kept; k++) {
        const pro_agent_row_t *r = &rows[row_of[k]];
        pod_model_agent(m, r->id, r->name && r->name[0] ? r->name : r->id, r->engine ? r->engine : "",
                        r->machine ? r->machine : "");
        pod_model_agent_app(m, r->id, r->host, POD_CAPS_ALL & ~r->caps_off);
    }
    pod_model_agents_end(m);
    if (moved || kept != f->order_n) m->revision++;   // max_app.c redraws when the revision moves
    f->order_n = (uint8_t)kept;
}

void max_feed_apps(max_feed_t *f, const cable_app_t *rows, int n, const char *shown)
{
    pod_model_apps(f->model, rows, n, shown);
}

void max_feed_apps_switch(max_feed_t *f, bool on) { pod_model_apps_switch(f->model, on); }

// ---- turns (pro_app.c turn_locked, the Pro's R1-R4) -----------------------------------------------------

// The footer word, if the text is one: its own field, keeping the model's clock (R2).
static void feed_verb(max_feed_t *f, const char *id, const char *text, uint32_t now_ms)
{
    char word[PRO_VERB_BYTES];
    if (!text || !text[0] || generic_label(text)) return;
    activity_text(word, sizeof word, text);
    const pod_agent_t *a = pod_model_find(f->model, id);
    if (word[0]) pod_model_turn(f->model, id, "verb", word, a ? (int)a->elapsed_s : 0, now_ms);
}

void max_feed_turn(max_feed_t *f, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms)
{
    if (!id_ok(id) || !kind || !held(f, id)) return;   // an agent the list does not hold: ignored
    pod_model_t *m = f->model;
    if (!strcmp(kind, "started")) {
        if (!m->linked) return;
        // R1: only a NEW turn starts the clock; a heartbeat refreshes the word it carries.
        const bool new_turn = set_find(f->busy, id) < 0;
        if (!set_add(f, f->busy, id)) return;
        // With needs on, a turn.started forgets the question's request, as on the Pro.
        if (m->needs_on) set_remove(f->quest, id);
        if (new_turn) {
            pod_model_turn(m, id, "started", "", 0, now_ms);
            // A new turn covers the recap: the bell no longer counts the last one's entry, nor opens a page without it.
            pod_model_unread_read(m, id);
            if (on_page(f, id)) scroll_reset(f);
        }
        feed_verb(f, id, text, now_ms);
    } else if (!strcmp(kind, "verb")) {
        if (set_find(f->busy, id) >= 0) feed_verb(f, id, text, now_ms);   // a late read never revives an idle agent
    } else if (!strcmp(kind, "activity")) {
        if (set_find(f->busy, id) < 0) return;
        const bool has_text = text && text[0];
        const bool has_elapsed = elapsed_s >= 0 && elapsed_s <= 2592000;
        if (!has_text && !has_elapsed) return;
        char clean[PRO_ACTION_BYTES];
        recap_preview(clean, sizeof clean, has_text ? text : "");
        // The sentence only; an absent one blanks nothing and an absent elapsed keeps the model's (R3).
        const pod_agent_t *a = pod_model_find(m, id);
        pod_model_turn(m, id, "activity", clean, has_elapsed ? elapsed_s : (int)a->elapsed_s, now_ms);
    } else if (!strcmp(kind, "step")) {
        // R4: only into a live turn, by the model's own state; a step after turn.done must not revive the agent.
        const pod_agent_t *a = pod_model_find(m, id);
        if (text && text[0] && a->state == POD_WORKING) pod_model_turn(m, id, "step", text, (int)a->elapsed_s, now_ms);
    } else if (!strcmp(kind, "done") || !strcmp(kind, "error")) {
        set_remove(f->busy, id);
        pod_model_turn(m, id, kind, "", 0, now_ms);
    }
}

void max_feed_turn_stats(max_feed_t *f, const char *id, int passed, int failed, int commits, int tokens_in, int tokens_out)
{
    if (id_ok(id)) pod_model_turn_stats(f->model, id, passed, failed, commits, tokens_in, tokens_out);
}

// pro_app.c pro_app_summary. A tier that is not silent files the Pro's unread entry (pod_ui_notify_text's join), which
// the bell counts; the Pro's toast, wake and beep are not the Max's (frame 08).
void max_feed_summary(max_feed_t *f, const char *id, const char *text, const char *recap, const char *full, bool restore,
                      pod_tier_t tier, uint32_t now_ms)
{
    if (!id_ok(id) || !held(f, id)) return;
    pod_model_t *m = f->model;
    if (!restore) {   // R5: a live summary ends the turn
        set_remove(f->busy, id);
        pod_model_turn(m, id, "done", "", 0, now_ms);
    }
    const bool has_text = text && text[0] && strcmp(text, "done");
    if ((recap && recap[0]) || has_text) pod_model_recap(m, id, recap && recap[0] ? recap : text, restore);
    if (full && full[0]) pod_model_recap(m, id, full, restore);   // the long recap wins last (R6)
    if (on_page(f, id)) scroll_reset(f);
    if (restore || tier == POD_TIER_SILENT) return;   // a restore is history, never news
    const pod_agent_t *a = pod_model_find(m, id);
    char joined[POD_UNREAD_TEXT];
    pod_model_recap_joined(a, joined, sizeof joined);
    pod_model_unread_add(m, id, a->name, joined, (int32_t)a->elapsed_s, now_ms);
    // Shown in place: read at once. A page under a card or Talk reads it when it is on the glass again (decision 8).
    if (on_glass(f, id)) pod_model_unread_read(m, id);
}

// ---- questions (pro_app.c pro_app_question, pro_app_question_close) -------------------------------------

void max_feed_question(max_feed_t *f, const char *id, const char *request, const char *text)
{
    if (!id_ok(id) || !f->model->linked || !held(f, id) || !set_add(f, f->quest, id)) return;
    char *req = f->quest_req[set_find(f->quest, id)];
    req[0] = 0;   // one too long for a close to name is stored as unknown, never cut
    if (request && strnlen(request, sizeof f->quest_req[0]) < sizeof f->quest_req[0]) strcpy(req, request);
    // No words: the detail line stays empty (no "Needs your answer" on the Max).
    pod_model_question(f->model, id, text ? text : "");
}

void max_feed_question_close(max_feed_t *f, const char *id, const char *request)
{
    if (!id_ok(id)) return;
    // The daemon closes a card's or a wait's question of the same agent too: a close of another request leaves the stored
    // one asking. One stored with no request known (or none stored, as after a link drop) is closed by any.
    const int q = set_find(f->quest, id);
    if (q < 0 || !f->quest_req[q][0] || (request && !strcmp(f->quest_req[q], request))) {
        set_remove(f->quest, id);
        pod_model_question_close(f->model, id);
    }
}

// ---- Needs you (pro_app.c pro_app_needs_on, pro_app_needs) ----------------------------------------------

static void reply_over(max_feed_t *f, const char *error, uint32_t now_ms);

// The welcome's: off closes the card with the rows. The call carries no time, so the model's clock is its now.
// A Reply not yet sent ends with them: its row is gone, so no tap may send it with that replyId. Talk goes down here,
// and the voice it leaves is the next step's orphan (max_talk_tick), as pro_app.c's orphan rule ends a voice whose
// Reply card is not up. A sent clip is on its way, as the Pro leaves it: its result ends the Reply.

void max_feed_needs_on(max_feed_t *f, bool needs, bool text)
{
    const uint32_t now_ms = f->model->clock_ms;
    if (!needs && f->card.replying && f->talk.phase != MAX_TALK_SENDING) {
        max_talk_drop(&f->talk);
        reply_over(f, NULL, now_ms);
    }
    pod_card_res_t r;
    pod_card_needs_on(f->model, &f->card, needs, text, now_ms, &r);
    card_apply(f, &r);
    if (!needs) f->toast[0] = 0;   // its rows went, and the ones needs on brings back come quiet
}

// The rows, their lines cleaned as the Pro cleans them. A ring that may take the glass but is held back by a finger,
// the quiet after a touch or the voice shows the toast (decision 14) while the card is not on the glass.
bool max_feed_needs(max_feed_t *f, const ht_need_t *rows, int count, int total, uint32_t now_ms)
{
    if (count > HT_NEEDS_MAX) count = HT_NEEDS_MAX;
    for (int i = 0; i < count; i++) {
        f->need_rows[i] = rows[i];
        recap_preview(f->need_rows[i].text, sizeof f->need_rows[i].text, rows[i].text);
    }
    pod_card_res_t r;
    const bool rings = pod_card_needs(f->model, &f->card, f->need_rows, count, total, now_ms, &r);
    card_apply(f, &r);
    const ht_needs_guard_t g = card_guard(f, now_ms);
    const bool held_back = g.finger || g.voice || since(now_ms, g.last_touch) < (int32_t)HT_NEEDS_QUIET_MS;
    if (rings && held_back && (!f->card.up || f->card.replying)) {
        const ht_needs_t *n = &f->model->needs;
        for (int i = 0; i < n->count; i++) {
            // AHEAD: a take whose page has not been on the glass; one already seen stays where it is, ring or not.
            if (n->row[i].ring && n->row[i].state == HT_NEED_AHEAD) {
                pod_copy_str(f->toast, sizeof f->toast, n->row[i].id);
                f->toast_ms = now_ms;
                break;
            }
        }
    }
    return rings;
}

// pro_app.c pro_app_needs_text: cleaned as the rows' lines are; the page or the next one draws it now.
void max_feed_needs_text(max_feed_t *f, const char *id, const char *text)
{
    recap_preview(f->need_text, sizeof f->need_text, text);
    if (pod_card_needs_text(f->model, id, f->need_text)) f->model->revision++;
}

// pod_glue.c pod_ui_touch's DOWN and UP, as far as the card reads them.
void max_feed_touch(max_feed_t *f, bool down, uint32_t now_ms)
{
    f->finger = down;
    f->last_touch_ms = now_ms;
    if (!down) return;
    f->touched = true;
    f->card.clarify_shut = false;   // a Clarify's answer moves nothing from under the person
    // Nothing under the update screen is touched (pod_glue.c pod_ui_touch's u->ota): the hits stay the frame under it
    // until the render task draws it. A card that just came by itself is not what the finger meant (card_down).
    f->dropped = f->update.on || (f->card.up && ht_needs_dead(&f->model->needs, now_ms, now_ms));
}

// The pill's words from now for MAX_NOTICE_MS, in place of any before them; the revision moves so the render task draws
// them.
static void notice_show(max_feed_t *f, max_notice_kind_t kind, const char *text, bool bad, uint32_t now_ms)
{
    f->notice.kind = kind;
    pod_copy_str(f->notice.text, sizeof f->notice.text, text);
    f->notice.bad = bad;
    f->notice.ms = now_ms;
    f->model->revision++;
}

// The card or Talk (its voice, a Reply, the sent check) is up: a daemon's toast neither shows nor stays over them.
static bool toast_held(const max_feed_t *f) { return f->card.up || f->talk.phase != MAX_TALK_IDLE || f->sent; }

// The waiting toast in the pill once neither the card nor Talk holds it (pod_glue.c toast_due); taken either way, so a
// stale one is gone, not shown.
static bool toast_due(max_feed_t *f, uint32_t now_ms)
{
    if (!f->toast_wait[0] || toast_held(f)) return false;
    const bool fresh = since(now_ms, f->toast_wait_ms) <= PRO_TOAST_WAIT_MS;
    if (fresh) notice_show(f, MAX_NOTICE_TOAST, f->toast_wait, false, now_ms);
    f->toast_wait[0] = 0;
    return fresh;
}

void max_feed_toast(max_feed_t *f, const char *text, uint32_t now_ms)
{
    pod_copy_str(f->toast_wait, sizeof f->toast_wait, text);
    f->toast_wait_ms = now_ms;
    (void)toast_due(f, now_ms);
}

// pod_glue.c pod_ui_clock_tick's Clarify end, then pro_app.c's take after every lock.
// The toast's 5 s and the notice's 3 s end here too: max_feed_edge wakes the render task for them.
static bool inbox_root(max_feed_t *f, uint32_t now_ms);

bool max_feed_card_tick(max_feed_t *f, uint32_t now_ms)
{
    const bool unanswered = ht_needs_tick(&f->model->needs, now_ms);   // its row says so
    const bool toast_over = f->toast[0] && since(now_ms, f->toast_ms) >= (int32_t)POD_TOAST_MS;
    if (toast_over) f->toast[0] = 0;
    max_update_t *u = &f->update;
    const bool notice_over = f->notice.text[0] && since(now_ms, f->notice.ms) >= (int32_t)MAX_NOTICE_MS;
    if (notice_over) f->notice.text[0] = 0;
    // pro_app.c show_updated: the first linked screen after a confirmed update says so, once, never over the update
    // screen. After the end above, so a notice that ends here leaves its place to it.
    const bool updated = u->updated[0] && f->model->linked && !u->on;
    if (updated) {
        char text[sizeof MAX_UPDATED_FMT + sizeof u->updated];
        snprintf(text, sizeof text, MAX_UPDATED_FMT, u->updated);
        notice_show(f, MAX_NOTICE_UPDATE, text, false, now_ms);
        u->updated[0] = 0;
    }
    const bool sent_over = f->sent && since(now_ms, f->sent_ms) >= (int32_t)POD_SENT_MS;   // D18: the Inbox after it
    if (sent_over) f->sent = false;
    if (unanswered || toast_over || notice_over || updated || sent_over) f->model->revision++;
    const ht_needs_guard_t guard = card_guard(f, now_ms);
    pod_card_res_t r;
    const bool took = pod_card_take(f->model, &f->card, &guard, now_ms, &r);
    card_apply(f, &r);
    if (took && f->inbox) f->talk_nav.depth = 0;   // the Inbox's pages are its root: a take leaves Talk's lists for it
    const bool rooted = inbox_root(f, now_ms);
    // Last: Talk's step has run (max_app.c), and a card that took the glass just now holds the toast instead, and ends
    // one already in the pill (an update's notice stays over it).
    const bool covered = f->notice.text[0] && f->notice.kind == MAX_NOTICE_TOAST && toast_held(f);
    if (covered) {
        f->notice.text[0] = 0;
        f->model->revision++;
    }
    const bool toasted = toast_due(f, now_ms);
    return unanswered || toast_over || notice_over || updated || took || sent_over || rooted || covered || toasted;
}

// The page's card, unless a Reply's Talk holds it: what is under it shows, and the Inbox's root opens the first waiting
// row again when nothing is over it.
static void card_down(max_feed_t *f, uint32_t now_ms)
{
    if (!f->card.up || f->card.replying) return;
    pod_card_res_t r;
    pod_card_close(f->model, &f->card, now_ms, &r);
    card_apply(f, &r);
}

void max_feed_inbox(max_feed_t *f, bool on, uint32_t now_ms)
{
    if (f->inbox == on) return;
    f->inbox = on;
    // Each mode starts at its root (the Pro's pod_ui_screen, which closes the card first): Pets at the Overview, the
    // Inbox at its page or calm. A Talk under way goes on to its end on its own screen.
    card_down(f, now_ms);
    f->talk_nav.depth = 0;
    f->sent = f->calm_on = false;
    f->apps_open = false;
    close_page(f);
    f->model->revision++;
}

// The Inbox's root (pod_glue.c needs_root_page): with nothing over it, the first waiting row's page, never the row the
// last Reply reached while the daemon still lists it.
static bool inbox_root(max_feed_t *f, uint32_t now_ms)
{
    const ht_needs_t *n = &f->model->needs;
    bool listed = false;
    for (int i = 0; i < n->count && f->answered[0]; i++) listed = listed || !strcmp(n->row[i].id, f->answered);
    if (!listed) f->answered[0] = 0;
    if (!f->inbox || !f->model->linked || f->card.up || f->sent || f->talk_nav.depth || f->finger || f->update.on ||
        voice_in_the_way(f))
        return false;
    for (int i = 0; i < n->count; i++) {
        const ht_need_t *r = &n->row[i];
        if (ht_need_proceeds(r) || r->state == HT_NEED_OPENED || !strcmp(r->id, f->answered)) continue;
        pod_card_res_t res;
        if (!pod_card_open(f->model, &f->card, r->id, now_ms, &res)) continue;
        card_apply(f, &res);
        return true;
    }
    return false;
}

static bool list_push(max_feed_t *f, max_list_t list, int tab, const char *app)
{
    if (f->talk_nav.depth >= MAX_LIST_DEPTH) return false;
    const int k = f->talk_nav.depth++;
    f->talk_nav.list[k] = list;
    f->talk_nav.tab[k] = (int8_t)tab;
    f->talk_nav.page[k] = 0;
    pod_copy_str(f->talk_nav.app[k], sizeof f->talk_nav.app[k], app);
    f->model->revision++;
    return true;
}

// The rows of list k (Talk's: its apps), and its pages.
static int list_rows(const max_feed_t *f, int k)
{
    const pod_model_t *m = f->model;
    const pod_agent_t *out[POD_AGENTS_MAX];
    switch (f->talk_nav.list[k]) {
    case MAX_LIST_TALK: return m->app_count;
    case MAX_LIST_TABS: return m->tab_count;
    case MAX_LIST_TAB_AGENTS: return pod_model_tab_agents(m, f->talk_nav.tab[k], out, POD_AGENTS_MAX);
    case MAX_LIST_APP_AGENTS: return pod_app_agents(m, f->talk_nav.app[k], out, POD_AGENTS_MAX);
    }
    return 0;
}
static int list_pages(const max_feed_t *f, int k)
{
    const int per = f->talk_nav.list[k] == MAX_LIST_TALK ? MAX_LIST_TALK_ROWS : MAX_LIST_CARDS, n = list_rows(f, k);
    return n > per ? (n + per - 1) / per : 1;
}

bool max_feed_list_turn(max_feed_t *f, int delta)
{
    if (!f->talk_nav.depth) return false;
    const int k = f->talk_nav.depth - 1, pages = list_pages(f, k);
    const int at = (f->talk_nav.page[k] < pages ? f->talk_nav.page[k] : pages - 1) + delta;
    if (at < 0) return max_feed_inbox_back(f, 0);   // a right swipe on the first page: one list back
    if (at >= pages) return false;
    f->talk_nav.page[k] = (uint8_t)at;
    f->model->revision++;
    return true;
}

bool max_feed_inbox_talk(max_feed_t *f, uint32_t now_ms)
{
    if (!f->inbox || !f->model->linked || f->talk_nav.depth || f->sent || voice_in_the_way(f)) return false;
    // The page's card closes under the lists, as the Pro's swipe up: a row that changes there drops no finger on a
    // list, and home opens the first waiting row (inbox_root).
    card_down(f, now_ms);
    return list_push(f, MAX_LIST_TALK, 0, "");
}

bool max_feed_inbox_back(max_feed_t *f, uint32_t now_ms)
{
    (void)now_ms;
    if (!f->talk_nav.depth) return false;
    f->talk_nav.depth--;
    f->model->revision++;
    return true;
}

bool max_feed_inbox_home(max_feed_t *f, uint32_t now_ms)
{
    (void)now_ms;
    if (!f->talk_nav.depth) return false;
    f->talk_nav.depth = 0;
    f->model->revision++;
    return true;
}

bool max_feed_list_pick(max_feed_t *f, max_pick_t kind, const char *id, int arg, bool voice_open, uint32_t now_ms,
                        max_talk_do_t *todo)
{
    *todo = MAX_TALK_DO_NOTHING;
    const pod_model_t *m = f->model;
    if (!f->inbox || !f->talk_nav.depth || voice_in_the_way(f)) return false;
    switch (kind) {
    case MAX_PICK_RECENT:
    case MAX_PICK_AGENT: {
        const pod_agent_t *a = pod_model_find(m, id);
        if (a && pod_model_eff(m, a) == POD_OFFLINE) return false;
        // Recents spans every app, the roster only the ring: an agent outside it talks by its row (the Pro's talk_to),
        // past the gate's checks of an agent it does not hold, as block_reason with none.
        const pod_talked_t *row = NULL;
        for (int i = 0; !a && kind == MAX_PICK_RECENT && i < m->talked_count && !row; i++)
            if (!strcmp(m->talked[i].id, id)) row = &m->talked[i];
        if (!a && !row) return false;
        const char *why = max_feed_why_not_talk(f, a);   // the page's gate (the Pro's block_reason): said, not begun
        if (why) {
            f->talk.reply[0] = 0;   // no card's notice (max_feed_card_line): the list's
            max_talk_notice(&f->talk, why, now_ms);
        } else if (a) {
            *todo = max_talk_start(&f->talk, a, voice_open, now_ms);
        } else {
            *todo = max_talk_reply(&f->talk, row->id, row->name, row->engine, "", "", voice_open, now_ms);
        }
        f->model->revision++;
        return true;
    }
    case MAX_PICK_APP:
        return list_push(f, !strcmp(id, POD_APP_HARNESS) ? MAX_LIST_TABS : MAX_LIST_APP_AGENTS, 0, id);
    case MAX_PICK_TAB:
        return arg >= 0 && arg < m->tab_count && list_push(f, MAX_LIST_TAB_AGENTS, arg, "");
    }
    return false;
}

int max_feed_text_asks(max_feed_t *f, uint32_t now_ms, char out[2][16])
{
    return pod_card_take_text_asks(f->model, &f->card, now_ms, out);
}

uint32_t max_feed_edge(const max_feed_t *f, uint32_t now_ms)
{
    const ht_needs_guard_t guard = card_guard(f, now_ms);
    uint32_t edge = UINT32_MAX;
    if (f->toast[0]) {
        const int32_t left = (int32_t)POD_TOAST_MS - since(now_ms, f->toast_ms);
        edge = left < 1 ? 1 : (uint32_t)left;
    }
    if (f->sent) {
        const int32_t left = (int32_t)POD_SENT_MS - since(now_ms, f->sent_ms);
        const uint32_t end = left < 1 ? 1 : (uint32_t)left;
        if (end < edge) edge = end;
    }
    if (f->notice.text[0]) {
        const int32_t left = (int32_t)MAX_NOTICE_MS - since(now_ms, f->notice.ms);
        const uint32_t end = left < 1 ? 1 : (uint32_t)left;
        if (end < edge) edge = end;
    }
    return pod_card_edge(f->model, &f->card, &guard, now_ms, edge);
}

// pro_app.c alert_locked: none while updating, and one per POD_BEEP_COALESCE_MS. Sound off is the caller's, after its
// unlock: a muted ring due here still counts as one, and so does one under an unconfirmed image (pro_app.c leave).
bool max_feed_chime(max_feed_t *f, bool rang, bool updating, bool unconfirmed, uint32_t now_ms)
{
    if (!rang || updating) return false;
    if (f->chimed && since(now_ms, f->chime_ms) < (int32_t)POD_BEEP_COALESCE_MS) return false;
    f->chimed = true;
    f->chime_ms = now_ms;
    return !unconfirmed;   // #4851: the first beep after an update once hung the V3 Pro, which then rolled it back
}

static bool counts(const max_feed_t *f, const pod_agent_t *const list[], int n, const pod_unread_t *u);

// Decision 6: the newest row that waits on the person and is not on the glass, opened by the person (no dead time).
// No row waits and no card is up: the newest entry the bell counts opens its agent's page, the recap, and is read
// (decision 7). Neither sends anything to the computer.
bool max_feed_bell(max_feed_t *f, uint32_t now_ms)
{
    if (voice_in_the_way(f)) return false;
    int first;
    if (ht_needs_waiting(&f->model->needs, &first)) {
        pod_card_res_t r;
        const bool opened = pod_card_open(f->model, &f->card, f->model->needs.row[first].id, now_ms, &r);
        card_apply(f, &r);
        return opened;
    }
    if (f->card.up) return false;   // the page would open under the card
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = max_feed_list(f, list, POD_AGENTS_MAX);
    for (int i = 0; i < f->model->unread_count; i++) {   // newest first
        if (!counts(f, list, n, &f->model->unread[i])) continue;
        if (!max_feed_open(f, f->model->unread[i].agent)) return false;
        pod_model_unread_read(f->model, f->page_agent);
        return true;
    }
    return false;
}

// The toast's tap, by the person; a row that went since it was drawn opens nothing and changes nothing.
bool max_feed_toast_open(max_feed_t *f, const char *row, uint32_t now_ms)
{
    pod_card_res_t r;
    if (voice_in_the_way(f) || !pod_card_open(f->model, &f->card, row, now_ms, &r)) return false;
    card_apply(f, &r);
    f->toast[0] = 0;
    return true;
}

// Decision 11: the row the agent's detail line shows, else its newest row that waits on the person (a card; the frame
// comes newest first).
const ht_need_t *max_feed_cell_need(const pod_model_t *m, const pod_agent_t *a)
{
    if (!m->needs_on || !a) return NULL;
    const ht_need_t *r = ht_needs_of(&m->needs, a->id);
    if (r) return r;
    for (int i = 0; i < m->needs.count; i++)
        if (!strcmp(m->needs.row[i].agent, a->id) && !ht_need_proceeds(&m->needs.row[i])) return &m->needs.row[i];
    return NULL;
}

// The cell's tap opens the card as the bell does: by the person, nothing sent (the card's own taps open the app). A row
// that went or now proceeds by the lift opens nothing and changes nothing.
bool max_feed_cell_open(max_feed_t *f, const char *row, uint32_t now_ms)
{
    const ht_need_t *n = need_held(&f->model->needs, row);
    if (voice_in_the_way(f) || !n || ht_need_proceeds(n)) return false;
    pod_card_res_t r;
    const bool opened = pod_card_open(f->model, &f->card, row, now_ms, &r);
    card_apply(f, &r);
    return opened;
}

// pod_glue.c card_lift's act at a tap's lift. Refused, with nothing done: a Reply (max_feed_reply's) and Talk's send
// (max_feed_talk_tap's, the Reply's too); a hit on a frame drawn before the card closed (its row can still be the page,
// set aside); a lift in the dead time of a card that came by itself (pod_card_act's ✕ does not check it,
// pod_card_aside does); and a hit drawn for a row that is no longer the page (Review Focus 3; pod_card_act would still
// close on a stale ✕).
bool max_feed_card_act(max_feed_t *f, pod_action_t action, const char *row, uint32_t now_ms, pod_out_t *out)
{
    memset(out, 0, sizeof *out);
    if (action == POD_A_NEED_REPLY || action == POD_A_TALK || !f->card.up ||
        ht_needs_dead(&f->model->needs, now_ms, now_ms) || !pod_card_hit_page(f->model, row))
        return false;
    pod_card_res_t r;
    if (!pod_card_act(f->model, &f->card, action, row, now_ms, &r)) return false;
    card_apply(f, &r);
    *out = r.out;   // max_app.c performs AGENT_OPEN and CLARIFY after its unlock
    return true;
}

// k/N: the next or the previous page. Only on the card itself: no page turns under a Reply (pod_glue.c sw_ok), and a
// closed card has none to turn.
bool max_feed_card_turn(max_feed_t *f, int delta, uint32_t now_ms)
{
    if (!f->card.up || f->card.replying) return false;
    pod_card_res_t r;
    if (!pod_card_turn(f->model, &f->card, delta, now_ms, &r)) return false;
    card_apply(f, &r);
    return true;
}

// pod_glue.c card_drag: the letter follows the finger from where the drag began, held to its end in the window the
// card's line leaves (max_feed_card_line, as the view draws it). The touch task wakes the render task itself, so the
// revision stays.
bool max_feed_card_drag(max_feed_t *f, const char *row, bool first, int travel, int lines, uint32_t now_ms)
{
    ht_needs_t *n = &f->model->needs;
    const ht_need_t *page = pod_card_hit_page(f->model, row);
    if (!page) return false;   // another page is up now: the rest of the drag scrolls nothing
    if (first) f->drag_from = (int16_t)page->scroll;
    const bool line = max_feed_card_line(n, page, &f->talk, now_ms);
    const int window = f->inbox ? (line ? MAX_INBOX_WINDOW_LINE : MAX_INBOX_WINDOW)
                                : (line ? HT_NEEDS_WINDOW_LINE : HT_NEEDS_WINDOW);
    ht_needs_scroll(n, f->drag_from, travel, lines, window);
    return true;
}

// The Clarify's press is marked before it goes out (pro_app.c: mark, unlock, send), since its answer may land first.
// The mark takes its own lock after the act's: a card closed in between marks nothing, and nothing goes out.
bool max_feed_clarify(max_feed_t *f, const char *row, const char *agent, const char *request, uint32_t now_ms)
{
    if (!f->card.up) return false;
    pod_card_res_t r;
    // The Inbox opens no agent page on the answer (the Pro passes no agent there).
    const bool sent = pod_card_clarify(f->model, &f->card, row, f->inbox ? "" : agent, request, now_ms, &r);
    card_apply(f, &r);
    return sent;
}

void max_feed_clarify_unsent(max_feed_t *f, const char *row, const char *request)
{
    pod_card_res_t r;
    pod_card_clarify_unsent(f->model, &f->card, row, request, &r);
    card_apply(f, &r);
}

// clarify.result: ok shows the agent's page under the closed card (res.face); not ok, the words on the card's line.
void max_feed_clarify_result(max_feed_t *f, const char *id, const char *request, bool ok, const char *message,
                             uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_clarify_result(f->model, &f->card, id, request, ok, message, now_ms, &r);
    card_apply(f, &r);
}

// ---- Reply through Talk (decision 10; pro_app.c voice_begin_effect, pro_app_voice_result and pro_app_tick) ------
// The card replies while Talk is up for it: every Talk end below ends the Reply too, in the same call.

// Ended without reaching: the card back on its row while the row is there (Again for "Didn't catch that"), else what is
// under it.
static void reply_over(max_feed_t *f, const char *error, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_reply_over(f->model, &f->card, error, now_ms, &r);
    card_apply(f, &r);
}

// The row's send starts, then Talk for the agent the row names, quoting it. No talk gate: the row says a voice takes it
// (pro_app.c block_reason with reply). Refused with nothing done as max_feed_card_act refuses, and under Talk or a
// closed card (the page stays the row's). A Talk that will not start (the last clip still out) ends the Reply at once:
// the card is back, Talk's notice in its line (decision 10).
max_talk_do_t max_feed_reply(max_feed_t *f, const char *row, bool voice_open, uint32_t now_ms)
{
    pod_model_t *m = f->model;
    const ht_need_t *page = pod_card_hit_page(m, row);
    if (f->talk.phase != MAX_TALK_IDLE || f->talk.begin_pending || !f->card.up || !page ||
        ht_needs_dead(&m->needs, now_ms, now_ms))
        return MAX_TALK_DO_NOTHING;
    pod_card_res_t r;
    pod_card_act(m, &f->card, POD_A_NEED_REPLY, row, now_ms, &r);
    card_apply(f, &r);
    const pod_card_t *c = &f->card;
    if (!c->replying) return MAX_TALK_DO_NOTHING;   // dimmed since the draw: a send out, or the link down
    const max_talk_do_t todo = max_talk_reply(&f->talk, c->reply_agent, c->reply_name, c->reply_engine, c->reply_row,
                                              page->text, voice_open, now_ms);
    if (todo != MAX_TALK_DO_BEGIN) reply_over(f, NULL, now_ms);
    return todo;
}

// Refused (no recorder, the last clip still finishing): Talk says why, in the card's line.
void max_feed_talk_begun(max_feed_t *f, bool voice_open, uint32_t now_ms)
{
    max_talk_begun(&f->talk, voice_open, now_ms);
    if (f->card.replying && f->talk.phase == MAX_TALK_IDLE) reply_over(f, NULL, now_ms);
}

// A Reply's send is the card's too (its VOICE_END is this SEND); ✕, or a tap before the mic opened, brings it back.
max_talk_do_t max_feed_talk_tap(max_feed_t *f, bool on_close, bool start_pending, uint32_t now_ms)
{
    const max_talk_do_t todo = max_talk_tap(&f->talk, on_close, start_pending, now_ms);
    if (!f->card.replying) return todo;
    if (todo == MAX_TALK_DO_SEND) {
        pod_card_res_t r;
        pod_card_act(f->model, &f->card, POD_A_TALK, "", now_ms, &r);
        card_apply(f, &r);
    } else if (todo == MAX_TALK_DO_CANCEL) {
        reply_over(f, NULL, now_ms);
    }
    return todo;
}

// A Reply the step took down: its 10 s of silence reads Again (decision 10; the daemon's words for it), its voice gone
// with no begin or result on its way (pro_app_tick), Reply. Only the silence cancels a Talk that was up: an orphan has
// no Reply.
max_talk_do_t max_feed_talk_tick(max_feed_t *f, const max_voice_t *v, uint32_t now_ms)
{
    const max_talk_do_t todo = max_talk_tick(&f->talk, v, now_ms);
    if (f->card.replying && f->talk.phase == MAX_TALK_IDLE)
        reply_over(f, todo == MAX_TALK_DO_CANCEL ? "Didn't catch that" : NULL, now_ms);
    return todo;
}

// Talk first, so it is down when the face's page opens. A result Talk drops (nobody waits for it) leaves the card: the
// Reply that sent it ended already.
void max_feed_voice_result(max_feed_t *f, bool voice_was_open, bool ok, const char *text, uint32_t now_ms)
{
    max_talk_result(&f->talk, voice_was_open, ok, text, now_ms);
    if (!f->card.replying || f->talk.phase != MAX_TALK_IDLE) return;
    if (ok) {   // the words reached the agent `text` names: its page, the card closed over it
        pod_card_res_t r;
        char row[sizeof f->answered];
        pod_copy_str(row, sizeof row, f->card.reply_row);
        pod_card_reply_reached(f->model, &f->card, f->inbox ? "" : text ? text : "", now_ms, &r);
        card_apply(f, &r);
        if (f->inbox) {   // the Inbox: the sent check (D18), then its root without the row just answered
            f->sent = true;
            f->sent_ms = now_ms;
            pod_copy_str(f->answered, sizeof f->answered, row);
            f->model->revision++;
        }
        return;
    }
    // Decision 10: a Reply's failure is the card's to say, not a Talk notice. "Didn't catch that" reads Again; other
    // words, or ours for none, stand on the card's line while its row is the page.
    f->talk.notice_on = false;
    reply_over(f, text, now_ms);
    ht_needs_t *n = &f->model->needs;
    const ht_need_t *page = ht_needs_page(n);
    if (!page || strcmp(page->id, f->card.reply_row) || (text && !strcmp(text, "Didn't catch that"))) return;
    pod_copy_str(n->line_id, sizeof n->line_id, page->id);
    pod_copy_str(n->line, sizeof n->line, text && text[0] ? text : "Not sent. Try again.");
}

// ---- an update over the cable (pro_app.c:1185-1255, pod_glue.c pod_ui_ota) ---------------------------------------
// Every call that changes what is drawn moves the revision, which max_app.c's unlock_redraw wakes the render task on.

// The hold goes up first: a voice start that opens after this sees it and backs out (max_feed_talk_backed_out), so a
// recording never starts over an accepted update. A busy voice puts it back to the screen's, never lower.
bool max_feed_update_gate(max_feed_t *f, bool (*voice_busy)(void))
{
    f->update.held = true;
    if (!voice_busy()) return true;
    f->update.held = f->update.on;
    return false;
}

// The offer was refused before accept: no screen was shown, so voice may start again.
void max_feed_update_end_gate(max_feed_t *f)
{
    if (!f->update.on) f->update.held = false;
}

static void update_show(max_feed_t *f, int pct, bool restarting)
{
    max_update_t *u = &f->update;
    if (!u->on) f->dropped = true;   // a contact under way when it came up ends with it (pod_ui_touch_cancel)
    u->on = u->held = true;
    u->pct = pct < 0 ? 0 : pct > 100 ? 100 : pct;
    u->restarting = restarting;
    f->model->revision++;
}

void max_feed_update_begin(max_feed_t *f, const char *to)
{
    pod_copy_str(f->update.to, sizeof f->update.to, to);
    update_show(f, 0, false);
}

void max_feed_update_pct(max_feed_t *f, int pct) { update_show(f, pct, false); }

void max_feed_update_restarting(max_feed_t *f, const char *to)
{
    pod_copy_str(f->update.to, sizeof f->update.to, to);
    update_show(f, 100, true);
}

// The screen under it comes back exactly as it was, voice is free, and the failure says so while linked.
void max_feed_update_failed(max_feed_t *f, uint32_t now_ms)
{
    f->update.on = f->update.held = false;
    notice_show(f, MAX_NOTICE_UPDATE, MAX_UPDATE_FAILED, true, now_ms);
}

// Kept for the first linked tick (max_feed_card_tick). The revision moves so an already linked render task runs that
// tick at once.
void max_feed_update_confirmed(max_feed_t *f, const char *version)
{
    pod_copy_str(f->update.updated, sizeof f->update.updated, version);
    f->model->revision++;
}

// pro_app.c voice_begin_effect's "Updating": a Reply's card comes back with it on its line (max_feed_card_line).
void max_feed_talk_backed_out(max_feed_t *f, uint32_t now_ms)
{
    max_talk_backed_out(&f->talk, MAX_UPDATE_BACKED_OUT, now_ms);
    if (f->card.replying && f->talk.phase == MAX_TALK_IDLE) reply_over(f, NULL, now_ms);
}

// ---- the Overview list, its pages and the screen (spec section 4) ---------------------------------------

int max_feed_list(const max_feed_t *f, const pod_agent_t *out[], int max)
{
    // The order's ids resolved once; an id the model could not take (a full roster) is not listed.
    const pod_agent_t *held_a[POD_AGENTS_MAX];
    max_state_t held_s[POD_AGENTS_MAX];
    int held_n = 0;
    for (int i = 0; i < f->order_n; i++) {
        const pod_agent_t *a = pod_model_find(f->model, f->order[i]);
        if (!a) continue;
        held_a[held_n] = a;
        held_s[held_n++] = max_state_of(f->model, a);
    }
    // One pass per state, so ties keep the daemon's order.
    int n = 0;
    for (int s = MAX_STATE_NEEDS; s <= MAX_STATE_OFFLINE; s++)
        for (int i = 0; i < held_n && n < max; i++)
            if (held_s[i] == (max_state_t)s) out[n++] = held_a[i];
    return n;
}

static int pages_of(int agents) { return (agents + MAX_PER_PAGE - 1) / MAX_PER_PAGE; }
static int apps_pages_of(int cards) { return (cards + MAX_APPS_PER_PAGE - 1) / MAX_APPS_PER_PAGE; }

int max_feed_pages(const max_feed_t *f)
{
    int n = 0;
    for (int i = 0; i < f->order_n; i++) n += pod_model_find(f->model, f->order[i]) != NULL;
    return pages_of(n);
}

// The page (the Overview's, or Apps') is kept across updates; a list that shrank under it moves it to its last page.
static int clamp_page(int *page, int pages)
{
    if (*page >= pages) *page = pages - 1;
    if (*page < 0) *page = 0;
    return *page;
}

bool max_feed_turn_page(max_feed_t *f, int delta)
{
    const int pages = max_feed_pages(f);
    const int p = clamp_page(&f->page, pages) + delta;
    if (p < 0 || p >= pages) return false;
    f->page = p;
    return true;
}

static int index_of(const pod_agent_t *const list[], int n, const char *id)
{
    for (int i = 0; i < n; i++)
        if (!strcmp(list[i]->id, id)) return i;
    return -1;
}

// The list the page walks (spec section 3): the frozen order minus the agents no longer listed, then the agents listed
// since, by need. Pointers into the model, never copies of ids: the touch task's stack guard is 4096 bytes.
static int walked(const max_feed_t *f, const pod_agent_t *out[])
{
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = max_feed_list(f, list, POD_AGENTS_MAX);
    int w = 0;
    for (int i = 0; i < f->frozen_n; i++) {
        const int k = index_of(list, n, f->frozen[i]);
        if (k >= 0) out[w++] = list[k];
    }
    for (int k = 0; k < n; k++) {
        bool frozen = false;
        for (int i = 0; i < f->frozen_n && !frozen; i++) frozen = !strcmp(list[k]->id, f->frozen[i]);
        if (!frozen) out[w++] = list[k];
    }
    return w;
}

// Decision 7: an entry the bell counts and opens. Its agent is listed, holds no row (the bell counts the row, as the
// Pro's Notices lists it in the entry's place) and does not need you (its cell opens what it asks).
static bool counts(const max_feed_t *f, const pod_agent_t *const list[], int n, const pod_unread_t *u)
{
    const int i = index_of(list, n, u->agent);
    return i >= 0 && !pod_model_holds_row(f->model, u->agent) && max_state_of(f->model, list[i]) != MAX_STATE_NEEDS;
}

void max_feed_screen(max_feed_t *f, max_screen_t *out)
{
    const pod_model_t *m = f->model;
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = max_feed_list(f, list, POD_AGENTS_MAX);
    *out = (max_screen_t){
        .kind = !m->linked ? MAX_SCREEN_UNLINKED : n ? MAX_SCREEN_OVERVIEW : MAX_SCREEN_EMPTY,
        .model = m,
        .app_id = POD_APP_HARNESS,
        .app_name = "Harness",
        .agents = n,   // the agents listed, never the app row's count (PM decision 5)
        .talk = &f->talk,
    };
    // The update screen owns the glass, Not connected's too: nothing else is drawn, no toast and no notice.
    if (f->update.on) {
        out->kind = MAX_SCREEN_UPDATE;
        out->update = &f->update;
        return;
    }
    // Every screen below UNLINKED is linked: the notice goes over each of them until the tick ends it.
    if (m->linked && f->notice.text[0]) {
        out->notice = f->notice.text;
        out->notice_bad = f->notice.bad;
    }
    // The shown app only while the daemon sends its ring; the window's tab, or a shown app the rows do not hold, is
    // Harness's own.
    if (m->machine_view && m->app_shown[0]) {
        for (int i = 0; i < m->app_count; i++) {
            if (!strcmp(m->apps[i].id, m->app_shown)) {
                out->app_id = m->apps[i].id;
                out->app_name = m->apps[i].name;
                break;
            }
        }
    }
    const int page = clamp_page(&f->page, pages_of(n));
    if (f->inbox && m->linked) {   // the Inbox mode: no Overview, page, Apps, toast or bell (D22a)
        out->kind = f->sent                         ? MAX_SCREEN_SENT
                    : f->talk.phase != MAX_TALK_IDLE ? MAX_SCREEN_TALK
                    : f->talk_nav.depth              ? MAX_SCREEN_TALK_LIST
                    : f->card.up && !f->card.replying ? MAX_SCREEN_INBOX
                                                     : MAX_SCREEN_CALM;
        if (out->kind != MAX_SCREEN_CALM) f->calm_on = false;
        else if (!f->calm_on) {   // drawn each time calm begins, kept while it shows (D3)
            f->calm = pod_model_calm_pick(m);
            f->calm_on = true;
        }
        out->calm = f->calm;
        if (f->talk_nav.depth) {
            const int k = f->talk_nav.depth - 1;
            out->list = f->talk_nav.list[k];
            out->list_tab = f->talk_nav.tab[k];
            out->list_app = f->talk_nav.app[k];
            out->list_depth = f->talk_nav.depth;
            out->list_pages = list_pages(f, k);   // a list that shrank shows its last page
            out->list_page = f->talk_nav.page[k] < out->list_pages ? f->talk_nav.page[k] : out->list_pages - 1;
            // The Needs you tab over Talk's lists counts what waits (the bell is Pets').
            if (m->needs_on) out->waiting = ht_needs_waiting(&m->needs, NULL);
        }
        return;
    }
    // The toast over every linked screen but the card, while its row is held and its page has not been on the glass
    // (the tick ends its 5 s).
    if (m->linked && f->toast[0] && m->needs_on) {
        const ht_need_t *t = need_held(&m->needs, f->toast);
        if (t && t->state != HT_NEED_OPENED) out->toast = t;
    }
    // Talk draws from its own copy of the agent, so it stays up when the agent leaves the list until the talk ends.
    if (m->linked && f->talk.phase != MAX_TALK_IDLE) {
        out->kind = MAX_SCREEN_TALK;
        return;
    }
    // The card covers what M2 derives below until it closes; under a Reply the glass is Talk's.
    if (m->linked && f->card.up && !f->card.replying) {
        out->kind = MAX_SCREEN_CARD;
        out->toast = NULL;
        return;
    }
    // Apps: this page's cards, and the Shown card, the app the Overview's column names (decision 4); the toast stays.
    if (m->linked && f->apps_open) {
        out->kind = MAX_SCREEN_APPS;
        uint8_t card[POD_APPS_MAX];
        const int n_cards = pod_apps_cards(m, card, POD_APPS_MAX);
        const int first = clamp_page(&f->apps_page, apps_pages_of(n_cards)) * MAX_APPS_PER_PAGE;
        out->app_shown_card = -1;
        for (int i = first; i < n_cards && out->app_cards < MAX_APPS_PER_PAGE; i++) {
            const pod_app_t *a = &m->apps[card[i]];
            if (!strcmp(a->id, out->app_id)) out->app_shown_card = out->app_cards;
            out->app_card[out->app_cards++] = a;
        }
        return;
    }
    if (m->linked && f->page_open) {
        const pod_agent_t *walk[POD_AGENTS_MAX];
        const int w = walked(f, walk);
        const int i = index_of(walk, w, f->page_agent);
        if (i >= 0) {
            out->kind = MAX_SCREEN_AGENT;
            out->why = max_feed_why_not_talk(f, walk[i]);
            for (int k = 0; k < (w > 1 ? 2 : 1); k++) {   // the agent shown, then the next one
                out->cell[k] = walk[(i + k) % w];
                out->cell_state[k] = max_state_of(m, out->cell[k]);
            }
            out->cells = w > 1 ? 2 : 1;
            out->recap_scroll = f->recap_scroll;
            // Decision 8: the page on the glass reads its agent's entry, however it opened.
            pod_model_unread_read(f->model, walk[i]->id);
            return;
        }
        close_page(f);   // its agent left the list: the Overview, at the page it was on
        pod_card_glass_moved(&f->card);
    }
    if (m->linked) {   // OVERVIEW and EMPTY: the bell's count
        out->waiting = ht_needs_waiting(&m->needs, NULL);
        for (int i = 0; i < m->unread_count; i++) out->waiting += counts(f, list, n, &m->unread[i]);
    }
    for (int i = page * MAX_PER_PAGE; i < n && out->cells < MAX_PER_PAGE; i++) {
        const max_state_t s = max_state_of(m, list[i]);
        // Decision 11: a cell that needs you opens its card's row, decided here so the tap acts on what was drawn.
        if (m->linked && s == MAX_STATE_NEEDS) out->cell_need[out->cells] = max_feed_cell_need(m, list[i]);
        out->cell[out->cells] = list[i];
        out->cell_state[out->cells++] = s;
    }
}

// ---- the agent page (spec sections 3 and 4) ---------------------------------------------------------------

bool max_feed_open(max_feed_t *f, const char *id)
{
    if (!id || f->talk.phase != MAX_TALK_IDLE) return false;
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = max_feed_list(f, list, POD_AGENTS_MAX);
    if (index_of(list, n, id) < 0) return false;
    for (int i = 0; i < n; i++) pod_copy_str(f->frozen[i], ID_MAX, list[i]->id);
    f->frozen_n = (uint8_t)n;
    pod_copy_str(f->page_agent, ID_MAX, id);
    f->page_open = true;
    f->apps_open = false;   // the bell's or a card's face: Back from the page goes to the Overview
    scroll_reset(f);
    return true;
}

void max_feed_back(max_feed_t *f)
{
    if (f->talk_nav.depth) {   // Talk's lists (Inbox): one list back
        (void)max_feed_inbox_back(f, 0);
        return;
    }
    if (f->apps_open) {   // the Overview's page as it was
        f->apps_open = false;
        return;
    }
    if (!f->page_open) return;
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = max_feed_list(f, list, POD_AGENTS_MAX);
    const int i = index_of(list, n, f->page_agent);
    if (i >= 0) f->page = i / MAX_PER_PAGE;   // gone: the page stays
    close_page(f);
}

const char *max_feed_step(max_feed_t *f, int dir)
{
    if (!f->page_open || f->talk.phase != MAX_TALK_IDLE) return NULL;
    const pod_agent_t *walk[POD_AGENTS_MAX];
    const int n = walked(f, walk);
    const int i = index_of(walk, n, f->page_agent);
    if (i < 0 || n < 2) return NULL;
    pod_copy_str(f->page_agent, ID_MAX, walk[(i + (dir < 0 ? n - 1 : 1)) % n]->id);
    scroll_reset(f);
    return f->page_agent;
}

bool max_feed_goto(max_feed_t *f, const char *id)
{
    if (!id || !f->page_open || f->talk.phase != MAX_TALK_IDLE) return false;
    const pod_agent_t *walk[POD_AGENTS_MAX];
    const int n = walked(f, walk);
    if (index_of(walk, n, id) < 0) return false;
    pod_copy_str(f->page_agent, ID_MAX, id);
    scroll_reset(f);
    return true;
}

bool max_feed_recap_drag(max_feed_t *f, const char *agent, bool first, int travel, int rows)
{
    if (!agent || !on_page(f, agent)) return false;   // another page is up now: the rest of the drag scrolls nothing
    if (first) f->recap_from = f->recap_scroll;
    const int end = rows > MAX_RECAP_ROWS ? rows - MAX_RECAP_ROWS : 0;
    int to = f->recap_from + travel / MAX_RECAP_PITCH;
    to = to < 0 ? 0 : to > end ? end : to;
    if (to == f->recap_scroll) return false;
    f->recap_scroll = (int16_t)to;
    return true;
}

// By what was drawn, not by page_open: a page whose agent left before the lift has closed (max_feed_screen), and its
// swipe must not turn an Overview page the person never saw.
bool max_feed_swipe(max_feed_t *f, bool page_drawn, int dir)
{
    return page_drawn ? max_feed_step(f, dir) != NULL : max_feed_turn_page(f, dir);
}

// pro_app.c block_reason in its shipped words, first match wins; the Max has no machines list, and no tap reaches
// Talk on the update screen.
const char *max_feed_why_not_talk(const max_feed_t *f, const pod_agent_t *a)
{
    const pod_model_t *m = f->model;
    if (!m->linked) return "Not connected";
    if (!a) return NULL;
    // Its app takes no voice: where to go comes before every other reason, since nothing here can make it talk.
    if (!(a->caps & POD_CAP_V)) return pod_host_see_it(a->host);
    if (!strcmp(a->engine, "terminal")) return "Choose an agent pane.";
    // With needs on, who asks is the model's (a wait or pane row, or a pane question's words; a card is not asking);
    // else an open question.
    if (m->needs_on ? pod_model_asks(m, a) != NULL : set_find(f->quest, a->id) >= 0) return "Answer its question first.";
    return NULL;
}

// ---- the Apps page (frame 09) -----------------------------------------------------------------------------------

int max_feed_apps_pages(const max_feed_t *f) { return apps_pages_of(pod_apps_cards(f->model, NULL, 0)); }

// From the glass the app column is drawn on: the Overview, or No agents yet.
bool max_feed_apps_open(max_feed_t *f)
{
    if (!f->model->linked || f->update.on || f->talk.phase != MAX_TALK_IDLE || f->card.up || f->page_open ||
        f->apps_open)
        return false;
    f->apps_open = true;
    f->apps_page = 0;
    return true;
}

bool max_feed_apps_turn(max_feed_t *f, int dir)
{
    if (!f->apps_open) return false;
    const int pages = max_feed_apps_pages(f);
    const int p = clamp_page(&f->apps_page, pages) + dir;
    if (p < 0 || p >= pages) return false;
    f->apps_page = p;
    return true;
}

// Decision 5: the picked app's ring replaces the list, so the Overview starts at its first page.
bool max_feed_apps_pick(max_feed_t *f)
{
    if (!f->apps_open) return false;
    f->apps_open = false;
    f->page = 0;
    return true;
}

// ---- the library sweep (spec "State on connect"; pro_app.c R15, pod_glue.c pod_ui_sweep_*) ----------------

bool max_feed_library_due(max_feed_t *f, uint32_t now_ms, int *offset, uint32_t *request)
{
    if (!f->model->linked) return false;
    // A new sweep at link-up, every MAX_SWEEP_MS from the last one's start, or over one that has run longer (pod_glue.c).
    const int32_t run = since(now_ms, f->sweep.started_ms);
    if (f->sweep.restart || (f->sweep.active ? run > (int32_t)MAX_SWEEP_MS : run >= (int32_t)MAX_SWEEP_MS)) {
        f->sweep.restart = false;
        f->sweep.active = f->sweep.ask = true;
        f->sweep.offset = f->sweep.last_next = 0;
        f->sweep.started_ms = now_ms;
    }
    if (!f->sweep.active) return false;
    // The page is pinned by its id: one nobody answered is asked again after the stall, one that could not go out after
    // the retry (pro_app.c).
    if (!f->sweep.ask && !(f->sweep.pending ? since(now_ms, f->sweep.asked_ms) > (int32_t)MAX_SWEEP_STALL_MS
                                            : since(now_ms, f->sweep.try_ms) >= (int32_t)MAX_SWEEP_RETRY_MS))
        return false;
    // Pending from now, before it is sent, so a fast reply is not undone by a late write (pro_app.c queue_library).
    f->sweep.ask = false;
    f->sweep.pending = true;
    f->sweep.asked_ms = now_ms;
    *offset = f->sweep.offset;
    *request = ++f->sweep.request;
    return true;
}

// The stall clock runs from the request, so a sent one changes nothing.
void max_feed_library_sent(max_feed_t *f, bool sent, uint32_t now_ms)
{
    if (sent) return;
    f->sweep.pending = false;
    f->sweep.try_ms = now_ms;
}

void max_feed_library(max_feed_t *f, const pro_library_row_t *rows, int count, int offset, int total, uint32_t now_ms)
{
    if (!f->model->linked) return;   // a page after a drop: the sweep was abandoned with the link
    f->sweep.pending = false;
    // A status only: a library row never adds an agent, so the Overview stays the daemon's list.
    for (int i = 0; i < count; i++) {
        // A row that is not working or question says no turn is live, which Done already says: only a live turn moves
        // a Done agent. Elsewhere the model raises the failed flag on `failed`, lowers it on `finished`, and an idle row
        // keeps it.
        const pod_agent_t *a = pod_model_find(f->model, rows[i].id);
        const char *status = rows[i].status;
        if (a && a->state == POD_DONE && !(status && (!strcmp(status, "working") || !strcmp(status, "question"))))
            continue;
        const bool was_live = a && (a->state == POD_WORKING || a->state == POD_ASKING);
        pod_model_library_status(f->model, rows[i].id, status, now_ms);
        // A turn the page found live covers the recap, as a new turn.started does (max_feed_turn): its entry is read.
        if (a && !was_live && (a->state == POD_WORKING || a->state == POD_ASKING))
            pod_model_unread_read(f->model, a->id);
    }
    if (!f->sweep.active) return;   // a page nobody here asked for: statuses only
    // The daemon clamps an offset past the last full page, so the page's own offset + count is where it ended.
    const int next = offset + count;
    if (count <= 0 || next >= total || next <= f->sweep.last_next) {
        f->sweep.active = false;
        return;
    }
    f->sweep.last_next = f->sweep.offset = next;
    f->sweep.ask = true;
}
