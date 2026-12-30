// Dev tool (golden.sh, codex_size.py, test_ph_perf.sh and pod_render.py build it): one screen of a fixed demo model as a
// 720 x 720 PPM.
// Usage: pod_render [--spec out.json] <screen> <out.ppm|-> [now_ms]
//   chief[:listen[:low|:loud|:late|:late:talks]|:think|:speak[:low]|:quiet|:sent]   the light: nobody, low or loud words, late
//                                             in the twenty seconds, and a voice then
//   off[:no]                                  the light with nobody there, and the small "no" a touch on it gets
//   waiting                                   the computer is locked and its screen is asked to wake
//   decisions[:off][:none|:1|:3|:6|:49][:long|:viet][:calm][:lit][:green][:down|:drag|:end][:advice|:auto|:ask][:pick]   the list, 20 rows if not said, one row slid to by
//                                             a finger
//   live[:note|:sending|:sent][:needs][:hundred][:team][:empty][:news][:finger][:names][:offline][:marks][:flat]   every agent; :news, one has something new; :finger, on
//                                             a key; :flat, before the keys are worked out
//   live|look:<id>…:line[:listen[:low|:loud|:late]|:think|:speak][:told]   they are on the line with one, and it has their words
//   live:line:think:sends[:told]   … its pet sends them; live…:codex|:muse|:fo|:cursor, last: that one's engine
//   look:<id>[:note|:sending|:sent|:needs|:offline|:long]   one agent (fw ota be cli web desk docs vault site cur notes2 kilo)
//   ota:<pct>|ota:restart                     the update
//   time:<screen>                             prints how long that screen takes to draw instead
// now_ms counts from the touch for :sent and :no, else it is the clock.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pod/pod_view.h"
#include "pro_canvas.h"

#define T0 100000u

typedef struct { const char *id, *name, *engine, *machine; } demo_agent_t;
static const demo_agent_t AGENTS[] = {
    {"fw", "firmware-pro", "claude", "MacBook Pro"}, {"ota", "dial-ota", "claude", "MacBook Pro"},
    {"be", "backend", "codex", "Mac Studio"},        {"cli", "harness-cli", "codex", "MacBook Pro"},
    {"web", "website", "muse", "Mac Studio"},        {"desk", "desktop", "claude", "Mac Studio"},
    {"docs", "docs", "codex", "Mac Studio"},         {"vault", "obsidian-vault", "muse", "MacBook Pro"},
    {"site", "landing", "codex", "Mac Studio"},      {"cur", "api-client", "cursor", "MacBook Pro"},
    {"notes2", "reading-list", "muse", "MacBook Pro"},
    {"kilo", "kilo-agent", "kilo", "Mac Studio"},
};
static const char *const T_FW[] = {"fw", "ota"}, *const T_BE[] = {"be", "cli", "web"},
    *const T_DESK[] = {"desk", "docs", "vault", "site"}, *const T_NOTES[] = {"vault", "notes2", "kilo"},
    *const T_WEB[] = {"web", "site", "cur"};
static const char *const T_REPO[] = {"fw", "be", "web", "docs", "cur", "notes2"};   // six panes, laid out 3 x 2 by the window
static const char *const *TAB_IDS[] = {T_FW, T_BE, T_DESK, T_NOTES, T_WEB, T_REPO};
static const uint8_t TAB_N[] = {2, 3, 4, 3, 3, 6};
static const char *const TAB_NAMES[] = {"Firmware", "Backend", "Desktop", "Notes", "Web", "Harness repo"};
#define TABS 6

static pod_model_t M;
static pod_nav_t N;
static ht_scene_t S;
static pod_out_frame_t F;

