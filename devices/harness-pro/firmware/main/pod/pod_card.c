#include "pod/pod_card.h"

#include <string.h>

static void res_clear(pod_card_res_t *res) { memset(res, 0, sizeof *res); }

ht_needs_guard_t pod_card_guard(const pod_model_t *m, bool updating, bool voice, bool finger, bool touched,
                                uint32_t last_touch_ms, uint32_t now_ms)
{
    return (ht_needs_guard_t){
        .connected = m->linked,
        .updating = updating,
        .voice = voice,
        .finger = finger,
        .last_touch = touched ? last_touch_ms : now_ms - HT_NEEDS_QUIET_MS,
    };
}

void pod_card_glass_moved(pod_card_t *c)
{
    if (!c->up) c->clarify_shut = false;
}

// Whether a slot holds that id and its text is not here: an ask for any other id is for nobody.
static bool text_wanted(const ht_need_texts_t *t, const char *id)
{
    for (int i = 0; i < 2; i++)
        if (id[0] && !t->slot[i].held && !strcmp(t->slot[i].id, id)) return true;
    return false;
}
// Keeps the asks still wanted, then adds these. Every one kept names one of the two slots, so there are never more than two.
static void text_asks_add(const pod_model_t *m, pod_card_t *c, char ask[2][16], int n)
{
    int k = 0;
    for (int i = 0; i < c->text_asks; i++)
        if (text_wanted(&m->texts, c->text_ask[i])) memmove(c->text_ask[k++], c->text_ask[i], sizeof c->text_ask[0]);
    for (int i = 0; i < n; i++) {
        bool dup = false;
        for (int j = 0; j < k; j++) dup |= !strcmp(c->text_ask[j], ask[i]);
        if (!dup && k < 2) memcpy(c->text_ask[k++], ask[i], sizeof c->text_ask[0]);
    }
    c->text_asks = (uint8_t)k;
}
// At each frame, open and close: the page's whole text and the next card's, held only while the card is up and asked
// only of a daemon that answers them.
static void texts_sync(pod_model_t *m, pod_card_t *c, uint32_t now_ms)
{
    char ask[2][16];
    const bool shown = c->up && m->texts_on;
    text_asks_add(m, c, ask, ht_need_texts_sync(&m->texts, &m->needs, shown, now_ms, ask));
}

// pod_card_close without clearing `res`: the functions that close on their way add to what they say.
static void card_close(pod_model_t *m, pod_card_t *c, uint32_t now_ms, pod_card_res_t *res)
{
    res->drop = true;
    c->up = false;
    c->clarify_shut = false;   // what is on the glass moved: a Clarify's answer moves nothing from it
    ht_needs_aside(&m->needs);
    ht_needs_scroll_reset(&m->needs);
    texts_sync(m, c, now_ms);
    res->redraw = true;
}

void pod_card_close(pod_model_t *m, pod_card_t *c, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    card_close(m, c, now_ms, res);
}

// The page again, in the place of what covered it or of the row before. It came by itself, so it takes no touch for a
// moment: what was there had taps of its own, and a finger already down was for that.
static void page_return(pod_model_t *m, pod_card_t *c, uint32_t now_ms, pod_card_res_t *res)
{
    ht_needs_t *n = &m->needs;
    res->drop = true;
    ht_needs_open(n, ht_needs_page(n)->id, true, now_ms);
    c->up = true;
    c->clarify_shut = false;
    texts_sync(m, c, now_ms);
    res->redraw = true;
}

// The words reached that agent: its screen, which the card closes over. False: the owner does not hold it.
static bool card_face(pod_model_t *m, pod_card_t *c, const char *agent, uint32_t now_ms, pod_card_res_t *res)
{
    if (!pod_model_find(m, agent)) return false;
    card_close(m, c, now_ms, res);
    pod_copy_str(res->face, sizeof res->face, agent);
    return true;
}

bool pod_card_open(pod_model_t *m, pod_card_t *c, const char *id, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    if (!ht_needs_open(&m->needs, id, false, now_ms)) return false;   // the row went since the scene was drawn
    c->up = true;
    texts_sync(m, c, now_ms);
    res->redraw = true;
    return true;
}

