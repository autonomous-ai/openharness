// Chief on the round dial, for the host: the Pro's own files as chief_build.h has them, with a finger, a computer and a clock that a test moves.
// One command a line on stdin, and for each one line of JSON on stdout: what the dial shows, and what it asked of the app meanwhile.
//   link 0|1, the cable (chief 0 comes with it)                  chief 0|1 (he is there, and the computer knows lines)
//   agents <id>:<engine>:<app>[:<name, _ for a space>] ...       turn <id> <kind> ...       asks <id>, on its screen       apps <id>:<name, _ for a space>:<count> ...       front <id>, the app in front on the computer       news <id> ...       order <id> ..., whom they had to do with last
//   decisions <mode> [<id>|<topic>|<agent>|<engine>|<pick>|<0 or 1, urgent>[|<minutes since it opened>];...]       green <id>
//   down|move|up <x> <y>      press|release, the side button; held for 0.8 s the glass turns dark and the face hears of it      wait <ms>
//   hears <0..100>  said      how loud they are at the open microphone; and they pause: what they said goes to him
//   speaks <0..100>  spoke    his clip begins, that loud; and is over. On LIVE it is that of the green key they pressed
//   toast <words>             waiting 0|1 (asleep, until the computer comes)
//   picture <file.ppm>        the glass, black outside of its round
// The rules of a talk that are the app's (the pauses, the twenty seconds) are not here: said, speaks and spoke stand for them.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "chief_live.h"
#include "chief_panel.h"
#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pod/round_light.h"

enum { EPOCH = 1800000000 };   // the computer's time as the dial starts
static pod_ui_t ui;
static uint32_t now = 1000;
static uint32_t holds_at;                          // when the side button that is down has been held, 0 none, or it was
static ht_scene_t scenes[2];
static int shown = -1;                             // the scene that is on the glass, -1 none yet
static uint16_t glass[HT_WIDTH * HT_HEIGHT];       // in the panel's byte order, written by damage alone, as the panel is

static void fail(const char *what) { fprintf(stderr, "chief_sim: %s\n", what); exit(1); }

static void draw(void)
{
    static uint16_t part[HT_WIDTH * HT_HEIGHT], whole[HT_WIDTH * HT_HEIGHT];
    ht_scene_t *next = &scenes[shown == 0];
    ht_scene_clear(next, 0);
    pod_ui_render(&ui, next, now);
    if (next->count == HT_RUNS) fail("more than a picture holds");
    ph_light_paint();
    ht_damage_t d;
    ht_damage(shown < 0 ? NULL : &scenes[shown], next, &d);
    for (int i = 0; i < d.count; i++) {
        const ht_rect_t r = d.rect[i];
        if ((r.x | r.y | r.w | r.h) & 1) fail("a part to draw with an odd edge: this panel takes whole pairs of pixels");
        chief_raster(next, r, part);
        for (int y = 0; y < r.h; y++) memcpy(glass + (r.y + y) * HT_WIDTH + r.x, part + y * r.w, (size_t)r.w * sizeof *glass);
    }
    shown = next == &scenes[1];
    chief_raster(next, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, whole);
    if (memcmp(glass, whole, sizeof whole)) fail("what changed was not drawn anew everywhere");
}

static void wait_ms(uint32_t ms)
{
    for (const uint32_t until = now + ms; now != until;) {
        const uint32_t next = pod_ui_wake_ms(&ui, now), left = until - now, step = next < left ? next : left;
        now += holds_at && holds_at - now < step ? holds_at - now : step;
        if (now == holds_at) {
            holds_at = 0;
            pod_ui_button_held(&ui);
        }
        const bool due = pod_ui_clock_tick(&ui, now);
        if (pod_ui_take_changed(&ui) || due) draw();
    }
}

static char *field(char **rest, const char *ends)   // the next one, "" when there is none
{
    static char none[1];
    return *rest ? strsep(rest, ends) : none;
}

