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
    if (n->sending[0] && n->sending_kind == HT_NEED_CLARIFY) edge = sooner(edge, (int32_t)(n->sending_until - now_ms));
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
