// App Detail's row in motion (max_ui_internal.h), as V3's OverviewPage moves it. Each agent's look eases to where the
// page sends it, as V3's implicit animations do: the widths together as the row's one move (Material 3's standard
// curve over 360 ms), a sliver's pet, words and dimming, the open agent's face, ground and panel, what goes fading out
// before what comes fades in (fade-through: never two faces at once). The scroll is carried along with the move
// while an agent opens or closes, so that agent never leaves the glass, and goes to the front when the model sends it
// there. The finger drags the row px by px; let go with no agent open it settles on a cell's edge (one further when
// flung), open it rests where it was let go. All of it runs on the clock (now_ms), never on frames.
// Apps' and Inbox's cards, when more lie in a row than the glass shows, move with the finger the same way. The touch
// task and the render task both come here: 1 KB frames.
#include <string.h>

#include "max_ui_draw.h"

enum {
    Q = 65536,
    FLING_V = DX(50),     // px/s: a slower lift is no fling (Flutter's kMinFlingVelocity, 50 logical px/s)
    FLING_PX = DX(18),    // and one that went less than this in its last moves (kTouchSlop)
    TRACK_MS = 100,       // the speed is the finger's over its last 100 ms (VelocityTracker's horizon)
    STOPPED_MS = 40,      // a finger that rested this long before a move or the lift had stopped
    FADE_OUT_MS = 100,    // what an agent's look shows that goes (its face, words or panel); what comes, over the move
    DIM_MS = 350, GROUND_MS = 350, DOT_MS = 250,
    FADE_MS = 250, FADE_SLOP = DX(4),   // the row's faded ends: on while more than this of it lies that way (V3 _Fade)
};

static int imin(int a, int b) { return a < b ? a : b; }
static int imax(int a, int b) { return a > b ? a : b; }
static int iabs(int v) { return v < 0 ? -v : v; }

// ---- the curves ----

// Flutter's _evaluateCubic(a, b, m): 3a(1-m)^2 m + 3b(1-m)m^2 + m^3, all Q16.
static int32_t bezier(int64_t a, int64_t b, int64_t m)
{
    const int64_t u = Q - m, um = u * m >> 16;
    return (int32_t)((3 * a * (um * u >> 16) + 3 * b * (um * m >> 16) + (m * m >> 16) * m) >> 16);
}
// Cubic(x1, y1, x2, y2).transform(t): halve [0, 1] until the curve's x is within .001 of t.
static int32_t cubic(int32_t x1, int32_t y1, int32_t x2, int32_t y2, int32_t t)
{
    if (t <= 0) return 0;
    if (t >= Q) return Q;
    int32_t lo = 0, hi = Q;
    for (;;) {
        const int32_t mid = (lo + hi) / 2, x = bezier(x1, x2, mid);
        if (iabs(t - x) * 1000 < Q || hi - lo < 2) return bezier(y1, y2, mid);
        if (x < t) lo = mid;
        else hi = mid;
    }
}

int32_t max_ease(max_curve_t curve, int32_t t)
{
    if (curve == MAX_EASE_ROW) return cubic(Q / 5, Q * 4 / 5, Q / 5, Q, t);   // Cubic(.2, .8, .2, 1)
    if (curve == MAX_EASE_IN_OUT) return cubic((Q * 42 + 50) / 100, 0, (Q * 58 + 50) / 100, Q, t);   // (.42, 0, .58, 1)
    if (curve == MAX_EASE_PANE) return cubic(Q / 5, 0, 0, Q, t);                                     // (.2, 0, 0, 1)
    if (curve == MAX_EASE_LATE) {   // Interval(.2, 1, ease): nothing for the first fifth
        const int32_t begin = Q / 5;
        if (t <= begin) return 0;
        t = (int32_t)((int64_t)(t - begin) * Q / (Q - begin));
    }
    return cubic(Q / 4, Q / 10, Q / 4, Q, t);   // Curves.ease, Cubic(.25, .1, .25, 1)
}

