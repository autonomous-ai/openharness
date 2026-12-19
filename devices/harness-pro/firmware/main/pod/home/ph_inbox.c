// Pets Notices (mockup "Notices", option B): the black ground of the agent room (#4949); the header at the left, "Notices" in bold with "N new" after it. Rows from y 120, 170 px
// apart, three visible, a drag scrolls by rows: a 110 px avatar box (the pet's REST frame, still; an engine without a pet: its logo or ">_"),
// a light speech bubble (470 wide, a small tail to the avatar) with the agent's name and its age at the right ("asks" for an asking agent),
// then the text in at most two rows, the second cut with an ellipsis. Order: the asking agents (model order, their question), then the unread
// entries newest first (the entry's first sentence). A tap on a row registers POD_A_OPEN_NOTIF with the agent id (the glue resolves it against
// model->unread); an asking agent has no unread entry: POD_A_FOLLOW, which the glue resolves to an index in model->agents.
// With needs on, the Needs you rows take the asking agents' place: every row in the frame's order ("asks · 4m", its line, its name and pet as
// pod_model_need_who gives them), a tap POD_A_NEED with the row's index and id; then the unread entries of agents that hold no row.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
#define ELL "\xe2\x80\xa6"
enum { BG = PH_AGENT_BG, TOP = 120, PITCH = 170, SHOWN = 3, ROW_H = 150, AV_X = 60, AV_Y = 8, AV = 110, AV_ART = 92, BUB_X = 190, BUB_W = 470, PAD_X = 26, PAD_TOP = 20,
       PAD_BOT = 22, NAME_H = 30, MSG_PITCH = 39, MAX_ITEMS = 40, TAIL_X = 181, TAIL_Y = 52 };
// The Notices letter's paper (owner, UI review option B): the letter card, this list and the recap are one family. The avatar box is the
// ground's black (#4949): it melts into it, as the agent room's pet does, and the face is the pet's black twin (no warm rim).
enum { BUB_FILL = PH_LETTER, INK = PH_LETTER_INK, META = PH_LETTER_WHO, AV_FILL = PH_AGENT_BG, HEAD_INK = PH_ROOM_INK, HEAD_MUTED = PH_ROOM_MUTED };
static const ht_pro_font_t *const MSG = &ph_sb_32, *const META_F = &ph_sb_22;

// need: a Needs you row (a may be NULL: its agent is off the roster); else u: an unread entry; else a: an asking agent.
typedef struct { const pod_agent_t *a; const pod_unread_t *u; int unread_index; const ht_need_t *need; } item_t;

