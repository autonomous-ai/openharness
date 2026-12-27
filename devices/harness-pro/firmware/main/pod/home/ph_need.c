// The Needs you card screen (mockup v3, frame 1), drawn instead of the top frame while nav->card.up: the row's engine
// logo and name, k/N beside Dismiss (#5498), Dismiss (#5603), the daemon's line, the letter and how long ago its agent
// asked (#5735), then by the row Clarify and Reply, Reply alone, a menu's choices and Send (#5326), where to answer it, or
// nothing. While its Reply records or sends: today's listening scene for the row's agent, alone.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
// Dismiss (#5603) at the name row's right, in the ✕'s place; the name's room from the letter's x to 16 px short of it.
enum { TOP = 100, LETTER_X = 40, LETTER_W = 640, NAME_Y = 24, NAME_H = 56, LOGO = 44, LOGO_GAP = 12, LINE_W = 600,
       KN_GAP = 16, DISMISS_X = 540, DISMISS_W = 156, NAME_X = LETTER_X, NAME_W = DISMISS_X - KN_GAP - NAME_X,
       BTN_Y = 604, BTN_W = 290, BTN_H = 84, BTN_LEFT = 60, BTN_RIGHT = 370, BTN_ALONE = 215, DIM_PCT = 40,
       // A menu's letter: two lines, the most any text of its row takes at the Pro's width (y 100..248), and the age in
       // the row under it (#5735); its three choices from y 306 at the letter's width, 76 tall, 12 apart, to y 558; its
       // line (no answer), ph_sb_26's 36 px cell, centred in the 46 px between them and Send: y 563..599 of 558..604.
       MENU_WINDOW = 2 * HT_NEEDS_PITCH, CHOICE_Y = 306, CHOICE_H = 76, CHOICE_STEP = 88, MENU_LINE_CY = 579,
       AGE_IN = 8 };   // the age's right edge, in from the letter's
typedef struct { unsigned rim, fill, ink; int edge; } button_t;
static const button_t REPLY = { 0x3EE05B, 0x1D3320, 0x3EE05B, 3 }, CLARIFY = { PH_BORDER, PH_RAISED, PH_INK, 2 };

void ph_fit(char *out, size_t cap, const char *t, const ht_pro_font_t *f, int w)
{
    snprintf(out, cap, "%s", t);
    for (char *c = out; *c; c++) if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';
    size_t len = strlen(out);
    while (len > 0 && ht_pro_width(f, out) > w) {
        do len--; while (len > 0 && ((unsigned char)out[len] & 0xC0) == 0x80);
        while (len > 0 && out[len - 1] == ' ') len--;
        snprintf(out + len, cap - len, "\xe2\x80\xa6");
    }
}
static void centre(ht_scene_t *s, int cx, int cy, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    const int w = ht_pro_width(f, t);
    ph_text(s, cx - w / 2, cy, w + 2, f, rgb, t);
}

// A pill at x, y: its rim round its fill and the label in `face`; dimmed it is all mixed 40 % over the page's black.
static void pill(ht_scene_t *s, int x, int y, int w, int h, const button_t *b, const ht_pro_font_t *face,
                 const char *label, bool on)
{
    const unsigned pct = on ? 100 : DIM_PCT;
    ht_pro_rect_aa(s, x, y, w, h, h / 2, C(ph_mix(b->rim, PH_AGENT_BG, pct)));
    ht_pro_rect_aa(s, x + b->edge, y + b->edge, w - 2 * b->edge, h - 2 * b->edge, h / 2 - b->edge,
                   C(ph_mix(b->fill, PH_AGENT_BG, pct)));
    centre(s, x + w / 2, y + h / 2, face, ph_mix(b->ink, PH_AGENT_BG, pct), label);
}
// A button at x: a pill that, dimmed, takes no tap.
static void button(pod_out_frame_t *f, int x, const button_t *b, const char *label, bool on, pod_action_t action,
                   const ht_needs_t *n)
{
    pill(f->scene, x, BTN_Y, BTN_W, BTN_H, b, &ph_sb_32, label, on);
    if (on) pod_hit_add_id(f, x, BTN_Y, BTN_W, BTN_H, action, n->index, n->row[n->index].id);
}