static void agents(char *rest)
{
    pod_roster_row_t rows[POD_AGENTS_MAX];
    int n = 0;
    for (char *row; n < POD_AGENTS_MAX && *(row = field(&rest, " "));) {
        const char *id = field(&row, ":"), *engine = field(&row, ":"), *app = field(&row, ":"), *name = field(&row, ":");
        for (char *p = row = (char *)name; (p = strchr(p, '_'));) *p = ' ';
        rows[n++] = (pod_roster_row_t){.id = id, .name = *name ? name : id, .engine = engine, .machine = "Mac", .host = app};
    }
    pod_ui_roster(&ui, rows, n);
}

static struct { pod_app_t rows[POD_APPS_MAX]; int n; char front[CABLE_APP_ID_MAX]; } computer;

static void apps(char *rest)
{
    pod_app_t *const rows = computer.rows;
    memset(rows, 0, sizeof computer.rows);
    int n = 0;
    for (char *row; n < POD_APPS_MAX && *(row = field(&rest, " ")); n++) {
        snprintf(rows[n].id, sizeof rows[n].id, "%s", field(&row, ":"));
        snprintf(rows[n].name, sizeof rows[n].name, "%s", field(&row, ":"));
        for (char *p = rows[n].name; (p = strchr(p, '_'));) *p = ' ';
        rows[n].count = (uint8_t)atoi(field(&row, ":"));
    }
    computer.n = n;
    pod_ui_apps(&ui, rows, n, computer.front, now);
}

static void news(char *rest)
{
    const char *ids[POD_NEWS_MAX];
    int n = 0;
    for (const char *id; n < POD_NEWS_MAX && *(id = field(&rest, " "));) ids[n++] = id;
    pod_model_news(&ui.model, ids, n);
    pod_ui_unsettle(&ui);
}

static void order(char *rest)
{
    for (int i = 0; i < POD_FAMILIAR_MAX; i++) snprintf(ui.model.familiar[i], sizeof ui.model.familiar[i], "%s", field(&rest, " "));
    pod_ui_unsettle(&ui);
}

static void decisions(char *rest)
{
    static decision_t list[DEC_MAX];
    memset(list, 0, sizeof list);
    const char *mode = field(&rest, " ");
    int n = 0;
    for (char *row; n < DEC_MAX && *(row = field(&rest, ";")); n++) {
        decision_t *d = &list[n];
        snprintf(d->id, sizeof d->id, "%s", field(&row, "|"));
        snprintf(d->topic, sizeof d->topic, "%s", field(&row, "|"));
        snprintf(d->agent, sizeof d->agent, "%s", field(&row, "|"));
        snprintf(d->engine, sizeof d->engine, "%s", field(&row, "|"));
        snprintf(d->pick, sizeof d->pick, "%s", field(&row, "|"));
        d->urgent = atoi(field(&row, "|"));
        const char *minutes = field(&row, "|");
        if (*minutes) d->since = EPOCH - 60u * (uint32_t)atoi(minutes);
    }
    decisions_set(&ui.model.decisions, list, n);
    decisions_mode(&ui.model.decisions, mode, now);
}

static void picture(const char *path)
{
    FILE *f = fopen(path, "wb");
    if (!f) fail("no picture can be written there");
    fprintf(f, "P6\n%d %d\n255\n", HT_WIDTH, HT_HEIGHT);
    for (int y = 0; y < HT_HEIGHT; y++) for (int x = 0; x < HT_WIDTH; x++) {
        const int dx = 2 * x + 1 - HT_WIDTH, dy = 2 * y + 1 - HT_HEIGHT;
        const uint16_t v = dx * dx + dy * dy > HT_WIDTH * HT_WIDTH ? 0 : __builtin_bswap16(glass[y * HT_WIDTH + x]);
        const uint8_t rgb[3] = {(uint8_t)(v >> 11 << 3), (uint8_t)((v >> 5 & 63) << 2), (uint8_t)((v & 31) << 3)};
        fwrite(rgb, sizeof rgb, 1, f);
    }
    if (fclose(f)) fail("the picture was not written");
}

