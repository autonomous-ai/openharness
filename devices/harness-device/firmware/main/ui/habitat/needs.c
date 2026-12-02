#include "needs.h"
#include <stdio.h>
#include <string.h>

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
// Whether a row's page may come in another's place. After a send any that waits on the person; else only one that was on
// this screen's glass or may take it: what is behind the bell or was set aside comes by the bell alone (Diego, 2026-11-30:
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
bool ht_needs_replace(ht_needs_t *n, const ht_need_t *rows, int count, int total, uint32_t now)
{
    char old_id[HT_NEEDS_MAX][sizeof n->row[0].id] = {{0}};
    uint8_t old_state[HT_NEEDS_MAX] = {0};
    bool old_seen[HT_NEEDS_MAX] = {false}, old_once[HT_NEEDS_MAX] = {false};
    uint64_t old_stamp[HT_NEEDS_MAX] = {0};
    int old_count = n->count, page = n->index;
    for (int i = 0; i < old_count; i++) {
        memcpy(old_id[i], n->row[i].id, sizeof old_id[i]);
        old_state[i] = n->row[i].state;
        old_seen[i] = n->row[i].seen;
        old_once[i] = n->row[i].once;
        old_stamp[i] = n->row[i].stamp;
    }
    bool rings = false;
    n->count = 0;
    for (int i = 0; i < count && n->count < HT_NEEDS_MAX; i++) {
        if (!rows[i].id[0] || find(n, rows[i].id) >= 0) continue;
        ht_need_t *row = &n->row[n->count++];
        *row = rows[i];
        row->received_ms = now;
        row->state = row->take ? HT_NEED_AHEAD : HT_NEED_BEHIND;
        row->seen = false;
        // Once on the glass, it is never ahead again, whatever the list says, a ring too; and what a person saw stays
        // seen while its `once` stamp is the one it had. Another is a new need under the same id, and the bell counts it,
        // rung or not: every frame of the row has its stamp, and the one that rang may be lost (C7, the PM's answer e).
        for (int j = 0; j < old_count; j++) {
            if (strcmp(old_id[j], row->id)) continue;
            row->seen = old_seen[j] && old_once[j] == row->once && (!row->once || old_stamp[j] == row->stamp);
            if (old_state[j] == HT_NEED_OPENED || old_state[j] == HT_NEED_ASIDE) row->state = old_state[j];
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
        int to = -1;
        bool sent = !strcmp(n->sending, old_id[page]);
        if (old_state[page] == HT_NEED_OPENED) to = follower(n, n->index, n->index - 1, sent);
        if (to >= 0) {
            n->index = to;
            // Under a Voice it is on nobody's glass, and whether it will be is what becomes of the words. Else it is there
            // now: it is not left to open by itself later, and it came under whatever finger was on the page before.
            if (!sent || n->sending_kind != HT_NEED_VOICE) {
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
    if (find(n, n->sending) < 0) n->sending[0] = 0;
    if (find(n, n->again) < 0) n->again[0] = 0;
    if (find(n, n->line_id) < 0) n->line_id[0] = 0;
    return rings;
}
const ht_need_t *ht_needs_due(const ht_needs_t *n, const ht_needs_guard_t *g, bool showing, uint32_t now)
{
    if (showing || !g->connected || g->updating || g->booting || g->voice || g->question || g->form || g->draft ||
        g->selecting || g->stopping || g->switching || g->told || g->finger ||
        now - g->last_touch < HT_NEEDS_QUIET_MS) return NULL;
    for (int i = 0; i < n->count; i++)
        if (n->row[i].state == HT_NEED_AHEAD) return &n->row[i];
    return NULL;
}
bool ht_needs_open(ht_needs_t *n, const char *id, bool by_itself, uint32_t now)
{
    int at = find(n, id);
    if (at < 0 || (by_itself && n->row[at].state != HT_NEED_AHEAD)) return false;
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
bool ht_needs_seen(ht_needs_t *n)
{
    int to = -1;
    for (int i = n->count - 1; i >= n->index; i--) if (n->row[i].state == HT_NEED_OPENED) to = i;
    for (int i = n->index - 1; i >= 0 && to < 0; i--) if (n->row[i].state == HT_NEED_OPENED) to = i;
    if (to >= 0) n->index = to;
    return to >= 0;
}
bool ht_needs_dead(const ht_needs_t *n, uint32_t touch_began, uint32_t now)
{
    // Ages, not a comparison of the two times: a screen may stay up past half the clock's range.
    uint32_t up = now - n->opened_ms, held = now - touch_began;
    return n->by_itself && (held > up || up - held < HT_NEEDS_DEAD_MS);
}
const ht_need_t *ht_needs_of(const ht_needs_t *n, const char *agent)
{
    const ht_need_t *first = NULL;
    for (int i = 0; agent && i < n->count; i++) {
        if (strcmp(n->row[i].agent, agent)) continue;
        if (!ht_need_proceeds(&n->row[i])) return &n->row[i];
        if (!first) first = &n->row[i];
    }
    return first;
}
bool ht_needs_pane(const ht_needs_t *n, const char *agent)
{
    for (int i = 0; i < n->count; i++)
        if (n->row[i].kind == HT_NEED_PANE && !strcmp(n->row[i].agent, agent)) return true;
    return false;
}
void ht_needs_saw(ht_needs_t *n)
{
    if (n->index < n->count) n->row[n->index].seen = true;
}
static bool counts(const ht_need_t *row)
{
    return !(row->once && row->seen);
}
// That agent's first row the bell counts, or -1.
static int counted(const ht_needs_t *n, const char *agent)
{
    for (int i = 0; agent && i < n->count; i++)
        if (counts(&n->row[i]) && !strcmp(n->row[i].agent, agent)) return i;
    return -1;
}
bool ht_needs_counts(const ht_needs_t *n, const char *agent)
{
    return counted(n, agent) >= 0;
}
int ht_needs_agents(const ht_needs_t *n)
{
    int agents = 0;
    for (int i = 0; i < n->count; i++)
        agents += counted(n, n->row[i].agent) == i;
    return agents;
}
bool ht_needs_send(ht_needs_t *n, const char *id, uint8_t kind, const char *request, uint32_t now)
{
    int at = find(n, id);
    if (at < 0 || n->sending[0] || !(n->row[at].act & kind)) return false;
    if (!request) request = "";
    if (strlen(request) >= sizeof n->request || (kind == HT_NEED_CLARIFY && !*request)) return false;
    snprintf(n->sending, sizeof n->sending, "%s", id);
    snprintf(n->request, sizeof n->request, "%s", request);
    n->sending_kind = kind;
    n->sending_until = now + HT_NEEDS_CLARIFY_MS;
    if (!strcmp(n->line_id, id)) n->line_id[0] = 0;
    return true;
}
// The send is over without its words having arrived: `line` takes the place of its machine and age.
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
    if (!n->sending[0] || n->sending_kind != HT_NEED_CLARIFY || (int32_t)(now - n->sending_until) < 0) return false;
    not_sent(n, "No answer. Check your computer.");
    n->sending[0] = 0;
    return true;
}
void ht_needs_age(const ht_need_t *row, uint32_t now, char *out, size_t cap)
{
    unsigned age = row->age_s + (now - row->received_ms) / 1000;
    if (age < 60) snprintf(out, cap, "just now");
    else if (age < 3600) snprintf(out, cap, "%u min ago", age / 60);
    else snprintf(out, cap, "%u h ago", age / 3600);
}