// Claude Code's usage-limit menu (#5326): the row's choices down the card, the one picked green, and Send under them. A
// label is in the Pro's line (ph_sb_26 within 600 px), which every label the daemon sends fits. A pick sends nothing;
// Send sends it, and reads Sending until the list answers. While a send of any page is out or the link is down every
// one is dimmed and takes no tap; Send is, too, until a choice is picked.
static void menu(pod_out_frame_t *f, const pod_model_t *m, const ht_need_t *row)
{
    const ht_needs_t *n = &m->needs;
    const bool on = m->linked && !n->sending[0];
    for (int i = 0; i < row->opts; i++) {
        char label[HT_NEED_LABEL + 4];
        ph_fit(label, sizeof label, row->opt[i].label, &ph_sb_26, LINE_W);
        const int y = CHOICE_Y + i * CHOICE_STEP;
        pill(f->scene, LETTER_X, y, LETTER_W, CHOICE_H, row->pick == i + 1 ? &REPLY : &CLARIFY, &ph_sb_26, label, on);
        if (on) pod_hit_add_id(f, LETTER_X, y, LETTER_W, CHOICE_H, POD_A_NEED_PICK, i, row->id);
    }
    const bool sending = n->sending_kind == HT_NEED_PICK && !strcmp(n->sending, row->id);
    button(f, BTN_ALONE, &REPLY, sending ? "Sending" : "Send", on && row->pick, POD_A_NEED_SEND, n);
}

// The page's text and its lines: the whole text once its slot holds it (laid out the first time it is drawn: its
// lines 0), else the row's line, laid out here at each draw.
static int page_text(pod_model_t *m, const ht_need_t *row, const char **text, const ht_need_line_t **lines)
{
    static ht_need_line_t laid[HT_NEEDS_TEXT_LINES];
    for (size_t i = 0; i < sizeof m->texts.slot / sizeof m->texts.slot[0]; i++) {
        ht_need_text_t *t = &m->texts.slot[i];
        if (!t->held || strcmp(t->id, row->id)) continue;
        if (!t->lines) t->lines = (uint8_t)ph_need_layout(t->text, t->line, HT_NEEDS_TEXT_LINES);
        if (t->lines) { *text = t->text; *lines = t->line; return t->lines; }
    }
    *text = row->text;
    *lines = laid;
    return ph_need_layout(row->text, laid, HT_NEEDS_TEXT_LINES);
}

void ph_need_body(pod_out_frame_t *f, pod_model_t *m)
{
    ht_scene_t *s = f->scene;
    const ht_needs_t *n = &m->needs;
    const ht_need_t *row = ht_needs_page(n);
    m->needs_lines = 0;
    if (!row) return;
    // The letter before all that sits within 18 px of it: its covers would paint over them. A menu's line goes over its
    // Send, and its letter keeps its two lines.
    const bool said = !strcmp(n->line_id, row->id), picks = row->act & HT_NEED_PICK;
    const int top = said && !picks ? TOP + HT_NEEDS_PITCH : TOP;
    const int window = picks ? MENU_WINDOW : said ? HT_NEEDS_WINDOW_LINE : HT_NEEDS_WINDOW;
    const char *text;
    const ht_need_line_t *lines;
    const int count = page_text(m, row, &text, &lines);
    m->needs_lines = (uint8_t)count;
    const int h = ph_need_letter(s, top, window, text, lines, count, row->scroll, !m->linked, m->chief.enabled);
    {   // How long ago its agent asked (#5735, the owner's spot B): centred in the line under the letter its window gave up,
        // after the letter's covers, at its right as a message's time. Nothing else is drawn in that line.
        char age[4];
        pod_fmt_age(age, sizeof age, (uint32_t)(ht_need_age_ms(row, m->clock_ms) / 1000));
        const int aw = ht_pro_width(&ph_sb_26, age);
        ph_text(s, LETTER_X + LETTER_W - AGE_IN - aw, top + h + HT_NEEDS_PITCH / 2, aw + 2, &ph_sb_26, PH_ROOM_MUTED, age);
    }
    pod_hit_add_id(f, LETTER_X, top, LETTER_W, h, POD_A_NEED_OPEN, n->index, row->id);
    // With no button, the rest too, to the end of where it is answered: told `Tap to open`, a person taps those words, or
    // the room a short letter leaves over them (#5823).
    if (!row->act) pod_hit_add_id(f, LETTER_X, top + h, LETTER_W, BTN_Y + BTN_H - top - h, POD_A_NEED_OPEN_ROOM, n->index, row->id);
    if (said) {
        char line[sizeof n->line + 4];
        ph_fit(line, sizeof line, n->line, &ph_sb_26, LINE_W);
        centre(s, POD_W / 2, picks ? MENU_LINE_CY : TOP + HT_NEEDS_PITCH / 2, &ph_sb_26, PH_ROOM_INK, line);
    }
    if (picks) {
        menu(f, m, row);
        return;
    }
    const bool on = m->linked && !n->sending[0], voice = row->act & HT_NEED_VOICE, clarify = row->act & HT_NEED_CLARIFY;
    static const button_t speak = {0x88E7FF,0x88E7FF,0x061425,1};
    if (voice) button(f, clarify ? BTN_RIGHT : BTN_ALONE, m->chief.enabled ? &speak : &REPLY, strcmp(n->again, row->id) ? "Reply" : "Again", on, POD_A_NEED_REPLY, n);
    if (clarify) {
        const bool sending = n->sending_kind == HT_NEED_CLARIFY && !strcmp(n->sending, row->id);
        button(f, BTN_LEFT, &CLARIFY, sending ? "Sending" : "Clarify", on, POD_A_NEED_CLARIFY, n);
    }
    if (!row->act && (row->kind == HT_NEED_PANE || row->where[0])) {   // a proceeding card has nowhere to answer (A2)
        char where[sizeof row->where + 16], label[sizeof where + 4];
        if (row->kind == HT_NEED_PANE) snprintf(where, sizeof where, "%s", m->chief.enabled ? "Open" : "Tap to open");
        else snprintf(where, sizeof where, "Answer in %s", row->where);
        ph_fit(label, sizeof label, where, &ph_sb_32, LINE_W);
        centre(s, POD_W / 2, BTN_Y + BTN_H / 2, &ph_sb_32, PH_ROOM_MUTED, label);
    }
}

