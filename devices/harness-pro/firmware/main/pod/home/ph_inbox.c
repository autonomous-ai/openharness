// Notices. Keep the questions in front of the updates, in the same order here and on Home.
// Each row still opens the exact cable request that was on the glass at touch-down.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
#define ELL "\xe2\x80\xa6"
enum { TOP = 120, PITCH = 170, SHOWN = 3, LEFT = 40, RIGHT = POD_W - LEFT, AV_ART = 92,
       TEXT_X = 152, TEXT_W = RIGHT - TEXT_X, MSG_PITCH = 39, AV_FILL = PH_AGENT_BG,
       MAX_ITEMS = POD_UNREAD_MAX + (POD_AGENTS_MAX > HT_NEEDS_MAX ? POD_AGENTS_MAX : HT_NEEDS_MAX) };
static const ht_pro_font_t *const MSG = &ph_sb_32, *const META_F = &ph_sb_26;

// need: a Needs you row (a may be NULL: its agent is off the roster); else u: an unread entry; else a: an asking agent.
typedef struct { const pod_agent_t *a; const pod_unread_t *u; const ht_need_t *need; } item_t;

// The order pod_notice_count counts, so Home's card and this list agree (A1).
static int collect(const pod_model_t *m, item_t out[MAX_ITEMS])
{
    int n = 0;
    if (m->needs_on) {
        // Two bounded passes keep both groups stable. Leave the model and its open page alone.
        for (int updates = 0; updates <= 1; updates++)
            for (int i = 0; i < m->needs.count; i++) {
                const ht_need_t *r = &m->needs.row[i];
                if (ht_need_proceeds(r) == updates) out[n++] = (item_t){pod_model_find(m, r->agent), NULL, r};
            }
    } else
        for (int i = 0; i < m->agent_count && n < MAX_ITEMS; i++)
            if (pod_model_eff(m, &m->agents[i]) == POD_ASKING) out[n++] = (item_t){&m->agents[i], NULL, NULL};
    const int first = n;
    for (int i = 0; i < m->unread_count && n < MAX_ITEMS; i++) {
        const pod_agent_t *ag = pod_model_find(m, m->unread[i].agent);
        // listed above by its row or its question; the entry waits for when that goes
        if (m->needs_on ? pod_model_holds_row(m, m->unread[i].agent) : ag && pod_model_eff(m, ag) == POD_ASKING) continue;
        out[n++] = (item_t){ag, &m->unread[i], NULL};
    }
    for (int i = first + 1; i < n; i++) {   // newest first by the entries' own times (a stable insertion sort; the model already keeps them so)
        item_t it = out[i];
        int j = i;
        while (j > first && (int32_t)(it.u->at_ms - out[j - 1].u->at_ms) > 0) { out[j] = out[j - 1]; j--; }
        out[j] = it;
    }
    return n;
}

int ph_inbox_pitch(void) { return PITCH; }

// An item's age at now_ms in ms, as its row writes it: a Needs you row's (ht_need_age_ms), an entry's (ht_since_ms).
// False: none, an asking agent's question.
static bool item_age(const item_t *it, uint32_t now_ms, uint64_t *ms)
{
    if (it->need) *ms = ht_need_age_ms(it->need, now_ms);
    else if (it->u) *ms = ht_since_ms(now_ms, it->u->at_ms);
    else return false;
    return true;
}
// Its words, "4m"; "" with none.
static void item_age_text(const item_t *it, uint32_t now_ms, char *out, size_t cap)
{
    uint64_t ms;
    if (item_age(it, now_ms, &ms)) pod_fmt_age(out, cap, (uint32_t)(ms / 1000));
    else out[0] = 0;
}

// The notice's one-line text: an entry's first sentence ("Done"/"Failed" when it has none), a row's line, an asking agent's question.
static void item_line(const item_t *it, char *out, size_t cap)
{
    if (it->u) {
        ph_first_sentence(out, cap, it->u->text);
        if (!out[0]) snprintf(out, cap, "%s", it->u->kind == POD_UNREAD_FAILED ? "Failed" : "Done");
    } else {
        snprintf(out, cap, "%s", it->need ? it->need->text : it->a->question);
        for (char *c = out; *c; c++) if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';
        pod_utf8_trim(out);
    }
}