// The order pod_notice_count counts, so Home's card and this list agree (A1).
static int collect(const pod_model_t *m, item_t out[MAX_ITEMS])
{
    int n = 0;
    if (m->needs_on)   // a proceeding card is a row too
        for (int i = 0; i < m->needs.count && n < MAX_ITEMS; i++) out[n++] = (item_t){pod_model_find(m, m->needs.row[i].agent), NULL, -1, &m->needs.row[i]};
    else
        for (int i = 0; i < m->agent_count && n < MAX_ITEMS; i++)
            if (pod_model_eff(m, &m->agents[i]) == POD_ASKING) out[n++] = (item_t){&m->agents[i], NULL, -1, NULL};
    const int first = n;
    for (int i = 0; i < m->unread_count && n < MAX_ITEMS; i++) {
        const pod_agent_t *ag = pod_model_find(m, m->unread[i].agent);
        // listed above by its row or its question; the entry waits for when that goes
        if (m->needs_on ? pod_model_holds_row(m, m->unread[i].agent) : ag && pod_model_eff(m, ag) == POD_ASKING) continue;
        out[n++] = (item_t){ag, &m->unread[i], i, NULL};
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

// An item's age at now_ms in ms, as its row writes it: a Needs you row's (ht_need_age_ms), an entry's (a time ahead of now
// reads 0). False: none, an asking agent's question.
static bool item_age(const item_t *it, uint32_t now_ms, uint64_t *ms)
{
    if (it->need) *ms = ht_need_age_ms(it->need, now_ms);
    else if (it->u) {
        const int32_t d = (int32_t)(now_ms - it->u->at_ms);
        *ms = d > 0 ? (uint64_t)d : 0;
    } else return false;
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

int ph_inbox_max_row(const pod_model_t *m)
{
    item_t it[MAX_ITEMS];
    int n = collect(m, it);
    return n > SHOWN ? n - SHOWN : 0;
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

static void row(pod_out_frame_t *f, const pod_model_t *m, const item_t *it, int y)
{
    ht_scene_t *s = f->scene;
    const pod_agent_t *a = it->a;
    const ht_need_t *r = it->need;
    char text[POD_UNREAD_TEXT > 320 ? POD_UNREAD_TEXT : 320], rows[3][POD_ROW_MAX], when[4], age[12];   // "asks · 59m"
    const char *name, *engine = a ? a->engine : NULL;
    item_age_text(it, m->clock_ms, when, sizeof when);
    if (it->u) {
        ph_first_sentence(text, sizeof text, it->u->text);
        snprintf(age, sizeof age, "%s", when);
        name = a && a->name[0] ? a->name : it->u->name[0] ? it->u->name : "Agent";
    } else {
        snprintf(text, sizeof text, "%s", r ? r->text : a->question);
        for (char *c = text; *c; c++) if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';
        if (r) snprintf(age, sizeof age, "asks \xc2\xb7 %s", when);   // how long ago it asked (#5735)
        else snprintf(age, sizeof age, "%s", "asks");
        if (r) pod_model_need_who(m, r, &name, &engine);   // as its page and Home name it
        else name = a->name[0] ? a->name : "Agent";
    }
    const int tw = BUB_W - 2 * PAD_X, n = two_rows(text, tw, rows);
    const int h = PAD_TOP + NAME_H + 4 + n * MSG_PITCH + PAD_BOT;

    ht_pro_rect_aa(s, AV_X, y + AV_Y, AV, AV, 28, C(AV_FILL));
    face_art(s, AV_X + AV / 2, y + AV_Y + AV / 2, engine);
    ht_pro_rect_aa(s, BUB_X, y, BUB_W, h, 30, C(BUB_FILL));
    {   // the tail: the left half of a 26 px square turned 45 degrees at (181, y + 52), pointing at the avatar
        const int cy = y + TAIL_Y + 13, x0 = TAIL_X - 5;
        pod_tri(s, (BUB_X + 1) * 16, (cy - 18) * 16, (BUB_X + 1) * 16, (cy + 18) * 16, x0 * 16, cy * 16, C(BUB_FILL));
    }
    int aw = ht_pro_width(META_F, age), nw = ht_pro_width(META_F, name), room = tw - aw - 16;
    if (nw > room) nw = room > 0 ? room : 0;
    const int ly = y + PAD_TOP;
    if (nw > 0) ht_pro_text(s, BUB_X + PAD_X, ly, nw, META_F, C(META), name);
    ht_pro_text(s, BUB_X + BUB_W - PAD_X - aw, ly, aw + 2, META_F, C(META), age);
    for (int i = 0; i < n; i++) ht_pro_text(s, BUB_X + PAD_X, ly + NAME_H + 4 + i * MSG_PITCH, tw, MSG, C(INK), rows[i]);

    // A Needs you row opens its page (NEED); a row with an unread entry marks it read (OPEN_NOTIF); an asking agent has none: FOLLOW opens it by id.
    const int hy = y - (PITCH - ROW_H) / 2, hh = PITCH;
    if (r) pod_hit_add_id(f, 0, hy < 0 ? 0 : hy, POD_W, hh, POD_A_NEED, (int)(r - m->needs.row), r->id);
    else if (it->u) pod_hit_add_id(f, 0, hy < 0 ? 0 : hy, POD_W, hh, POD_A_OPEN_NOTIF, it->unread_index, it->u->agent);
    else pod_hit_add_id(f, 0, hy < 0 ? 0 : hy, POD_W, hh, POD_A_FOLLOW, (int)(a - m->agents), a->id);
}

void ph_view_inbox(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    (void)now_ms;
    ht_scene_t *s = f->scene;
    s->background = C(BG);
    item_t it[MAX_ITEMS];
    int n = collect(m, it);
    {   // "Notices" at the left, "N new" 14 px after it, on the same baseline
        const int w = ht_pro_width(&ph_sb_34, "Notices");
        ht_pro_text(s, 60, 40, w + 2, &ph_sb_34, C(HEAD_INK), "Notices");
        if (n > 0) {
            char cnt[16];
            snprintf(cnt, sizeof cnt, "%d new", n);
            ht_pro_text(s, 60 + w + 14, 40 + (ph_sb_34.height - ph_sb_26.height) * 4 / 5, ht_pro_width(&ph_sb_26, cnt) + 2, &ph_sb_26, C(HEAD_MUTED), cnt);
        }
    }
    if (n == 0) {
        const char *msg = "Nothing new";
        int w = ht_pro_width(&ph_rg_36, msg);
        ph_text(s, (POD_W - w) / 2, POD_W / 2, w + 2, &ph_rg_36, PH_ROOM_MUTED, msg);
        return;
    }
    const pod_frame_t *fr = &nav->stack[nav->depth - 1];
    int max = ph_inbox_max_row(m);
    int first = fr->scroll < 0 ? 0 : fr->scroll > max ? max : fr->scroll;
    for (int i = first; i < n && i < first + SHOWN; i++) row(f, m, &it[i], TOP + (i - first) * PITCH);
}

// Ms to the next change of what Notices shows: a visible row's age text, a Needs you row's or an entry's ("now", then
// minutes, hours, days), turns over at a whole minute, hour or day. Nothing else on the screen moves, so it is not redrawn
// (nor its scene rebuilt under the lock) until then, or until the model changes it.
uint32_t ph_inbox_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    item_t it[MAX_ITEMS];
    const int n = collect(m, it), max = n > SHOWN ? n - SHOWN : 0;
    const pod_frame_t *fr = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    const int scroll = fr ? fr->scroll : 0, first = scroll < 0 ? 0 : scroll > max ? max : scroll;
    uint32_t next = UINT32_MAX;
    bool aged = false;
    for (int i = first; i < n && i < first + SHOWN; i++) {
        uint64_t age;
        if (!item_age(&it[i], now_ms, &age)) continue;   // an asking agent's "asks" has no clock
        const uint32_t ms = pod_age_next_ms(age);
        if (ms < next) next = ms;
        aged = true;
    }
    return aged ? next : 60000;   // nothing visible has an age: the model's own changes redraw it
}
