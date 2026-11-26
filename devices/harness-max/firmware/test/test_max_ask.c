// Answering from the bar (max_ui_ask.c): how a question is answered (its path), the reviewed path's read and receipt,
// the plain answer's words, the outbox, and what ends a question.
#include "max_test.h"

static const char *const ABC[] = {"a", "b", "c"};
static const char *const ABCD[] = {"a", "b", "c", "d"};
static const char *const ABCDE[] = {"a", "b", "c", "d", "e"};
static max_out_t OUT[MAX_OUTBOX];
static max_answer_t ANSWER;

static int take(uint32_t now) { return max_ui_take(OUT, MAX_OUTBOX, &ANSWER, now); }
static max_ask_t *ask(const char *id) { return max_ask_of(id); }
static bool hit(const char *id, max_hit_kind_t kind, int arg, uint32_t now) { return max_ask_hit(max_find(id), kind, arg, now); }

static const pro_ask_item_t DB = {"db", "Which database?", {"Dev", "Staging"}, 2, false, true};
static const pro_ask_item_t DEPLOY = {"perm", "Approve Bash command: npm run deploy:staging", {"Yes", "No"}, 2, false,
                                      true};
static const pro_ask_item_t TWO[] = {{"db", "Which database?", {"Dev", "Staging"}, 2, false, true},
                                     {"checks", "Which checks?", {"Lint", "Types", "Tests"}, 3, true, true}};

// The reviewed path up to its card: asked, read, and the state back with token "tok".
static void reviewed(const char *id, const pro_ask_item_t *items, int n, uint32_t now)
{
    CHECK(max_ui_question(id, "toolu_1", items[0].q, items, n, false, true, now));
    CHECK(take(now) == 1 && OUT[0].kind == MAX_OUT_READ);
    CHECK(max_ui_question_state(id, OUT[0].fetch, true, "toolu_1", "tok", false, NULL, items, n, now));
    CHECK(ask(id)->phase == MAX_ASK_READY);
}

static void test_permission_words(void)
{
    // questionPane.ts APPROVE_RE on the first option, REJECT_RE on any: whole words, any case.
    static const char *const yes[] = {"Yes", "yes, and don't ask again", "Allow", "APPROVE", "Accept", "Proceed",
                                      "Run it", "Continue"};
    static const char *const no_yes[] = {"Yesterday", "Running", "", "Sure"};
    for (unsigned i = 0; i < sizeof yes / sizeof yes[0]; i++) CHECK(max_option_approves(yes[i]));
    for (unsigned i = 0; i < sizeof no_yes / sizeof no_yes[0]; i++) CHECK(!max_option_approves(no_yes[i]));
    static const char *const no[] = {"No", "No, and tell Claude what to do differently", "Reject", "deny", "Decline",
                                     "Cancel", "Skip", "Don't", "dont", "Stop", "Tell Claude what to change"};
    static const char *const no_no[] = {"Nothing", "Notes", "Tell me more", "Stopwatch", "Yes"};
    for (unsigned i = 0; i < sizeof no / sizeof no[0]; i++) CHECK(max_option_rejects(no[i]));
    for (unsigned i = 0; i < sizeof no_no / sizeof no_no[0]; i++) CHECK(!max_option_rejects(no_no[i]));
    CHECK(!max_option_approves(NULL) && !max_option_rejects(NULL));
}

static void test_paths(void)
{
    linked(ABC, 3);
    // The daemon offers question.review: read the question whole first.
    CHECK(max_ui_question("a", "toolu_1", "Which database?", &DB, 1, false, true, 0));
    CHECK(ask("a")->path == MAX_PATH_REVIEWED && ask("a")->phase == MAX_ASK_READING && max_find("a")->state == MAX_ASKING);
    // Without it: a plain answer, when every key and option came whole.
    CHECK(max_ui_question("b", "toolu_2", "Which database?", &DB, 1, false, false, 0));
    CHECK(ask("b")->path == MAX_PATH_PLAIN && ask("b")->phase == MAX_ASK_READY);
    pro_ask_item_t cut = DB;
    cut.whole = false;
    CHECK(max_ui_question("b", "toolu_3", "Which database?", &cut, 1, false, false, 0));
    CHECK(ask("b")->path == MAX_PATH_NONE);
    pro_ask_item_t keyless = DB;
    keyless.key = NULL;   // too long to echo
    CHECK(max_ui_question("b", "toolu_4", "Which database?", &keyless, 1, false, false, 0));
    CHECK(ask("b")->path == MAX_PATH_NONE);
    // With question.review every question is read first, the daemon's summary frame (no questions) and one with no
    // request (the read names it) too. Without it, those are the computer's.
    CHECK(max_ui_question("c", "toolu_5", "Proceed?", NULL, 0, false, true, 0));
    CHECK(ask("c")->path == MAX_PATH_REVIEWED && ask("c")->phase == MAX_ASK_READING);
    CHECK(max_ui_question("c", NULL, "Proceed?", &DB, 1, false, true, 0));
    CHECK(ask("c")->path == MAX_PATH_REVIEWED && ask("c")->request[0] == 0);
    CHECK(max_ui_question("c", "toolu_5", "Proceed?", NULL, 0, false, false, 0) && ask("c")->path == MAX_PATH_NONE);
    CHECK(max_ui_question("c", NULL, "Proceed?", &DB, 1, false, false, 0) && ask("c")->path == MAX_PATH_NONE);
    // Shown only: answered in the agent's own app, named by its one option.
    static const pro_ask_item_t shown = {"shown", "Allow Edit of src/auth/session.ts?", {"In Orca"}, 1, false, true};
    CHECK(max_ui_question("c", "shown:toolu_6", shown.q, &shown, 1, true, true, 0));
    CHECK(ask("c")->path == MAX_PATH_SHOWN && !strcmp(ask("c")->app, "Orca") && ask("c")->permission);
    CHECK(max_m.out_count == 0 && take(0) == 1 && !strcmp(OUT[0].agent, "a"));   // the clock reads: a's only
    // The permission mark is the daemon's, kept on its summary frame: the read brings the yes and the no.
    CHECK(max_ui_question("b", "toolu_7", DEPLOY.q, &DEPLOY, 1, true, false, 0) && ask("b")->permission);
    CHECK(max_ui_question("b", "toolu_8", DEPLOY.q, NULL, 0, true, false, 0) && ask("b")->permission);
    CHECK(max_ui_question("b", "toolu_9", DEPLOY.q, &DEPLOY, 1, false, false, 0) && !ask("b")->permission);
    // The same question again is no change. One of an agent not on the roster that rings gets its card, its agent a
    // guest on the ring; a quiet one gets none (it waits for its agent).
    CHECK(!max_ui_question("b", "toolu_9", DEPLOY.q, &DEPLOY, 1, false, false, 10));
    CHECK(max_ui_question("zz", "toolu_1", DEPLOY.q, &DEPLOY, 1, false, false, 10) && ask("zz"));
    CHECK(ask("zz")->path == MAX_PATH_PLAIN && max_find("zz")->guest);
    CHECK(max_ui_question_quiet("zy", "toolu_1", DEPLOY.q, &DEPLOY, 1, false, false, 10) && !ask("zy"));
}

