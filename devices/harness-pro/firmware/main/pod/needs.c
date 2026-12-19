#include "needs.h"
#include <stdio.h>
#include <string.h>

const char *const ht_need_keys[HT_PICK_KEYS] = {"stop", "wait", "upgrade"};

static int find(const ht_needs_t *n, const char *id)
{
    for (int i = 0; id && i < n->count; i++)
        if (!strcmp(n->row[i].id, id)) return i;
    return -1;
}
void ht_needs_forget(ht_needs_t *n)
{
    memset(n, 0, sizeof *n);
}
bool ht_need_proceeds(const ht_need_t *row)
{
    return row->kind == HT_NEED_CARD && !row->act && !row->where[0];
}
// It waits on the person and its page is not on the glass (ht_needs_waiting).
static bool waits(const ht_need_t *row)
{
    return !ht_need_proceeds(row) && row->state != HT_NEED_OPENED;
}
// Whether a row's page may come in another's place. After a send any that waits on the person; else only one that was on
// this screen's glass or may take it: what waits in Notices or was set aside comes from Notices alone (Diego, 2026-11-30:
// decisions 2, 3 and 8).
static bool may_follow(const ht_need_t *row, bool sent)
{
    return sent ? !ht_need_proceeds(row) : row->state == HT_NEED_OPENED || row->state == HT_NEED_AHEAD;
}
// The first of those from `at` on, else the nearest from `before` back; -1: none.
static int follower(const ht_needs_t *n, int at, int before, bool sent)
{
    for (int i = at; i < n->count; i++) if (may_follow(&n->row[i], sent)) return i;
    for (int i = before; i >= 0; i--) if (may_follow(&n->row[i], sent)) return i;
    return -1;
}
// The page's row went and n->index is where the rows after it start (count > 0). An open page goes to the follower by
// the rule `sent`; `open`: it is on the glass now, so it is not left to open by itself later, and it came under whatever
// finger was on the page before. With no follower no page is open: the caller closes the screen.
static void page_went(ht_needs_t *n, bool was_open, bool sent, bool open, uint32_t now)
{
    int to = was_open ? follower(n, n->index, n->index - 1, sent) : -1;
    if (to >= 0) {
        n->index = to;
        if (open) {
            n->row[to].state = HT_NEED_OPENED;
            n->opened_ms = now;
            n->by_itself = true;
        }
    } else {
        if (n->index >= n->count) n->index = n->count - 1;
        for (int i = 0; i < n->count; i++)
            if (n->row[i].state == HT_NEED_OPENED) n->row[i].state = HT_NEED_ASIDE;
    }
}
uint32_t ht_since_ms(uint32_t now, uint32_t then)
{
    const uint32_t d = now - then;
    return d > UINT32_MAX - 60000u ? 0 : d;
}
// The row's pair walked to `now` from (age_s, got_ms) by the whole seconds since, the ms left in got_ms: the age it
// reads stays to the ms, age_s to 99 days at most.
static void walk(ht_need_t *row, uint32_t age_s, uint32_t got_ms, uint32_t now)
{
    const uint32_t on = ht_since_ms(now, got_ms) / 1000u;
    row->age_s = age_s + on < HT_NEEDS_AGE_MAX_S ? age_s + on : HT_NEEDS_AGE_MAX_S;
    row->got_ms = got_ms + on * 1000u;
}
void ht_needs_roll(ht_needs_t *n, uint32_t now)
{
    for (int i = 0; i < n->count; i++)
        if (ht_since_ms(now, n->row[i].got_ms) >= 86400000u) walk(&n->row[i], n->row[i].age_s, n->row[i].got_ms, now);
}
bool ht_needs_replace(ht_needs_t *n, const ht_need_t *rows, int count, int total, uint32_t now)
{
    char old_id[HT_NEEDS_MAX][sizeof n->row[0].id] = {{0}};
    uint8_t old_state[HT_NEEDS_MAX] = {0};
    uint16_t old_scroll[HT_NEEDS_MAX] = {0};
    uint8_t old_pick[HT_NEEDS_MAX] = {0};   // the key picked, + 1: kept by key, wherever the list puts that choice
    uint32_t old_age[HT_NEEDS_MAX] = {0}, old_got[HT_NEEDS_MAX] = {0};
    int old_count = n->count, page = n->index;
    for (int i = 0; i < old_count; i++) {
        memcpy(old_id[i], n->row[i].id, sizeof old_id[i]);
        old_state[i] = n->row[i].state;
        old_scroll[i] = n->row[i].scroll;
        old_pick[i] = n->row[i].pick ? (uint8_t)(n->row[i].opt[n->row[i].pick - 1].key + 1) : 0;
        old_age[i] = n->row[i].age_s;
        old_got[i] = n->row[i].got_ms;
    }
    // The daemon answers a pick with its list at once, taken or refused: the first list after its frame went. The row's
    // text says what came of it, and its choices are picked anew. One while the frame waits on a busy link keeps both.
    const bool picked = n->sending[0] && n->sending_kind == HT_NEED_PICK && n->sending_went;
    bool rings = false;
    n->count = 0;
    for (int i = 0; i < count && n->count < HT_NEEDS_MAX; i++) {
        if (!rows[i].id[0] || find(n, rows[i].id) >= 0) continue;
        ht_need_t *row = &n->row[n->count++];
        *row = rows[i];
        row->state = row->take ? HT_NEED_AHEAD : HT_NEED_BEHIND;
        row->scroll = 0;
        row->pick = 0;
        row->got_ms = now;
        // Once on the glass, it is never ahead again, whatever the list says, a ring too.
        for (int j = 0; j < old_count; j++) {
            if (strcmp(old_id[j], row->id)) continue;
            if (old_state[j] == HT_NEED_OPENED || old_state[j] == HT_NEED_ASIDE) row->state = old_state[j];
            row->scroll = old_scroll[j];
            // When it asked does not move: a later frame's whole seconds would turn 4m back to 3m. Its pair walks on.
            walk(row, old_age[j], old_got[j], now);
            for (int k = 0; old_pick[j] && !(picked && !strcmp(row->id, n->sending)) && k < row->opts; k++)
                if (row->opt[k].key + 1 == old_pick[j]) row->pick = (uint8_t)(k + 1);
        }
        rings |= row->ring;
    }
    n->total = total > n->count ? total : n->count;

    int at = find(n, old_id[page]);
    n->index = at < 0 ? 0 : at;
    if (at < 0 && n->count) {
        // The row after the last one that stood before the page.
        for (int i = 0; i < page; i++)
            if ((at = find(n, old_id[i])) >= n->index) n->index = at + 1;
        bool sent = !strcmp(n->sending, old_id[page]);
        // Under a Voice the follower is on nobody's glass, and whether it will be is what becomes of the words.
        page_went(n, old_state[page] == HT_NEED_OPENED, sent, !sent || n->sending_kind != HT_NEED_VOICE, now);
    }
    if (picked || find(n, n->sending) < 0) n->sending[0] = 0;
    if (find(n, n->again) < 0) n->again[0] = 0;
    // A menu row's line is only its pick's "No answer": a list after it words the row, a late answer too, and ends it.
    const int said = find(n, n->line_id);
    if (said < 0 || n->row[said].act & HT_NEED_PICK) n->line_id[0] = 0;
    return rings;
}
uint64_t ht_need_age_ms(const ht_need_t *r, uint32_t now) { return (uint64_t)r->age_s * 1000u + ht_since_ms(now, r->got_ms); }
bool ht_needs_drop(ht_needs_t *n, const char *id, uint32_t now)
{
    int at = find(n, id);
    if (at < 0) return false;
    bool page = at == n->index, was_open = n->row[at].state == HT_NEED_OPENED;
    if (!strcmp(n->sending, id)) n->sending[0] = 0;
    if (!strcmp(n->again, id)) n->again[0] = 0;
    if (!strcmp(n->line_id, id)) n->line_id[0] = 0;
    // In place: a copy of the rows would not fit this code's 1 KB frame.
    memmove(&n->row[at], &n->row[at + 1], (size_t)(n->count - at - 1) * sizeof n->row[0]);
    n->count--;
    n->total--;
    if (at < n->index) n->index--;
    // Always on the glass: the Voice that leaves its follower closed is a send's alone.
    if (page && n->count) page_went(n, was_open, true, true, now);
    if (!n->count) n->index = 0;
    return true;
}
const ht_need_t *ht_needs_due(const ht_needs_t *n, const ht_needs_guard_t *g, bool showing, uint32_t now)
{
    if (showing || !g->connected || g->updating || g->voice || g->finger || now - g->last_touch < HT_NEEDS_QUIET_MS)
        return NULL;
    // Over the rest screen any row that waits comes, not only one ahead: a waiting Needs you is never left behind the
    // clock (Diego, 2026-12-17).
    for (int i = 0; i < n->count; i++)
        if (n->row[i].state == HT_NEED_AHEAD || (g->rest && waits(&n->row[i]))) return &n->row[i];
    return NULL;
}
bool ht_needs_open(ht_needs_t *n, const char *id, bool by_itself, uint32_t now)
{
    int at = find(n, id);
    if (at < 0) return false;
    n->index = at;
    n->row[at].state = HT_NEED_OPENED;
    n->opened_ms = now;
    n->by_itself = by_itself;
    return true;
}
const ht_need_t *ht_needs_page(const ht_needs_t *n)
{
    return n->index < n->count ? &n->row[n->index] : NULL;
}
static void leave_page(ht_needs_t *n)
{
    const ht_need_t *page = ht_needs_page(n);
    if (!page) return;
    if (!strcmp(n->again, page->id)) n->again[0] = 0;
    if (!strcmp(n->line_id, page->id)) n->line_id[0] = 0;
}
void ht_needs_aside(ht_needs_t *n)
{
    leave_page(n);
    for (int i = 0; i < n->count; i++)
        if (n->row[i].state == HT_NEED_OPENED) n->row[i].state = HT_NEED_ASIDE;
}
bool ht_needs_turn(ht_needs_t *n, int delta)
{
    int to = n->index + delta;
    if (to < 0 || to >= n->count) return false;
    leave_page(n);
    n->index = to;
    n->row[to].state = HT_NEED_OPENED;
    return true;
}
bool ht_needs_next(ht_needs_t *n)
{
    int to = follower(n, n->index + 1, n->index - 1, true);
    return to >= 0 && ht_needs_turn(n, to - n->index);
}
bool ht_needs_dead(const ht_needs_t *n, uint32_t touch_began, uint32_t now)
{
    // Ages, not a comparison of the two times: a screen may stay up past half the clock's range.
    uint32_t up = now - n->opened_ms, held = now - touch_began;
    return n->by_itself && (held > up || up - held < HT_NEEDS_DEAD_MS);
}
const ht_need_t *ht_needs_of(const ht_needs_t *n, const char *agent)
{
    // From the start: the frame comes newest first. A card, proceeding or not, is skipped, so the agent's face keeps its
    // last recap; only a card proceeds, so every row left waits on the person.
    for (int i = 0; agent && i < n->count; i++)
        if (n->row[i].kind != HT_NEED_CARD && !strcmp(n->row[i].agent, agent)) return &n->row[i];
    return NULL;
}
int ht_needs_waiting(const ht_needs_t *n, int *first)
{
    int count = 0;
    if (first) *first = -1;
    for (int i = 0; i < n->count; i++) {
        if (!waits(&n->row[i])) continue;
        if (first && *first < 0) *first = i;
        count++;
    }
    return count;
}
bool ht_needs_send(ht_needs_t *n, const char *id, uint8_t kind, const char *request, uint32_t now)
{
    int at = find(n, id);
    if (at < 0 || n->sending[0] || !(n->row[at].act & kind) || (kind == HT_NEED_PICK && !n->row[at].pick)) return false;
    if (!request) request = "";
    if (strlen(request) >= sizeof n->request || (kind == HT_NEED_CLARIFY && !*request)) return false;
    snprintf(n->sending, sizeof n->sending, "%s", id);
    snprintf(n->request, sizeof n->request, "%s", request);
    n->sending_kind = kind;
    n->sending_went = false;
    n->sending_until = now + (kind == HT_NEED_PICK ? HT_NEEDS_PICK_MS : HT_NEEDS_CLARIFY_MS);
    if (!strcmp(n->line_id, id)) n->line_id[0] = 0;
    return true;
}
bool ht_needs_pick(ht_needs_t *n, const char *id, int opt)
{
    const int at = find(n, id);
    if (at < 0 || n->sending[0] || !(n->row[at].act & HT_NEED_PICK) || opt < 0 || opt >= n->row[at].opts) return false;
    n->row[at].pick = (uint8_t)(opt + 1);
    return true;
}
bool ht_needs_pick_sent(ht_needs_t *n, const char *id, bool went)
{
    if (!n->sending[0] || n->sending_kind != HT_NEED_PICK || n->sending_went || !id || strcmp(n->sending, id))
        return false;
    if (went) n->sending_went = true;
    else n->sending[0] = 0;
    return true;
}
// The send is over without its words having arrived: `line` stands at the top of its page's text.
static void not_sent(ht_needs_t *n, const char *line)
{
    snprintf(n->line_id, sizeof n->line_id, "%s", n->sending);
    snprintf(n->line, sizeof n->line, "%s", line);
}
bool ht_needs_result(ht_needs_t *n, const char *id, const char *request, bool ok, const char *line)
{
    if (!n->sending[0] || !id || strcmp(n->sending, id) || strcmp(n->request, request ? request : "")) return false;
    if (!ok && line && *line) not_sent(n, line);
    else if (!ok && n->sending_kind == HT_NEED_CLARIFY) not_sent(n, "Not sent. Try again.");
    n->sending[0] = 0;
    return true;
}
bool ht_needs_tick(ht_needs_t *n, uint32_t now)
{
    if (!n->sending[0] || !(n->sending_kind & (HT_NEED_CLARIFY | HT_NEED_PICK))) return false;
    if ((int32_t)(now - n->sending_until) < 0) return false;
    not_sent(n, "No answer. Check your computer.");
    n->sending[0] = 0;
    return true;
}