bool pod_card_needs(pod_model_t *m, pod_card_t *c, const ht_need_t *rows, int count, int total, uint32_t now_ms,
                    pod_card_res_t *res)
{
    res_clear(res);
    ht_needs_t *n = &m->needs;
    const ht_need_t *page = ht_needs_page(n);
    char shown[sizeof page->id] = "";
    if (page) memcpy(shown, page->id, sizeof shown);
    // A Clarify's page is up. Never a Reply's: its scene is up, and the page is under it.
    const bool clarify = c->up && shown[0] && n->sending_kind == HT_NEED_CLARIFY && !strcmp(n->sending, shown);
    const bool rings = pod_model_needs(m, rows, count, total, now_ms);
    page = ht_needs_page(n);
    // A Reply's scene stays whatever the list does: its end says where it goes.
    if (c->up && !c->replying && (!page || page->state != HT_NEED_OPENED)) {   // no row may stand in its place
        card_close(m, c, now_ms, res);
    } else if (c->up && !c->replying && strcmp(page->id, shown)) {
        res->drop = true;   // another row's page: the finger on the one before is not for it
    }
    texts_sync(m, c, now_ms);
    if (clarify) c->clarify_shut = true;   // after all that: what is on the glass now, the list put there
    return rings;
}

void pod_card_needs_on(pod_model_t *m, pod_card_t *c, bool needs, bool text, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    pod_model_needs_on(m, needs, text);
    if (!needs && c->up) card_close(m, c, now_ms, res);
}

bool pod_card_needs_text(pod_model_t *m, const char *id, const char *text)
{
    return ht_need_texts_land(&m->texts, id, text) != NULL;   // the page or the next one draws it now
}

bool pod_card_take(pod_model_t *m, pod_card_t *c, const ht_needs_guard_t *guard, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    const ht_need_t *due = ht_needs_due(&m->needs, guard, c->up, now_ms);
    if (!due || !ht_needs_open(&m->needs, due->id, true, now_ms)) return false;
    pod_card_glass_moved(c);   // another page
    c->up = true;
    texts_sync(m, c, now_ms);
    res->redraw = true;
    return true;
}

// The retry runs here rather than on the clock alone: the owner calls this after every lock, the clock's too, and its
// clock stops while the glass sleeps.
int pod_card_take_text_asks(pod_model_t *m, pod_card_t *c, uint32_t now_ms, char out[2][16])
{
    char retry[2][16];
    text_asks_add(m, c, retry, ht_need_texts_tick(&m->texts, now_ms, retry));
    const int n = c->text_asks;
    memcpy(out, c->text_ask, (size_t)n * sizeof c->text_ask[0]);
    c->text_asks = 0;
    return n;
}

bool pod_card_aside(pod_model_t *m, pod_card_t *c, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    if (!c->up || ht_needs_dead(&m->needs, now_ms, now_ms)) return false;
    card_close(m, c, now_ms, res);
    return true;
}

void pod_card_link_down(pod_model_t *m, pod_card_t *c, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    // Needs you forgets its rows and whole texts, as the round's session_down does (ui_needs_forget): the card closes
    // with a Reply or a Clarify under way (the owner ended the recording without telling the dead cable). Needs stays on
    // for the next welcome, and the rows its resync sends again wait in Notices (they come with no ring and no take).
    ht_needs_forget(&m->needs);
    ht_need_texts_forget(&m->texts);
    c->replying = c->reply_sending = false;
    c->clarify_request[0] = 0;
    // Also a finger on what went reaches nothing (the round cancels input), and a Clarify's answer once the link is
    // back moves nothing from the first screen.
    card_close(m, c, now_ms, res);
}

static uint32_t sooner(uint32_t edge, int64_t left) { return left < 1 ? 1 : left < edge ? (uint32_t)left : edge; }

uint32_t pod_card_edge(const pod_model_t *m, const pod_card_t *c, const ht_needs_guard_t *g, uint32_t now_ms,
                       uint32_t edge)
{
    const ht_needs_t *n = &m->needs;
    ht_needs_guard_t guard = *g;
    const uint32_t quiet = now_ms - guard.last_touch, up = now_ms - n->opened_ms;
    guard.last_touch = now_ms - HT_NEEDS_QUIET_MS;
    if (quiet < HT_NEEDS_QUIET_MS && ht_needs_due(n, &guard, c->up, now_ms)) edge = sooner(edge, HT_NEEDS_QUIET_MS - quiet);
    if (c->up && n->by_itself && up < HT_NEEDS_DEAD_MS) edge = sooner(edge, HT_NEEDS_DEAD_MS - up);
    edge = sooner(edge, ht_need_texts_due(&m->texts, now_ms));
    if (n->sending[0] && n->sending_kind & (HT_NEED_CLARIFY | HT_NEED_PICK))
        edge = sooner(edge, (int32_t)(n->sending_until - now_ms));
    return edge;
}

// The next or the previous page; at either end nothing moves.
bool pod_card_turn(pod_model_t *m, pod_card_t *c, int delta, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    if (!ht_needs_turn(&m->needs, delta)) return false;
    texts_sync(m, c, now_ms);
    res->redraw = true;
    return true;
}

const ht_need_t *pod_card_hit_page(const pod_model_t *m, const char *hit_id)
{
    const ht_need_t *page = ht_needs_page(&m->needs);
    return page && !strcmp(hit_id, page->id) ? page : NULL;
}