static void test_reads(void)
{
    linked(ABC, 3);
    CHECK(max_ui_question("a", "toolu_1", "Which database?", &DB, 1, false, true, 1000));
    CHECK(max_ask_wake(1000, MAX_WAKE_MS) == 1);   // the read is due now
    CHECK(take(1000) == 1 && OUT[0].kind == MAX_OUT_READ && !strcmp(OUT[0].agent, "a") && !strcmp(OUT[0].fetch, "q1"));
    CHECK(take(1000 + MAX_READ_MS - 1) == 0);
    CHECK(max_ask_wake(1000, MAX_WAKE_MS) == MAX_READ_MS);
    // No reply: read again, three times in all, then the card says so.
    CHECK(take(1000 + MAX_READ_MS) == 1 && !strcmp(OUT[0].fetch, "q1"));
    CHECK(take(1000 + 2 * MAX_READ_MS) == 1);
    CHECK(take(1000 + 3 * MAX_READ_MS) == 0);
    CHECK(ask("a")->phase == MAX_ASK_FAILED && !strcmp(ask("a")->note, "No reply. Check Harness on your computer."));
    CHECK(max_ui_tick(1000 + 3 * MAX_READ_MS));
    // A late state for that read is not taken; Reload reads again under a new name.
    CHECK(!max_ui_question_state("a", "q1", true, "toolu_1", "tok", false, NULL, &DB, 1, 9000));
    CHECK(hit("a", MAX_HIT_RELOAD, 0, 9000) && ask("a")->phase == MAX_ASK_READING);
    CHECK(take(9000) == 1 && !strcmp(OUT[0].fetch, "q2"));
    // A state for another read, or another agent, is not this card's.
    CHECK(!max_ui_question_state("a", "q1", true, "toolu_1", "tok", false, NULL, &DB, 1, 9000));
    CHECK(!max_ui_question_state("b", "q2", true, "toolu_1", "tok", false, NULL, &DB, 1, 9000));
    // The daemon's own copy replaces the one the question carried.
    CHECK(max_ui_question_state("a", "q2", true, "toolu_1", "tok", false, NULL, TWO, 2, 9000));
    CHECK(ask("a")->phase == MAX_ASK_READY && ask("a")->count == 2 && !strcmp(ask("a")->token, "tok"));
    CHECK(!strcmp(ask("a")->items[1].options[2], "Tests"));
    // The daemon's refusal is the card's words; a state with nothing to answer, ours.
    max_ui_question("b", "toolu_2", "Which database?", &DB, 1, false, true, 0);
    take(0);
    CHECK(max_ui_question_state("b", ask("b")->fetch, false, NULL, NULL, false, "Question changed.", NULL, 0, 0));
    CHECK(ask("b")->phase == MAX_ASK_FAILED && !strcmp(ask("b")->note, "Question changed."));
    // Answered already: shown as sent, never sent again.
    hit("b", MAX_HIT_RELOAD, 0, 0);
    take(0);
    CHECK(max_ui_question_state("b", ask("b")->fetch, true, "toolu_2", "tok", true, NULL, &DB, 1, 0));
    CHECK(ask("b")->phase == MAX_ASK_SENT && !strcmp(ask("b")->note, "An answer was already sent. Check the terminal."));
    CHECK(!hit("b", MAX_HIT_OPTION, 0, 0) && !hit("b", MAX_HIT_RELOAD, 0, 0));
}

// Today's daemon sends a question as its summary (cableSession.ts giveQuestion: the first question's words, no key, no
// options). With question.review it is read whole first and its options are question.state's; read, a question the
// daemon holds as its summary alone has none, and the computer answers it, in its words. Without question.review only
// the computer answers it.
static void test_summary_frames(void)
{
    linked(ABC, 3);
    CHECK(max_ui_question("a", "toolu_1", "Which database?", NULL, 0, false, true, 0));
    const max_ask_t *k = ask("a");
    CHECK(k->path == MAX_PATH_REVIEWED && k->phase == MAX_ASK_READING && max_takes_answers(max_find("a")));
    // While it is read the card has its words and nothing to press.
    CHECK(k->count == 1 && !strcmp(k->items[0].q, "Which database?") && k->items[0].option_count == 0);
    CHECK(!hit("a", MAX_HIT_OPTION, 0, 0));
    CHECK(take(0) == 1 && OUT[0].kind == MAX_OUT_READ && !strcmp(OUT[0].agent, "a"));
    CHECK(max_ui_question_state("a", OUT[0].fetch, true, "toolu_1", "tok", false, NULL, &DB, 1, 0));
    CHECK(k->phase == MAX_ASK_READY && k->items[0].option_count == 2 && hit("a", MAX_HIT_OPTION, 1, 0));
    CHECK(take(0) == 1 && OUT[0].kind == MAX_OUT_REVIEWED && OUT[0].choices[0] == 2 && !strcmp(OUT[0].token, "tok"));
    // Its summary alone: ok, no questions. On the computer, in the words it came with; nothing to press or reload.
    CHECK(max_ui_question("b", "toolu_2", "Approve the plan?", NULL, 0, false, true, 0));
    take(0);
    CHECK(max_ui_question_state("b", ask("b")->fetch, true, "toolu_2", "tok", false, NULL, NULL, 0, 0));
    CHECK(ask("b")->path == MAX_PATH_NONE && ask("b")->phase == MAX_ASK_READY && !max_takes_answers(max_find("b")));
    CHECK(ask("b")->count == 1 && !strcmp(ask("b")->items[0].q, "Approve the plan?") && ask("b")->note[0] == 0);
    CHECK(!hit("b", MAX_HIT_OPTION, 0, 0) && !hit("b", MAX_HIT_RELOAD, 0, 0) && take(MAX_READ_MS * 4) == 0);
    // Without question.review: the computer's, in its words, never read.
    CHECK(max_ui_question("c", "toolu_3", "Proceed?", NULL, 0, false, false, 0));
    CHECK(ask("c")->path == MAX_PATH_NONE && ask("c")->count == 1 && !strcmp(ask("c")->items[0].q, "Proceed?"));
    CHECK(take(0) == 0 && !max_takes_answers(max_find("c")));
    // A permission prompt keeps its mark through the read, which brings its yes and no.
    CHECK(max_ui_question("c", "toolu_4", DEPLOY.q, NULL, 0, true, true, 0) && ask("c")->permission);
    take(0);
    CHECK(max_ui_question_state("c", ask("c")->fetch, true, "toolu_4", "tok", false, NULL, &DEPLOY, 1, 0));
    CHECK(ask("c")->permission && ask("c")->phase == MAX_ASK_READY && ask("c")->items[0].option_count == 2);
}

