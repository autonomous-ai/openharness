#include "../main/ui/habitat/needs.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(sizeof(ht_need_t) <= 448, "one row");   // 436 B before `once` carried its stamp (C7)
_Static_assert(sizeof(ht_needs_t) < 4096, "every row and the screen");
_Static_assert(sizeof(ht_need_texts_t) <= 2816, "the two whole texts and their lines");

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
// The screen from the bell, every page of it turned to, and back to that one.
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
static void sizes(void)
{
    // Past eight the dial holds eight, and says how many there are.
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
    assert(!ht_needs_open(&n, "a", true, 20000) && state("a") == HT_NEED_ASIDE);
    assert(ht_needs_open(&n, "a", false, 20000) && state("a") == HT_NEED_OPENED);   // the bell brings it

    // The bell opens any row, and then it has been seen. By itself only one that is ahead opens.
    start("aB");
    assert(!ht_needs_open(&n, "a", true, 11000) && state("a") == HT_NEED_BEHIND);
    assert(!ht_needs_open(&n, "c", false, 11000) && !ht_needs_open(&n, "", false, 11000) &&
           !ht_needs_open(&n, NULL, false, 11000));
    assert(ht_needs_open(&n, "a", false, 11000) && page_is("a") && state("b") == HT_NEED_AHEAD);
    start("A");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_aside(&n);
    assert(!ht_needs_due(&n, &quiet, false, 20000));
}
static void guards(void)
{
    start("bA");
    ht_needs_guard_t g = quiet;
    assert(ht_needs_due(&n, &g, false, 20000) == &n.row[1]);
    g.connected = false;
    assert(!ht_needs_due(&n, &g, false, 20000) && state("a") == HT_NEED_AHEAD);
    bool *each[] = {&g.updating, &g.booting, &g.voice, &g.question, &g.form, &g.draft, &g.selecting, &g.stopping,
                    &g.switching, &g.told, &g.finger};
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
    // The screen is up: what arrives raises the count, and pushes no page under the finger.
    assert(!ht_needs_due(&n, &quiet, true, 20000));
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
    // From the bell the person asked for it.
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
    for (unsigned i = 0; i < sizeof gone / sizeof gone[0]; i++) for (int bell = 0; bell < 2; bell++)
    for (int how = 0; how < HOWS; how++) {
        uint32_t at = gone[i];
        start(how == MAY_TAKE ? "AB" : "Ab");
        assert(ht_needs_open(&n, "a", !bell, at - 5000));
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
    // Two ahead: the oldest first, and the other once the screen has closed.
    start("AbC");
    assert(due_is("a", 20000));
    assert(ht_needs_open(&n, "a", true, 20000) && page_is("a"));
    assert(state("c") == HT_NEED_AHEAD && state("b") == HT_NEED_BEHIND);
    ht_needs_aside(&n);
    assert(due_is("c", 30000));
    assert(ht_needs_open(&n, "c", true, 30000) && page_is("c"));

    // Oldest first; past an end the page stays.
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

    // A row behind the bell, one that never had `take` or lost it, and one that was set aside come on the glass from the
    // bell alone (Diego, 2026-11-30: decisions 2 and 3): the screen closes, and nothing of them is changed.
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
    // The page whose Voice or Clarify is on its way goes to the next whatever that one is (decision 8), also to the one
    // before; not a page beside it, and not with the screen closed. Under a Voice that one is on nobody's glass: it is
    // left as it was until the words have reached.
    for (int kind = HT_NEED_VOICE; kind <= HT_NEED_CLARIFY; kind++) for (int aside = 0; aside < 2; aside++)
    for (int last = 0; last < 2; last++) {
        start(last ? "bAC" : "AbC");
        for (int i = 0; i < n.count; i++) if (aside && n.row[i].id[0] == 'b') n.row[i].state = HT_NEED_ASIDE;
        ht_needs_open(&n, "a", false, 20000);
        assert(ht_needs_send(&n, "a", (uint8_t)kind, kind == HT_NEED_VOICE ? "" : "r1", 20000));
        frame(last ? "b" : "bC", 21000);
        assert(page_is("b") && !n.sending[0]);
        assert(state("b") == (kind == HT_NEED_CLARIFY ? HT_NEED_OPENED : aside ? HT_NEED_ASIDE : HT_NEED_BEHIND));
        assert(ht_needs_seen(&n) == (kind == HT_NEED_CLARIFY) && page_is("b"));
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
    // Its words reached nobody: the page goes to one that has been on this screen, the next of those, else the nearest
    // before. One that may take the screen waits as any does. With none, none.
    static const struct { const char *rows, *seen, *after, *page; } unsent[] = {{"abc", "c", "bc", "c"}, {"cab", "c", "cb", "c"},
        {"abC", "", "bC", NULL}, {"ab", "", "b", NULL}, {"ab", "b", "b", "b"}, {"a", "", "", NULL}, {"abp", "p", "bp", "p"}};
    for (unsigned k = 0; k < sizeof unsent / sizeof unsent[0]; k++) {
        start(unsent[k].rows);
        ht_needs_open(&n, "a", false, 20000);
        for (int i = 0; i < n.count; i++) if (n.row[i].id[0] == unsent[k].seen[0]) n.row[i].state = HT_NEED_OPENED;
        assert(ht_needs_send(&n, "a", HT_NEED_VOICE, "", 20000));
        frame(unsent[k].after, 21000);
        assert(ht_needs_seen(&n) == !!unsent[k].page && closed() == !unsent[k].page);
        if (unsent[k].page) assert(page_is(unsent[k].page));
        if (!strcmp(unsent[k].after, "bC")) assert(due_is("c", 30000));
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
    // Set aside, the page is left as by a turn. What is said after that is there when the bell brings it back.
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
static void agents(void)
{
    ht_needs_forget(&n);
    assert(!ht_needs_agents(&n) && !ht_needs_of(&n, "x"));
    ht_need_t rows[4] = {row("a", "x", false), row("b", "y", true), row("c", "x", true), row("d", "x", false)};
    ht_needs_replace(&n, rows, 4, 4, 10000);
    assert(ht_needs_agents(&n) == 2);                                                 // an agent counts once
    assert(ht_needs_of(&n, "x") == &n.row[0] && ht_needs_of(&n, "y") == &n.row[1]);   // its oldest row
    assert(!ht_needs_of(&n, "z") && !ht_needs_of(&n, "") && !ht_needs_of(&n, NULL));
    ht_needs_open(&n, "a", false, 20000);
    ht_needs_aside(&n);
    assert(ht_needs_agents(&n) == 2);                                                 // set aside, it still asks
    ht_needs_replace(&n, rows + 2, 2, 2, 21000);
    assert(ht_needs_agents(&n) == 1 && !ht_needs_of(&n, "y") && ht_needs_of(&n, "x") == &n.row[0]);
    // Its oldest that waits on the person, where an older one proceeds; with those alone the oldest of them. It counts once.
    for (int i = 0; i < 3; i++) rows[i].act = 0;
    ht_needs_replace(&n, rows, 4, 4, 22000);
    assert(ht_needs_of(&n, "x") == &n.row[3] && ht_needs_of(&n, "y") == &n.row[1] && ht_needs_agents(&n) == 2);
    rows[2].kind = HT_NEED_WAIT;
    ht_needs_replace(&n, rows, 4, 4, 23000);
    assert(ht_needs_of(&n, "x") == &n.row[2] && ht_needs_agents(&n) == 2);
    rows[2].kind = HT_NEED_CARD;
    ht_needs_replace(&n, rows, 3, 3, 24000);
    assert(ht_needs_of(&n, "x") == &n.row[0] && ht_needs_agents(&n) == 2);
}
// D2 (Diego, 2026-12-02): at its agent's new turn, that agent's face lets its cards go. They stay rows, on the bell and on
// their pages. The mark is of the id, as where a row stands is: kept by every list that has it until the row rings again.
static void turn_started(void)
{
    ht_need_t rows[4] = {row("a", "x", false), row("b", "y", false), row("c", "x", false), row("d", "x", false)};
    rows[1].kind = HT_NEED_WAIT; rows[1].act = 0; snprintf(rows[1].agent, sizeof rows[1].agent, "x");
    rows[0].off = rows[2].off = true;   // whether its face shows it is never the frame's to say
    ht_needs_forget(&n);
    ht_needs_replace(&n, rows, 1, 1, 10000);
    assert(!n.row[0].off && ht_needs_of(&n, "x") == &n.row[0]);
    // Its cards go, not another agent's.
    ht_need_t other[2] = {rows[0], row("e", "y", false)};
    ht_needs_replace(&n, other, 2, 2, 11000);
    ht_needs_turn_started(&n, "x");
    assert(n.row[0].off && !n.row[1].off && !ht_needs_of(&n, "x") && ht_needs_of(&n, "y") == &n.row[1]);
    assert(n.count == 2 && ht_needs_agents(&n) == 2 && ht_needs_counts(&n, "x") && state("a") == HT_NEED_BEHIND);
    ht_needs_turn_started(&n, "z");
    ht_needs_turn_started(&n, NULL);
    assert(n.row[0].off && !n.row[1].off);
    // Kept by id in whatever order the list comes; a row new to it is on its face, and a wait is never let go.
    ht_need_t moved[3] = {rows[2], rows[1], rows[0]};
    moved[2].off = false;
    ht_needs_replace(&n, moved, 3, 3, 12000);
    assert(!n.row[0].off && !n.row[1].off && n.row[2].off && ht_needs_of(&n, "x") == &n.row[0]);
    ht_needs_turn_started(&n, "x");
    assert(n.row[0].off && !n.row[1].off && n.row[2].off && ht_needs_of(&n, "x") == &n.row[1]);
    // It rings again (the rouse at a turn's end, its person gone): on its face again, and after the ring too.
    moved[2].ring = true;
    assert(ht_needs_replace(&n, moved, 3, 3, 13000) && !n.row[2].off && n.row[0].off);
    moved[2].ring = false;
    ht_needs_replace(&n, moved, 3, 3, 14000);
    assert(!n.row[2].off && n.row[0].off);
    // Gone from a list and back, it is new; and a forget lets go of every mark.
    ht_needs_replace(&n, moved + 1, 2, 2, 15000);
    ht_needs_replace(&n, moved, 3, 3, 16000);
    assert(!n.row[0].off);
    ht_needs_turn_started(&n, "x");
    ht_needs_forget(&n);
    ht_needs_replace(&n, moved, 3, 3, 17000);
    assert(!n.row[0].off && !n.row[2].off && ht_needs_of(&n, "x") == &n.row[0]);
}
// C7 (Diego, 2026-12-02): a `once` row counts on the bell until a person saw its page here, and stays a row. That mark is
// of its id, as where it stands is: never the frame's, kept by every list that has the id, gone with the row or the session.
static void once(void)
{
    ht_need_t rows[4] = {row("a", "x", false), row("b", "x", false), row("c", "y", false), row("d", "x", false)};
    rows[0].once = rows[1].once = true;
    rows[0].seen = rows[1].seen = rows[2].seen = rows[3].seen = true;   // whether it was seen is never the frame's to say
    ht_needs_forget(&n);
    ht_needs_saw(&n);   // no page, nothing seen
    ht_needs_replace(&n, rows, 3, 3, 10000);
    assert(n.row[0].once && n.row[1].once && !n.row[2].once);
    assert(!n.row[0].seen && !n.row[1].seen && !n.row[2].seen);
    assert(ht_needs_agents(&n) == 2 && ht_needs_counts(&n, "x") && ht_needs_counts(&n, "y"));
    assert(!ht_needs_counts(&n, "z") && !ht_needs_counts(&n, ""));
    // Open on the glass is not seen: the caller says when a person was behind the page.
    ht_needs_open(&n, "a", false, 11000);
    assert(!n.row[0].seen && ht_needs_agents(&n) == 2);
    // Its agent's other unseen `once` row still counts.
    ht_needs_saw(&n);
    assert(n.row[0].seen && ht_needs_counts(&n, "x") && ht_needs_agents(&n) == 2);
    assert(ht_needs_turn(&n, 1));
    ht_needs_saw(&n);
    assert(!ht_needs_counts(&n, "x") && ht_needs_agents(&n) == 1);
    // The rows stay, and so does what the face asks with.
    assert(n.count == 3 && ht_needs_of(&n, "x") == &n.row[0]);
    // A row without it counts, seen or not.
    assert(ht_needs_turn(&n, 1));
    ht_needs_saw(&n);
    assert(n.row[2].seen && ht_needs_counts(&n, "y") && ht_needs_agents(&n) == 1);
    // Kept by id through every list, whatever order; the frame's `seen` is not taken.
    rows[0].seen = rows[1].seen = false;
    ht_need_t moved[3] = {rows[2], rows[1], rows[0]};
    ht_needs_replace(&n, moved, 3, 3, 12000);
    assert(n.row[1].seen && n.row[2].seen && !ht_needs_counts(&n, "x") && ht_needs_agents(&n) == 1);
    // Its agent's row without `once`: it counts again.
    ht_needs_replace(&n, rows, 4, 4, 13000);
    assert(ht_needs_counts(&n, "x") && ht_needs_agents(&n) == 2);
    ht_needs_replace(&n, rows, 3, 3, 14000);
    assert(!ht_needs_counts(&n, "x"));
    // The daemon sends it without `once` again: it counts as any row does, and with it again it is new (stamps()).
    rows[0].once = rows[1].once = false;
    ht_needs_replace(&n, rows, 3, 3, 15000);
    assert(ht_needs_counts(&n, "x") && ht_needs_agents(&n) == 2);
    rows[0].once = rows[1].once = true;
    ht_needs_replace(&n, rows, 3, 3, 16000);
    assert(!n.row[0].seen && !n.row[1].seen && ht_needs_counts(&n, "x"));
    ht_needs_open(&n, "a", false, 16500);
    ht_needs_saw(&n);
    assert(ht_needs_turn(&n, 1));
    ht_needs_saw(&n);
    ht_needs_aside(&n);
    assert(!ht_needs_counts(&n, "x"));
    // Gone and back, it is new; so is every row after a replug or a reboot.
    ht_needs_replace(&n, rows + 1, 2, 2, 17000);
    ht_needs_replace(&n, rows, 3, 3, 18000);
    assert(!n.row[0].seen && n.row[1].seen && ht_needs_counts(&n, "x"));
    ht_needs_forget(&n);
    ht_needs_replace(&n, rows, 3, 3, 19000);
    assert(!n.row[0].seen && !n.row[1].seen && !n.row[2].seen && ht_needs_agents(&n) == 2);
    // New again under its id, as a quiet card is when its turn ends with the person gone: its stamp is another, its frame
    // rings, and it counts until a person sees its page again.
    ht_needs_open(&n, "a", false, 20000);
    ht_needs_saw(&n);
    assert(ht_needs_turn(&n, 1));
    ht_needs_saw(&n);
    ht_needs_aside(&n);
    assert(!ht_needs_counts(&n, "x"));
    rows[0].ring = rows[0].take = true;
    rows[0].stamp = 21000;
    assert(ht_needs_replace(&n, rows, 3, 3, 21000));
    assert(!n.row[0].seen && n.row[1].seen && ht_needs_counts(&n, "x") && ht_needs_agents(&n) == 2);
    // Its page was on the glass, so it does not open by itself again, `take` or not: the bell is how it is found.
    assert(state("a") == HT_NEED_ASIDE && !ht_needs_due(&n, &quiet, false, 30000));
    rows[0].ring = false;
    ht_needs_replace(&n, rows, 3, 3, 22000);
    assert(!n.row[0].seen && ht_needs_counts(&n, "x"));
}
// Every row's page on the glass and seen, and the screen closed.
static void see_all(uint32_t now)
{
    assert(ht_needs_open(&n, n.row[0].id, false, now));
    ht_needs_saw(&n);
    while (ht_needs_turn(&n, 1)) ht_needs_saw(&n);
    ht_needs_aside(&n);
    for (int i = 0; i < n.count; i++) assert(n.row[i].seen);
}
// The PM's answer e (2026-12-02): `once` carries a stamp of the row's last newness, 0 if it was never new. What a person saw
// stays seen while the stamp is the one it had; another is a new need under the same id. A ring has no say: the one frame
// that rang may be lost on the cable, and every frame of the row has its stamp.
static void stamps(void)
{
    ht_need_t rows[2] = {row("a", "x", false), row("b", "y", false)};
    rows[0].once = rows[1].once = true;
    rows[0].stamp = 999999999999u;
    ht_needs_forget(&n);
    ht_needs_replace(&n, rows, 2, 2, 10000);
    see_all(11000);
    assert(!ht_needs_agents(&n));
    // The same stamps, 0 as well: still seen.
    ht_needs_replace(&n, rows, 2, 2, 12000);
    assert(n.row[0].seen && n.row[1].seen && !ht_needs_agents(&n));
    // Rung with the stamp it had: it beeps, and stays seen.
    rows[0].ring = true;
    assert(ht_needs_replace(&n, rows, 2, 2, 13000));
    assert(n.row[0].seen && !ht_needs_counts(&n, "x"));
    // New again, and the frame that rang was lost: the next one has the new stamp and no ring, and it counts.
    rows[0].ring = false;
    rows[0].stamp = 999999999998u;
    assert(!ht_needs_replace(&n, rows, 2, 2, 14000));
    assert(!n.row[0].seen && ht_needs_counts(&n, "x") && n.row[1].seen && ht_needs_agents(&n) == 1);
    ht_needs_replace(&n, rows, 2, 2, 15000);
    assert(!n.row[0].seen && ht_needs_agents(&n) == 1);   // and stays so until a person sees it
    // From 0, the stamp of a row never new, to any other.
    see_all(16000);
    rows[1].stamp = 1;
    ht_needs_replace(&n, rows, 2, 2, 17000);
    assert(n.row[0].seen && !n.row[1].seen && ht_needs_counts(&n, "y"));
    // Its `once` gone, then back with the stamp it had: neither is the row that was seen, so it counts.
    see_all(18000);
    rows[1].once = false;
    ht_needs_replace(&n, rows, 2, 2, 19000);
    assert(!n.row[1].seen && ht_needs_counts(&n, "y"));
    see_all(20000);
    rows[1].once = true;
    ht_needs_replace(&n, rows, 2, 2, 21000);
    assert(!n.row[1].seen && ht_needs_counts(&n, "y"));
    // A row with no `once` on either side, as every row of an older daemon: what was seen stays seen, and it counts.
    see_all(22000);
    rows[1].once = false;
    ht_needs_replace(&n, rows, 2, 2, 23000);
    see_all(24000);
    ht_needs_replace(&n, rows, 2, 2, 25000);
    assert(n.row[1].seen && ht_needs_counts(&n, "y") && !ht_needs_counts(&n, "x"));
    // Kept by id, in whatever order the list comes.
    ht_need_t moved[2] = {rows[1], rows[0]};
    ht_needs_replace(&n, moved, 2, 2, 26000);
    assert(!strcmp(n.row[1].id, "a") && n.row[1].seen && n.row[0].seen);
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
    assert(!n.count && !n.total && !ht_needs_page(&n) && !ht_needs_agents(&n) && !ht_needs_of(&n, "a"));
    assert(!n.sending[0] && !n.again[0] && !n.line_id[0] && !ht_needs_dead(&n, 20000, 20000));
    assert(!ht_needs_tick(&n, 200000) && !ht_needs_result(&n, "b", "r1", true, ""));
    // The next session's list is new here: what may take the screen is ahead, all else behind the bell.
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
    assert(slot("a") && slot("b") && !ht_need_texts_of(&t, "a") && !ht_need_texts_of(&t, "b"));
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
    assert(s && s->held && !strcmp(s->id, "a") && !strcmp(s->text, "the whole text") && ht_need_texts_of(&t, "a") == s);
    assert(ht_need_texts_tick(&t, 21000, asked) == 1 && !strcmp(asked[0], "b"));   // its retry stops
    assert(sync_at(true, 23000) == 1 && !strcmp(asked[0], "b"));                   // and it is not asked again
    // Another text for it is laid out again.
    s->lines = 5;
    assert(ht_need_texts_land(&t, "a", "again") == s && s->lines == 0 && !strcmp(s->text, "again"));
    // An answer no slot waits for, or one that does not fit, is dropped.
    assert(!ht_need_texts_land(&t, "c", "x") && !ht_need_texts_land(&t, "", "x"));
    // A text with nothing in it, as the caller cleans it, is dropped: the page keeps the row's line, not a blank.
    assert(!ht_need_texts_land(&t, "b", "") && !ht_need_texts_of(&t, "b"));
    static char big[HT_NEEDS_TEXT_BYTES + 1];
    memset(big, 'y', HT_NEEDS_TEXT_BYTES);
    assert(!ht_need_texts_land(&t, "b", big) && !ht_need_texts_of(&t, "b"));
    big[HT_NEEDS_TEXT_BYTES - 1] = 0;
    s = ht_need_texts_land(&t, "b", big);
    assert(s && ht_need_texts_of(&t, "b") == s && strlen(s->text) == HT_NEEDS_TEXT_BYTES - 1);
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
    ht_needs_scroll(&n, 0, 100, 20);
    assert(ht_needs_turn(&n, 1));
    ht_needs_scroll(&n, 0, 200, 20);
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
static void scroll_clamp(void)
{
    assert(ht_needs_scroll_end(0) == 0 && ht_needs_scroll_end(6) == 0 && ht_needs_scroll_end(7) == 43);
    assert(ht_needs_scroll_end(20) == 602);
    start("a");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_scroll(&n, 0, 700, 20);
    assert(scroll_of("a") == 602);
    ht_needs_scroll(&n, 0, -50, 20);
    assert(scroll_of("a") == 0);
    ht_needs_scroll(&n, 100, -50, 20);
    assert(scroll_of("a") == 50);
    ht_needs_scroll(&n, 0, 100, 6);   // six lines fit the window
    assert(scroll_of("a") == 0);
    start("");
    ht_needs_scroll(&n, 0, 100, 20);   // no page, nothing to scroll
    assert(!n.count);
}
static void scroll_settled(void)
{
    start("ab");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_scroll(&n, 0, 120, 20);
    assert(ht_needs_turn(&n, 1));
    assert(scroll_of("a") == 120);   // drawn at its own scroll while the pages slide
    ht_needs_settled(&n);
    assert(scroll_of("a") == 0);
    // Turned from and back before the pages settle: it keeps its place.
    ht_needs_scroll(&n, 0, 50, 20);   // b's
    assert(ht_needs_turn(&n, -1));
    ht_needs_scroll(&n, 0, 120, 20);
    assert(ht_needs_turn(&n, 1) && ht_needs_turn(&n, -1));
    ht_needs_settled(&n);
    assert(scroll_of("a") == 120 && scroll_of("b") == 0);
}
static void scroll_reset(void)
{
    start("ab");
    assert(ht_needs_open(&n, "a", false, 11000));
    ht_needs_scroll(&n, 0, 100, 20);
    assert(ht_needs_turn(&n, 1));
    ht_needs_scroll(&n, 0, 50, 20);
    ht_needs_scroll_reset(&n);
    assert(scroll_of("a") == 0 && scroll_of("b") == 0);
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
        assert(ht_needs_agents(&n) == n.count);   // one row an agent here
    }
}
int main(void)
{
    rows_as_sent();
    sizes();
    states();
    guards();
    dead_time();
    page_by_itself();
    order_and_pages();
    page_gone();
    sends();
    no_answer();
    sent_row_gone();
    lines();
    agents();
    turn_started();
    once();
    stamps();
    forgotten();
    texts_wanted();
    texts_one_ask();
    texts_land();
    texts_due();
    texts_forget();
    scroll_by_id();
    scroll_clamp();
    scroll_settled();
    scroll_reset();
    anything();
    printf("needs: PASS (states by id, twelve guards, 2 s and 0.7 s, pages, one send at a time, 80 s, two whole "
           "texts, scroll by id); row=%zu state=%zu texts=%zu bytes\n",
           sizeof(ht_need_t), sizeof(ht_needs_t), sizeof(ht_need_texts_t));
}
