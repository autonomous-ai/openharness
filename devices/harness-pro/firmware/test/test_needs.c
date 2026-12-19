#include "pod/needs.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(sizeof(ht_need_t) <= 528, "one row, a menu's three choices with it (#5326) and its age (#5735)");
_Static_assert(sizeof(ht_needs_t) < 4608, "every row and the screen");
_Static_assert(sizeof(ht_need_texts_t) <= 2400, "the two whole texts and their lines");

static ht_needs_t n;
static const ht_needs_guard_t quiet = {.connected = true};   // last touched at 0; these tests start at 10,000

static ht_need_t row(const char *id, const char *agent, bool take)
{
    ht_need_t r = {.act = HT_NEED_VOICE | HT_NEED_CLARIFY, .kind = HT_NEED_CARD, .take = take};
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    return r;
}
// The whole list, one letter a row and its agent; a capital has `take`, p and q proceed, w is a wait. "aBc" is a, b with
// take, c.
static bool frame(const char *letters, uint32_t now)
{
    static ht_need_t rows[12];
    int count = 0;
    for (; letters[count]; count++) {
        char id[2] = {(char)(letters[count] | 0x20), 0};
        rows[count] = row(id, id, letters[count] < 'a');
        if (id[0] >= 'p') rows[count].act = 0;
        if (id[0] == 'w') rows[count].kind = HT_NEED_WAIT;
    }
    return ht_needs_replace(&n, rows, count, count, now);
}
static int state(const char *id)
{
    for (int i = 0; i < n.count; i++) if (!strcmp(n.row[i].id, id)) return n.row[i].state;
    return -1;
}
static bool due_is(const char *id, uint32_t now)
{
    const ht_need_t *due = ht_needs_due(&n, &quiet, false, now);
    return due && !strcmp(due->id, id);
}
static bool page_is(const char *id)
{
    const ht_need_t *page = ht_needs_page(&n);
    return page && !strcmp(page->id, id);
}
static void start(const char *letters)
{
    ht_needs_forget(&n);
    frame(letters, 10000);
}
// The screen from Notices, every page of it turned to, and back to that one.
static void start_read(const char *letters, const char *id)
{
    start(letters);
    assert(ht_needs_open(&n, n.row[0].id, false, 11000));
    while (ht_needs_turn(&n, 1)) {}
    while (!page_is(id)) assert(ht_needs_turn(&n, -1));
}
// No page is on the glass: the caller closes the screen.
static bool closed(void)
{
    for (int i = 0; i < n.count; i++) if (n.row[i].state == HT_NEED_OPENED) return false;
    return true;
}

static void rows_as_sent(void)
{
    ht_needs_forget(&n);
    assert(!n.count && !ht_needs_page(&n) && !ht_needs_due(&n, &quiet, false, 10000));

    ht_need_t r[2] = {row("0a1b2c3d", "agent-1", true), row("w12345678", "agent-2", false)};
    snprintf(r[0].name, sizeof r[0].name, "fix login");
    memset(r[0].text, 'x', sizeof r[0].text - 1);   // full: 239 bytes, its last letter kept
    r[1].kind = HT_NEED_WAIT; r[1].act = 0;
    r[0].state = r[1].state = HT_NEED_OPENED;       // where a row stands here is never the frame's to say
    assert(!ht_needs_replace(&n, r, 2, 2, 10000));
    assert(n.count == 2 && n.total == 2);
    assert(!strcmp(n.row[0].name, "fix login") && strlen(n.row[0].text) == 239);
    assert(n.row[1].kind == HT_NEED_WAIT && !n.row[1].act);
    assert(state("0a1b2c3d") == HT_NEED_AHEAD && state("w12345678") == HT_NEED_BEHIND);

    // Some row rings, whichever it is, in that frame alone.
    r[1].ring = true;
    assert(ht_needs_replace(&n, r, 2, 2, 11000));
    r[1].ring = false; r[0].ring = true;
    assert(ht_needs_replace(&n, r, 2, 2, 12000));
    r[0].ring = false;
    assert(!ht_needs_replace(&n, r, 2, 2, 13000));

    assert(!ht_needs_replace(&n, NULL, 0, 0, 14000));
    assert(!n.count && !n.total && !ht_needs_page(&n) && !ht_needs_due(&n, &quiet, false, 20000));
}
// #5735: a row's age is its ageS when it first came plus this Pro's time since (got_ms). A known id keeps when it asked,
// whatever ageS a later frame says, its pair walked forward by the whole seconds since; a new id, or one back after it
// left, takes its own.
static void ages(void)
{
    ht_needs_forget(&n);
    ht_need_t r[2] = {row("a", "a", false), row("b", "b", false)};
    r[0].age_s = 240;
    r[0].got_ms = 77;   // never the frame's to say
    assert(!ht_needs_replace(&n, r, 1, 1, 10000));
    assert(n.row[0].age_s == 240 && n.row[0].got_ms == 10000);
    assert(ht_need_age_ms(&n.row[0], 10000) == 240000 && ht_need_age_ms(&n.row[0], 70500) == 300500);
    // A time read just before the row came (pro_app_tick reads the clock before it takes the lock): 0 since, not 49.7 days.
    assert(ht_need_age_ms(&n.row[0], 9990) == 240000 && ht_need_age_ms(&n.row[0], 0) == 240000);
    r[0].age_s = 300;   // the daemon's whole seconds, 60.5 s on: not taken, so 5m does not turn back to 4m
    r[1].age_s = 5;
    assert(!ht_needs_replace(&n, r, 2, 2, 70500));
    assert(n.row[0].age_s == 300 && n.row[0].got_ms == 70000 && n.row[1].age_s == 5 && n.row[1].got_ms == 70500);
    assert(ht_need_age_ms(&n.row[0], 70500) == 300500);   // to the ms as before the frame
    assert(!ht_needs_replace(&n, r, 2, 2, 69000));        // a frame whose time was read before the last one's: no step back
    assert(n.row[0].age_s == 300 && n.row[0].got_ms == 70000 && ht_need_age_ms(&n.row[0], 70500) == 300500);
    assert(!ht_needs_replace(&n, &r[1], 1, 1, 80000));   // a left the list; b 9.5 s on
    assert(n.row[0].age_s == 14 && n.row[0].got_ms == 79500 && ht_need_age_ms(&n.row[0], 80000) == 14500);
    assert(!ht_needs_replace(&n, r, 2, 2, 90000));        // and came back: asked anew
    assert(n.row[0].age_s == 300 && n.row[0].got_ms == 90000 && n.row[1].age_s == 24 && n.row[1].got_ms == 89500);

    // A day old when it came, then 50 days of frames, a frame every 7 h 13 min 1.5 s, on this Pro's clock, which wraps
    // on the way: past the 49.7 days 32 bits of ms hold, it reads to the ms.
    ht_needs_forget(&n);
    r[0].age_s = 86400;
    const uint32_t got = 0xFFFF0000u, step = 25981500u;
    assert(!ht_needs_replace(&n, r, 1, 1, got));
    uint64_t on = 0;
    for (; on + step <= 50ull * 86400000u; on += step) {
        const uint32_t now = got + (uint32_t)(on + step);
        assert(!ht_needs_replace(&n, r, 1, 1, now));
        assert(ht_need_age_ms(&n.row[0], now) == 86400000ull + on + step);
    }
    assert(on > 49ull * 86400000u && ht_need_age_ms(&n.row[0], got + (uint32_t)on + 1000u) == 86400000ull + on + 1000u);
    // A quiet link: the daemon sends no frame when only ages change. One frame, then the clock alone past a signed 32-bit
    // ms's 24.8 days, 26 and 27 days on: the whole time since, never the frame's age again. A clock read a few ms
    // before the frame still reads 0 since. A frame 30 days on walks the pair by its whole seconds.
    ht_needs_forget(&n);
    assert(!ht_needs_replace(&n, r, 1, 1, got));
    assert(ht_need_age_ms(&n.row[0], got + 26u * 86400000u) == 27ull * 86400000u);
    assert(ht_need_age_ms(&n.row[0], got + 27u * 86400000u) == 28ull * 86400000u);
    assert(ht_need_age_ms(&n.row[0], got - 5u) == 86400000u);
    // ht_since_ms's edge: a gap over UINT32_MAX - 60000 ms is a time up to a minute ahead and reads 0, 60,000 ms ahead
    // too; 60,001 ahead is that gap, 49.7 days less a minute, and counts in full.
    assert(ht_since_ms(1000u, 1000u) == 0 && ht_since_ms(1000u, 1001u) == 0 && ht_since_ms(1000u, 61000u) == 0);
    assert(ht_since_ms(1000u, 61001u) == UINT32_MAX - 60000u);
    assert(ht_since_ms(UINT32_MAX - 60000u, 0) == UINT32_MAX - 60000u && ht_since_ms(UINT32_MAX - 59999u, 0) == 0);
    assert(!ht_needs_replace(&n, r, 1, 1, got + 30u * 86400000u + 1500u));
    assert(n.row[0].age_s == 31u * 86400u + 1u && n.row[0].got_ms == got + 30u * 86400000u + 1000u);
    assert(ht_need_age_ms(&n.row[0], got + 30u * 86400000u + 1500u) == 31ull * 86400000u + 1500u);
    // 99 days from the daemon, then 49 days here in frames: the 99 days it says no more than, and the time since.
    r[0].age_s = 8553600;
    ht_needs_forget(&n);
    assert(!ht_needs_replace(&n, r, 1, 1, 5000));
    for (uint32_t d = 1; d <= 49; d++) assert(!ht_needs_replace(&n, r, 1, 1, 5000u + d * 86400000u + 300u));
    assert(n.row[0].age_s == 8553600 && ht_need_age_ms(&n.row[0], 5000u + 49u * 86400000u + 300u) == 8553600000ull + 300u);
}