// ---- the tweens ----

// Its value at now_ms in 1/65536ths, unrounded: the row's widths add up before any is rounded.
static int64_t tween_q(const max_tween_t *t, uint32_t now_ms)
{
    const int32_t gone = (int32_t)(now_ms - t->at);
    if (!t->ms || gone >= t->ms) return (int64_t)t->to * Q;
    if (gone <= 0) return (int64_t)t->from * Q;
    const int32_t e = max_ease((max_curve_t)t->curve, (int32_t)((int64_t)gone * Q / t->ms));
    return (int64_t)t->from * Q + (int64_t)(t->to - t->from) * e;
}
static int round_q(int64_t v) { return (int)((v + Q / 2) >> 16); }
int32_t max_tween_at(const max_tween_t *t, uint32_t now_ms) { return round_q(tween_q(t, now_ms)); }
int32_t max_tween_frame(const max_tween_t *t, uint32_t now_ms)
{
    const int32_t gone = (int32_t)(now_ms - t->at);
    if (gone > 0 && gone < t->ms) now_ms -= (uint32_t)(gone % MAX_ROW_FRAME_MS);
    return max_tween_at(t, now_ms);
}
bool max_tween_done(const max_tween_t *t, uint32_t now_ms)
{
    return !t->ms || (int32_t)(now_ms - t->at) >= t->ms || t->from == t->to;
}
static void rest(max_tween_t *t, int32_t v) { *t = (max_tween_t){v, v, 0, 0, 0}; }
// From where it is now to `to`, again from the start: the row's move restarts every width together.
static void run(max_tween_t *t, int32_t to, uint32_t ms, max_curve_t curve, uint32_t now_ms)
{
    *t = (max_tween_t){max_tween_at(t, now_ms), to, now_ms, (uint16_t)ms, (uint8_t)curve};
}
// An implicit animation: a new end starts it again from where it is; the same end leaves it running.
static void ease_to(max_tween_t *t, int32_t to, uint32_t ms, max_curve_t curve, uint32_t now_ms)
{
    if (t->to != to) run(t, to, ms, curve, now_ms);
}
void max_tween_rest(max_tween_t *t, int32_t v) { rest(t, v); }
void max_tween_to(max_tween_t *t, int32_t to, uint32_t ms, max_curve_t curve, uint32_t now_ms)
{
    ease_to(t, to, ms, curve, now_ms);
}

// ---- the row ----

// The agent open across the row: the agent page's, while it is in the row.
static const char *open_id(const int *row, int n)
{
    if (max_m.view != MAX_VIEW_AGENT) return "";
    for (int i = 0; i < n; i++)
        if (!strcmp(max_m.agents[row[i]].id, max_m.selected)) return max_m.selected;
    return "";
}
static int row_of(int out[MAX_AGENTS]) { return max_m.link ? max_row(out) : 0; }
static max_look_t *look_of(const char *id)
{
    for (int i = 0; i < max_m.row.look_count; i++)
        if (!strcmp(max_m.row.looks[i].id, id)) return &max_m.row.looks[i];
    return NULL;
}
static int width_for(const char *id, const char *open)
{
    return !open[0] ? CELL_W : !strcmp(id, open) ? OPEN_W : SLIVER_W;
}

// Where the scroll rests: the open agent with a sliver before it where there is one (V3 _openScroll), else the cell
// row_first at the row's left edge.
static int open_px(const char *open, const int *row, int n)
{
    int at = 0;
    for (int i = 0; i < n; i++)
        if (!strcmp(max_m.agents[row[i]].id, open)) at = i;
    return imax(0, imin((at - 1) * SLIVER_W, OPEN_W + (n - 1) * SLIVER_W - ROW_W));
}
static int closed_px(int n)
{
    const int last = imax(0, n - MAX_CELLS);
    return imax(0, imin(max_m.row_first, last)) * CELL_W;
}