static void demo(void)
{
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    for (unsigned i = 0; i < sizeof AGENTS / sizeof AGENTS[0]; i++)
        pod_model_agent(&M, AGENTS[i].id, AGENTS[i].name, AGENTS[i].engine, AGENTS[i].machine);
    pod_model_agents_end(&M);
    cable_swarm_t sw[TABS];
    for (int i = 0; i < TABS; i++) {
        memset(&sw[i], 0, sizeof sw[i]);
        snprintf(sw[i].id, SWARM_ID_MAX, "s%d", i);
        snprintf(sw[i].name, CABLE_NAME_MAX, "%s", TAB_NAMES[i]);
        sw[i].panes = TAB_N[i]; sw[i].agents = TAB_N[i];
    }
    cable_tile_t tiles[6];   // the selected tab, "Harness repo": 3 columns x 2 rows
    memset(tiles, 0, sizeof tiles);
    for (int k = 0; k < 6; k++) {
        tiles[k].x1 = (int16_t)(k % 3 * 333); tiles[k].x2 = (int16_t)(k % 3 == 2 ? 1000 : (k % 3 + 1) * 333);
        tiles[k].y1 = (int16_t)(k / 3 * 500); tiles[k].y2 = (int16_t)((k / 3 + 1) * 500);
        snprintf(tiles[k].agent_id, sizeof tiles[k].agent_id, "%s", T_REPO[k]);
    }
    pod_model_swarms(&M, sw, TAB_IDS, TAB_N, TABS, "s5", tiles, 6);
    pod_model_link(&M, true);
    pod_model_turn(&M, "fw", "activity", "Editing touch_gt911.c \xe2\x80\x94 turning the touch the same way as the panel", 134, T0);
    pod_model_turn(&M, "ota", "activity", "Building with idf.py \xe2\x80\x94 1,204 of 1,530", 301, T0);
    pod_model_turn(&M, "be", "activity", "Running pnpm test \xe2\x80\x94 212 of 640", 48, T0);
    pod_model_turn(&M, "web", "activity", "Drawing the pricing cards", 12, T0);
    pod_model_turn(&M, "cur", "activity", "Regenerating the OpenAPI client", 73, T0);
    pod_model_turn(&M, "cli", "activity", "Preparing the migration", 29, T0);
    pod_model_question(&M, "cli", "Run the migration on the dev database now?");
    pod_model_turn(&M, "desk", "activity", "Wrapping up", 252, T0);
    pod_model_turn(&M, "desk", "done", NULL, 0, T0);
    pod_model_recap(&M, "desk", "The Relaxing chip now follows Rest until you pick a row for it. Rest reads Idle, so the two are not "
                    "confused. All 54 pet settings tests pass. Nothing is committed yet.", false);
    pod_model_turn(&M, "docs", "activity", "Wrapping up", 77, T0);
    pod_model_turn(&M, "docs", "done", NULL, 0, T0);
    pod_model_recap(&M, "docs", "The release guide now says to reuse the Desktop receipt. No other page changed.", false);
    pod_model_recap(&M, "kilo", "Sorted the imports and removed the dead branch in the router. Tests pass.", false);
    pod_model_turn(&M, "kilo", "done", NULL, 0, T0);
    pod_model_recap(&M, "vault", "Added two more poems to Poems and Themes.md: \xe2\x80\x9cMorning Window\xe2\x80\x9d and "
                    "\xe2\x80\x9cThe River\xe2\x80\x9d.", true);
    N.screen = POD_LIGHT;
}

// Two agents ask: a card whose words are its row's, and a question in the agent's own terminal.
static void needs(void)
{
    ht_need_t rows[2];
    memset(rows, 0, sizeof rows);
    snprintf(rows[0].id, sizeof rows[0].id, "n1");
    snprintf(rows[0].agent, sizeof rows[0].agent, "fw");
    snprintf(rows[0].text, sizeof rows[0].text, "Flash the new touch driver to the Pro on the desk now, or wait until the build on CI is green?");
    rows[0].kind = HT_NEED_CARD;
    rows[0].act = HT_NEED_VOICE;
    snprintf(rows[1].id, sizeof rows[1].id, "n2");
    snprintf(rows[1].agent, sizeof rows[1].agent, "cli");
    snprintf(rows[1].text, sizeof rows[1].text, "Run the migration on the dev database now?");
    rows[1].kind = HT_NEED_PANE;
    pod_model_needs_on(&M, true, false);
    pod_model_needs(&M, rows, 2, T0);
}

static bool has(const char *screen, const char *part)   // ":part", whole
{
    const size_t n = strlen(part);
    for (const char *p = screen; (p = strstr(p, part)); p += n)
        if (!p[n] || p[n] == ':') return true;
    return false;
}