// A wait the bar only shows (a `shown:` id) is answered in the agent's own app, and never read: the daemon refuses its
// answer. The summary frame no longer names the app in an option ("In Orca"): the agent's host does, as the daemon names
// it (hostDetect.ts NAMES); one it does not name leaves the card to the shown app (max_app_of).
static void test_shown_names_its_app(void)
{
    max_ui_reset();
    max_ui_link(true, "MacBook Pro", 0);
    const pro_agent_row_t rows[] = {{"a", "a", "claude", "m1", "Mac", "cmux", NULL},
                                    {"b", "b", "claude", "m1", "Mac", "vscode", NULL},
                                    {"c", "c", "claude", "m1", "Mac", NULL, NULL},
                                    {"d", "d", "codex", "m1", "Mac", "opencode", NULL},
                                    {"e", "e", "codex", "m1", "Mac", "nowhere", NULL}};
    max_ui_agents(rows, 5, 0);
    CHECK(max_ui_question("a", "shown:w1", "npm test \xc2\xb7 answer in cmux", NULL, 0, false, true, 0));
    CHECK(ask("a")->path == MAX_PATH_SHOWN && !strcmp(ask("a")->app, "cmux") && take(0) == 0);
    CHECK(max_ui_question("b", "shown:w2", "Allow?", NULL, 0, false, true, 0) && !strcmp(ask("b")->app, "VS Code"));
    CHECK(max_ui_question("d", "shown:w3", "Allow?", NULL, 0, false, true, 0) && !strcmp(ask("d")->app, "opencode"));
    CHECK(max_ui_question("c", "shown:w4", "Allow?", NULL, 0, false, true, 0) && ask("c")->app[0] == 0);
    CHECK(max_ui_question("e", "shown:w5", "Allow?", NULL, 0, false, true, 0) && ask("e")->app[0] == 0);
    CHECK(!max_takes_answers(max_find("a")) && !hit("a", MAX_HIT_OPTION, 0, 0));
    // One with no id (a drawer row's) is read; the daemon's own id says shown, its one option the app.
    CHECK(max_ui_question("c", NULL, "Allow the edit?", NULL, 0, false, true, 0) && ask("c")->path == MAX_PATH_REVIEWED);
    CHECK(take(0) == 1 && OUT[0].kind == MAX_OUT_READ);
    static const pro_ask_item_t IN_ORCA = {"notice", "Allow the edit?", {"In Orca"}, 1, false, true};
    CHECK(max_ui_question_state("c", OUT[0].fetch, true, "shown:w6", "tok", false, NULL, &IN_ORCA, 1, 0));
    CHECK(ask("c")->path == MAX_PATH_SHOWN && !strcmp(ask("c")->app, "Orca") && ask("c")->phase == MAX_ASK_READY);
    CHECK(!max_takes_answers(max_find("c")) && !hit("c", MAX_HIT_OPTION, 0, 0) && max_m.out_count == 0);
    // The app an agent of the ring is in: the shown app's name, else its host's, else the host as it came.
    CHECK(!strcmp(max_app_of(max_find("b")), "VS Code") && !strcmp(max_app_of(max_find("e")), "nowhere"));
    CHECK(!strcmp(max_app_of(max_find("c")), "") && !strcmp(max_app_of(NULL), ""));
    const pro_app_row_t apps[] = {{"ghostty", "Ghostty", 5, 0}};
    max_ui_apps("ghostty", apps, 1, 0);
    CHECK(!strcmp(max_app_of(max_find("b")), "Ghostty"));
    CHECK(!strcmp(max_app_name("codex"), "ChatGPT") && !strcmp(max_app_name("iterm"), "iTerm2") && !max_app_name("x"));
    CHECK(!max_app_name(NULL) && !max_app_name(""));
}

// notif.replace's rows (max_ui_notices). The daemon holds the bar to every question row (it sends no `question` for
// one): a ring agent that does not ask asks that question, quietly, read whole like any (the read names its id); one
// that asks keeps its own. News rows file nothing: the bar's Inbox keeps its own turns, which the window's unread list
// would double in other words.
static void test_question_rows(void)
{
    linked(ABC, 3);
    CHECK(max_ui_question("b", "toolu_9", "Merge?", NULL, 0, false, true, 0));
    CHECK(take(0) == 1);   // b's read
    const int inbox = max_m.inbox_count;
    const pro_notif_row_t rows[] = {{"a", "a", "Keep the dark gradient?", "", true},
                                    {"b", "b", "Something older?", "", true},
                                    {"c", "c", "Shipped the release notes.", "t1", false}};
    CHECK(max_ui_notices(rows, 3, true, 1000));
    const max_agent_t *a = max_find("a");
    CHECK(a->state == MAX_ASKING && !strcmp(a->question, "Keep the dark gradient?") && a->quiet);
    CHECK(!strcmp(max_m.attn_id, "b") && !strcmp(max_find("b")->question, "Merge?"));
    CHECK(max_find("c")->state == MAX_IDLE);
    CHECK(max_m.inbox_count == inbox + 1 && !strcmp(max_m.inbox[0].id, "a") && max_m.inbox[0].unread);
    CHECK(ask("a")->path == MAX_PATH_REVIEWED && ask("a")->phase == MAX_ASK_READING);
    CHECK(take(1000) == 1 && OUT[0].kind == MAX_OUT_READ && !strcmp(OUT[0].agent, "a"));
    CHECK(max_ui_question_state("a", OUT[0].fetch, true, "toolu_3", "tok", false, NULL, &DB, 1, 1000));
    CHECK(!strcmp(ask("a")->request, "toolu_3") && ask("a")->phase == MAX_ASK_READY && ask("a")->count == 1);
    CHECK(!max_ui_notices(rows, 3, true, 2000));   // the same drawer again: nothing new
    // Without question.review: its words alone, answered on the computer.
    linked(ABC, 3);
    CHECK(max_ui_notices(rows, 1, false, 0) && ask("a")->path == MAX_PATH_NONE && ask("a")->count == 1);
    CHECK(!strcmp(ask("a")->items[0].q, "Keep the dark gradient?") && max_m.view == MAX_VIEW_OVERVIEW);
    // Rows the bar cannot keep: no agent, no words.
    const pro_notif_row_t bad[] = {{NULL, "x", "Why?", "", true}, {"", "x", "Why?", "", true}, {"b", "b", "", "", true}};
    CHECK(!max_ui_notices(bad, 3, true, 0) && max_find("b")->state == MAX_IDLE);
    CHECK(!max_ui_notices(NULL, 0, true, 0));
}