int ph_notices_top(const pod_model_t *m, int max, ph_notice_line_t *out)
{
    item_t it[MAX_ITEMS];
    const int n = collect(m, it);
    int k = 0;
    for (; k < n && k < max; k++) {
        if (it[k].need) pod_model_need_who(m, it[k].need, &out[k].name, &out[k].engine);
        else {
            out[k].engine = it[k].a ? it[k].a->engine : NULL;
            out[k].name = it[k].a ? it[k].a->name : it[k].u ? it[k].u->name : "";
        }
        item_line(&it[k], out[k].text, sizeof out[k].text);
        item_age_text(&it[k], m->clock_ms, out[k].age, sizeof out[k].age);
    }
    return k;
}

static int visible_rows(const pod_model_t *m) { return m->chief.enabled ? 4 : SHOWN; }

int ph_inbox_max_row(const pod_model_t *m)
{
    item_t it[MAX_ITEMS];
    int n = collect(m, it);
    return n > visible_rows(m) ? n - visible_rows(m) : 0;
}

// The pet's REST frame (a fixed clock: the list does not move) fitted in the avatar box, centred on (cx, cy). No pet: the logo, else ">_".
static void face_art(ht_scene_t *s, int cx, int cy, const char *engine)
{
    if (engine && pod_pet_for(engine)) {
        pod_pet_draw_flat(s, cx - AV_ART / 2, cy - AV_ART / 2, AV_ART, engine, POD_SCENE_REST, 0, 0, AV_FILL, 8);   // the avatar box is one colour: the face is baked once
        return;
    }
    if (engine && pod_logo_draw(s, cx - 24, cy - 24, 48, engine)) return;
    int w = ht_pro_width(&ph_mono_26, ">_");
    ph_text(s, cx - w / 2, cy, w + 2, &ph_mono_26, PH_ROOM_INK, ">_");
}

// The text in at most two rows of `w`; a longer one ends its second row with an ellipsis.
static int two_rows(const char *text, int w, char rows[3][POD_ROW_MAX])
{
    int n = pod_wrap(text, MSG, w, 3, rows);
    if (n == 3) {
        n = 2;
        char *r = rows[1];
        size_t len = strlen(r);
        for (;;) {
            char t[POD_ROW_MAX + 4];
            snprintf(t, sizeof t, "%s" ELL, r);
            if (ht_pro_width(MSG, t) <= w || len == 0) { snprintf(r, POD_ROW_MAX, "%s", t); break; }
            do { len--; } while (len && ((unsigned char)r[len] & 0xc0) == 0x80);
            r[len] = 0;
            while (len && r[len - 1] == ' ') r[--len] = 0;
        }
    }
    return n;
}

static bool waiting(const item_t *it)
{
    return !it->u && (!it->need || !ht_need_proceeds(it->need));
}

static const char *label(const item_t *it)
{
    if (it->u) return it->u->kind == POD_UNREAD_FAILED ? "Failed" : "Done";
    if (!it->need) return "Question";
    if (ht_need_proceeds(it->need)) return "Update";
    if (it->need->act & HT_NEED_PICK) return "Choose";
    if (it->need->act & HT_NEED_VOICE) return "Reply";
    return "Review";
}