// A voice note to the agent, open, sent or taken.
static void note(const char *screen, const char *id)
{
    struct pod_chief *c = &M.chief;
    if (!has(screen, ":note") && !has(screen, ":sending") && !has(screen, ":sent")) return;
    c->recording = has(screen, ":note") || has(screen, ":sending");
    c->sending = has(screen, ":sending");
    c->sent_until = has(screen, ":sent") ? UINT32_MAX : 0;
    if (c->recording || c->sent_until) snprintf(c->direct, sizeof c->direct, "%s", id);
}

// A line of Live: they talk with the agent itself.
static void line(const char *screen, const char *id)
{
    struct pod_chief *c = &M.chief;
    if (has(screen, ":line")) {
        c->talk = true;
        snprintf(c->line, sizeof c->line, "%s", id);
    }
    if (has(screen, ":told")) {
        snprintf(c->told, sizeof c->told, "%s", id);
        c->told_until = UINT32_MAX;
    }
    c->lines = !has(screen, ":needs") && !c->direct[0];   // a computer that knows lines tells which are green; with one that does not, who asks is
    if (!has(screen, ":news")) return;
    pod_model_turn(&M, "be", "done", NULL, 0, T0);
    snprintf(M.news[M.news_count++], ID_MAX, "be");
}

// Rows as Chief names them: a topic of two to four words, and whose it is.
static void decisions(const char *screen)
{
    static const struct { const char *topic, *agent; } ROWS[] = {
        {"Open the beta", "by 18:00 \u00b7 site"}, {"Old or new video", "docs"}, {"Price in Europe", "shop"}, {"Refund for March", "billing"},
        {"Release 1.4 today", "mobile"}, {"Printer contract", "legal"}, {"Name of the app", "brand"}, {"Blue or green", "site"},
        {"Old backups", "infra"}, {"Answer a review", "support"}, {"Free plan limits", "shop"}, {"Who gets access", "backend"},
        {"French or Spanish", "docs"}, {"Longer trial", "billing"}, {"New icon", "brand"}, {"Test on tablets", "mobile"},
        {"Terms of the raffle", "legal"}, {"Two or three columns", "site"}, {"Old servers off", "infra"}, {"Weekly report", "support"}},
      LONG[] = {{"Office printer contract for two more years", "by 9:00 tomorrow \u00b7 contracts-and-office-supp"},
        {"Send the new price list before Friday", "prices-and-offers-for-shops-in-europe"}, {"Internationalisation", "a"},
        {"Move the whole site to the new plan", "accounts-and-billing"}, {"OK?", "site"}},
      VIET[] = {{"M\u1edf b\u1ea3n th\u1eed", "by 18:00 \u00b7 trang web"}, {"Gi\u00e1 b\u00e1n \u1edf ch\u00e2u \u00c2u", "c\u1eeda h\u00e0ng"},
        {"H\u1ee3p \u0111\u1ed3ng m\u00e1y in", "ph\u00e1p l\u00fd"}, {"T\u00ean c\u1ee7a \u1ee9ng d\u1ee5ng", "th\u01b0\u01a1ng hi\u1ec7u"},
        {"Tr\u1ea3 l\u1ea1i ti\u1ec1n th\u00e1ng Ba", "k\u1ebf to\u00e1n"}};
    static const uint32_t AGES[] = {9 * 60 + 20, 25 * 60, 3700, 3 * 3600 + 900, 26 * 3600, 3 * 86400 + 900};   // the older under the newer, as it may be
    enum { EPOCH = 1798000000 };
    pod_model_wall(&M, EPOCH, 0);
    decisions_t *l = &M.decisions;
    const bool vi = has(screen, ":viet"), big = has(screen, ":long");
    int n = has(screen, ":none") ? 0 : has(screen, ":1") ? 1 : has(screen, ":3") ? 3 : has(screen, ":6") ? 6 : has(screen, ":49") ? 49 : vi || big ? 5 : 20;
    for (int i = 0; i < n; i++) {
        decision_t *d = &l->row[i].d;
        snprintf(d->id, sizeof d->id, "d%d", i);
        snprintf(d->topic, sizeof d->topic, "%s", vi ? VIET[i % 5].topic : big ? LONG[i % 5].topic : ROWS[i % 20].topic);
        snprintf(d->agent, sizeof d->agent, "%s", vi ? VIET[i % 5].agent : big ? LONG[i % 5].agent : ROWS[i % 20].agent);
        static const char *const ENGINES[] = {"claude", "codex", "claude", "cursor", "opencode", "", "grok", "muse", "copilot", "kilo", "amp", "devin", "pi", "agy", "hermes", "commandcode"};
        if (has(screen, ":pick")) snprintf(d->engine, sizeof d->engine, "%s", ENGINES[i % 16]);
        d->urgent = i == 0 && n > 1 && !has(screen, ":calm");
        static const char *const PICKS[] = {"Open it now", "The new one", "The same price as in the US, tax on top", "", "On Monday"},
          *const VPICKS[] = {"M\u1edf ngay b\u00e2y gi\u1edd", "Gi\u1eef nguy\u00ean gi\u00e1 nh\u01b0 \u1edf M\u1ef9, c\u1ed9ng th\u00eam thu\u1ebf", "K\u00fd", "", "\u0110\u1ec3 th\u1ee9 Hai"};
        if (has(screen, ":pick")) snprintf(d->pick, sizeof d->pick, "%s", big && i == 1 ? "The list from last year, with every price raised by ten percent" : (vi ? VPICKS : PICKS)[i % 5]);
        d->since = EPOCH - AGES[i % 6];
    }
    l->rows = (uint8_t)n;
    l->known = true;
    l->mode = has(screen, ":advice") ? DEC_MODE_ADVICE : has(screen, ":auto") ? DEC_MODE_AUTO : has(screen, ":ask") ? DEC_MODE_ASK : DEC_MODE_NONE;
    if (has(screen, ":lit")) snprintf(l->lit, sizeof l->lit, "d1");
    if (has(screen, ":green")) l->row[1].green_ms = 1;
    if (has(screen, ":down")) l->offset = 7 * DEC_PITCH;
    if (has(screen, ":drag")) l->offset = 2 * DEC_PITCH + 57;
    if (has(screen, ":end")) l->offset = (n - DEC_ROWS) * DEC_PITCH;
}