// A quiet question of an agent off the ring (a row; a quiet `question` of an agent in another app; one whose agent left
// the ring asking quietly) waits for it: it comes back quietly when the agent joins the ring, its notice in Inbox
// meanwhile. A close, the turn's end, the next drawer and the link going end it; the turn's heartbeat does not.
static void test_questions_off_the_ring(void)
{
    linked(ABC, 3);
    const pro_notif_row_t row = {"d", "delta", "Deploy to staging?", "", true};
    CHECK(max_ui_notices(&row, 1, true, 1000));
    CHECK(!max_find("d") && max_m.inbox_count == 1 && !strcmp(max_m.inbox[0].id, "d"));
    CHECK(!strcmp(max_m.inbox[0].name, "delta") && max_m.inbox[0].unread && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(!max_ui_notices(&row, 1, true, 1050));   // filed already
    // A quiet `question` of an agent in another app: a notice, no page, no guest.
    CHECK(max_ui_question_quiet("e", "toolu_5", "Push?", NULL, 0, false, true, 1100));
    CHECK(!max_find("e") && max_m.inbox_count == 2 && !strcmp(max_m.inbox[0].id, "e"));
    CHECK(max_m.view == MAX_VIEW_OVERVIEW);
    // Sent again once read: its notice as it was.
    CHECK(max_show(MAX_VIEW_INBOX) && max_show(MAX_VIEW_OVERVIEW) && max_unread() == 0);
    CHECK(!max_ui_question_quiet("e", "toolu_5", "Push?", NULL, 0, false, true, 1200) && max_unread() == 0);
    // Their turns' heartbeats off the ring end nothing: a start is the same turn's (max_ui_model.c turn).
    max_ui_turn("d", "started", "Processing", -1, 1300);
    max_ui_turn("e", "started", "Processing", -1, 1300);
    // d and e join the ring: they ask, quietly, their notices as they were.
    roster(ABCDE, 5);
    CHECK(max_find("d")->state == MAX_ASKING && !strcmp(max_find("d")->question, "Deploy to staging?"));
    CHECK(ask("d")->path == MAX_PATH_REVIEWED && max_find("d")->quiet && !max_find("d")->guest);
    CHECK(max_find("e")->state == MAX_ASKING && !strcmp(ask("e")->request, "toolu_5") && max_find("e")->quiet);
    CHECK(max_m.view == MAX_VIEW_OVERVIEW && max_m.inbox_count == 2 && max_unread() == 0);
    // Joined mid-turn: the next start is that turn's heartbeat, and the question stays.
    max_ui_turn("e", "started", "Processing", -1, 1400);
    CHECK(max_find("e")->state == MAX_ASKING && ask("e"));
    // e leaves the ring asking quietly: its question waits for it again.
    roster(ABCD, 4);
    CHECK(!max_find("e") && max_ask_of("e") == NULL);
    roster(ABCDE, 5);
    CHECK(max_find("e")->state == MAX_ASKING && !strcmp(max_find("e")->question, "Push?"));
    CHECK(!strcmp(ask("e")->request, "toolu_5"));
    // What ends one off the ring: its close, the turn's end.
    roster(ABC, 3);
    max_ui_question_close("d");
    max_ui_turn("e", "done", "", 0, 2000);
    roster(ABCDE, 5);
    CHECK(max_find("d")->state != MAX_ASKING && max_find("e")->state != MAX_ASKING);
    // The next drawer, which names it no more (the daemon gives any other one again by its own rule).
    roster(ABC, 3);
    max_ui_notices(&row, 1, true, 3000);
    max_ui_notices(NULL, 0, true, 3100);
    roster(ABCDE, 5);
    CHECK(max_find("d")->state != MAX_ASKING);
    // The link.
    roster(ABC, 3);
    max_ui_notices(&row, 1, true, 4000);
    max_ui_link(false, NULL, 4100);
    max_ui_link(true, "MacBook Pro", 4200);
    roster(ABCDE, 5);
    CHECK(max_find("d")->state != MAX_ASKING);
}

// A question that rings for an agent off the ring (another app's while the ring shows Harness: the owner's case of
// 26 Nov, an Orca agent's question only chimed; or one that left the ring asking): Needs you comes first, so its agent
// joins the ring as a guest and takes Attention as any, its notice in Inbox. It stays while it asks, through the
// daemon's next rings and its turn's heartbeat, and while its page is up; its close, its turn's end and the link let
// it go. On its own app's ring it is the daemon's again.
static void test_a_ringing_question_off_the_ring_is_a_guest(void)
{
    linked(ABC, 3);
    CHECK(max_ui_question_from("o1", "Orca chat", "orca", "toolu_1", DEPLOY.q, &DEPLOY, 1, true, false, false, 1000));
    const max_agent_t *g = max_find("o1");
    CHECK(g && g->guest && g->state == MAX_ASKING && !strcmp(g->name, "Orca chat") && max_m.count == 4);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "o1") && max_m.attn == MAX_ATTN_ASK);
    CHECK(ask("o1") && ask("o1")->path == MAX_PATH_PLAIN && ask("o1")->permission && max_takes_answers(g));
    CHECK(max_m.inbox_count == 1 && !strcmp(max_m.inbox[0].id, "o1") && max_m.inbox[0].unread);
    CHECK(max_m.news & MAX_NEWS_ASK);
    CHECK(!strcmp(max_app_of(g), "Orca"));   // its own app, not the one the ring shows
    // The same question again keeps its place; the daemon's next ring and the heartbeat keep it on the glass.
    CHECK(!max_ui_question_from("o1", "Orca chat", "orca", "toolu_1", DEPLOY.q, &DEPLOY, 1, true, false, false, 2000));
    roster(ABC, 3);
    max_ui_turn("o1", "started", "Processing", -1, 6000);
    max_ui_tick(6000);
    g = max_find("o1");
    CHECK(g && g->guest && g->state == MAX_ASKING && ask("o1") && max_m.count == 4);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "o1"));
    // Answered on the bar: while the answer is on its way it still asks; its close lets it go.
    CHECK(hit("o1", MAX_HIT_OPTION, 0, 7000) && ask("o1")->phase == MAX_ASK_SENDING);
    CHECK(max_m.view == MAX_VIEW_OVERVIEW && max_find("o1"));
    CHECK(take(7000) == 1 && OUT[0].kind == MAX_OUT_ANSWER && !strcmp(OUT[0].agent, "o1"));
    CHECK(max_ui_question_close("o1"));
    CHECK(max_ui_tick(7100) && !max_find("o1") && !ask("o1") && max_m.count == 3);
    CHECK(max_m.view == MAX_VIEW_OVERVIEW);
    // Its turn's end lets it go too, and Attention gives way; so does a failure (its notice stays in Inbox).
    CHECK(max_ui_question_from("o2", "Codex", NULL, "toolu_2", DB.q, &DB, 1, false, false, false, 8000));
    CHECK(!strcmp(max_m.attn_id, "o2") && !strcmp(max_app_of(max_find("o2")), ""));   // its app unsaid: none
    CHECK(max_ui_turn("o2", "done", "", 0, 9000) && !max_find("o2") && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(max_ui_question_from("o2", "Codex", NULL, "toolu_3", DB.q, &DB, 1, false, false, false, 9100));
    CHECK(max_ui_turn("o2", "error", "boom", 0, 9200) && !max_find("o2") && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(max_m.inbox[0].kind == MAX_ATTN_FAIL && !strcmp(max_m.inbox[0].id, "o2"));
    // On its own app's ring it is the daemon's again, its question and Attention as they were; leaving it asking, a
    // guest again, its app known now.
    CHECK(max_ui_question_from("o3", "Orca chat", "orca", "toolu_4", DB.q, &DB, 1, false, false, false, 10000));
    const pro_agent_row_t orca[] = {{"o3", "Orca chat", "codex", "m1", "MacBook Pro", "orca", NULL}};
    CHECK(max_ui_agents(orca, 1, 10100));
    CHECK(max_m.count == 1 && !max_find("o3")->guest && max_find("o3")->state == MAX_ASKING && ask("o3"));
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "o3"));
    roster(ABC, 3);
    CHECK(max_m.count == 4 && max_find("o3")->guest && !strcmp(max_m.attn_id, "o3"));
    CHECK(!strcmp(max_app_of(max_find("o3")), "Orca"));
    // Its page up (Say it): it stays while the page does, answered or not.
    max_open("o3");
    CHECK(max_ui_question_close("o3"));
    max_ui_tick(11000);
    CHECK(max_find("o3") && max_m.view == MAX_VIEW_AGENT && !strcmp(max_m.selected, "o3"));
    roster(ABC, 3);
    CHECK(max_find("o3") && max_find("o3")->guest);
    CHECK(max_show(MAX_VIEW_OVERVIEW) && max_ui_tick(11100) && !max_find("o3") && max_m.count == 3);
    // An agent gone with its question open asks no close (core/questions.ts forgetGone): its guest goes once its app
    // counts nobody waiting, from some, its question parked for it. A count that never rose says nothing (the daemon
    // may count the wait after it rang), nor does another app's.
    const pro_app_row_t none[] = {{"harness", "Harness", 3, 0}, {"orca", "Orca", 2, 0}, {"vscode", "VS Code", 1, 0}};
    const pro_app_row_t orca_waits[] = {{"harness", "Harness", 3, 0}, {"orca", "Orca", 2, 1}, {"vscode", "VS Code", 1, 1}};
    const pro_app_row_t code_waits[] = {{"harness", "Harness", 3, 0}, {"orca", "Orca", 2, 0}, {"vscode", "VS Code", 1, 1}};
    max_ui_apps("harness", none, 3, 11200);
    CHECK(max_ui_question_from("o6", "Orca chat", "orca", "toolu_7", DB.q, &DB, 1, false, false, false, 11300));
    max_ui_apps("harness", none, 3, 11400);
    CHECK(max_find("o6") && max_find("o6")->guest && !strcmp(max_m.attn_id, "o6"));
    max_ui_apps("harness", orca_waits, 3, 11500);
    max_ui_apps("harness", orca_waits, 3, 11600);
    CHECK(max_find("o6") && max_find("o6")->state == MAX_ASKING);
    CHECK(max_ui_apps("harness", code_waits, 3, 11700));   // Orca: nobody waits now
    CHECK(!max_find("o6") && !ask("o6") && max_m.count == 3 && max_m.view == MAX_VIEW_OVERVIEW);
    // Parked: its agent on a ring again asks it, quietly.
    const pro_agent_row_t back[] = {{"o6", "Orca chat", "codex", "m1", "MacBook Pro", "orca", NULL}};
    max_ui_agents(back, 1, 11800);
    CHECK(max_find("o6")->state == MAX_ASKING && max_find("o6")->quiet && !max_find("o6")->guest);
    // Its app unsaid: every app's count.
    roster(ABC, 3);
    max_ui_apps("harness", code_waits, 3, 11900);
    CHECK(max_ui_question_from("o7", "x", NULL, "toolu_8", DB.q, &DB, 1, false, false, false, 11950));
    max_ui_apps("harness", orca_waits, 3, 11960);
    max_ui_apps("harness", code_waits, 3, 11970);   // one still waits somewhere
    CHECK(max_find("o7") && max_find("o7")->guest);
    max_ui_apps("harness", none, 3, 11980);
    CHECK(!max_find("o7"));
    // The link takes the guests with the rest.
    CHECK(max_ui_question_from("o4", "x", NULL, "toolu_5", DB.q, &DB, 1, false, false, false, 12000));
    max_ui_link(false, NULL, 12100);
    CHECK(!max_find("o4") && max_m.count == 0);
    // A full ring has no room for one: it waits as a quiet one does, its notice rung.
    static char ids[MAX_AGENTS][4];
    static const char *full[MAX_AGENTS];
    for (int i = 0; i < MAX_AGENTS; i++) {
        snprintf(ids[i], sizeof ids[i], "f%d", i);
        full[i] = ids[i];
    }
    linked(full, MAX_AGENTS);
    CHECK(max_ui_question_from("o5", "x", NULL, "toolu_6", DB.q, &DB, 1, false, false, false, 13000));
    CHECK(!max_find("o5") && max_m.count == MAX_AGENTS && !strcmp(max_m.inbox[0].id, "o5") && max_m.inbox[0].unread);
    CHECK(max_m.view != MAX_VIEW_ATTENTION);
}