// An agent's width at now_ms as it eases, unrounded.
static int64_t width_q(const char *id, uint32_t now_ms)
{
    const max_look_t *l = look_of(id);
    return l ? tween_q(&l->w, now_ms) : (int64_t)width_for(id, max_m.row.open) * Q;
}
// The row's width at now_ms: its agents' widths as they ease.
static int content_w(uint32_t now_ms)
{
    int row[MAX_AGENTS];
    const int n = row_of(row);
    int64_t w = 0;
    for (int i = 0; i < n; i++) w += width_q(max_m.agents[row[i]].id, now_ms);
    return round_q(w);
}

// The scroll at now_ms within the row as it is then: a drag's, else where its tween is.
static int scroll_at(uint32_t now_ms, int content)
{
    const max_row_t *r = &max_m.row;
    const int px = r->drag ? r->drag_px : max_tween_at(&r->px, now_ms);
    return imax(0, imin(px, content - ROW_W));
}

// Each edge rounded once, from the unrounded widths before it: the edges move as smoothly as the widths ease, never a
// few px back as each width's rounding comes and goes.
int max_row_layout(uint32_t now_ms, max_place_t out[MAX_AGENTS], int *px)
{
    int row[MAX_AGENTS];
    const int n = row_of(row);
    int64_t edge = 0;
    for (int i = 0; i < n; i++) {
        const max_agent_t *a = &max_m.agents[row[i]];
        const int x0 = round_q(edge);
        edge += width_q(a->id, now_ms);
        out[i] = (max_place_t){a, look_of(a->id), x0, round_q(edge) - x0};
    }
    const int scroll = scroll_at(now_ms, round_q(edge));
    for (int i = 0; i < n; i++) out[i].x += ROW_X - scroll;
    if (px) *px = scroll;
    return n;
}

// An agent's look at rest where the page sends it.
static void look_rest(max_look_t *l, const char *open, bool seen)
{
    const bool opened = open[0] && !strcmp(l->id, open), sliver = open[0] && !opened;
    rest(&l->w, width_for(l->id, open));
    rest(&l->sl, sliver ? MAX_ONE : 0);
    rest(&l->words, sliver ? 0 : MAX_ONE);
    rest(&l->face, opened ? 0 : MAX_ONE);
    rest(&l->dim, sliver ? MAX_ONE : 0);
    rest(&l->ground, opened ? MAX_ONE : 0);
    rest(&l->panel, opened ? MAX_ONE : 0);
    rest(&l->dot, seen ? MAX_ONE : 0);
}
// Fade-through (the owner, 25 Nov: V3's cross-fade let the cell's face and the panel show at once, in two places, with
// a dark gap between): what goes is gone in FADE_OUT_MS; what comes fades in over the move's last four fifths
// (MAX_EASE_LATE), landing with the widths.
static void fade(max_tween_t *t, bool on, uint32_t now_ms)
{
    if (on) ease_to(t, MAX_ONE, MAX_PANE_MS, MAX_EASE_LATE, now_ms);
    else ease_to(t, 0, FADE_OUT_MS, MAX_EASE, now_ms);
}
// Each part on its way there, as V3's cell eases it: a part whose end is unchanged runs on.
static void look_send(max_look_t *l, const char *open, uint32_t now_ms)
{
    const bool opened = open[0] && !strcmp(l->id, open), sliver = open[0] && !opened;
    ease_to(&l->sl, sliver ? MAX_ONE : 0, MAX_PANE_MS, MAX_EASE_PANE, now_ms);
    fade(&l->words, !sliver, now_ms);
    fade(&l->face, !opened, now_ms);
    ease_to(&l->dim, sliver ? MAX_ONE : 0, DIM_MS, MAX_EASE, now_ms);
    ease_to(&l->ground, opened ? MAX_ONE : 0, GROUND_MS, MAX_EASE, now_ms);
    fade(&l->panel, opened, now_ms);
}

