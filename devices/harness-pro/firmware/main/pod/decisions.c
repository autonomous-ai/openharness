#include "pod/decisions.h"

#include <string.h>

static int listed(const decisions_t *l, const char *id)
{
    for (int i = 0; i < l->count; i++) if (!strcmp(l->list[i].id, id)) return i;
    return -1;
}

void decisions_set(decisions_t *l, const decision_t *list, int count)
{
    l->known = list != NULL;
    if (!list) l->mode = l->mode_told = DEC_MODE_NONE;
    l->count = 0;
    for (int i = 0; i < count && l->count < DEC_MAX; i++)
        if (listed(l, list[i].id) < 0) l->list[l->count++] = list[i];   // one twice in a list is one
}

static const char *const MODE[] = {[DEC_MODE_NONE] = "", [DEC_MODE_ADVICE] = "advice", [DEC_MODE_AUTO] = "auto", [DEC_MODE_ASK] = "ask"};

static void mode_settle(decisions_t *l)
{
    l->mode = l->mode_told;
    l->mode_ms = 0;
}

void decisions_mode(decisions_t *l, const char *told, uint32_t now_ms)
{
    l->mode_told = DEC_MODE_NONE;
    for (int i = DEC_MODE_ADVICE; told && i <= DEC_MODE_ASK; i++) if (!strcmp(told, MODE[i])) l->mode_told = (uint8_t)i;
    if (!l->mode_ms || l->mode == l->mode_told || now_ms - l->mode_ms >= DEC_MODE_MS) mode_settle(l);
}

const char *decisions_mode_next(decisions_t *l, dec_mode_t seen, uint32_t now_ms)
{
    l->mode = seen == DEC_MODE_ASK ? DEC_MODE_ADVICE : seen + 1;
    l->mode_ms = now_ms ? now_ms : 1;
    return MODE[l->mode];
}

static int find(const decisions_t *l, const char *id)
{
    for (int i = 0; i < l->rows; i++) if (!strcmp(l->row[i].d.id, id)) return i;
    return -1;
}

void decisions_green(decisions_t *l, const char *id, uint32_t now_ms)
{
    const int i = find(l, id);
    if (i >= 0 && !l->row[i].green_ms) l->row[i].green_ms = now_ms ? now_ms : 1;
}

void decisions_light(decisions_t *l, const char *id)
{
    strncpy(l->lit, id, sizeof l->lit - 1);
    l->lit[sizeof l->lit - 1] = 0;
    l->show = l->lit[0] != 0;
}

// How far it still is from its place: all the way before the slide began, 0 at its end, slowing down as it arrives.
static int away(const decision_row_t *r, uint32_t at_ms)
{
    if (!r->slide) return 0;
    const int32_t t = (int32_t)(at_ms - r->slide_ms);
    if (t >= DEC_SLIDE_MS) return 0;
    if (t <= 0) return r->slide;
    const int left = DEC_SLIDE_MS - t;
    return r->slide * (left * left / DEC_SLIDE_MS) / DEC_SLIDE_MS;
}

int decisions_y(const decisions_t *l, int i, uint32_t at_ms) { return i * DEC_PITCH - l->offset + away(&l->row[i], at_ms); }

int decisions_max(const decisions_t *l) { return l->rows > DEC_ROWS ? (l->rows - DEC_ROWS) * DEC_PITCH : 0; }

static void slide(decision_row_t *r, int px, uint32_t now_ms)   // its place moved by -px: it comes from where it is
{
    r->slide = (int16_t)(away(r, now_ms) + px);
    r->slide_ms = now_ms;
}

void decisions_scroll(decisions_t *l, int offset, uint32_t now_ms)
{
    const int moved = offset - l->offset;
    if (!moved) return;
    l->offset = offset;
    for (int i = 0; i < l->rows; i++) slide(&l->row[i], moved, now_ms);
}