static void test_reviewed_answer(void)
{
    linked(ABC, 3);
    max_ui_turn("a", "started", "", 0, 0);
    reviewed("a", &DB, 1, 0);
    // One tap on a single choice is the answer: the option's bit, under the read's token and name.
    CHECK(!hit("a", MAX_HIT_OPTION, 2, 10) && !hit("a", MAX_HIT_OPTION, -1, 10));
    CHECK(hit("a", MAX_HIT_OPTION, 1, 10) && ask("a")->phase == MAX_ASK_SENDING);
    CHECK(!hit("a", MAX_HIT_OPTION, 0, 10));   // one answer at a time
    CHECK(take(10) == 1 && OUT[0].kind == MAX_OUT_REVIEWED && !strcmp(OUT[0].agent, "a") && !strcmp(OUT[0].token, "tok"));
    CHECK(!strcmp(OUT[0].fetch, ask("a")->fetch) && OUT[0].count == 1 && OUT[0].choices[0] == 2);
    // A receipt for another token or read is not this answer's.
    CHECK(!max_ui_answer_receipt("a", OUT[0].fetch, "other", true, false, NULL, 20));
    CHECK(!max_ui_answer_receipt("a", "q99", "tok", true, false, NULL, 20));
    // Taken: "Sent", and the turn goes on.
    CHECK(max_ui_answer_receipt("a", OUT[0].fetch, "tok", true, false, NULL, 20));
    CHECK(!strcmp(max_m.notice, "Sent") && max_find("a")->state == MAX_WORKING && !ask("a"));
    // Taken but the terminal not done with it: the card says sent until the question closes.
    reviewed("b", &DB, 1, 0);
    hit("b", MAX_HIT_OPTION, 0, 0);
    take(0);
    CHECK(max_ui_answer_receipt("b", ask("b")->fetch, "tok", true, true, NULL, 0) && ask("b")->phase == MAX_ASK_SENT);
    CHECK(max_ui_question_close("b") && !ask("b") && max_find("b")->state == MAX_WORKING);
    // Refused: the daemon's words on the card and as the notice; Reload reads it again.
    reviewed("c", &DEPLOY, 1, 0);
    hit("c", MAX_HIT_OPTION, 0, 0);
    take(0);
    CHECK(max_ui_answer_receipt("c", ask("c")->fetch, "tok", false, false,
                                "Permission prompts cannot be answered from here.", 0));
    CHECK(ask("c")->phase == MAX_ASK_FAILED && !strcmp(ask("c")->note, "Permission prompts cannot be answered from here."));
    CHECK(!strcmp(max_m.notice, ask("c")->note));
    CHECK(hit("c", MAX_HIT_RELOAD, 0, 0) && ask("c")->phase == MAX_ASK_READING);
    // No receipt: the card says so, and nothing is sent again (the daemon takes one answer a token).
    take(0);
    max_ui_question_state("c", ask("c")->fetch, true, "toolu_1", "tok2", false, NULL, &DEPLOY, 1, 0);
    hit("c", MAX_HIT_OPTION, 1, 1000);
    CHECK(take(1000) == 1 && OUT[0].choices[0] == 2 && !strcmp(OUT[0].token, "tok2"));
    CHECK(max_ask_wake(1000, MAX_WAKE_MS) == MAX_RECEIPT_MS);
    CHECK(take(1000 + MAX_RECEIPT_MS - 1) == 0 && ask("c")->phase == MAX_ASK_SENDING);
    CHECK(take(1000 + MAX_RECEIPT_MS) == 0 && ask("c")->phase == MAX_ASK_FAILED);
    CHECK(!strcmp(ask("c")->note, "No reply. Check the terminal."));
}