// At least half of it on the glass: its dot is lit.
static bool seen(const max_place_t *p)
{
    const int l = imax(p->x, ROW_X), r = imin(p->x + p->w, ROW_X + ROW_W);
    return p->w > 0 && 2 * (r - l) >= p->w;
}

void max_row_step(uint32_t now_ms)
{
    max_row_t *r = &max_m.row;
    int row[MAX_AGENTS];
    const int n = row_of(row);
    const char *open = open_id(row, n);
    const bool fresh = !r->had, turned = strcmp(open, r->open) != 0;
    // The looks of the row's agents, in its order; one new to the row starts where the page sends it.
    static max_look_t kept[MAX_AGENTS];   // 5 KB: past the render task's frame; only the render task steps the row
    for (int i = 0; i < n; i++) {
        const max_look_t *l = look_of(max_m.agents[row[i]].id);
        if (l) kept[i] = *l;
        else {
            memset(&kept[i], 0, sizeof kept[i]);
            memcpy(kept[i].id, max_m.agents[row[i]].id, ID_MAX);
            look_rest(&kept[i], fresh ? open : r->open, false);
        }
    }
    memcpy(r->looks, kept, (size_t)n * sizeof kept[0]);
    r->look_count = n;
    if (fresh) {   // another page just now: the row is laid out where it rests (V3 builds the page afresh)
        for (int i = 0; i < n; i++) look_rest(&r->looks[i], open, false);
        r->drag = r->grab = false;
        rest(&r->px, open[0] ? open_px(open, row, n) : closed_px(n));
    } else if (turned) {
        const int px = scroll_at(now_ms, content_w(now_ms));
        for (int i = 0; i < n; i++) {
            max_look_t *l = &r->looks[i];
            run(&l->w, width_for(l->id, open), MAX_PANE_MS, MAX_EASE_PANE, now_ms);
            look_send(l, open, now_ms);
        }
        r->drag = false;   // the page moved under the finger: it lets go of the row
        // Carried along with the move (V3 _carry) to where the open agent rests, or, closed, to row_first: the scroll
        // and every width on one curve, so the agent opening or closing stays on the glass. (V3 _back waited for the
        // cells' width first: the closed agent went off the glass and the row seemed to jump to its front, 25 Nov.)
        r->px = (max_tween_t){px, open[0] ? open_px(open, row, n) : closed_px(n), now_ms, MAX_PANE_MS, MAX_EASE_PANE};
    } else if (!open[0] && !r->drag && max_m.row_first != r->first) {   // to the front, or wherever the model sent it
        run(&r->px, closed_px(n), MAX_ROW_MS, MAX_EASE_ROW, now_ms);
    }
    memcpy(r->open, open, sizeof r->open);
    r->first = max_m.row_first;
    // The dots follow the scroll: lit while at least half the agent is on the glass. So do the row's faded ends.
    static max_place_t at[MAX_AGENTS];
    int px = 0, content = 0;
    max_row_layout(now_ms, at, &px);
    for (int i = 0; i < n; i++) {
        content += at[i].w;
        if (fresh) rest(&r->looks[i].dot, seen(&at[i]) ? MAX_ONE : 0);
        else ease_to(&r->looks[i].dot, seen(&at[i]) ? MAX_ONE : 0, DOT_MS, MAX_EASE, now_ms);
    }
    const int32_t left = px > FADE_SLOP ? MAX_ONE : 0, right = px < content - ROW_W - FADE_SLOP ? MAX_ONE : 0;
    if (fresh) {
        rest(&r->fade_l, left);
        rest(&r->fade_r, right);
    } else {
        ease_to(&r->fade_l, left, FADE_MS, MAX_EASE, now_ms);
        ease_to(&r->fade_r, right, FADE_MS, MAX_EASE, now_ms);
    }
}