static void does(const char *screen)   // what Chief does meanwhile
{
    struct pod_chief *c = &M.chief;
    c->ready = !has(screen, ":off");
    c->recording = has(screen, ":listen");
    c->thinking = has(screen, ":think");
    c->speaking = has(screen, ":speak");
    c->quiet = has(screen, ":quiet");
    c->talk = c->recording || c->thinking || c->speaking || has(screen, ":sent");
    c->heard_at = has(screen, ":talks");   // a voice: it stands open
    F.speech_level = has(screen, ":low") ? 12 : 60;
    F.mic_level = has(screen, ":low") ? 0 : has(screen, ":loud") ? 95 : 45;
}

static bool build(const char *screen, uint32_t *now, bool relative)
{
    struct pod_chief *c = &M.chief;
    if (!strncmp(screen, "chief", 5)) {
        does(screen);
        if (has(screen, ":sent")) { *now += relative; c->sent_at = relative ? 1 : *now; }
        c->turn_at = *now - (has(screen, ":late") ? 17000 : has(screen, ":loud") ? 3000 : 6500);
        return true;
    }
    if (!strncmp(screen, "off", 3)) {
        if (has(screen, ":no")) { *now += relative; c->refused_at = relative ? 1 : *now; }
        return true;
    }
    if (!strncmp(screen, "decisions", 9)) {
        N.screen = POD_DECISIONS;
        decisions(screen);
        does(screen);
        return true;
    }
    if (has(screen, ":needs")) needs();
    if (!strncmp(screen, "live", 4)) {
        N.screen = POD_LIVE;
        does(screen);
        for (int i = 12; has(screen, ":hundred") && i < 100; i++) {
            char id[16], name[48];
            snprintf(id, sizeof id, "rep-%d", i + 1);
            snprintf(name, sizeof name, "Integration test %03d", i + 1);
            pod_model_agent(&M, id, name, i % 3 ? "codex" : "claude", "Lab");
            pod_model_turn(&M, id, "started", NULL, 0, T0);
        }
        if (has(screen, ":hundred")) N.live_y = 3 * POD_LIVE_STEP + 70;   // under a finger, between two rows
        if (has(screen, ":finger")) snprintf(F.finger, sizeof F.finger, "%s", has(screen, ":news") ? "be" : has(screen, ":line") ? "ota" : "desk");
        static const char *const NAMES[] = {"Weekly report for the shop", "mobile-release-candidate-build-forty-two", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", "Thi\u1ebft k\u1ebf l\u1ea1i trang ch\u1ee7",
                                            "a", "Shop monitor requests", "docs_of_the_api", "Internationalisation", "New price list for Europe"};
        for (int i = 0; has(screen, ":names") && i < 9; i++) snprintf(M.agents[i].name, sizeof M.agents[i].name, "%s", NAMES[i]);
        if (has(screen, ":offline")) pod_model_link(&M, false);
        static const char *const MARKS[] = {"cursor", "opencode", "grok", "amp", "pi", "devin", "nobody-knows-it", "fo", "copilot"};
        for (int i = 0; has(screen, ":marks") && i < 9; i++) snprintf(M.agents[i].engine, sizeof M.agents[i].engine, "%s", MARKS[i]);
        if (has(screen, ":team")) snprintf(N.team_id, sizeof N.team_id, "s2");
        if (has(screen, ":empty")) { pod_model_agents_begin(&M); pod_model_agents_end(&M); pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0); }
        note(screen, "fw");
        line(screen, "ota");
        for (int i = 0; i < 4; i++) {   // the one they are with has another engine
            static const char *const OF[] = {"codex", "muse", "fo", "cursor"};
            const size_t n = strlen(OF[i]), all = strlen(screen);
            if (all > n && !strcmp(screen + all - n, OF[i])) snprintf(((pod_agent_t *)pod_model_find(&M, "ota"))->engine, sizeof M.agents[0].engine, "%s", OF[i]);
        }
        if (has(screen, ":sends") || c->sending) {   // its pet does, for a second by now, or as long as the clock says
            snprintf(c->sends, sizeof c->sends, "%s", c->sending ? "fw" : "ota");
            c->sends_at = *now >= T0 ? *now - 1000 : 0;
            c->said_at = 1;
        }
        c->turn_at = *now - (has(screen, ":late") ? 17000 : 3000);
        return true;
    }
    if (!strncmp(screen, "look:", 5)) {
        char id[ID_MAX];
        snprintf(id, sizeof id, "%.*s", (int)strcspn(screen + 5, ":"), screen + 5);
        pod_agent_t *a = (pod_agent_t *)pod_model_find(&M, id);
        if (!a) return false;
        N.screen = POD_LIVE;
        snprintf(N.agent, sizeof N.agent, "%s", id);
        does(screen);
        if (has(screen, ":offline")) a->state = POD_OFFLINE;
        if (has(screen, ":long"))
            snprintf(a->name, sizeof a->name, "%.*s", CABLE_NAME_MAX - 1, "marketing-site-redesign-with-a-long-name");
        if (has(screen, ":long"))
            pod_model_recap(&M, id, "I went through the whole checkout flow and fixed the failing tests. The retry now waits for the "
                            "bank's answer, and the double charge is gone. I also added a test for a card that is declined twice.", false);
        note(screen, id);
        line(screen, id);
        c->turn_at = *now - (has(screen, ":late") ? 17000 : 3000);
        return true;
    }
    return false;
}