static pod_out_t out_of(pod_effect_t fx, const char *agent, const char *row)
{
    pod_out_t o;
    memset(&o, 0, sizeof o);
    o.fx = fx;
    pod_copy_str(o.agent, sizeof o.agent, agent);
    pod_copy_str(o.row, sizeof o.row, row);
    return o;
}

// The page's row leaves the list at once. The next row that does not proceed, after it first, then before it, opens by
// itself; with none, the screen closes to what is under it, never the agent's screen. The daemon answers the send with
// its list, which brings the row back if it refused.
static void card_ignore(pod_model_t *m, pod_card_t *c, const ht_need_t *page, uint32_t now_ms, pod_card_res_t *res)
{
    res->out = out_of(POD_FX_NEEDS_IGNORE, "", page->id);   // before the drop moves the rows under `page`
    ht_needs_drop(&m->needs, res->out.row, now_ms);
    m->revision++;
    page = ht_needs_page(&m->needs);
    if (!page || page->state != HT_NEED_OPENED) {
        card_close(m, c, now_ms, res);
        return;
    }
    res->drop = true;   // another row's page: the finger on the ✕ is not for it
    texts_sync(m, c, now_ms);
    res->redraw = true;
}

bool pod_card_act(pod_model_t *m, pod_card_t *c, pod_action_t action, const char *hit_id, uint32_t now_ms,
                  pod_card_res_t *res)
{
    res_clear(res);
    ht_needs_t *n = &m->needs;
    if (c->replying != (action == POD_A_TALK)) return false;   // a frame drawn before or after the Reply's scene
    const ht_need_t *page = pod_card_hit_page(m, hit_id);
    switch (action) {
    case POD_A_TALK:   // the Reply's recording: this tap ends it and sends
        if (c->reply_sending) return true;
        c->reply_sending = true;
        c->reply_ms = now_ms;
        res->out = out_of(POD_FX_VOICE_END, c->reply_agent, "");
        return true;
    case POD_A_NEED_ASIDE:
        card_close(m, c, now_ms, res);
        return true;
    case POD_A_NEED_IGNORE:
        if (!c->ignore_on || !ht_needs_page(n)) card_close(m, c, now_ms, res);   // an older daemon: the row stays, set aside
        else if (page) card_ignore(m, c, page, now_ms, res);                  // else drawn for another page: nothing
        return true;
    case POD_A_NEED_OPEN:
    case POD_A_NEED_OPEN_ROOM: {
        if (!page) return true;
        // A pane question of an agent the owner holds opens its screen, as its Notices row's tap did before (Q4); any
        // other page stays, and its row id tells the daemon the tap moves no focus.
        const pod_agent_t *a = page->kind == HT_NEED_PANE ? pod_model_find(m, page->agent) : NULL;
        if (!a) {
            res->out = out_of(POD_FX_AGENT_OPEN, page->agent, page->id);
            return true;
        }
        card_close(m, c, now_ms, res);
        pod_copy_str(res->face, sizeof res->face, a->id);
        res->out = out_of(POD_FX_AGENT_OPEN, a->id, "");   // over its own screen: nothing moves, the open still goes
        return true;
    }
    case POD_A_NEED_REPLY: {   // dimmed (a send out, the link down) since the draw: nothing
        if (!page || !m->linked || !ht_needs_send(n, page->id, HT_NEED_VOICE, "", now_ms)) return true;
        c->replying = true;
        c->reply_sending = false;
        c->reply_ms = now_ms;
        const char *who, *engine;
        pod_model_need_who(m, page, &who, &engine);   // the scene names whom Notices and the page name
        pod_copy_str(c->reply_row, sizeof c->reply_row, page->id);
        pod_copy_str(c->reply_agent, sizeof c->reply_agent, page->agent);
        pod_copy_str(c->reply_name, sizeof c->reply_name, who);
        pod_copy_str(c->reply_engine, sizeof c->reply_engine, engine);
        res->out = out_of(POD_FX_VOICE_BEGIN, page->agent, page->id);
        return true;
    }
    case POD_A_NEED_CLARIFY:   // the send itself starts once the press went out (pod_card_clarify)
        if (!page || !m->linked || n->sending[0] || !(page->act & HT_NEED_CLARIFY)) return true;
        res->out = out_of(POD_FX_CLARIFY, page->agent, page->id);
        return true;
    // Marked before it goes, as its answer (the list) may land before the send returns; dimmed since the draw: nothing.
    case POD_A_NEED_SEND:
        if (!page || !m->linked || !ht_needs_send(n, page->id, HT_NEED_PICK, "", now_ms)) return true;
        res->out = out_of(POD_FX_NEEDS_PICK, ht_need_keys[page->opt[page->pick - 1].key], page->id);
        res->redraw = true;
        return true;
    default:
        return true;
    }
}