static void row(pod_out_frame_t *f, const pod_model_t *m, const item_t *it, int y)
{
    ht_scene_t *s = f->scene;
    const pod_agent_t *a = it->a;
    const ht_need_t *r = it->need;
    const char *name, *engine = a ? a->engine : NULL;
    if (r) pod_model_need_who(m, r, &name, &engine);
    else if (a && a->name[0]) name = a->name;
    else name = it->u && it->u->name[0] ? it->u->name : "Agent";

    char text[POD_UNREAD_TEXT > 320 ? POD_UNREAD_TEXT : 320], rows[3][POD_ROW_MAX], when[4], age[24];
    item_line(it, text, sizeof text);
    item_age_text(it, m->clock_ms, when, sizeof when);
    if (m->chief.enabled) snprintf(age,sizeof age,"%s",strcmp(when,"now") ? when : "");
    else snprintf(age, sizeof age, "%s%s%s", label(it), *when ? " \xc2\xb7 " : "", when);
    const int aw = ht_pro_width(META_F, age), n = two_rows(text, TEXT_W, rows);
    const unsigned ink = waiting(it) ? PH_PILL_ASK : it->u && it->u->kind == POD_UNREAD_FAILED ? PH_NOTICE1 : PH_MUTED;
    if (!m->chief.enabled || y>30)
        ht_pro_rect(s, m->chief.enabled ? TEXT_X : LEFT, y - 10, RIGHT - (m->chief.enabled ? TEXT_X : LEFT), 2, 0, C(m->chief.enabled ? 0x16212C : PH_RAISED));
    face_art(s, 84, y + 74, engine);
    char fitted[128];
    ph_fit(fitted, sizeof fitted, name, META_F, TEXT_W - aw - 16);
    ht_pro_text(s, TEXT_X, y + 11, TEXT_W - aw - 16, META_F, C(ink), fitted);
    if (*age) ht_pro_text(s, RIGHT - aw, y + 11, aw + 2, META_F, C(m->chief.enabled ? 0x9EADBD : ink), age);
    for (int i = 0; i < n; i++) ht_pro_text(s, TEXT_X, y + 54 + i * MSG_PITCH, TEXT_W, MSG, C(PH_INK), rows[i]);

    // A Needs you row opens its page (NEED); a row with an unread entry marks it read (OPEN_NOTIF); an asking agent has none: FOLLOW opens it by id.
    const int hy = y - 10, hh = PITCH;
    if (r) pod_hit_add_id(f, 0, hy, POD_W, hh, POD_A_NEED, (int)(r - m->needs.row), r->id);
    else if (it->u) pod_hit_add_id(f, 0, hy, POD_W, hh, POD_A_OPEN_NOTIF, (int)(it->u - m->unread), it->u->agent);
    else pod_hit_add_id(f, 0, hy, POD_W, hh, POD_A_FOLLOW, (int)(a - m->agents), a->id);
}

void ph_view_inbox(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    (void)now_ms;
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);
    item_t it[MAX_ITEMS];
    const int n = collect(m, it);
    if (m->chief.enabled) {
        const int first = nav->stack[nav->depth-1].scroll;
        const int max = n > visible_rows(m) ? n - visible_rows(m) : 0;
        const int start = first < 0 ? 0 : first > max ? max : first;
        for (int i=start; i<n && i<start+visible_rows(m); i++) row(f,m,&it[i],30+(i-start)*PITCH);
        return;
    }
    ph_text(s, 183, 45, 150, &ph_sb_34, PH_INK, "Notices");
    if (!n) return;
    int asks = 0;
    while (asks < n && waiting(&it[asks])) asks++;
    const int updates = n - asks;
    int end = RIGHT;
    char count[24];
    if (updates) {
        snprintf(count, sizeof count, "%d update%s", updates, updates == 1 ? "" : "s");
        const int w = ht_pro_width(META_F, count);
        ph_text(s, end - w, 45, w + 2, META_F, PH_MUTED, count);
        end -= w + 28;
    }
    if (asks) {
        snprintf(count, sizeof count, "%d waiting", asks);
        const int w = ht_pro_width(META_F, count);
        ph_text(s, end - w, 45, w + 2, META_F, PH_NOTICE1, count);
    }
    const pod_frame_t *fr = &nav->stack[nav->depth - 1];
    int max = n > SHOWN ? n - SHOWN : 0;
    int first = fr->scroll < 0 ? 0 : fr->scroll > max ? max : fr->scroll;
    for (int i = first; i < n && i < first + SHOWN; i++) row(f, m, &it[i], TOP + (i - first) * PITCH);
}

// Ms to the next change of what Notices shows: a visible row's age text, a Needs you row's or an entry's ("now", then
// minutes, hours, days), turns over at a whole minute, hour or day. Nothing else on the screen moves, so it is not redrawn
// (nor its scene rebuilt under the lock) until then, or until the model changes it.
uint32_t ph_inbox_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    item_t it[MAX_ITEMS];
    const int n = collect(m, it), max = n > visible_rows(m) ? n - visible_rows(m) : 0;
    const pod_frame_t *fr = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    const int scroll = fr ? fr->scroll : 0, first = scroll < 0 ? 0 : scroll > max ? max : scroll;
    uint32_t next = UINT32_MAX;
    bool aged = false;
    for (int i = first; i < n && i < first + visible_rows(m); i++) {
        uint64_t age;
        if (!item_age(&it[i], now_ms, &age)) continue;   // an asking agent's "asks" has no clock
        const uint32_t ms = pod_age_next_ms(age);
        if (ms < next) next = ms;
        aged = true;
    }
    return aged ? next : 60000;   // nothing visible has an age: the model's own changes redraw it
}