static int slot_of(const ht_need_texts_t *t, const char *id)
{
    for (int i = 0; id && id[0] && i < 2; i++)
        if (!strcmp(t->slot[i].id, id)) return i;
    return -1;
}
static void ask(ht_need_text_t *s, uint8_t asks, uint32_t now, char out[16])
{
    s->asks = asks;
    s->asked_ms = now;
    memcpy(out, s->id, sizeof s->id);
}
int ht_need_texts_sync(ht_need_texts_t *t, const ht_needs_t *n, bool shown, uint32_t now, char out[2][16])
{
    const char *want[2] = {NULL, NULL};
    for (int i = 0; shown && i < 2 && n->index + i < n->count; i++)
        if (n->row[n->index + i].kind == HT_NEED_CARD) want[i] = n->row[n->index + i].id;
    for (int i = 0; i < 2; i++) {
        ht_need_text_t *s = &t->slot[i];
        if (s->id[0] && !(want[0] && !strcmp(s->id, want[0])) && !(want[1] && !strcmp(s->id, want[1])))
            memset(s, 0, sizeof *s);
    }
    // Two ids and two slots: once the others are freed, every id wanted has one.
    int asks = 0;
    for (int i = 0; i < 2; i++) {
        if (!want[i]) continue;
        int at = slot_of(t, want[i]);
        ht_need_text_t *s = &t->slot[at < 0 ? !!t->slot[0].id[0] : at];
        if (at < 0) {
            snprintf(s->id, sizeof s->id, "%s", want[i]);
            ask(s, 1, now, out[asks++]);
        } else if (!s->held && now - s->asked_ms >= HT_NEEDS_TEXT_RETRY_MS) {
            ask(s, 1, now, out[asks++]);
        }
    }
    return asks;
}
int ht_need_texts_tick(ht_need_texts_t *t, uint32_t now, char out[2][16])
{
    int asks = 0;
    for (int i = 0; i < 2; i++) {
        ht_need_text_t *s = &t->slot[i];
        if (s->id[0] && !s->held && s->asks == 1 && now - s->asked_ms >= HT_NEEDS_TEXT_RETRY_MS)
            ask(s, 2, now, out[asks++]);
    }
    return asks;
}
uint32_t ht_need_texts_due(const ht_need_texts_t *t, uint32_t now)
{
    uint32_t due = UINT32_MAX;
    for (int i = 0; i < 2; i++) {
        const ht_need_text_t *s = &t->slot[i];
        if (!s->id[0] || s->held || s->asks != 1) continue;
        uint32_t since = now - s->asked_ms, left = since >= HT_NEEDS_TEXT_RETRY_MS ? 0 : HT_NEEDS_TEXT_RETRY_MS - since;
        if (left < due) due = left;
    }
    return due;
}
ht_need_text_t *ht_need_texts_land(ht_need_texts_t *t, const char *id, const char *text)
{
    int at = slot_of(t, id);
    size_t len = text ? strlen(text) : 0;
    if (at < 0 || !len || len >= sizeof t->slot[at].text) return NULL;
    ht_need_text_t *s = &t->slot[at];
    memcpy(s->text, text, len + 1);
    s->lines = 0;
    s->held = true;
    return s;
}
bool ht_need_texts_forget(ht_need_texts_t *t)
{
    bool freed = false;
    for (int i = 0; i < 2; i++) {
        if (!t->slot[i].id[0]) continue;
        memset(&t->slot[i], 0, sizeof t->slot[i]);
        freed = true;
    }
    return freed;
}
int ht_needs_scroll_end(int lines, int window)
{
    int end = lines * HT_NEEDS_PITCH - window;
    return end > 0 ? end : 0;
}
void ht_needs_scroll(ht_needs_t *n, int from, int travel, int lines, int window)
{
    if (n->index >= n->count) return;
    int to = from + travel, end = ht_needs_scroll_end(lines, window);
    n->row[n->index].scroll = (uint16_t)(to < 0 ? 0 : to > end ? end : to);
}
void ht_needs_scroll_reset(ht_needs_t *n)
{
    for (int i = 0; i < n->count; i++) n->row[i].scroll = 0;
}