bool max_row_moving(uint32_t now_ms)
{
    const max_row_t *r = &max_m.row;
    if (!max_tween_done(&r->px, now_ms) || !max_tween_done(&r->fade_l, now_ms) || !max_tween_done(&r->fade_r, now_ms))
        return true;
    for (int i = 0; i < r->look_count; i++) {
        const max_look_t *l = &r->looks[i];
        const max_tween_t *parts[] = {&l->w, &l->sl, &l->words, &l->face, &l->dim, &l->ground, &l->panel, &l->dot};
        for (unsigned k = 0; k < sizeof parts / sizeof parts[0]; k++)
            if (!max_tween_done(parts[k], now_ms)) return true;
    }
    return false;
}

// ---- the finger ----

static void track(int x, uint32_t now_ms)
{
    max_row_t *r = &max_m.row;
    if (r->track_n == MAX_TRACK) {
        memmove(r->track_x, r->track_x + 1, (MAX_TRACK - 1) * sizeof r->track_x[0]);
        memmove(r->track_t, r->track_t + 1, (MAX_TRACK - 1) * sizeof r->track_t[0]);
        r->track_n--;
    }
    r->track_x[r->track_n] = (int16_t)x;
    r->track_t[r->track_n++] = now_ms;
}

// The scroll's speed as the finger lets go at now_ms, px/s: the finger's over its last moves within TRACK_MS of the
// newest, none older than a rest of STOPPED_MS, and nothing when it rested that long before the lift. A lift that is
// no fling (too slow, or too short a way in those moves) is a speed of 0.
static int fling(uint32_t now_ms)
{
    const max_row_t *r = &max_m.row;
    if (!r->track_n) return 0;
    const int last = r->track_n - 1;
    if (now_ms - r->track_t[last] > STOPPED_MS) return 0;
    int first = last;
    while (first > 0 && r->track_t[last] - r->track_t[first - 1] <= TRACK_MS &&
           r->track_t[first] - r->track_t[first - 1] <= STOPPED_MS)
        first--;
    const int dx = r->track_x[last] - r->track_x[first];
    const uint32_t dt = r->track_t[last] - r->track_t[first];
    if (!dt || iabs(dx) <= FLING_PX) return 0;
    const int v = (int)((int64_t)-dx * 1000 / (int32_t)dt);   // the scroll runs against the finger
    return iabs(v) > FLING_V ? v : 0;
}


void max_row_down(int x, uint32_t now_ms)
{
    max_row_t *r = &max_m.row;
    // The row's own ground: not the columns beside it, not the open agent (its drag is its own: V3 _Opening), not
    // under the form or the update screen.
    r->grab = r->drawn && (max_m.view == MAX_VIEW_OVERVIEW || max_m.view == MAX_VIEW_AGENT) && !max_form_open() &&
              max_m.update_pct < 0 && x >= ROW_X && x < ROW_X + ROW_W && !(x >= r->open_l && x < r->open_r);
    r->drag = false;
    r->track_n = 0;
    track(x, now_ms);
}

void max_row_move(int x, uint32_t now_ms)
{
    max_row_t *r = &max_m.row;
    track(x, now_ms);   // every move, the row's or not: Apps' cards fling by it too
    if (!r->grab) return;
    if (!r->drag) {
        if (iabs(x - max_m.down_x) <= MAX_TAP_SLOP) return;
        // It takes the row from where it is: the carry and any settle stop there, and the slop the finger went first is
        // not the row's (Flutter's DragStartBehavior.start).
        const int content = content_w(now_ms);
        const int px = scroll_at(now_ms, content);
        rest(&r->px, px);
        r->drag = true;
        r->drag_x = x;
        r->drag_px = px;
    }
    // Move by move, each held at the row's ends (ClampingScrollPhysics): a finger that went past an end and comes
    // back moves the row at once.
    r->drag_px = imax(0, imin(r->drag_px + r->drag_x - x, content_w(now_ms) - ROW_W));
    r->drag_x = x;
    max_m.dirty = true;
}