static void test_steps_and_several_choices(void)
{
    linked(ABC, 3);
    reviewed("a", TWO, 2, 0);
    // The first question's tap moves on to the second; Back returns to it with its choice kept.
    CHECK(hit("a", MAX_HIT_OPTION, 1, 0) && ask("a")->step == 1 && ask("a")->phase == MAX_ASK_READY);
    CHECK(hit("a", MAX_HIT_STEP_BACK, 0, 0) && ask("a")->step == 0 && ask("a")->choices[0] == 2);
    CHECK(!hit("a", MAX_HIT_STEP_BACK, 0, 0));
    CHECK(hit("a", MAX_HIT_OPTION, 0, 0) && ask("a")->step == 1 && ask("a")->choices[0] == 1);
    // Several choices: each tap toggles; Send needs one.
    CHECK(!hit("a", MAX_HIT_SEND, 0, 0));
    CHECK(hit("a", MAX_HIT_OPTION, 0, 0) && hit("a", MAX_HIT_OPTION, 2, 0) && hit("a", MAX_HIT_OPTION, 0, 0));
    CHECK(ask("a")->choices[1] == 4 && ask("a")->phase == MAX_ASK_READY);
    CHECK(hit("a", MAX_HIT_OPTION, 1, 0) && ask("a")->choices[1] == 6);
    CHECK(hit("a", MAX_HIT_SEND, 0, 0) && ask("a")->phase == MAX_ASK_SENDING);
    CHECK(take(0) == 1 && OUT[0].count == 2 && OUT[0].choices[0] == 1 && OUT[0].choices[1] == 6);
    // The card's key follows the step and the phase: a tap on a card drawn before either changed is stale.
    reviewed("b", TWO, 2, 0);
    const uint32_t first = max_card_key(max_find("b"));
    hit("b", MAX_HIT_OPTION, 0, 0);
    CHECK(max_card_key(max_find("b")) != first);
}