void ph_view_need(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    const pod_card_t *c = &nav->card;
    if (c->replying) {
        if (m->chief.enabled) {
            const ht_need_t *question = ht_needs_page(&m->needs);
            const char *text = question && !strcmp(question->id,c->reply_row) && !strcmp(question->agent,c->reply_agent)
                ? question->text : NULL;
            ph_voice_reply(f,c->reply_name,text,c->reply_sending,now_ms);
        } else ph_talk_scene(f, c->reply_engine, c->reply_name, c->reply_sending, c->reply_ms, now_ms);
        return;
    }
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);   // black, as the agent room (#4949); the letter's covers paint this beyond its edges
    const ht_needs_t *n = &m->needs;
    const ht_need_t *row = ht_needs_page(n);
    // Dismiss (#5603): the word, not a ✕, which read as "notifications off"; it sets the card aside, as Clarify's pill.
    pill(s, DISMISS_X, NAME_Y, DISMISS_W, NAME_H, &CLARIFY, &ph_sb_26, "Dismiss", true);
    if (row) {
        char name[64];
        const char *who, *engine;
        pod_model_need_who(m, row, &who, &engine);   // as Notices and Home name it
        // k/N, when several wait, on the name's row beside Dismiss (#5498): the letter grows into the room it had
        // below. The logo sits at the card's left margin, the letter's edge, and the name after it, cut to what is left
        // of the row: centred, the row read as shifted left (Diego, 12-18, #5603 option B).
        int right = DISMISS_X - KN_GAP;
        if (!m->chief.enabled && n->count >= 2) {   // over the rows held, which are all a swipe reaches (#5826)
            char kn[16];
            snprintf(kn, sizeof kn, "%d/%d", n->index + 1, n->count);
            const int kw = ht_pro_width(&ph_sb_26, kn), kx = DISMISS_X - KN_GAP - kw;
            ph_text(s, kx, NAME_Y + NAME_H / 2, kw + 2, &ph_sb_26, PH_ROOM_MUTED, kn);
            right = kx - KN_GAP;
        }
        const int room = right - NAME_X;
        ph_fit(name, sizeof name, who, &ph_sb_32, room - LOGO - LOGO_GAP);
        const int nw = ht_pro_width(&ph_sb_32, name);
        ph_engine_logo(s, NAME_X, NAME_Y + (NAME_H - LOGO) / 2, LOGO, engine, PH_AGENT_BG);
        ph_text(s, NAME_X + LOGO + LOGO_GAP, NAME_Y + NAME_H / 2, nw + 2, &ph_sb_32, PH_ROOM_INK, name);
        pod_hit_add_id(f, NAME_X, NAME_Y, NAME_W, NAME_H, POD_A_NEED_OPEN, n->index, row->id);
    }
    ph_need_body(f, m);
    // Last: hits are scanned last to first, so Dismiss always wins. Drawn for the page's row: a frame that moved the page
    // before the lift makes it stale, and it clears nothing.
    if (row) pod_hit_add_id(f, DISMISS_X, NAME_Y, DISMISS_W, NAME_H, POD_A_NEED_IGNORE, n->index, row->id);
    else pod_hit_add(f, DISMISS_X, NAME_Y, DISMISS_W, NAME_H, POD_A_NEED_IGNORE, 0);
}

uint32_t ph_need_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const pod_card_t *c = &nav->card;
    if (c->replying) return ph_talk_scene_next_ms(c->reply_engine, c->reply_name, c->reply_sending, c->reply_ms, now_ms);
    // Only the age moves by itself: its next turnover. A model change or a touch redraws the rest.
    const ht_need_t *row = ht_needs_page(&m->needs);
    return row ? pod_age_next_ms(ht_need_age_ms(row, now_ms)) : 60000;
}