// Let go with this speed: no agent open, the row settles on a cell's edge, the nearest or, flung, the next one the way
// it went (V3 SnapPhysics), and row_first is that cell; open, it rests where it is.
static void settle(int v, uint32_t now_ms)
{
    max_row_t *r = &max_m.row;
    int row[MAX_AGENTS];
    const int n = row_of(row), px = scroll_at(now_ms, content_w(now_ms));
    r->drag = false;
    rest(&r->px, px);
    if (!r->open[0]) {
        const int side = v > 0 ? 1 : v < 0 ? -1 : 0, last = imax(0, n - MAX_CELLS);
        const int cell = imax(0, imin((2 * px + side * CELL_W + CELL_W) / (2 * CELL_W), last));
        max_m.row_first = r->first = cell;
        run(&r->px, cell * CELL_W, MAX_ROW_MS, MAX_EASE_ROW, now_ms);
    }
    max_m.dirty = true;
}

bool max_row_up(int x, uint32_t now_ms)
{
    max_row_t *r = &max_m.row;
    const bool dragged = r->drag;
    (void)x;
    if (dragged) settle(fling(now_ms), now_ms);
    r->grab = false;
    return dragged;
}

void max_row_cancel(void)
{
    const max_row_t *r = &max_m.row;
    if (r->drag) settle(0, r->track_t[r->track_n - 1]);   // a lost finger rests: no fling, from its last move
    max_m.row.grab = false;
}

// ---- Apps' and Inbox's cards ----

int max_strip_px(uint32_t now_ms)
{
    const max_strip_t *s = &max_m.strip;
    return imax(0, imin(s->drag ? s->drag_px : max_tween_at(&s->px, now_ms), s->end));
}

// Only where the last render drew this page's cards past the glass (Apps' or Inbox's), right of the header column, with
// nothing over them.
void max_strip_down(int x)
{
    max_strip_t *s = &max_m.strip;
    s->grab = s->drawn && max_m.view == s->view && s->end > 0 && !max_form_open() && max_m.update_pct < 0 &&
              x >= s->left;
    s->drag = false;
}

void max_strip_move(int x, uint32_t now_ms)
{
    max_strip_t *s = &max_m.strip;
    if (!s->grab) return;
    if (!s->drag) {
        if (iabs(x - max_m.down_x) <= MAX_TAP_SLOP) return;
        // From where they are (a settle stops there), and the slop the finger went first is not theirs.
        const int px = max_strip_px(now_ms);
        rest(&s->px, px);
        s->drag = true;
        s->drag_x = x;
        s->drag_px = px;
    }
    s->drag_px = imax(0, imin(s->drag_px + s->drag_x - x, s->end));   // held at the ends, as the row
    s->drag_x = x;
    max_m.dirty = true;
}

// Let go with this speed: the cards settle with a card's left edge on the cards' left edge, the nearest or, flung, the
// next one the way they went; at the far end, the last card's right edge on the glass's.
static void strip_settle(int v, uint32_t now_ms)
{
    max_strip_t *s = &max_m.strip;
    const int px = max_strip_px(now_ms);
    s->drag = false;
    rest(&s->px, px);
    if (s->step > 0) {
        const int side = v > 0 ? 1 : v < 0 ? -1 : 0, last = (s->end + s->step - 1) / s->step;
        const int card = imax(0, imin((2 * px + side * s->step + s->step) / (2 * s->step), last));
        run(&s->px, imin(card * s->step, s->end), MAX_ROW_MS, MAX_EASE_ROW, now_ms);
    }
    max_m.dirty = true;
}

bool max_strip_up(uint32_t now_ms)
{
    max_strip_t *s = &max_m.strip;
    const bool dragged = s->drag;
    if (dragged) strip_settle(fling(now_ms), now_ms);
    s->grab = false;
    return dragged;
}

void max_strip_cancel(void)
{
    const max_row_t *r = &max_m.row;
    if (max_m.strip.drag) strip_settle(0, r->track_t[r->track_n - 1]);
    max_m.strip.grab = false;
}