static void sizes(void)
{
    // Past eight the Pro holds eight, and says how many there are.
    static ht_need_t rows[12];
    for (int i = 0; i < 12; i++) {
        char id[3] = {'r', (char)('a' + i), 0};
        rows[i] = row(id, id, false);
    }
    ht_needs_forget(&n);
    ht_needs_replace(&n, rows, 8, 12, 10000);
    assert(n.count == 8 && n.total == 12);
    assert(ht_needs_open(&n, "rh", false, 10000) && !ht_needs_turn(&n, 1));   // no page past the rows it holds
    ht_needs_replace(&n, rows, 12, 12, 10000);                                // more rows than it can hold
    assert(n.count == 8 && n.total == 12 && !strcmp(n.row[7].id, "rh"));
    ht_needs_replace(&n, rows, 3, 1, 10000);                                  // never "3/1"
    assert(n.count == 3 && n.total == 3);

    // A row twice in a frame is one row, the first: one page, and the copy neither rings nor takes the screen.
    ht_needs_forget(&n);
    ht_need_t twice[3] = {row("a", "one", false), row("a", "two", true), row("b", "one", false)};
    twice[1].ring = true;
    assert(!ht_needs_replace(&n, twice, 3, 3, 10000));
    assert(n.count == 2 && !strcmp(n.row[0].agent, "one") && !strcmp(n.row[1].id, "b") && state("a") == HT_NEED_BEHIND);
    // A row with no id can be neither opened nor answered.
    ht_need_t none[2] = {row("", "one", true), row("b", "one", false)};
    ht_needs_replace(&n, none, 2, 2, 10000);
    assert(n.count == 1 && !strcmp(n.row[0].id, "b"));
}
static void states(void)
{
    // `take` is withdrawn while the row waits behind a guard: the person came to the agent, so it opens over nobody.
    start("A");
    assert(due_is("a", 20000));
    frame("a", 11000);
    assert(state("a") == HT_NEED_BEHIND && !ht_needs_due(&n, &quiet, false, 20000));
    frame("A", 12000);   // and is given back as they leave
    assert(state("a") == HT_NEED_AHEAD && due_is("a", 20000));

    // A quiet row whose turn ended with the person gone is new at that moment.
    start("a");
    assert(!ht_needs_due(&n, &quiet, false, 20000));
    frame("A", 11000);
    assert(due_is("a", 20000));

    // An id opens by itself once, however often the list says `take`.
    start("A");
    assert(ht_needs_open(&n, "a", true, 11000) && state("a") == HT_NEED_OPENED && page_is("a"));
    frame("A", 12000);
    assert(state("a") == HT_NEED_OPENED && !ht_needs_due(&n, &quiet, false, 20000));
    ht_needs_aside(&n);
    assert(state("a") == HT_NEED_ASIDE && !ht_needs_due(&n, &quiet, false, 20000));
    frame("A", 13000);
    frame("a", 14000);
    frame("A", 15000);
    assert(state("a") == HT_NEED_ASIDE && !ht_needs_due(&n, &quiet, false, 20000));
    assert(ht_needs_open(&n, "a", false, 20000) && state("a") == HT_NEED_OPENED);   // Notices brings it

    // Notices opens any row. By itself only one that is ahead comes (ht_needs_due; over the rest screen,
    // due_over_the_rest).
    start("aB");
    assert(due_is("b", 11000) && state("a") == HT_NEED_BEHIND);
    assert(!ht_needs_open(&n, "c", false, 11000) && !ht_needs_open(&n, "", false, 11000) &&
           !ht_needs_open(&n, NULL, false, 11000));
    assert(ht_needs_open(&n, "a", false, 11000) && page_is("a") && state("b") == HT_NEED_AHEAD);
    start("A");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_aside(&n);
    assert(!ht_needs_due(&n, &quiet, false, 20000));
}
// The Pro's guards: the link, an update, Talk, a finger on the glass, a touch under 2 s old.
static void due_guards(void)
{
    start("bA");
    ht_needs_guard_t g = quiet;
    assert(ht_needs_due(&n, &g, false, 20000) == &n.row[1]);
    g.connected = false;
    assert(!ht_needs_due(&n, &g, false, 20000) && state("a") == HT_NEED_AHEAD);
    bool *each[] = {&g.updating, &g.voice, &g.finger};
    for (unsigned i = 0; i < sizeof each / sizeof each[0]; i++) {
        g = quiet;
        *each[i] = true;
        assert(!ht_needs_due(&n, &g, false, 20000) && state("a") == HT_NEED_AHEAD);   // it waits, it is not used up
        *each[i] = false;
        assert(ht_needs_due(&n, &g, false, 20000) == &n.row[1]);
    }
    // Two seconds since the last touch, across the clock's wrap.
    static const uint32_t touched[] = {30000, UINT32_MAX - 500, UINT32_MAX};
    for (unsigned i = 0; i < sizeof touched / sizeof touched[0]; i++) {
        g = quiet;
        g.last_touch = touched[i];
        assert(!ht_needs_due(&n, &g, false, touched[i]));
        assert(!ht_needs_due(&n, &g, false, touched[i] + 1999));
        assert(ht_needs_due(&n, &g, false, touched[i] + 2000) == &n.row[1]);
    }
    // The screen is up: what arrives pushes no page under the finger.
    assert(!ht_needs_due(&n, &quiet, true, 20000));
}
// Over the Pro's rest screen (g.rest, Diego 2026-12-17, #5553) any row that waits on the person comes by itself, in
// Notices or set aside alike, newest first; one that proceeds does not. The same guards hold it.
static void due_over_the_rest(void)
{
    ht_needs_guard_t g = quiet;
    g.rest = true;
    start("pab");   // p proceeds; a and b wait in Notices
    assert(!ht_needs_due(&n, &quiet, false, 20000));
    const ht_need_t *due = ht_needs_due(&n, &g, false, 20000);
    assert(due && !strcmp(due->id, "a"));
    assert(ht_needs_open(&n, "a", false, 20000));   // the person's, then set aside
    ht_needs_aside(&n);
    due = ht_needs_due(&n, &g, false, 30000);
    assert(state("a") == HT_NEED_ASIDE && due && !strcmp(due->id, "a"));   // set aside, it waits still
    start("pq");
    assert(!ht_needs_due(&n, &g, false, 20000));   // nothing waits on the person: the clock stays
    // The screen up, the link, the update, Talk, a finger, a touch under 2 s old.
    start("a");
    assert(!ht_needs_due(&n, &g, true, 20000));
    g.connected = false;
    assert(!ht_needs_due(&n, &g, false, 20000));
    bool *each[] = {&g.updating, &g.voice, &g.finger};
    for (unsigned i = 0; i < sizeof each / sizeof each[0]; i++) {
        g = quiet;
        g.rest = true;
        *each[i] = true;
        assert(!ht_needs_due(&n, &g, false, 20000));
    }
    g = quiet;
    g.rest = true;
    g.last_touch = 19000;
    assert(!ht_needs_due(&n, &g, false, 20999) && ht_needs_due(&n, &g, false, 21000) == &n.row[0]);
}
static void dead_time(void)
{
    static const uint32_t opened[] = {20000, UINT32_MAX - 300, 0};
    for (unsigned i = 0; i < sizeof opened / sizeof opened[0]; i++) {
        uint32_t at = opened[i];
        start("A");
        assert(ht_needs_open(&n, "a", true, at));
        assert(ht_needs_dead(&n, at, at));
        assert(ht_needs_dead(&n, at + 699, at + 699));
        assert(!ht_needs_dead(&n, at + 700, at + 700));
        // A contact is judged by where it began, however late it ends: before the screen, or in its first 0.7 s.
        assert(ht_needs_dead(&n, at - 1, at + 100));
        assert(ht_needs_dead(&n, at - 1, at + 5000));
        assert(ht_needs_dead(&n, at + 699, at + 5000));
        assert(!ht_needs_dead(&n, at + 700, at + 5000));
        // Left up for more than half the clock's range, it still takes a touch.
        assert(!ht_needs_dead(&n, at + 0x90000000u, at + 0x90000000u + 60));
    }
    // Brought by itself in Notices or set aside (the rest screen's, due_over_the_rest): the same 0.7 s.
    start("ab");
    assert(ht_needs_open(&n, "a", true, 20000) && state("a") == HT_NEED_OPENED && page_is("a"));
    assert(ht_needs_dead(&n, 20699, 20699) && !ht_needs_dead(&n, 20700, 20700));
    ht_needs_aside(&n);
    assert(ht_needs_open(&n, "a", true, 30000) && state("a") == HT_NEED_OPENED);
    assert(ht_needs_dead(&n, 30699, 30699) && !ht_needs_dead(&n, 30700, 30700));
    // From Notices the person asked for it.
    start("A");
    assert(ht_needs_open(&n, "a", false, 20000));
    assert(!ht_needs_dead(&n, 20000, 20000) && !ht_needs_dead(&n, 19000, 20001));
    // And asking for it again ends the dead time it had by itself.
    start("A");
    ht_needs_open(&n, "a", true, 20000);
    ht_needs_aside(&n);
    ht_needs_open(&n, "a", false, 20100);
    assert(!ht_needs_dead(&n, 20200, 20250));
}
// The open row goes and another stands in its place under the finger: that page came by itself, whoever opened the
// screen, so it takes no touch at first either. Across the clock's wrap.
static void page_by_itself(void)
{
    enum { MAY_TAKE, SEEN, CLARIFIED, HOWS };   // why the other row may stand there
    static const uint32_t gone[] = {30000, UINT32_MAX - 300, 0};
    for (unsigned i = 0; i < sizeof gone / sizeof gone[0]; i++) for (int asked = 0; asked < 2; asked++)
    for (int how = 0; how < HOWS; how++) {
        uint32_t at = gone[i];
        start(how == MAY_TAKE ? "AB" : "Ab");
        assert(ht_needs_open(&n, "a", !asked, at - 5000));
        if (how == SEEN) assert(ht_needs_turn(&n, 1) && ht_needs_turn(&n, -1));
        if (how == CLARIFIED) assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", at - 10));
        assert(!ht_needs_dead(&n, at - 10, at - 10));
        frame(how == MAY_TAKE ? "B" : "b", at);
        assert(page_is("b"));
        assert(ht_needs_dead(&n, at - 10, at + 100) && ht_needs_dead(&n, at - 10, at + 5000));   // begun on the page before
        assert(ht_needs_dead(&n, at, at) && ht_needs_dead(&n, at + 699, at + 699));
        assert(ht_needs_dead(&n, at + 699, at + 5000));
        assert(!ht_needs_dead(&n, at + 700, at + 700) && !ht_needs_dead(&n, at + 700, at + 5000));
        // From the last row to the one before it as well, and each time again.
        start("ABc");
        ht_needs_open(&n, "c", false, at - 5000);
        frame("AB", at);
        assert(page_is("b") && ht_needs_dead(&n, at + 699, at + 699) && !ht_needs_dead(&n, at + 700, at + 700));
        frame("A", at + 600);
        assert(page_is("a") && ht_needs_dead(&n, at + 1299, at + 1299) && !ht_needs_dead(&n, at + 1300, at + 1300));
        // The person asks for the screen again: nothing is left of it.
        ht_needs_aside(&n);
        ht_needs_open(&n, "a", false, at + 700);
        assert(!ht_needs_dead(&n, at + 750, at + 750));
    }
    // A page the person turned to takes a touch at once.
    start("abc");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_turn(&n, 1) && !ht_needs_dead(&n, 20001, 20001));
    frame("ac", 21000);
    assert(page_is("a") && ht_needs_dead(&n, 21001, 21001));
    assert(ht_needs_turn(&n, 1) && page_is("c") && !ht_needs_dead(&n, 21700, 21700));
    // The page that stays is the one under the finger: what comes, goes or moves beside it stops no touch.
    start("abc");
    ht_needs_open(&n, "b", false, 20000);
    frame("abcD", 21000);
    frame("bcd", 22000);
    frame("dbc", 23000);
    frame("b", 24000);
    assert(page_is("b") && !ht_needs_dead(&n, 23990, 24001) && !ht_needs_dead(&n, 24001, 24001));
    // With the screen closed, or with none that may stand there, no page came. An opening that came by itself runs its
    // own time out.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    ht_needs_aside(&n);
    frame("b", 21000);
    assert(!ht_needs_dead(&n, 21001, 21001));
    for (int others = 0; others < 2; others++) {
        start(others ? "ab" : "a");
        ht_needs_open(&n, "a", false, 20000);
        frame(others ? "b" : "", 21000);
        assert(closed() && !ht_needs_dead(&n, 21001, 21001));
    }
    start("Ab");
    ht_needs_open(&n, "a", true, 20000);
    frame("Abc", 20600);
    assert(ht_needs_dead(&n, 20699, 20699) && !ht_needs_dead(&n, 20700, 20700));
}
static void order_and_pages(void)
{
    // Two ahead: the first in the frame's order (the newest) first, and the other once the screen has closed.
    start("AbC");
    assert(due_is("a", 20000));
    assert(ht_needs_open(&n, "a", true, 20000) && page_is("a"));
    assert(state("c") == HT_NEED_AHEAD && state("b") == HT_NEED_BEHIND);
    ht_needs_aside(&n);
    assert(due_is("c", 30000));
    assert(ht_needs_open(&n, "c", true, 30000) && page_is("c"));

    // In the frame's order (the daemon sends the newest first); past an end the page stays.
    start("aBc");
    ht_needs_open(&n, "a", false, 20000);
    assert(!ht_needs_turn(&n, -1) && page_is("a"));
    assert(ht_needs_turn(&n, 1) && page_is("b") && state("b") == HT_NEED_OPENED);
    assert(ht_needs_turn(&n, 1) && page_is("c"));
    assert(!ht_needs_turn(&n, 1) && page_is("c"));
    assert(ht_needs_turn(&n, -1) && page_is("b"));
    // A page turned to has been seen: none of them comes up by itself once the screen closes.
    ht_needs_aside(&n);
    assert(state("a") == HT_NEED_ASIDE && state("b") == HT_NEED_ASIDE && state("c") == HT_NEED_ASIDE);
    assert(!ht_needs_due(&n, &quiet, false, 30000));
    start("");
    assert(!ht_needs_turn(&n, 1) && !ht_needs_turn(&n, -1));
    ht_needs_aside(&n);
    assert(!ht_needs_page(&n));

    // What arrives while a page is up leaves that page up, wherever the new row stands.
    start("B");
    ht_needs_open(&n, "b", true, 20000);
    frame("aBC", 21000);
    assert(page_is("b") && n.index == 1 && n.total == 3 && state("c") == HT_NEED_AHEAD);
}
static void page_gone(void)
{
    // The page of an open row that goes is another that has been on this screen's glass: the next of those, else the
    // nearest before; with none, none.
    start_read("abcd", "b");
    frame("acd", 21000);
    assert(page_is("c"));
    frame("ad", 22000);
    assert(page_is("d"));
    frame("a", 23000);
    assert(page_is("a"));
    frame("", 24000);
    assert(!ht_needs_page(&n));
    frame("E", 25000);
    assert(state("e") == HT_NEED_AHEAD && due_is("e", 30000));   // the screen closed with its last row

    // Several gone at once.
    start_read("abcde", "c");
    frame("ae", 21000);
    assert(page_is("e"));
    start_read("abcde", "c");
    frame("ab", 21000);
    assert(page_is("b"));
    start_read("abcde", "c");
    frame("de", 21000);
    assert(page_is("d"));
    // Or one that may take the screen, also one that came in that very frame.
    start("ab");
    ht_needs_open(&n, "b", false, 20000);
    frame("aC", 21000);
    assert(page_is("c"));
    // It is on the glass, so it is open: set aside there, it never comes back by itself.
    assert(state("c") == HT_NEED_OPENED);
    ht_needs_aside(&n);
    assert(state("c") == HT_NEED_ASIDE && !ht_needs_due(&n, &quiet, false, 30000));
    // The next of either kind, past those that are neither, else the nearest before.
    start("abCdE");
    ht_needs_open(&n, "a", false, 20000);
    frame("bCdE", 21000);
    assert(page_is("c") && state("b") == HT_NEED_BEHIND && state("e") == HT_NEED_AHEAD);
    start("AbcdE");
    ht_needs_open(&n, "c", false, 20000);
    frame("AbdE", 21000);
    assert(page_is("e"));
    start("ABcde");
    ht_needs_open(&n, "e", false, 20000);
    frame("ABcd", 21000);
    assert(page_is("b") && state("a") == HT_NEED_AHEAD);

    // A row that waits in Notices, one that never had `take` or lost it, and one that was set aside come on the glass
    // from Notices alone: the screen closes, and nothing of them is changed.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    frame("b", 21000);
    assert(closed() && state("b") == HT_NEED_BEHIND);
    start("AB");
    ht_needs_open(&n, "a", true, 20000);
    frame("b", 21000);   // the person came to its agent in that very frame
    assert(closed() && state("b") == HT_NEED_BEHIND);
    for (int last = 0; last < 2; last++) {
        start("B");
        ht_needs_open(&n, "b", true, 20000);
        ht_needs_aside(&n);
        frame(last ? "bA" : "Ab", 21000);
        assert(due_is("a", 30000) && ht_needs_open(&n, "a", true, 30000));
        frame(last ? "bC" : "Cb", 31000);
        assert(page_is("c"));
        frame("B", 32000);
        assert(closed() && state("b") == HT_NEED_ASIDE && !ht_needs_due(&n, &quiet, false, 40000));
        assert(ht_needs_open(&n, "b", false, 40000) && page_is("b"));
    }
    // The page whose Voice or Clarify is on its way goes to the next whatever that one is, also to the one before; not a
    // page beside it, and not with the screen closed. Under a Voice that one is on nobody's glass: it is left as it was
    // until the words have reached.
    for (int kind = HT_NEED_VOICE; kind <= HT_NEED_CLARIFY; kind++) for (int aside = 0; aside < 2; aside++)
    for (int last = 0; last < 2; last++) {
        start(last ? "bAC" : "AbC");
        for (int i = 0; i < n.count; i++) if (aside && n.row[i].id[0] == 'b') n.row[i].state = HT_NEED_ASIDE;
        ht_needs_open(&n, "a", false, 20000);
        assert(ht_needs_send(&n, "a", (uint8_t)kind, kind == HT_NEED_VOICE ? "" : "r1", 20000));
        frame(last ? "b" : "bC", 21000);
        assert(page_is("b") && !n.sending[0]);
        assert(state("b") == (kind == HT_NEED_CLARIFY ? HT_NEED_OPENED : aside ? HT_NEED_ASIDE : HT_NEED_BEHIND));
    }
    // Never to one that proceeds, also one that was turned to: with those alone left, none is open.
    static const struct { const char *rows, *after, *page; } sent[] = {{"apb", "pb", "b"}, {"apq", "pq", NULL},
        {"pa", "p", NULL}, {"bpaq", "bpq", "b"}, {"bpaqc", "bpqc", "c"}, {"pbaq", "pbq", "b"}};
    for (unsigned k = 0; k < sizeof sent / sizeof sent[0]; k++) for (int seen = 0; seen < 2; seen++) {
        start_read(sent[k].rows, "a");
        for (int i = 0; i < n.count; i++) if (!seen && n.row[i].id[0] != 'a') n.row[i].state = HT_NEED_BEHIND;
        assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
        frame(sent[k].after, 21000);
        if (sent[k].page) assert(page_is(sent[k].page) && state(sent[k].page) == HT_NEED_OPENED);
        else assert(closed() && state("p") == (seen ? HT_NEED_ASIDE : HT_NEED_BEHIND));
    }
    // A wait and a pane question have no buttons either, and wait on the person; so does a card that is answered in an app.
    for (int kind = HT_NEED_CARD; kind <= HT_NEED_PANE; kind++) {
        ht_need_t other = row("b", "b", false);
        start("a");
        ht_needs_open(&n, "a", false, 20000);
        assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
        other.kind = (uint8_t)kind;
        other.act = 0;
        if (kind == HT_NEED_CARD) snprintf(other.where, sizeof other.where, "Ghostty");
        ht_needs_replace(&n, &other, 1, 1, 21000);
        assert(page_is("b") && state("b") == HT_NEED_OPENED);
    }
    start_read("ab", "b");
    n.row[0].state = HT_NEED_ASIDE;
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
    frame("a", 21000);
    assert(closed() && state("a") == HT_NEED_ASIDE && !strcmp(n.sending, "a"));
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
    ht_needs_aside(&n);
    frame("b", 21000);
    assert(closed() && state("b") == HT_NEED_BEHIND);

    // With the screen closed nothing is shown by a row that goes, so a new one still opens by itself.
    start("aB");
    ht_needs_open(&n, "a", false, 20000);
    ht_needs_aside(&n);
    frame("B", 21000);
    assert(state("b") == HT_NEED_AHEAD && due_is("b", 30000));
    start("aB");
    frame("B", 21000);
    assert(state("b") == HT_NEED_AHEAD && due_is("b", 30000));

    // A row that stays keeps its page, whatever moves or goes before it.
    start("abc");
    ht_needs_open(&n, "c", false, 20000);
    frame("cab", 21000);
    assert(page_is("c") && n.index == 0);
    frame("c", 22000);
    assert(page_is("c") && n.index == 0);
}
// The ✕ clears a row (#5179): it leaves the list at once, and the page follows as after a Reply that reached the agent.
static void drop_hands_on(void)
{
    start("aB");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_drop(&n, "a", 21000));
    assert(page_is("b") && state("b") == HT_NEED_OPENED && n.count == 1 && n.total == 1);
    assert(n.by_itself && n.opened_ms == 21000);
    start("a");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_drop(&n, "a", 21000));
    assert(closed() && !ht_needs_page(&n) && n.count == 0 && n.total == 0);
    // The rows the Pro does not hold stay counted.
    ht_need_t held[2] = {row("a", "a", false), row("b", "b", false)};
    ht_needs_forget(&n);
    ht_needs_replace(&n, held, 2, 5, 10000);
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_drop(&n, "a", 21000) && n.total == 4 && n.count == 1);
    // A row that is not the page: the page stays where it is.
    start("aBc");
    ht_needs_open(&n, "c", false, 20000);
    assert(ht_needs_drop(&n, "a", 21000));
    assert(page_is("c") && n.index == 1 && state("c") == HT_NEED_OPENED && n.count == 2);

    // Once only: an id that is not there changes nothing.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    static ht_needs_t was;
    was = n;
    assert(!ht_needs_drop(&n, "c", 21000) && !ht_needs_drop(&n, "", 21000) && !ht_needs_drop(&n, NULL, 21000));
    assert(!memcmp(&was, &n, sizeof n));
    assert(ht_needs_drop(&n, "a", 21000));
    was = n;
    assert(!ht_needs_drop(&n, "a", 22000) && !memcmp(&was, &n, sizeof n));

    // Its send, its `Again` and its line go with it.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
    snprintf(n.again, sizeof n.again, "a");
    snprintf(n.line_id, sizeof n.line_id, "a");
    assert(ht_needs_drop(&n, "a", 21000));
    assert(!n.sending[0] && !n.again[0] && !n.line_id[0]);
    // Another row's are its own.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_send(&n, "b", HT_NEED_CLARIFY, "r1", 20000));
    snprintf(n.line_id, sizeof n.line_id, "b");
    assert(ht_needs_drop(&n, "a", 21000));
    assert(!strcmp(n.sending, "b") && !strcmp(n.line_id, "b"));

    // The after-send rule (the leader, 2026-12-11): a row that waits in Notices alone, or was set aside, follows too;
    // the row after first, else the one before. It is on the glass at once, also after a Voice.
    for (int aside = 0; aside < 2; aside++) {
        start("ab");
        if (aside) n.row[1].state = HT_NEED_ASIDE;
        ht_needs_open(&n, "a", false, 20000);
        assert(ht_needs_drop(&n, "a", 21000));
        assert(page_is("b") && state("b") == HT_NEED_OPENED && n.by_itself && n.opened_ms == 21000);
    }
    start("ba");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_drop(&n, "a", 21000) && page_is("b") && state("b") == HT_NEED_OPENED);
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_send(&n, "a", HT_NEED_VOICE, "", 20000));
    assert(ht_needs_drop(&n, "a", 21000) && page_is("b") && state("b") == HT_NEED_OPENED);
    // Never to one that proceeds, also one that was turned to: with those alone left, none is open.
    static const struct { const char *rows, *page; } sent[] = {{"apb", "b"}, {"apq", NULL}, {"pa", NULL},
        {"bpaq", "b"}, {"bpaqc", "c"}, {"pbaq", "b"}};
    for (unsigned k = 0; k < sizeof sent / sizeof sent[0]; k++) for (int seen = 0; seen < 2; seen++) {
        start_read(sent[k].rows, "a");
        for (int i = 0; i < n.count; i++) if (!seen && n.row[i].id[0] != 'a') n.row[i].state = HT_NEED_BEHIND;
        assert(ht_needs_drop(&n, "a", 21000) && state("a") < 0);
        if (sent[k].page) assert(page_is(sent[k].page) && state(sent[k].page) == HT_NEED_OPENED && n.by_itself);
        else assert(closed() && state("p") == (seen ? HT_NEED_ASIDE : HT_NEED_BEHIND) && ht_needs_page(&n));
    }
    // With the screen closed nothing opens: the page's row goes, and no other takes the glass.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    ht_needs_aside(&n);
    assert(ht_needs_drop(&n, "a", 21000) && closed() && state("b") == HT_NEED_BEHIND && page_is("b"));
}
static void sends(void)
{
    start("ab");
    // Only a row that is there, only by a button it has, and only a request the answer can bring back whole.
    assert(!ht_needs_send(&n, "c", HT_NEED_CLARIFY, "r1", 20000));
    assert(!ht_needs_send(&n, "", HT_NEED_CLARIFY, "r1", 20000));
    assert(!ht_needs_send(&n, "a", HT_NEED_CLARIFY, "", 20000));
    assert(!ht_needs_send(&n, "a", HT_NEED_CLARIFY, NULL, 20000));
    assert(!ht_needs_send(&n, "a", HT_NEED_CLARIFY, "123456789012345678901234", 20000));
    assert(!ht_needs_send(&n, "a", 0, "r1", 20000));
    n.row[0].act = HT_NEED_VOICE;
    assert(!ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
    n.row[0].act = 0;
    assert(!ht_needs_send(&n, "a", HT_NEED_VOICE, "", 20000));
    assert(!n.sending[0]);

    n.row[0].act = HT_NEED_VOICE | HT_NEED_CLARIFY;
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "12345678901234567890123", 20000));
    assert(!strcmp(n.sending, "a") && n.sending_kind == HT_NEED_CLARIFY);
    // One at a time over every page: both buttons are off while either sends.
    assert(!ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r2", 20001));
    assert(!ht_needs_send(&n, "a", HT_NEED_VOICE, "", 20001));
    assert(!ht_needs_send(&n, "b", HT_NEED_VOICE, "", 20001));
    // Its own answer alone ends it, and that one once.
    assert(!ht_needs_result(&n, "a", "r2", true, ""));
    assert(!ht_needs_result(&n, "b", "12345678901234567890123", true, ""));
    assert(!ht_needs_result(&n, NULL, NULL, true, NULL));
    assert(!strcmp(n.sending, "a"));
    assert(ht_needs_result(&n, "a", "12345678901234567890123", true, "Not a refusal."));
    assert(!n.sending[0] && !n.line_id[0]);
    assert(!ht_needs_result(&n, "a", "12345678901234567890123", true, ""));

    // Refused: the page says why, and the buttons are back.
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r3", 21000));
    assert(ht_needs_result(&n, "a", "r3", false, "Answered elsewhere."));
    assert(!n.sending[0] && !strcmp(n.line_id, "a") && !strcmp(n.line, "Answered elsewhere."));
    // The next press takes that line away. A Clarify is never refused in silence.
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r4", 22000) && !n.line_id[0]);
    assert(ht_needs_result(&n, "a", "r4", false, NULL) && !strcmp(n.line, "Not sent. Try again."));
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r5", 23000));
    assert(ht_needs_result(&n, "a", "r5", false, "") && !strcmp(n.line, "Not sent. Try again."));
    char lots[300];
    memset(lots, 'x', sizeof lots - 1);
    lots[sizeof lots - 1] = 0;
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r6", 24000));
    assert(ht_needs_result(&n, "a", "r6", false, lots) && strlen(n.line) == 119);

    // A Voice has no request, and its own screen says what went wrong: no line but one it is given.
    assert(ht_needs_send(&n, "b", HT_NEED_VOICE, NULL, 25000));
    assert(!strcmp(n.sending, "b") && n.sending_kind == HT_NEED_VOICE && !strcmp(n.line_id, "a"));
    assert(!ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r7", 25001));
    assert(ht_needs_result(&n, "b", NULL, false, NULL) && !n.sending[0] && !strcmp(n.line_id, "a"));
    assert(ht_needs_send(&n, "b", HT_NEED_VOICE, "", 26000));
    assert(ht_needs_result(&n, "b", "", false, "Not sent. Try again.") && !strcmp(n.line_id, "b"));
    assert(ht_needs_send(&n, "b", HT_NEED_VOICE, "", 27000));
    assert(ht_needs_result(&n, "b", "", true, NULL) && !n.sending[0] && !n.line_id[0]);
    assert(!ht_needs_result(&n, "b", "", false, "Late.") && !ht_needs_result(&n, "", "", false, "Nothing is sent."));
    assert(!n.line_id[0]);
}
static void no_answer(void)
{
    static const uint32_t pressed[] = {20000, UINT32_MAX - 40000};
    for (unsigned i = 0; i < sizeof pressed / sizeof pressed[0]; i++) {
        uint32_t at = pressed[i];
        start("ab");
        assert(!ht_needs_tick(&n, at));
        assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", at));
        assert(!ht_needs_tick(&n, at) && !ht_needs_tick(&n, at + 79999) && !strcmp(n.sending, "a") && !n.line_id[0]);
        assert(ht_needs_tick(&n, at + 80000));
        assert(!n.sending[0] && !strcmp(n.line_id, "a") && !strcmp(n.line, "No answer. Check your computer."));
        assert(!ht_needs_tick(&n, at + 80001));   // said once
        // A late answer moves nothing and says nothing: the rows say what came of it. Nor does it answer the next press.
        assert(!ht_needs_result(&n, "a", "r1", true, ""));
        assert(!ht_needs_result(&n, "a", "r1", false, "Still sending."));
        assert(!strcmp(n.line_id, "a") && !strcmp(n.line, "No answer. Check your computer."));
        assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r2", at + 81000));
        assert(!ht_needs_result(&n, "a", "r1", true, "") && !strcmp(n.sending, "a"));
        assert(!ht_needs_tick(&n, at + 81000 + 79999));   // a press has 80 s of its own
        assert(ht_needs_result(&n, "a", "r2", false, "Still sending.") && !strcmp(n.line, "Still sending."));
    }
    // The 80 s are Clarify's: a recording may last ten minutes, and its upload ends by itself.
    start("a");
    assert(ht_needs_send(&n, "a", HT_NEED_VOICE, "", 20000));
    assert(!ht_needs_tick(&n, 20000 + 80000) && !ht_needs_tick(&n, 20000 + 700000) && !strcmp(n.sending, "a"));
}
static void sent_row_gone(void)
{
    // The row goes in the frame before its answer: the next page is free at once, and the answer finds nothing to do.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
    frame("ab", 20500);
    assert(!strcmp(n.sending, "a") && !ht_needs_send(&n, "b", HT_NEED_VOICE, "", 20600));   // a list alone ends no send
    frame("b", 21000);
    assert(!n.sending[0] && page_is("b"));
    assert(!ht_needs_tick(&n, 200000) && !n.line_id[0]);
    assert(ht_needs_send(&n, "b", HT_NEED_CLARIFY, "r2", 21000));
    assert(!ht_needs_result(&n, "a", "r1", true, "") && !strcmp(n.sending, "b"));
    // With a next page and with none: whoever wants to know whose answer it is keeps that for itself. With that list lost
    // the answer is the send's.
    for (int none = 0; none < 2; none++) for (int lost = 0; lost < 2; lost++) {
        start(none ? "a" : "ab");
        ht_needs_open(&n, "a", false, 20000);
        assert(ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000));
        if (!lost) frame(none ? "" : "b", 21000);
        assert(!n.sending[0] == !lost && ht_needs_result(&n, "a", "r1", true, NULL) == lost && !n.sending[0]);
        assert(!ht_needs_result(&n, "a", "r1", true, NULL));
    }
    // So do its line and its `Again`: the same id coming back starts clean.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000);
    ht_needs_result(&n, "a", "r1", false, "Not sent. Try again.");
    snprintf(n.again, sizeof n.again, "a");
    frame("ab", 21000);
    assert(!strcmp(n.line_id, "a") && !strcmp(n.again, "a"));
    frame("b", 22000);
    assert(!n.line_id[0] && !n.again[0]);
}
static void lines(void)
{
    // `Again` and a line are of one page, until it turns.
    start("ab");
    ht_needs_open(&n, "a", false, 20000);
    snprintf(n.again, sizeof n.again, "a");
    ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", 20000);
    assert(!strcmp(n.again, "a"));
    ht_needs_result(&n, "a", "r1", false, "Not sent. Try again.");
    assert(!ht_needs_turn(&n, -1) && !strcmp(n.again, "a") && !strcmp(n.line_id, "a"));   // past the end nothing turned
    assert(ht_needs_turn(&n, 1) && !n.again[0] && !n.line_id[0]);
    // The page turned while it was on its way: the line waits on the page it is of, through a press on another.
    ht_needs_turn(&n, -1);
    ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r2", 21000);
    ht_needs_turn(&n, 1);
    assert(!strcmp(n.sending, "a") && page_is("b"));
    assert(ht_needs_result(&n, "a", "r2", false, "Still sending."));
    assert(page_is("b") && !strcmp(n.line_id, "a"));
    assert(ht_needs_send(&n, "b", HT_NEED_VOICE, "", 22000) && ht_needs_result(&n, "b", "", true, ""));
    assert(ht_needs_turn(&n, -1) && page_is("a") && !strcmp(n.line_id, "a") && !strcmp(n.line, "Still sending."));
    // Set aside, the page is left as by a turn. What is said after that is there when Notices brings it back.
    snprintf(n.again, sizeof n.again, "a");
    ht_needs_aside(&n);
    assert(!n.again[0] && !n.line_id[0]);
    ht_needs_open(&n, "a", false, 23000);
    ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r3", 23000);
    ht_needs_aside(&n);
    assert(!strcmp(n.sending, "a"));
    assert(ht_needs_tick(&n, 23000 + 80000) && state("a") == HT_NEED_ASIDE);
    assert(ht_needs_open(&n, "a", false, 110000) && !strcmp(n.line_id, "a"));
}
// The Pro's asking face shows the newest wait or pane row of that agent. A card never shows there, so the face keeps the
// agent's last recap; the card is in Notices and on its own page, as on the round dial (Diego, 2026-12-08).
static void of_newest_asking(void)
{
    ht_need_t rows[5] = {row("a", "x", false), row("b", "x", false), row("c", "y", false), row("d", "x", false),
        row("e", "x", false)};
    rows[1].kind = HT_NEED_WAIT; rows[1].act = 0;
    rows[2].kind = HT_NEED_PANE; rows[2].act = 0;
    rows[3].act = 0;   // a card that proceeds
    rows[4].kind = HT_NEED_PANE; rows[4].act = 0;
    ht_needs_forget(&n);
    assert(!ht_needs_of(&n, "x"));
    // Only cards, asking or proceeding: none.
    ht_needs_replace(&n, rows, 1, 1, 10000);
    assert(!ht_needs_of(&n, "x"));
    ht_need_t cards[2] = {rows[0], rows[3]};
    ht_needs_replace(&n, cards, 2, 2, 10500);
    assert(!ht_needs_of(&n, "x"));
    // A card ahead of a wait: the wait.
    ht_needs_replace(&n, rows, 2, 2, 11000);
    assert(ht_needs_of(&n, "x") == &n.row[1]);
    // An agent's two rows, newest first: the first.
    ht_need_t wait_pane[2] = {rows[1], rows[4]};
    ht_needs_replace(&n, wait_pane, 2, 2, 11500);
    assert(ht_needs_of(&n, "x") == &n.row[0]);
    ht_need_t pane_wait[2] = {rows[4], rows[1]};
    ht_needs_replace(&n, pane_wait, 2, 2, 12000);
    assert(ht_needs_of(&n, "x") == &n.row[0]);
    // Cards are skipped, a wait and a pane question count.
    ht_need_t proceeds_first[4] = {rows[3], rows[0], rows[2], rows[1]};
    ht_needs_replace(&n, proceeds_first, 4, 4, 12500);
    assert(ht_needs_of(&n, "x") == &n.row[3] && ht_needs_of(&n, "y") == &n.row[2]);
    // Nor of an agent with no row.
    ht_needs_replace(&n, rows, 5, 5, 15000);
    assert(!ht_needs_of(&n, "z") && !ht_needs_of(&n, "") && !ht_needs_of(&n, NULL));
    // Opened and set aside, it still asks.
    ht_needs_open(&n, "b", false, 16000);
    ht_needs_aside(&n);
    assert(ht_needs_of(&n, "x") == &n.row[1] && state("b") == HT_NEED_ASIDE);
}
static void forgotten(void)
{
    start("Ab");
    ht_needs_open(&n, "a", true, 20000);
    ht_needs_turn(&n, 1);
    ht_needs_send(&n, "b", HT_NEED_CLARIFY, "r1", 20000);
    snprintf(n.again, sizeof n.again, "a");
    snprintf(n.line_id, sizeof n.line_id, "a");
    ht_needs_forget(&n);
    assert(!n.count && !n.total && !ht_needs_page(&n) && !ht_needs_of(&n, "a"));
    assert(!n.sending[0] && !n.again[0] && !n.line_id[0] && !ht_needs_dead(&n, 20000, 20000));
    assert(!ht_needs_tick(&n, 200000) && !ht_needs_result(&n, "b", "r1", true, ""));
    // The next session's list is new here: what may take the screen is ahead, all else waits in Notices.
    frame("aB", 30000);
    assert(state("a") == HT_NEED_BEHIND && state("b") == HT_NEED_AHEAD);
}