static void test_plain_answer(void)
{
    linked(ABC, 3);
    max_ui_turn("a", "started", "", 0, 0);
    CHECK(max_ui_question("a", "toolu_1", "Which database?", TWO, 2, false, false, 0));
    hit("a", MAX_HIT_OPTION, 1, 0);
    hit("a", MAX_HIT_OPTION, 0, 0);
    hit("a", MAX_HIT_OPTION, 2, 0);
    CHECK(hit("a", MAX_HIT_SEND, 0, 0) && ask("a")->phase == MAX_ASK_SENDING);
    // Handed out with its words: each key and the chosen options, a multi-select's joined as the daemon joins them.
    CHECK(take(5) == 1 && OUT[0].kind == MAX_OUT_ANSWER && !strcmp(OUT[0].agent, "a") && !strcmp(OUT[0].request, "toolu_1"));
    CHECK(ANSWER.count == 2 && !strcmp(ANSWER.keys[0], "db") && !strcmp(ANSWER.values[0], "Staging"));
    CHECK(!strcmp(ANSWER.keys[1], "checks") && !strcmp(ANSWER.values[1], "Lint, Tests"));
    // No receipt comes for it: sent once handed out.
    CHECK(ask("a")->phase == MAX_ASK_SENT && !strcmp(max_m.notice, "Sent"));
    // The port had no room: the same choices can go again, and the question is back on Attention for them.
    CHECK(max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(max_ui_unsent(&OUT[0], 6) && ask("a")->phase == MAX_ASK_READY && !strcmp(max_m.notice, "Not sent"));
    CHECK(ask("a")->choices[0] == 2 && ask("a")->choices[1] == 5);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "a") && max_m.attn_from == 6);
    CHECK(hit("a", MAX_HIT_SEND, 0, 7) && take(7) == 1);
    // The question went before its answer was handed out: nothing goes.
    max_ui_question("b", "toolu_2", "Which database?", &DB, 1, false, false, 0);
    hit("b", MAX_HIT_OPTION, 0, 0);
    max_ui_question_close("b");
    CHECK(take(0) == 0 && max_m.out_count == 0);
    // Two answers queued: one a take, the other the next.
    max_ui_question("b", "toolu_3", "Which database?", &DB, 1, false, false, 0);
    max_ui_question("c", "toolu_4", "Which database?", &DB, 1, false, false, 0);
    hit("b", MAX_HIT_OPTION, 0, 0);
    hit("c", MAX_HIT_OPTION, 1, 0);
    CHECK(take(0) == 1 && !strcmp(OUT[0].agent, "b") && !strcmp(ANSWER.values[0], "Dev"));
    CHECK(take(0) == 1 && !strcmp(OUT[0].agent, "c") && !strcmp(ANSWER.values[0], "Staging"));
    // A reviewed answer that did not go out is back to be sent. Another question on Attention keeps it: this one waits.
    reviewed("a", &DB, 1, 0);
    hit("a", MAX_HIT_OPTION, 0, 0);
    take(0);
    max_ui_question("c", "toolu_6", "Which database?", &DB, 1, false, false, 0);
    CHECK(!strcmp(max_m.attn_id, "c"));
    CHECK(max_ui_unsent(&OUT[0], 0) && ask("a")->phase == MAX_ASK_READY && !strcmp(max_m.attn_id, "c"));
    // A read that did not go out is read again by the clock.
    max_ui_question("b", "toolu_5", "Which database?", &DB, 1, false, true, 0);
    take(0);
    CHECK(!max_ui_unsent(&OUT[0], 0) && ask("b")->phase == MAX_ASK_READING);
}

static void test_only_ready_cards_answer(void)
{
    linked(ABC, 3);
    // On the computer only, in the agent's app: no option answers.
    max_ui_question("a", "toolu_1", "Proceed?", NULL, 0, false, true, 0);
    CHECK(!hit("a", MAX_HIT_OPTION, 0, 0) && !hit("a", MAX_HIT_SEND, 0, 0));
    static const pro_ask_item_t shown = {"shown", "Allow?", {"In Orca"}, 1, false, true};
    max_ui_question("b", "shown:toolu_2", "Allow?", &shown, 1, true, true, 0);
    CHECK(!hit("b", MAX_HIT_OPTION, 0, 0) && max_m.out_count == 0);
    // Reading: not yet.
    max_ui_question("c", "toolu_3", "Which?", &DB, 1, false, true, 0);
    CHECK(!hit("c", MAX_HIT_OPTION, 0, 0));
    // Nobody asking: nothing.
    max_ui_question_close("c");
    CHECK(!hit("c", MAX_HIT_OPTION, 0, 0) && !hit("c", MAX_HIT_RELOAD, 0, 0));
}

static void test_outbox_full(void)
{
    linked(ABC, 3);
    for (int i = 0; i < MAX_OUTBOX; i++) CHECK(max_out_push(MAX_OUT_READ) != NULL);
    CHECK(max_out_push(MAX_OUT_READ) == NULL);
    max_ui_question("a", "toolu_1", "Which?", &DB, 1, false, false, 0);
    // No room for the answer: the card stays, and says it did not go.
    CHECK(hit("a", MAX_HIT_OPTION, 0, 0) && ask("a")->phase == MAX_ASK_READY && !strcmp(max_m.notice, "Not sent"));
    // A take hands out at most what the caller holds; the rest waits.
    CHECK(max_ui_take(OUT, 3, &ANSWER, 0) == 3 && max_m.out_count == MAX_OUTBOX - 3);
}

static void test_what_ends_a_question(void)
{
    linked(ABC, 3);
    // A turn that starts or ends drops it.
    max_ui_question("a", "toolu_1", "Which?", &DB, 1, false, true, 0);
    max_ui_turn("a", "done", "", 0, 0);
    CHECK(!ask("a"));
    max_ui_question("a", "toolu_2", "Which?", &DB, 1, false, true, 0);
    max_ui_turn("a", "started", "", 0, 0);
    CHECK(!ask("a") && max_find("a")->state == MAX_WORKING);
    // A failure drops it and opens the failure's card.
    max_ui_question("a", "toolu_3", "Which?", &DB, 1, false, true, 0);
    max_ui_turn("a", "error", "boom", 0, 0);
    CHECK(!ask("a") && max_has_card(max_find("a"), 0));
    // Leaving the roster drops a quiet one (it parks: test_questions_off_the_ring); one that rang stays, a guest. The
    // link drops it, with the outbox.
    max_ui_question_quiet("b", "toolu_4", "Which?", &DB, 1, false, true, 0);
    max_ui_question("a", "toolu_4", "Which?", &DB, 1, false, true, 0);
    roster(ABC + 2, 1);
    CHECK(!ask("b") && ask("a") && max_find("a")->guest);
    linked(ABC, 3);
    max_ui_question("b", "toolu_5", "Which?", &DB, 1, false, true, 0);
    CHECK(max_m.out_count == 0 && take(0) == 1);
    max_ui_question("c", "toolu_6", "Which?", &DB, 1, false, false, 0);
    hit("c", MAX_HIT_OPTION, 0, 0);
    CHECK(max_m.out_count == 1);
    max_ui_link(false, NULL, 0);
    CHECK(!ask("b") && !ask("c") && max_m.out_count == 0);
    // Unlinked, the clock owes nothing.
    CHECK(take(100000) == 0);
}

// An agent in another app waits on its app's prompt: the daemon shows its question only (a `shown:` id) and tells the
// wait as the line of a turn that starts (devices.ts showWaits, then `processing`). That start is the same wait, so the
// question and its Attention stay; the daemon's close ends them.
static void test_a_shown_wait_survives_its_line(void)
{
    linked(ABC, 3);
    static const pro_ask_item_t SHOWN = {"prompt", "npm test \xc2\xb7 answer in Orca", {"In Orca"}, 1, false, true};
    CHECK(max_ui_question("b", "shown:w1", SHOWN.q, &SHOWN, 1, false, true, 0));
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "b"));
    max_ui_turn("b", "started", "npm test \xc2\xb7 answer in Orca", 0, 10);
    CHECK(ask("b") && ask("b")->path == MAX_PATH_SHOWN && max_find("b")->state == MAX_ASKING);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "b"));
    // A Harness question with no turn of its agent open is still dropped by the turn that starts: its answer moved the
    // agent on.
    max_ui_question("a", "toolu_9", "Which?", &DB, 1, false, true, 20);
    max_ui_turn("a", "started", "", 0, 30);
    CHECK(!ask("a") && max_find("a")->state == MAX_WORKING);
    max_ui_question_close("b");
    CHECK(!ask("b") && max_find("b")->state != MAX_ASKING);
}