// What is drawn past the round, or so near to its edge that it looks cut off. The ground is not: the bare night, or the plate of LIVE's keys, which is shaded.
static int outside(void)
{
    enum { WITHIN = HT_WIDTH - 8 };   // twice the distance from the middle: four px are left
    static ht_scene_t bare;
    static uint16_t ground[HT_WIDTH * HT_HEIGHT];
    bare = scenes[shown];
    const ht_rect_t first = bare.count ? ht_run_bounds(&bare.runs[0]) : (ht_rect_t){0};
    const bool plate = bare.count && bare.runs[0].pro_kind == POD_OWN && first.w == HT_WIDTH && first.h == HT_HEIGHT;   // it comes first
    bare.count = plate;
    chief_raster(&bare, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, ground);
    int n = 0;
    for (int y = 0; y < HT_HEIGHT; y++) for (int x = 0; x < HT_WIDTH; x++) {
        const int dx = 2 * x + 1 - HT_WIDTH, dy = 2 * y + 1 - HT_HEIGHT;
        n += dx * dx + dy * dy > WITHIN * WITHIN && glass[y * HT_WIDTH + x] != (plate ? ground[y * HT_WIDTH + x] : glass[0]);
    }
    return n;
}

static void words(void)   // every line of words on the glass, and its ink
{
    const ht_scene_t *s = &scenes[shown];
    printf("],\"words\":[");
    for (int i = 0, n = 0; i < s->count; i++) {
        const ht_run_t *r = &s->runs[i];
        if (!r->pro_font || !r->text[0]) continue;
        printf("%s{\"text\":\"", n++ ? "," : "");
        for (const char *p = r->text; *p; p++) printf(*p == '"' || *p == '\\' ? "\\%c" : "%c", *p);
        printf("\",\"ink\":%u,\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d}", r->fg, r->x, r->y, r->w, r->pro_height);
    }
}

static void keys(void)   // LIVE's keys where they are now, in their order, as the picture has them there
{
    chief_live_key_t seen[CHIEF_LIVE_SEEN];
    const int n = ui.nav.screen == POD_LIVE && !ui.nav.picking ? chief_live_seen(&ui.nav, &ui.model, now, seen) : 0;
    printf("],\"moving\":%d,\"keys\":[", ui.nav.slides_at != 0);
    for (int i = 0; i < n; i++) {
        const pod_key_t k = pod_key_read(&scenes[shown], seen[i].x - POD_KEY_W / 2, seen[i].y - POD_KEY_H / 2);
        printf("%s{\"id\":\"%s\",\"x\":%d,\"y\":%d,\"depth\":%d,\"green\":%d,\"lamp\":%d,\"figure\":\"%s\",\"much\":%d,\"works\":%d,\"light\":%d}", i ? "," : "", seen[i].a->id, seen[i].x, seen[i].y,
               k.depth, k.green, k.lamp, k.figure ? k.figure : "", k.much, k.works, k.light);
    }
}

static void tell(void)
{
    static const char *const FX[] = {[POD_FX_VOICE_BEGIN] = "voice.begin", [POD_FX_VOICE_END] = "voice.end",
        [POD_FX_VOICE_ABORT] = "voice.abort", [POD_FX_AGENT_OPEN] = "agent.open", [POD_FX_CHIEF] = "chief", [POD_FX_LINE] = "line"};
    const uint8_t *corner = (const uint8_t *)glass;   // as the panel gets them
    printf("{\"now\":%u,\"screen\":\"%s\",\"app\":\"%s\",\"page\":%d,\"decisions\":%u,\"decision\":%d,\"news\":%d,\"corner\":\"%02x%02x\",\"outside\":%d,\"hits\":[", (unsigned)now, pod_ui_screen_name(&ui),
           ui.nav.app, (ui.nav.app[0] ? ui.nav.app_y : ui.nav.live_y) / POD_LIVE_STEP, ui.model.decisions.rows, ui.model.decisions.offset / DEC_PITCH, (int)ui.model.news_count, corner[0], corner[1], outside());
    for (int i = 0; i < ui.frame.hit_count; i++) {
        const pod_hit_t *h = &ui.frame.hits[i];
        printf("%s{\"action\":%d,\"id\":\"%s\",\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d}", i ? "," : "", h->action, h->id, h->x, h->y, h->w, h->h);
    }
    words();
    keys();
    printf("],\"asked\":[");
    pod_out_t out[8];
    const int n = pod_ui_take_outs(&ui, out, 8);
    for (int i = 0; i < n; i++) printf("%s{\"fx\":\"%s\",\"agent\":\"%s\",\"row\":\"%s\"}", i ? "," : "", FX[out[i].fx], out[i].agent, out[i].row);
    printf("]}\n");
    fflush(stdout);
}