static ht_need_texts_t t;
static char asked[2][16];
static int sync_at(bool shown, uint32_t now)
{
    return ht_need_texts_sync(&t, &n, shown, now, asked);
}
// The slot of that id, its text landed or not.
static const ht_need_text_t *slot(const char *id)
{
    for (int i = 0; i < 2; i++) if (t.slot[i].id[0] && !strcmp(t.slot[i].id, id)) return &t.slot[i];
    return NULL;
}
// A fresh list on the glass, its page `id`, and no whole text yet.
static void texts_start(const char *letters, const char *id)
{
    ht_need_texts_forget(&t);
    start(letters);
    assert(ht_needs_open(&n, id, false, 11000));
}
static void texts_wanted(void)
{
    // The page and the next, each a card.
    texts_start("abcw", "a");
    assert(sync_at(true, 20000) == 2 && !strcmp(asked[0], "a") && !strcmp(asked[1], "b"));
    assert(slot("a") && slot("b") && !slot("a")->held && !slot("b")->held);
    // Turned to c: a and b go, and w after it is a wait.
    assert(ht_needs_turn(&n, 2));
    assert(sync_at(true, 20100) == 1 && !strcmp(asked[0], "c"));
    assert(!slot("a") && !slot("b") && slot("c") && !slot("w"));
    // On the wait, the last page: nothing to hold.
    assert(ht_needs_turn(&n, 1));
    assert(sync_at(true, 20200) == 0 && !slot("c") && !slot("w"));
    // A wait's page holds the card after it.
    texts_start("wa", "w");
    assert(sync_at(true, 20000) == 1 && !strcmp(asked[0], "a"));
    // The last page has no next.
    texts_start("ab", "b");
    assert(sync_at(true, 20000) == 1 && !strcmp(asked[0], "b") && !slot("a"));
    // Not shown: none asked, both freed.
    texts_start("ab", "a");
    assert(sync_at(true, 20000) == 2);
    assert(sync_at(false, 20100) == 0 && !slot("a") && !slot("b"));
}
static void texts_one_ask(void)
{
    texts_start("ab", "a");
    assert(sync_at(true, 20000) == 2 && slot("a")->asks == 1);
    assert(sync_at(true, 20999) == 0);   // two syncs within 1 s ask once
    assert(ht_need_texts_tick(&t, 20999, asked) == 0);
    assert(ht_need_texts_tick(&t, 21000, asked) == 2 && !strcmp(asked[0], "a") && !strcmp(asked[1], "b"));
    assert(slot("a")->asks == 2 && slot("b")->asks == 2);
    assert(ht_need_texts_tick(&t, 22000, asked) == 0);   // none after that
    assert(ht_need_texts_tick(&t, 90000, asked) == 0);
    assert(sync_at(true, 21500) == 0);   // the retry is under 1 s old
    assert(sync_at(true, 22000) == 2 && slot("a")->asks == 1);   // the next sync asks again
    assert(ht_need_texts_tick(&t, 23000, asked) == 2);
}
static void texts_land(void)
{
    texts_start("ab", "a");
    assert(sync_at(true, 20000) == 2);
    ht_need_text_t *s = ht_need_texts_land(&t, "a", "the whole text");
    assert(s && s->held && !strcmp(s->id, "a") && !strcmp(s->text, "the whole text") && slot("a") == s);
    assert(ht_need_texts_tick(&t, 21000, asked) == 1 && !strcmp(asked[0], "b"));   // its retry stops
    assert(sync_at(true, 23000) == 1 && !strcmp(asked[0], "b"));                   // and it is not asked again
    // Another text for it is laid out again.
    s->lines = 5;
    assert(ht_need_texts_land(&t, "a", "again") == s && s->lines == 0 && !strcmp(s->text, "again"));
    // An answer no slot waits for, or one that does not fit, is dropped.
    assert(!ht_need_texts_land(&t, "c", "x") && !ht_need_texts_land(&t, "", "x"));
    // A text with nothing in it, as the caller cleans it, is dropped: the page keeps the row's line, not a blank.
    assert(!ht_need_texts_land(&t, "b", "") && !slot("b")->held);
    static char big[HT_NEEDS_TEXT_BYTES + 1];
    memset(big, 'y', HT_NEEDS_TEXT_BYTES);
    assert(!ht_need_texts_land(&t, "b", big) && !slot("b")->held);
    big[HT_NEEDS_TEXT_BYTES - 1] = 0;
    s = ht_need_texts_land(&t, "b", big);
    assert(s && s->held && slot("b") == s && strlen(s->text) == HT_NEEDS_TEXT_BYTES - 1);
}
static void texts_due(void)
{
    ht_need_texts_forget(&t);
    assert(ht_need_texts_due(&t, 0) == UINT32_MAX);
    texts_start("abc", "a");
    sync_at(true, 20000);
    assert(ht_need_texts_due(&t, 20000) == 1000 && ht_need_texts_due(&t, 20400) == 600);
    assert(ht_need_texts_due(&t, 21500) == 0);
    // Each slot's own time: b asked at 20,000, c at 20,500.
    assert(ht_needs_turn(&n, 1));
    assert(sync_at(true, 20500) == 1 && !strcmp(asked[0], "c"));
    assert(ht_need_texts_due(&t, 20600) == 400);
    assert(ht_need_texts_tick(&t, 21000, asked) == 1 && !strcmp(asked[0], "b"));
    assert(ht_need_texts_due(&t, 21000) == 500);
    ht_need_texts_land(&t, "c", "landed");
    assert(ht_need_texts_due(&t, 21000) == UINT32_MAX);   // a landed text and a second ask wait for nothing
    // Across the clock's wrap.
    texts_start("a", "a");
    sync_at(true, UINT32_MAX - 200);
    assert(ht_need_texts_due(&t, 100) == 699);
}
static void texts_forget(void)
{
    texts_start("ab", "a");
    assert(sync_at(true, 20000) == 2);
    assert(ht_need_texts_forget(&t));   // it freed some: the caller draws the page again
    assert(!slot("a") && !slot("b") && ht_need_texts_tick(&t, 21000, asked) == 0);
    assert(ht_need_texts_due(&t, 21000) == UINT32_MAX);
    // Free slots stay as they are: it writes nothing.
    memset(t.slot[0].text, 'z', 4);
    assert(!ht_need_texts_forget(&t));
    assert(!t.slot[0].id[0] && !t.slot[1].id[0] && t.slot[0].text[0] == 'z');
    // Opened again, asked again.
    assert(sync_at(true, 21000) == 2);
}
static int scroll_of(const char *id)
{
    for (int i = 0; i < n.count; i++) if (!strcmp(n.row[i].id, id)) return n.row[i].scroll;
    return -1;
}
static void scroll_by_id(void)
{
    start("abc");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_scroll(&n, 0, 100, 20, HT_NEEDS_WINDOW);
    assert(ht_needs_turn(&n, 1));
    ht_needs_scroll(&n, 0, 200, 20, HT_NEEDS_WINDOW);
    frame("cxba", 12000);
    assert(scroll_of("a") == 100 && scroll_of("b") == 200 && scroll_of("c") == 0 && scroll_of("x") == 0);
    assert(page_is("b"));
    // A row gone and back is new; and where a row's text stands is never the frame's to say.
    frame("cb", 13000);
    ht_need_t r[3] = {row("c", "c", false), row("b", "b", false), row("a", "a", false)};
    r[2].scroll = 77;
    ht_needs_replace(&n, r, 3, 3, 14000);
    assert(scroll_of("a") == 0 && scroll_of("b") == 200);
}
// 46 px a line; the window is 372 px, 326 px under the daemon's line (#5735: eight lines, seven under a line; the row
// under them is the age's).
static void scroll_clamp(void)
{
    assert(HT_NEEDS_WINDOW == 372 && HT_NEEDS_WINDOW_LINE == 326);
    assert(ht_needs_scroll_end(0, HT_NEEDS_WINDOW) == 0 && ht_needs_scroll_end(8, HT_NEEDS_WINDOW) == 0);
    assert(ht_needs_scroll_end(9, HT_NEEDS_WINDOW) == 42);
    assert(ht_needs_scroll_end(20, HT_NEEDS_WINDOW) == 548 && ht_needs_scroll_end(20, HT_NEEDS_WINDOW_LINE) == 594);
    assert(ht_needs_scroll_end(7, HT_NEEDS_WINDOW_LINE) == 0 && ht_needs_scroll_end(8, HT_NEEDS_WINDOW_LINE) == 42);
    start("a");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_scroll(&n, 0, 700, 20, HT_NEEDS_WINDOW);
    assert(scroll_of("a") == 548);
    ht_needs_scroll(&n, 0, -50, 20, HT_NEEDS_WINDOW);
    assert(scroll_of("a") == 0);
    ht_needs_scroll(&n, 100, -50, 20, HT_NEEDS_WINDOW);
    assert(scroll_of("a") == 50);
    ht_needs_scroll(&n, 0, 700, 20, HT_NEEDS_WINDOW_LINE);
    assert(scroll_of("a") == 594);
    ht_needs_scroll(&n, 0, 100, 8, HT_NEEDS_WINDOW);   // eight lines fit the window
    assert(scroll_of("a") == 0);
    start("");
    ht_needs_scroll(&n, 0, 100, 20, HT_NEEDS_WINDOW);   // no page, nothing to scroll
    assert(!n.count);
}
static void scroll_reset(void)
{
    start("ab");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_scroll(&n, 0, 100, 20, HT_NEEDS_WINDOW);
    assert(ht_needs_turn(&n, 1));
    ht_needs_scroll(&n, 0, 50, 20, HT_NEEDS_WINDOW);
    ht_needs_scroll_reset(&n);
    assert(scroll_of("a") == 0 && scroll_of("b") == 0);
}
// What the Pro's band counts: every row held that waits on the person and is not on the glass, and the first of them.
static void waiting(void)
{
    int f = 7;
    start("");
    assert(ht_needs_waiting(&n, &f) == 0 && f == -1);
    assert(ht_needs_waiting(&n, NULL) == 0);
    start("abc");
    assert(ht_needs_waiting(&n, &f) == 3 && f == 0);
    start("pab");   // a row that proceeds is not counted, even first
    assert(ht_needs_waiting(&n, &f) == 2 && f == 1);
    start("pq");
    assert(ht_needs_waiting(&n, &f) == 0 && f == -1);
    start("aBc");   // ahead counts as behind does
    assert(ht_needs_waiting(&n, &f) == 3 && f == 0);
    start("abc");
    assert(ht_needs_open(&n, "a", false, 11000));   // on the glass: not counted
    assert(ht_needs_waiting(&n, &f) == 2 && f == 1);
    ht_needs_aside(&n);                             // set aside: counted again
    assert(ht_needs_waiting(&n, &f) == 3 && f == 0);
    start("wab");
    assert(ht_needs_waiting(&n, &f) == 3 && f == 0);
    start("abcdefgh");
    assert(ht_needs_waiting(&n, &f) == 8 && f == 0);
}
// Claude Code's usage-limit menu (#5326): a pane row with act `m` and its three choices, as the daemon sends it.
static ht_need_t menu(const char *id)
{
    static const char *const labels[] = {"Stop and wait", "Wait, then continue at Dec 17 12:50 PM", "Upgrade"};
    ht_need_t r = row(id, id, false);
    r.kind = HT_NEED_PANE;
    r.act = HT_NEED_PICK;
    for (int i = 0; i < 3; i++) {
        r.opt[i].key = (uint8_t)i;
        snprintf(r.opt[i].label, sizeof r.opt[i].label, "%s", labels[i]);
    }
    r.opts = 3;
    snprintf(r.text, sizeof r.text, "Usage limit reached \xc2\xb7 Resets 15:40");
    return r;
}
// A pick is the dial's alone: nothing is sent on it. Send sends it, one at a time, until the next list, which answers it at
// once, taken or refused: the row's text says what came of it, and the row is picked anew.
static void picks(void)
{
    assert(!strcmp(ht_need_keys[HT_PICK_STOP], "stop") && !strcmp(ht_need_keys[HT_PICK_WAIT], "wait") &&
           !strcmp(ht_need_keys[HT_PICK_UPGRADE], "upgrade"));
    ht_need_t rows[2] = {menu("u1"), row("b", "b", false)};
    ht_needs_forget(&n);
    ht_needs_replace(&n, rows, 2, 2, 10000);
    // Only a choice a menu row has.
    assert(!ht_needs_pick(&n, "b", 0) && !ht_needs_pick(&n, "zz", 0) && !ht_needs_pick(&n, NULL, 0));
    assert(!ht_needs_pick(&n, "u1", -1) && !ht_needs_pick(&n, "u1", 3) && !n.row[0].pick);
    assert(!ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10000) && !n.sending[0]);   // no Send before a pick
    assert(ht_needs_pick(&n, "u1", 2) && n.row[0].pick == 3 && !n.sending[0]);
    assert(ht_needs_pick(&n, "u1", 1) && n.row[0].pick == 2);                       // another replaces it
    // A list that answers nothing keeps the pick by id, wherever the row moved.
    ht_need_t moved[2] = {rows[1], rows[0]};
    ht_needs_replace(&n, moved, 2, 2, 10100);
    assert(n.row[1].pick == 2 && !n.row[0].pick);
    // On its way: no second Send, no other send, no pick.
    assert(ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10200));
    assert(!strcmp(n.sending, "u1") && n.sending_kind == HT_NEED_PICK);
    assert(!ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10300) && !ht_needs_send(&n, "b", HT_NEED_VOICE, "", 10300));
    assert(!ht_needs_pick(&n, "u1", 0) && n.row[1].pick == 2);
    // The next list after its frame went ends it: Upgrade sent nothing, and stop or wait may still be sent.
    assert(!ht_needs_pick_sent(&n, "b", true) && ht_needs_pick_sent(&n, "u1", true));
    assert(!ht_needs_pick_sent(&n, "u1", true) && !strcmp(n.sending, "u1"));   // once
    moved[1] = menu("u1");
    snprintf(moved[1].text, sizeof moved[1].text, "Upgrade on your computer.");
    ht_needs_replace(&n, moved, 2, 2, 10400);
    assert(!n.sending[0] && !n.row[1].pick && !strcmp(n.row[1].text, "Upgrade on your computer.") && !n.line_id[0]);
    assert(!ht_needs_pick_sent(&n, "u1", false));   // nothing on its way
    assert(ht_needs_pick(&n, "u1", 0) && ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10500));
    assert(ht_needs_pick_sent(&n, "u1", true));
    snprintf(moved[1].text, sizeof moved[1].text, "Not sent: the menu closed on your computer.");
    ht_needs_replace(&n, moved, 2, 2, 10600);
    assert(!n.sending[0] && !strcmp(n.row[1].text, "Not sent: the menu closed on your computer."));
    // A send that did not go: nothing on its way, its pick kept for the next Send.
    assert(ht_needs_pick(&n, "u1", 1) && ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10700));
    assert(ht_needs_pick_sent(&n, "u1", false) && !n.sending[0] && n.row[1].pick == 2 && !n.line_id[0]);
    // The row with no menu now (its opts gone): no pick past what it has.
    ht_need_t plain[1] = {menu("u1")};
    plain[0].act = 0;
    plain[0].opts = 0;
    ht_needs_replace(&n, plain, 1, 1, 10800);
    assert(!n.row[0].pick && !ht_needs_pick(&n, "u1", 0));
    // Its row gone with the menu (the pick was typed): the send ends with it.
    ht_needs_replace(&n, rows, 2, 2, 10900);
    assert(ht_needs_pick(&n, "u1", 0) && ht_needs_send(&n, "u1", HT_NEED_PICK, "", 11000));
    ht_needs_replace(&n, rows + 1, 1, 1, 11100);
    assert(!n.sending[0] && n.count == 1);
}
// The list answers a Send at once; a lost one frees the buttons after 10 s, and the page says so.
static void pick_no_answer(void)
{
    ht_need_t u = menu("u1");
    ht_needs_forget(&n);
    ht_needs_replace(&n, &u, 1, 1, 10000);
    assert(ht_needs_pick(&n, "u1", 0) && ht_needs_send(&n, "u1", HT_NEED_PICK, "", 20000));
    assert(!ht_needs_tick(&n, 20000 + HT_NEEDS_PICK_MS - 1) && !strcmp(n.sending, "u1"));
    assert(ht_needs_tick(&n, 20000 + HT_NEEDS_PICK_MS));
    assert(!n.sending[0] && !strcmp(n.line_id, "u1") && !strcmp(n.line, "No answer. Check your computer."));
    assert(n.row[0].pick == 1 && ht_needs_send(&n, "u1", HT_NEED_PICK, "", 31000) && !n.line_id[0]);
    // The answer late, after the 10 s: its list words the row, and the line that said none came goes.
    assert(ht_needs_pick_sent(&n, "u1", true) && ht_needs_tick(&n, 31000 + HT_NEEDS_PICK_MS));
    assert(!strcmp(n.line_id, "u1"));
    snprintf(u.text, sizeof u.text, "Not sent: the menu closed on your computer.");
    ht_needs_replace(&n, &u, 1, 1, 42000);
    assert(!n.line_id[0] && !strcmp(n.row[0].text, "Not sent: the menu closed on your computer."));
    // A card's line (a Clarify's "No answer") stays over a list, as before.
    ht_need_t c = row("c", "c", false);
    c.act = HT_NEED_CLARIFY;
    ht_needs_forget(&n);
    ht_needs_replace(&n, &c, 1, 1, 50000);
    assert(ht_needs_send(&n, "c", HT_NEED_CLARIFY, "c-1", 50000) && ht_needs_tick(&n, 50000 + HT_NEEDS_CLARIFY_MS));
    ht_needs_replace(&n, &c, 1, 1, 50000 + HT_NEEDS_CLARIFY_MS + 1);
    assert(!strcmp(n.line_id, "c"));
}
// Review L1: a list that comes while the Send's frame waits on a busy link is not its answer: it keeps the pick and
// Sending, and a frame that then does not go says Not sent with the pick still there. After the frame went, the next
// list answers it.
static void pick_list_before_it_went(void)
{
    ht_need_t rows[2] = {menu("u1"), row("b", "b", false)};
    ht_needs_forget(&n);
    ht_needs_replace(&n, rows, 2, 2, 10000);
    assert(ht_needs_pick(&n, "u1", 1) && ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10100));
    snprintf(rows[1].text, sizeof rows[1].text, "Another row's news");
    ht_needs_replace(&n, rows, 2, 2, 10150);   // during the send's wait
    assert(!strcmp(n.sending, "u1") && n.row[0].pick == 2);
    assert(ht_needs_pick_sent(&n, "u1", false) && !n.sending[0] && n.row[0].pick == 2);
    // Sent, with a list in between: only the one after it went ends it.
    assert(ht_needs_send(&n, "u1", HT_NEED_PICK, "", 10200));
    ht_needs_replace(&n, rows, 2, 2, 10250);
    assert(!strcmp(n.sending, "u1") && n.row[0].pick == 2);
    assert(ht_needs_pick_sent(&n, "u1", true) && !strcmp(n.sending, "u1"));
    ht_needs_replace(&n, rows, 2, 2, 10300);
    assert(!n.sending[0] && !n.row[0].pick);
}
// Review L2: a pick is kept by its key across lists, wherever the choice moved; a list without that key drops it.
static void pick_by_key(void)
{
    ht_need_t u = menu("u1");
    ht_needs_forget(&n);
    ht_needs_replace(&n, &u, 1, 1, 10000);
    assert(ht_needs_pick(&n, "u1", 1) && n.row[0].pick == 2);   // wait
    ht_need_t moved = u;
    moved.opt[0] = u.opt[2];   // upgrade, stop, wait
    moved.opt[1] = u.opt[0];
    moved.opt[2] = u.opt[1];
    ht_needs_replace(&n, &moved, 1, 1, 10100);
    assert(n.row[0].pick == 3 && n.row[0].opt[n.row[0].pick - 1].key == HT_PICK_WAIT);
    ht_need_t fewer = u;
    fewer.opt[1] = u.opt[2];   // stop, upgrade: no wait
    fewer.opts = 2;
    ht_needs_replace(&n, &fewer, 1, 1, 10200);
    assert(!n.row[0].pick);
}
// Whatever comes in whatever order: an id opens by itself at most once while its row stays, the page is one of the rows,
// no row is there twice, and nothing is kept of a row that is gone. No list puts a page on the glass but in the place of
// one that went: one that may take the screen, or any after a Clarify. After a Voice it names one, and changes none.
static void anything(void)
{
    ht_needs_forget(&n);
    srand(7);
    bool opened[10] = {false}, voiced = false;
    uint32_t now = UINT32_MAX - 3000000;
    for (int step = 0; step < 200000; step++) {
        now += (uint32_t)(rand() % 900);
        int at = rand() % 10;
        char letter[2] = {(char)('a' + at), 0};
        switch (rand() % 8) {
        case 0: case 1: {
            char list[13];
            int count = rand() % 13;
            for (int i = 0; i < count; i++) list[i] = (char)((rand() % 2 ? 'a' : 'A') + rand() % 10);
            list[count] = 0;
            static ht_needs_t was;
            was = n;
            frame(list, now);
            voiced |= was.sending_kind == HT_NEED_VOICE && was.sending[0] && !strcmp(was.sending, ht_needs_page(&was)->id);
            for (int i = 0; i < n.count; i++) {
                const ht_need_t *page = ht_needs_page(&was);
                int before = -1;
                for (int j = 0; j < was.count; j++) if (!strcmp(was.row[j].id, n.row[i].id)) before = was.row[j].state;
                if (n.row[i].state != HT_NEED_OPENED || before == HT_NEED_OPENED) continue;
                assert(&n.row[i] == ht_needs_page(&n) && page && page->state == HT_NEED_OPENED && state(page->id) < 0);
                assert((was.sending_kind == HT_NEED_CLARIFY && !strcmp(was.sending, page->id)) || (n.row[i].take && before != HT_NEED_ASIDE));
            }
            for (int i = 0; i < 10; i++) {
                char id[2] = {(char)('a' + i), 0};
                opened[i] = opened[i] && state(id) >= 0;
            }
            break;
        }
        case 2: case 3: {
            const ht_need_t *due = ht_needs_due(&n, &quiet, false, now);
            if (!due) break;
            at = due->id[0] - 'a';
            assert(!opened[at]);
            assert(ht_needs_open(&n, due->id, true, now));
            opened[at] = true;
            break;
        }
        case 4: if (ht_needs_open(&n, letter, false, now)) opened[at] = true; break;
        case 5: ht_needs_turn(&n, rand() % 2 ? 1 : -1); break;
        case 6: ht_needs_aside(&n); break;
        default: {
            bool there = state(letter) >= 0;
            bool sent = ht_needs_send(&n, letter, rand() % 2 ? HT_NEED_VOICE : HT_NEED_CLARIFY, "r", now);
            assert(there || !sent);
            ht_needs_tick(&n, now);
            if (rand() % 2) ht_needs_result(&n, letter, rand() % 2 ? "r" : "", rand() % 2, "line");
        }
        }
        assert(n.count >= 0 && n.count <= HT_NEEDS_MAX && n.total >= n.count);
        assert(n.count ? n.index >= 0 && n.index < n.count && ht_needs_page(&n) == &n.row[n.index] : !ht_needs_page(&n));
        if (closed() || ht_needs_page(&n)->state == HT_NEED_OPENED) voiced = false;
        else assert(voiced);
        for (int i = 0; i < n.count; i++) for (int j = 0; j < i; j++) assert(strcmp(n.row[i].id, n.row[j].id));
        assert(!n.sending[0] || state(n.sending) >= 0);
        assert(!n.line_id[0] || state(n.line_id) >= 0);
    }
}
int main(void)
{
    rows_as_sent();
    ages();
    sizes();
    states();
    due_guards();
    due_over_the_rest();
    dead_time();
    page_by_itself();
    order_and_pages();
    page_gone();
    drop_hands_on();
    sends();
    no_answer();
    sent_row_gone();
    lines();
    of_newest_asking();
    forgotten();
    texts_wanted();
    texts_one_ask();
    texts_land();
    texts_due();
    texts_forget();
    scroll_by_id();
    scroll_clamp();
    scroll_reset();
    waiting();
    picks();
    pick_no_answer();
    pick_list_before_it_went();
    pick_by_key();
    anything();
    printf("needs: PASS (states by id, the guards, 2 s and 0.7 s, pages, one send at a time, 80 s, two whole texts, "
           "scroll by id in 372 and 326 px, a menu's pick and Send, ages walked on by each frame); row=%zu state=%zu texts=%zu bytes\n",
           sizeof(ht_need_t), sizeof(ht_needs_t), sizeof(ht_need_texts_t));
}