bool decisions_moving(const decisions_t *l, uint32_t now_ms)
{
    for (int i = 0; i < l->rows; i++)
        if (l->row[i].green_ms || (l->row[i].slide && (int32_t)(now_ms - l->row[i].slide_ms) < DEC_SLIDE_MS + DEC_SEEN_MS)) return true;
    return false;
}

static void arrange(decisions_t *l)   // nobody looks: as the computer has them
{
    decision_row_t *r = l->row;
    int n = 0;
    for (int i = 0; i < l->count; i++) r[n++] = (decision_row_t){.d = l->list[i]};
    l->rows = (uint8_t)n;
}

static bool same(const decisions_t *l)   // the rows are the list, in its order
{
    if (l->rows != l->count) return false;
    for (int i = 0; i < l->rows; i++) if (l->row[i].green_ms || memcmp(&l->row[i].d, &l->list[i], sizeof l->list[i])) return false;
    return true;
}

bool decisions_step(decisions_t *l, decisions_eye_t eye, uint32_t now_ms)
{
    bool changed = false;
    if (l->mode_ms && now_ms - l->mode_ms >= DEC_MODE_MS) {   // the computer does not say so
        changed = l->mode != l->mode_told;
        mode_settle(l);
    }
    if (!eye.looked) {
        if (same(l) && !l->offset) return changed;
        arrange(l);
        l->offset = 0;
        return true;
    }
    if (eye.held) return changed;
    for (int i = 0; i < l->rows; ) {
        decision_row_t *r = &l->row[i];
        const int at = listed(l, r->d.id);
        const bool green = r->green_ms && now_ms - r->green_ms < DEC_GREEN_MS;
        if (green || (at >= 0 && !r->green_ms)) {
            if (at >= 0 && memcmp(&r->d, &l->list[at], sizeof r->d)) { r->d = l->list[at]; changed = true; }
            i++;
            continue;
        }
        if (at >= 0) {   // decided, and the next list, without it, is on its way
            memmove(&l->list[at], &l->list[at + 1], (size_t)(l->count - at - 1) * sizeof l->list[0]);
            l->count--;
        }
        memmove(r, r + 1, (size_t)(l->rows - i - 1) * sizeof *r);
        l->rows--;
        for (int k = i; k < l->rows; k++) slide(&l->row[k], DEC_PITCH, now_ms);
        changed = true;
    }
    for (int i = 0; i < l->count && l->rows < DEC_MAX + 8; i++) {
        if (find(l, l->list[i].id) >= 0) continue;
        l->row[l->rows++] = (decision_row_t){.d = l->list[i]};
        changed = true;
    }
    if (eye.rested && !l->offset) {   // the most pressing first again
        for (int i = 0; i < l->count && i < l->rows; i++) {
            const int from = find(l, l->list[i].id);
            if (from <= i) continue;
            const decision_row_t up = l->row[from];
            memmove(&l->row[i + 1], &l->row[i], (size_t)(from - i) * sizeof up);
            l->row[i] = up;
            slide(&l->row[i], (from - i) * DEC_PITCH, now_ms);
            for (int k = i + 1; k <= from; k++) slide(&l->row[k], -DEC_PITCH, now_ms);
            changed = true;
        }
    }
    const int most = decisions_max(l);
    if (l->offset > most) { decisions_scroll(l, most, now_ms); changed = true; }
    const int lit = l->show ? find(l, l->lit) : -1;
    if (lit >= 0) {   // the row that is talked about comes into sight
        const int top = lit * DEC_PITCH, room = (l->rows - lit > 1 ? DEC_ROWS - 2 : DEC_ROWS - 1) * DEC_PITCH;
        const int to = top < l->offset ? top : top - room > l->offset ? top - room : l->offset;
        l->show = false;
        if (to != l->offset) { decisions_scroll(l, to > most ? most : to, now_ms); changed = true; }
    }
    return changed;
}