int main(void)
{
    static char line[16384];
    pod_ui_init(&ui);
    if (!round_light_take()) fail("no memory for the light");
    round_light_make();
    pod_key_unpack();
    pod_model_wall(&ui.model, EPOCH, now);
    draw();
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\n")] = 0;
        char *rest = line;
        const char *what = field(&rest, " ");
        struct pod_chief *c = &ui.model.chief;
        int x = 0, y = 0;
        bool changed;
        if (!strcmp(what, "link")) {
            const bool up = atoi(field(&rest, " "));
            if (!up) *c = (struct pod_chief){.theirs = c->theirs, .louds = c->louds};   // as pro_app_link
            pod_ui_link(&ui, up);
        }
        else if (!strcmp(what, "chief")) {
            const bool there = atoi(field(&rest, " "));
            if (!there) pod_ui_talk_over(&ui, NULL);
            if (!there && c->ready) c->gone_at = now;
            c->gone = !there;
            c->ready = c->lines = there;
            pod_ui_tell_screen(&ui);
        } else if (!strcmp(what, "agents")) agents(rest);
        else if (!strcmp(what, "apps")) apps(rest);
        else if (!strcmp(what, "news")) news(rest);
        else if (!strcmp(what, "order")) order(rest);
        else if (!strcmp(what, "front")) {
            snprintf(computer.front, sizeof computer.front, "%s", field(&rest, " "));
            pod_ui_apps(&ui, computer.rows, computer.n, computer.front, now);
        }
        else if (!strcmp(what, "asks")) {
            pod_ui_needs_on(&ui, true);
            pod_ui_question(&ui, field(&rest, " "), "Which one?");
        }
        else if (!strcmp(what, "turn")) {
            const char *id = field(&rest, " ");
            pod_ui_turn(&ui, id, field(&rest, " "), "", 0, now);
        }
        else if (!strcmp(what, "decisions")) decisions(rest);
        else if (!strcmp(what, "green")) decisions_green(&ui.model.decisions, field(&rest, " "), now);
        else if (!strcmp(what, "down") || !strcmp(what, "move") || !strcmp(what, "up")) {
            if (!rest || sscanf(rest, "%d %d", &x, &y) != 2) fail("a finger needs its place");
            pod_ui_touch(&ui, strcmp(what, "up") != 0, x, y, now, &changed);
        } else if (!strcmp(what, "press")) {
            holds_at = now + 800;
            pod_ui_button(&ui, now);
        } else if (!strcmp(what, "release")) holds_at = 0;
        else if (!strcmp(what, "toast")) pod_ui_toast(&ui, rest ? rest : "", now);
        else if (!strcmp(what, "waiting")) ui.waiting_for_host = atoi(field(&rest, " "));
        else if (!strcmp(what, "wait")) wait_ms((uint32_t)atoi(field(&rest, " ")));
        else if (!strcmp(what, "hears")) {
            ui.frame.mic_level = atoi(field(&rest, " "));
            c->heard_at = now;
        } else if (!strcmp(what, "said")) pod_ui_said(&ui, now);
        else if (!strcmp(what, "speaks")) {
            ui.frame.speech_level = atoi(field(&rest, " "));
            c->talk = c->speaking = true;
            c->thinking = c->fresh = false;
        } else if (!strcmp(what, "spoke")) {
            pod_ui_spoke(&ui);
            if (c->line[0]) pod_ui_talk_over(&ui, NULL);
        }
        else if (!strcmp(what, "picture")) picture(field(&rest, " "));
        else fail("no such command");
        draw();
        tell();
    }
    return 0;
}