// --spec <out.json>: every run of the finished scene and every hit rect, for the design-spec export (dev only).
// Run kinds 1..5 are pro_canvas.c's private PRO_TEXT / PRO_RECT / PRO_IMAGE / PRO_RECT_AA / PRO_RECT_AA_STROKE; 16..19 are pod_draw.h's. Colours are RGB565
// (the scene's own) expanded to 8 bits per channel; build.py recovers the original hex from the C(0x...) sources.
static void json_str(FILE *f, const char *t)
{
    fputc('"', f);
    for (const unsigned char *p = (const unsigned char *)t; *p; p++) {
        if (*p == '"' || *p == '\\') fprintf(f, "\\%c", *p);
        else if (*p < 0x20) fprintf(f, "\\u%04x", *p);
        else fputc(*p, f);
    }
    fputc('"', f);
}
static void json_col(FILE *f, const char *key, unsigned v)
{
    fprintf(f, ",\"%s\":\"#%02x%02x%02x\",\"%s565\":%u", key, (v >> 11) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31, key, v);
}
static void write_spec(const char *path, const char *screen)
{
    FILE *f = fopen(path, "wb");
    if (!f) { perror(path); exit(1); }
    fprintf(f, "{\"screen\":"); json_str(f, screen);
    fprintf(f, ",\"width\":720,\"height\":720,\"runs\":[");
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        ht_rect_t b = ht_run_bounds(r);
        const char *kind = "unknown";
        switch (r->pro_kind) {
        case 1: kind = "text"; break; case 2: kind = "rect"; break; case 3: kind = "image"; break;
        case 4: kind = "rect-aa"; break; case 5: kind = "rect-aa-stroke"; break;
        case 16: kind = "pet-cell"; break; case 17: kind = "arc"; break; case 18: kind = "gradient"; break; case 19: kind = "triangle"; break;
        case 21: kind = "fade"; break;
        }
        fprintf(f, "%s{\"i\":%d,\"kind\":\"%s\",\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d", i ? "," : "", i, kind, b.x, b.y, b.w, b.h);
        if (r->pro_kind == 1) {
            const ht_pro_font_t *ft = r->pro_font;
            int size = ft == &ht_pro_24 ? 24 : ft == &ht_pro_32 ? 32 : ft == &ht_pro_42 ? 42 : ft == &ht_pro_56 ? 56 : 0;
            fprintf(f, ",\"text\":"); json_str(f, r->text);
            fprintf(f, ",\"size\":%d,\"line_height\":%d,\"clip_w\":%d,\"measured_w\":%d,\"align\":\"left\"", size, ft ? ft->height : 0, r->w, ht_pro_width(ft, r->text));
            json_col(f, "color", r->fg);
        } else if (r->pro_kind == 2) {
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", r->fg);
        } else if (r->pro_kind == 4) {   // anti-aliased rounded rect: radius and colour
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", r->fg);
        } else if (r->pro_kind == 5) {   // anti-aliased rect with a border: radius, border colour (color), fill colour in text[0..1]
            uint16_t fill; memcpy(&fill, r->text, sizeof fill);
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", r->fg); json_col(f, "fill", fill);
        } else if (r->pro_kind == 3) {
            fprintf(f, ",\"opacity\":%d", r->radius ? r->radius : 255);
        } else if (r->pro_kind == 16) {
            const ht_cell_frame_t *cf = r->bitmap.asset;
            fprintf(f, ",\"zoom8\":%d,\"cols\":%d,\"rows\":%d,\"cell\":%d", r->radius, cf->cols, cf->rows, cf->cell);
        } else if (r->pro_kind == 17) {
            int16_t a[2]; uint16_t u[2];   // arc_params_t: cx16 cy16 r16 w16 ...
            memcpy(a, r->text, 4); memcpy(u, r->text + 4, 4);
            fprintf(f, ",\"cx\":%.4f,\"cy\":%.4f,\"r\":%.4f,\"band\":%.4f", a[0] / 16.0, a[1] / 16.0, u[0] / 16.0, u[1] / 16.0);
            json_col(f, "color", r->fg);
        } else if (r->pro_kind == 18) {
            uint16_t g[2]; memcpy(g, r->text, 4);
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", g[0]); json_col(f, "color2", g[1]);
        } else if (r->pro_kind == 19) {
            int16_t v[6]; memcpy(v, r->text, 12);
            fprintf(f, ",\"points\":[[%.4f,%.4f],[%.4f,%.4f],[%.4f,%.4f]]", v[0] / 16.0, v[1] / 16.0, v[2] / 16.0, v[3] / 16.0, v[4] / 16.0, v[5] / 16.0);
            json_col(f, "color", r->fg);
        }
        fputc('}', f);
    }
    static const char *const act[] = {[POD_A_NONE] = "NONE", [POD_A_CHIEF] = "CHIEF", [POD_A_DECISION] = "DECISION", [POD_A_MODE] = "MODE", [POD_A_FOLLOW] = "FOLLOW",
                                       [POD_A_OPEN_TAB] = "OPEN_TAB", [POD_A_PICK_APP] = "PICK_APP"};
    fprintf(f, "],\"hits\":[");
    for (int i = 0; i < F.hit_count; i++) {
        const pod_hit_t *h = &F.hits[i];
        fprintf(f, "%s{\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"action\":\"%s\",\"arg\":%d,\"id\":", i ? "," : "", h->x, h->y, h->w, h->h,
                (unsigned)h->action < sizeof act / sizeof act[0] ? act[h->action] : "?", h->arg);
        json_str(f, h->id);
        fputc('}', f);
    }
    fprintf(f, "]}\n");
    fclose(f);
}