// The daemon re-sends a running turn's start as its heartbeat while a question waits (lib/commander.ts heartbeat every
// 5 s, cableSession.ts refreshFocusedActivity): the same turn, so its question, its Attention and its clock stay. Its
// close, the turn's end, or a turn that starts after that end ends the question (the owner, 26 Nov: "Needs you" went
// about 2 s after it rang).
static void test_a_heartbeat_keeps_the_question(void)
{
    linked(ABC, 3);
    CHECK(max_ui_turn("a", "started", "Reading the issue", 0, 0));
    CHECK(max_ui_question("a", "toolu_1", DEPLOY.q, &DEPLOY, 1, true, true, 6000));
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "a"));
    // The heartbeat after the ring, and the line the daemon holds the tile with: nothing changes.
    max_ui_turn("a", "started", "Processing", -1, 8000);
    max_ui_turn("a", "started", "Waiting for your answer", -1, 13000);
    CHECK(ask("a") && max_find("a")->state == MAX_ASKING && !strcmp(max_find("a")->question, DEPLOY.q));
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "a"));
    CHECK(max_secs(max_find("a"), 13000) == 13);   // the turn's clock runs on
    // Answered: its close. The heartbeat after it is the same turn's: its word only.
    CHECK(max_ui_question_close("a"));
    CHECK(max_find("a")->state == MAX_WORKING && !ask("a"));
    CHECK(max_ui_turn("a", "started", "Processing", -1, 15000));
    CHECK(!strcmp(max_find("a")->activity, "Processing") && max_secs(max_find("a"), 15000) == 15);
    // A turn that ended to ask (Command Code's Stop, then its dialog): the answer's turn starting ends the question.
    CHECK(max_ui_turn("a", "done", "", 0, 20000));
    CHECK(max_ui_question("a", "toolu_2", DB.q, &DB, 1, false, true, 21000));
    CHECK(max_ui_turn("a", "started", "", 0, 25000));
    CHECK(!ask("a") && max_find("a")->state == MAX_WORKING && max_secs(max_find("a"), 25000) == 0);
}

// An answer from Attention on its way: Attention moves on to the question waiting longest; with none waiting,
// Overview. A step on is no answer; an answer that found no room in the outbox did not go, and the page stays.
static void test_answered_attention_moves_on(void)
{
    linked(ABC, 3);
    CHECK(max_ui_question("a", "toolu_1", DB.q, &DB, 1, false, false, 1000));
    reviewed("c", TWO, 2, 2000);
    CHECK(max_ui_question("b", "toolu_3", DEPLOY.q, &DEPLOY, 1, true, false, 3000));
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "a"));
    // One tap on a single choice: the answer goes, and c's question has waited longest.
    CHECK(hit("a", MAX_HIT_OPTION, 0, 4000) && ask("a")->phase == MAX_ASK_SENDING);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "c") && max_m.attn_from == 4000);
    // A step on is not the answer; Send on several choices is.
    CHECK(hit("c", MAX_HIT_OPTION, 1, 4100) && !strcmp(max_m.attn_id, "c"));
    CHECK(hit("c", MAX_HIT_OPTION, 2, 4200) && !strcmp(max_m.attn_id, "c"));
    CHECK(hit("c", MAX_HIT_SEND, 0, 4300) && !strcmp(max_m.attn_id, "b"));
    // Yes on the permission prompt, and nothing else waits (a's and c's answers are on their way): Overview.
    CHECK(hit("b", MAX_HIT_OPTION, 0, 4400) && ask("b")->phase == MAX_ASK_SENDING);
    CHECK(max_m.view == MAX_VIEW_OVERVIEW);
    // An answer for an agent Attention does not show leaves the page where it is.
    take(4500);
    CHECK(max_ui_answer_receipt("c", ask("c")->fetch, "tok", true, false, NULL, 4500));
    CHECK(max_ui_question("a", "toolu_4", DB.q, &DB, 1, false, false, 5000) && !strcmp(max_m.attn_id, "a"));
    CHECK(max_ui_question("c", "toolu_5", DB.q, &DB, 1, false, false, 6000) && !strcmp(max_m.attn_id, "a"));
    CHECK(hit("c", MAX_HIT_OPTION, 0, 7000) && !strcmp(max_m.attn_id, "a") && max_m.attn_from == 5000);
    // An answer that found no room in the outbox did not go: Attention stays with its question.
    while (max_out_push(MAX_OUT_READ)) {}
    CHECK(hit("a", MAX_HIT_OPTION, 1, 8000) && ask("a")->phase == MAX_ASK_READY && !strcmp(max_m.attn_id, "a"));
    CHECK(max_m.view == MAX_VIEW_ATTENTION);
}

// What a card holds: a failure's until the agent moves on, an alert's while its words show, a question's in place of
// either. Attention shows it; nothing on the card closes it.
static void test_cards(void)
{
    linked(ABC, 3);
    max_ui_turn("a", "started", "", 0, 0);
    max_ui_turn("a", "error", "boom", 0, 0);
    CHECK(max_has_card(max_find("a"), 1000000));
    max_ui_summary("b", "Fixed it", NULL, false, POD_TIER_ALERT, 0);
    CHECK(max_has_card(max_find("b"), MAX_DONE_MS - 1) && !max_has_card(max_find("b"), MAX_DONE_MS));
    // A quieter summary shows on the agent's page only.
    max_ui_summary("c", "Fixed it", NULL, false, POD_TIER_LIST, 0);
    CHECK(!max_has_card(max_find("c"), 0) && max_note_shown(max_find("c"), 0));
    // A question's card replaces a failure's.
    max_ui_turn("a", "error", "boom", 0, 20);
    max_ui_question("a", "toolu_1", "Which?", &DB, 1, false, false, 30);
    CHECK(max_has_card(max_find("a"), 30) && !max_find("a")->card);
}

int main(void)
{
    test_permission_words();
    test_paths();
    test_reads();
    test_summary_frames();
    test_shown_names_its_app();
    test_question_rows();
    test_questions_off_the_ring();
    test_a_ringing_question_off_the_ring_is_a_guest();
    test_reviewed_answer();
    test_steps_and_several_choices();
    test_plain_answer();
    test_only_ready_cards_answer();
    test_outbox_full();
    test_what_ends_a_question();
    test_a_shown_wait_survives_its_line();
    test_a_heartbeat_keeps_the_question();
    test_answered_attention_moves_on();
    test_cards();
    printf("test_max_ask: %d checks passed\n", checks);
    return 0;
}