bool pod_card_pick(pod_model_t *m, pod_card_t *c, const char *hit_id, int opt, pod_card_res_t *res)
{
    res_clear(res);
    const ht_need_t *page = pod_card_hit_page(m, hit_id);
    if (c->replying || !page || !m->linked || !ht_needs_pick(&m->needs, page->id, opt)) return false;
    res->redraw = true;
    return true;
}

void pod_card_pick_sent(pod_model_t *m, pod_card_t *c, const char *row, bool went, pod_card_res_t *res)
{
    (void)c;
    res_clear(res);
    if (ht_needs_pick_sent(&m->needs, row, went) && !went) res->redraw = true;   // Send on again
}

bool pod_card_reply_reached(pod_model_t *m, pod_card_t *c, const char *agent_id, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    ht_needs_t *n = &m->needs;
    if (!c->replying) return false;
    c->replying = c->reply_sending = false;
    ht_needs_result(n, c->reply_row, "", true, "");
    if (card_face(m, c, agent_id, now_ms, res)) return true;
    // No face to show: the page its row handed on to, else the next one that waits on the person. Its own page, or one
    // that waits on nobody, does not come back as if nothing had been sent.
    const ht_need_t *page = ht_needs_page(n);
    if (page && (!strcmp(page->id, c->reply_row) || ht_need_proceeds(page)) && !ht_needs_next(n)) page = NULL;
    if (page) page_return(m, c, now_ms, res);
    else card_close(m, c, now_ms, res);
    return true;
}

void pod_card_reply_over(pod_model_t *m, pod_card_t *c, const char *error, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    ht_needs_t *n = &m->needs;
    if (!c->replying) return;
    c->replying = c->reply_sending = false;
    ht_needs_result(n, c->reply_row, "", false, "");   // however it ended, the buttons are on again
    // No page turns under a Reply: the page is its row's for as long as the row is there.
    const ht_need_t *page = ht_needs_page(n);
    if (!page || strcmp(page->id, c->reply_row)) {
        card_close(m, c, now_ms, res);
        return;
    }
    page_return(m, c, now_ms, res);
    if (error && !strcmp(error, "Didn't catch that")) memcpy(n->again, c->reply_row, sizeof n->again);   // the daemon's exact words
}

bool pod_card_clarify(pod_model_t *m, pod_card_t *c, const char *row, const char *agent, const char *request,
                      uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    const ht_need_t *page = ht_needs_page(&m->needs);
    if (!page || strcmp(page->id, row) || !ht_needs_send(&m->needs, row, HT_NEED_CLARIFY, request, now_ms)) return false;
    // The daemon takes the row out of its list before it answers: the answer is matched to these.
    pod_copy_str(c->clarify_request, sizeof c->clarify_request, request);
    pod_copy_str(c->clarify_agent, sizeof c->clarify_agent, agent);
    c->clarify_ms = now_ms;
    c->clarify_shut = false;
    res->redraw = true;
    return true;
}

void pod_card_clarify_unsent(pod_model_t *m, pod_card_t *c, const char *row, const char *request, pod_card_res_t *res)
{
    res_clear(res);
    if (strcmp(c->clarify_request, request)) return;   // answered already, or another press
    c->clarify_request[0] = 0;
    // Ended as one that went: nothing went, so there is nothing to retry and no line on the card; the app's notice says
    // "Not sent" (#5475).
    if (ht_needs_result(&m->needs, row, request, true, NULL)) res->redraw = true;
}

void pod_card_clarify_result(pod_model_t *m, pod_card_t *c, const char *id, const char *request, bool ok,
                             const char *message, uint32_t now_ms, pod_card_res_t *res)
{
    res_clear(res);
    ht_needs_t *n = &m->needs;
    // Whose answer it is the rows may not know by now: the list that took the row ended its send. Where neither its page
    // nor what that list put in its place is on the glass, the person went on already.
    const ht_need_t *page = ht_needs_page(n);
    bool mine = request && *request && !strcmp(c->clarify_request, request);
    const bool here = c->clarify_shut || (c->up && page && !strcmp(page->id, n->sending));
    if (mine) c->clarify_request[0] = 0;
    mine = mine && now_ms - c->clarify_ms < HT_NEEDS_CLARIFY_MS;
    const bool face = mine && ok && here && pod_model_find(m, c->clarify_agent);
    if (ht_needs_result(n, id, request, ok, message)) {
        res->redraw = true;
        // It reached, with no face to show: its page does not stay as if nothing had been sent.
        page = ht_needs_page(n);
        if (ok && !face && c->up && page && !strcmp(page->id, id)) {
            if (ht_needs_next(n)) page_return(m, c, now_ms, res);
            else card_close(m, c, now_ms, res);
        }
    }
    if (face) card_face(m, c, c->clarify_agent, now_ms, res);
}