static bool write_ppm(const char *path, const uint16_t *px)
{
    FILE *f = !strcmp(path, "-") ? stdout : fopen(path, "wb");
    if (!f) { perror(path); return false; }
    fprintf(f, "P6\n720 720\n255\n");
    for (int i = 0; i < 720 * 720; i++) {
        unsigned v = px[i];
        unsigned char rgb[3] = {(unsigned char)((v >> 11) * 255 / 31), (unsigned char)(((v >> 5) & 63) * 255 / 63),
                                (unsigned char)((v & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, f);
    }
    const bool ok = !ferror(f);
    return fclose(f) == 0 && ok;
}

int main(int argc, char **argv)
{
    const char *spec = NULL;
    for (int i = 1; i + 1 < argc; i++)
        if (!strcmp(argv[i], "--spec")) { spec = argv[i + 1]; memmove(argv + i, argv + i + 2, (size_t)(argc - i - 2) * sizeof *argv); argc -= 2; break; }
    if (argc < 3) { fprintf(stderr, "usage: pod_render [--spec out.json] <screen> <out.ppm> [now_ms]\n"); return 2; }
    const char *screen = argv[1];
    const bool timing = !strncmp(screen, "time:", 5);
    if (timing) screen += 5;
    while (!has(screen, ":flat") && pod_key_work()) {}
    uint32_t now = argc > 3 ? (uint32_t)strtoul(argv[3], NULL, 10) : T0;
    demo();
    ht_scene_clear(&S, ht_rgb(0xffffffu));
    F.scene = &S;
    F.mic_level = 45;
    if (!strncmp(screen, "ota:", 4)) {
        const bool restart = !strcmp(screen + 4, "restart");
        ph_view_ota(&F, "0.1.1", "0.1.2", restart ? 100 : atoi(screen + 4), restart);
    } else if (!strcmp(screen, "waiting")) {
        ph_chief_sleep(&S);
    } else if (build(screen, &now, argc > 3)) {
        ph_render(&F, &N, &M, now);
    } else {
        fprintf(stderr, "unknown screen: %s\n", screen);
        return 2;
    }
    if (spec) write_spec(spec, screen);
    static uint16_t px[720 * 720];
    ht_rect_t all = {0, 0, 720, 720};
    if (timing) {   // a whole frame as the device makes it: the scene, the light's picture, and the glass in 24-row strips
        enum { REPS = 50 };
        struct timespec a, b;
        double best = 1e30;
        for (int rep = 0; rep < REPS; rep++) {
            clock_gettime(CLOCK_MONOTONIC, &a);
            ht_scene_clear(&S, ht_rgb(0xffffffu));
            if (!strncmp(screen, "ota:", 4)) ph_view_ota(&F, "0.1.1", "0.1.2", atoi(screen + 4), false);
            else ph_render(&F, &N, &M, now + (uint32_t)rep * POD_PH_ANIM_MS);
            ph_light_paint();
            for (int y = 0; y < 720; y += 24) { ht_rect_t st = {0, (int16_t)y, 720, 24}; ht_raster(&S, st, px); }
            clock_gettime(CLOCK_MONOTONIC, &b);
            const double us = (double)(b.tv_sec - a.tv_sec) * 1e6 + (double)(b.tv_nsec - a.tv_nsec) / 1e3;
            if (us < best) best = us;
        }
        printf("%s: %d runs; best frame %.0f us\n", screen, S.count, best);
        return 0;
    }
    ph_light_paint();
    ht_raster(&S, all, px);
    if (!write_ppm(argv[2], px)) return 1;
    if (strcmp(argv[2], "-")) printf("%s: %d runs, %d hits\n", screen, S.count, F.hit_count);
    return 0;
}
