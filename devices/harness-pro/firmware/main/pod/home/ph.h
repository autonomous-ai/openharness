// Harness Pro Pets, the only interface. ph_render draws the whole frame.
#pragma once
#include "pod/needs.h"
#include "pod/pod_view.h"

// The card while nav->card.up, else the top frame's view, then the Needs you band over it (ph_band). In the Needs mode: the Reply's
// sent check (ph_needs_sent while card.sent_check), else the card's Inbox page (ph_needs_page), else the top frame's calm scene or
// Talk list, then the band; or Talk's frame, Pets' own screen (ph_needs_talk_frame), with the band and the lists' ‹ over it.
void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms);

// ---- chrome (ph_chrome.c): the Update screen's bar and the equaliser ------------------------------------
// The tokens the Update screen draws on: the ground, the raised surface and edges, ink and muted ink, and the accent green (PH_RUN, PH_FOCUS).
enum { PH_GROUND = 0x221F1D, PH_RAISED = 0x2C2826, PH_BORDER = 0x47413C, PH_EDGE = 0x47413C,
       PH_TRACK = 0x4A443F, PH_INK = 0xEFE7DE, PH_INK2 = 0xEFE7DE, PH_MUTED = 0x8F8790, PH_DIM = 0x8F8790,
       PH_RUN = 0x3EE05B, PH_FOCUS = 0x3EE05B };
// The room's dark tokens (Pets design, "Look (dark)"): the scene ground, ink, muted ink, and the working green.
enum { PH_ROOM_BG = 0x221F1D, PH_ROOM_INK = 0xEFE7DE, PH_ROOM_MUTED = 0x8F8790, PH_ROOM_GREEN = 0x3EE05B };
// The ground of the agent room, Recap, Talk, Notices and the Needs you card: the Harness Max's black (its GROUND, #4900, #4949). No screen
// is drawn on PH_ROOM_BG any more: it is the ground the warm Codex art is baked over (scripts/gen_pro_codex.py BG).
enum { PH_AGENT_BG = 0x000000 };
// Home's cover cards (gradient top, bottom per main engine), the name and numeral ink on them, and the status tints.
enum { PH_HOME_BG = 0x151413,
       PH_TINT_CODEX1 = 0x4F6CF2, PH_TINT_CODEX2 = 0x1C2A78, PH_TINT_CLAUDE1 = 0xE0805A, PH_TINT_CLAUDE2 = 0x7A3420,
       PH_TINT_MUSE1 = 0xC2A684, PH_TINT_MUSE2 = 0x56442F, PH_TINT_OTHER1 = 0x55555C, PH_TINT_OTHER2 = 0x1D1D21,
       PH_TINT_KILO1 = 0x8F8A2A, PH_TINT_KILO2 = 0x2C2A0C,
       PH_NOTICE1 = 0xFF9A52, PH_NOTICE2 = 0x9C3F10,   // the notice orange (toast bar, peeking Notices card's name)
       PH_LETTER = 0xF4EEE3, PH_LETTER_MID = 0xD9CFBF, PH_LETTER_BACK = 0xBFB3A1, PH_LETTER_INK = 0x1F1A14, PH_LETTER_RULE = 0xE2D8C8,   // the Notices card: a letter
       PH_LETTER_WHO = 0x9A5A2E, PH_LETTER_MORE = 0x9A8A76, PH_LETTER_MARK = 0xD9622B, PH_LETTER_BADGE = 0xFF7A2F,
       PH_TOAST_FILL = 0x1B2A3D, PH_TOAST_EDGE = 0x2A3D55, PH_TOAST_NAME = 0xFFB36B, PH_TOAST_INK = 0xF2F7FC, PH_TOAST_BAR = 0xFF8A3D,   // the notice toast
       PH_CARD_INK = 0xFFFFFF, PH_PILL_WORK = 0x9DFFC0, PH_PILL_ASK = 0xFFC796 };

// Home's equaliser: four 8 px bars 5 px apart (47 wide) in a 36 px box at (x, y), PH_ROOM_GREEN, a triangle wave between 40 % and 100 %, 900 ms.
void ph_working_mark_big(ht_scene_t *, int x, int y, uint32_t now_ms);
// The small equaliser (Home's "N working" pill, StandBy's working line, the Talk lists' "Working"): four 5 px bars with 4 px between them
// (PH_EQ_W wide), 30..100 % of PH_EQ_H, their feet on y `bottom`, in rgb, a triangle wave over 1 s (ph_ink.c). The Inbox mode sets its
// words PH_EQ_GAP after it.
enum { PH_EQ_W = 32, PH_EQ_H = 22, PH_EQ_GAP = 10 };
void ph_working_mark(ht_scene_t *, int x, int bottom, unsigned rgb, uint32_t now_ms);
// The first screen's hint while unlinked (pro_cable's): "Check the USB cable." or "Open Harness on your computer.", NULL for POD_HINT_NONE.
// The Pets wordmark and the Needs mode's calm screens both draw it (ph_overview.c).
const char *ph_link_hint_line(pod_link_hint_t);
// The room's name: centred on y PH_NAME_CY, PH_NAME_CY_BAND (20 px lower, clear of it) while the Needs you band shows. The band (mockup
// pro-needs-pending-v1 option 3): x PH_BAND_X, PH_BAND_W wide, PH_BAND_H tall from the top edge.
enum { PH_NAME_CY = 46, PH_NAME_CY_BAND = 66, PH_BAND_X = 235, PH_BAND_W = 250, PH_BAND_H = 44 };
// The bottom of the Agent and Recap header (#4844) while the band shows: the glue's POD_BAR_H (72) moved down with the name, by
// PH_NAME_CY_BAND - PH_NAME_CY (pod_glue's head_y, which asserts this sum). Taps above it open the app, so the recap starts below.
enum { PH_HEAD_END_BAND = 92 };
// A title centred on x 360 and on y cy (ph_sb_26, PH_ROOM_INK), control characters as spaces, cut with an ellipsis at max_w px: the room's
// name, PH_TITLE_W wide; PH_NEEDS_TITLE_W under the Inbox mode's ‹ (ph_needs_back), the lists' own title box x 110..610, clear of it.
enum { PH_TITLE_W = 640, PH_NEEDS_TITLE_W = 500 };
void ph_title(ht_scene_t *, const char *, int cy, int max_w);
// N, the Needs you rows that wait (ht_needs_waiting), when the band shows on this frame, else 0; `first` (may be NULL) the first such row,
// -1 when none. It shows with needs on, the card down, no sent check up, and the top frame Home (none, TABS or TAB), AGENT or RECAP (#4933;
// an AGENT frame may draw the recap until the nav flips it), or one of the Needs mode's Talk lists. Talk, Notices and the calm screen have none.
int ph_band_count(const pod_nav_t *, const pod_model_t *, int *first);
// The band, when ph_band_count > 0: PH_LETTER_BADGE, its bottom corners rounded 22 px and its top ones square, `Needs you · N` in ph_sb_22 and
// PH_LETTER_INK with a 16 x 10 down chevron 8 px after it (pod_tri), the two centred on x 360 and y 22. One POD_A_NEED_BAND hit over it,
// arg N, id the first waiting row.
void ph_band(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *);
// Whether the agent has recap text (a non-empty line).
bool ph_has_recap(const pod_agent_t *);
// Text on one line, vertically centred on cy (the lowercase band), cut with an ellipsis at w px.
void ph_text(ht_scene_t *, int x, int cy, int w, const ht_pro_font_t *, unsigned rgb, const char *);
// The runs a frame has used so far (the budget tests).
int ph_runs(const pod_out_frame_t *);
// pct % of colour a over colour b, per channel (0xRRGGBB).
unsigned ph_mix(unsigned a, unsigned b, unsigned pct);

// ---- Home (ph_overview.c) ------------------------------------------------------------------------------------------
// Cover cards (the owner's mockup): the TABS frame's scroll is the tab (clamped; Recent is not a page). The tab is a 540 x 560 card at (90, 56)
// with a vertical gradient in its main engine's colours (most agents, a tie to the first in pane order; codex, claude, muse, kilo, others),
// its name on one line (ph_sb_48, else ph_sb_34; "Untitled" when empty; cut with an ellipsis), the agent count in ph_num_230 with "agents"
// beside it, status pills (N working with a 4-bar equaliser, N asking with a pulsing dot, else a check and "All done") and up to five 72 px
// engine logos (asking, working, done; the done ones faded; a state dot under each; more than five: four and "+N"). The previous and next tabs
// peek at the sides at 86 %, faded 45 % toward the ground (their gradient and name). Ground PH_HOME_BG. No dots, bell, title or pets.
// One POD_A_ENTER_TAB hit (arg = the tab index, id = the tab's id) over the card; none for a tab with 0 agents. No page (unlinked, or no card at all): the "Harness" wordmark (ph_bd_84, as the round dial's), centred, no hits but the pill's two while it shows.
// While pod_home_switch (a window and another app with agents), Home has two levels. Level 1 (pod_home_apps) lists the Harness card (POD_HOME_HARNESS)
// then the other apps' cards, with no pill. The Harness card is made from the tabs: PH_RAISED -> PH_GROUND, no icon, "Harness", every tab agent once
// with "agents" and their "N working" / "N asking" pills, no "All done", no marks (also with 0 agents); one POD_A_HOME_TABS hit over it (arg 0, id
// POD_APP_HARNESS) leads to level 2. Level 2 lists the tabs, and every page, the wordmark too, has the Tabs | Apps pill at its foot: 252 x 46 at
// (234, 640), the Tabs cell filled, and two hits, POD_A_HOME_TABS over x 180..360 and POD_A_HOME_APPS over x 360..540, y 624..720 (arg 0, no id).
// While Home lists apps, each page POD_HOME_APP0 + k is an app card: the tab card's body from the app's m->apps row (name, count, working, waiting
// as "N asking"; never "All done"), in pod_app_style's card_top -> card_bottom (else PH_RAISED -> PH_GROUND), its icon72 44 px in from the right
// edge on the name's line (the name cut LABEL_GAP short of it), marks only for the app shown's agents (pod_app_agents). Neighbours: gradient and
// name, no icon. One POD_A_PICK_APP hit over the card (arg = the row in m->apps, id = the app id).
void ph_view_home(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Whether Home has something that moves (a working agent's equaliser, an asking agent's pulse; on the Harness card a tab agent working or asking; on an app card its row's working or waiting, or a ring agent of it working or asking) and the ms to its next step (the 66 ms beat, else 1000).
bool ph_home_moves(const pod_nav_t *, const pod_model_t *);
bool ph_home_brand(const pod_nav_t *, const pod_model_t *);   // Home shows the first screen (the wordmark): no page, as while unlinked
uint32_t ph_home_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// The pet scene a card plays for an agent (WORK, ASK, else REST), the agent screen's scenes.
pod_scene_t ph_card_scene(const pod_model_t *, const pod_agent_t *);
// An agent's art centred on (cx, cy), straight on the ground (no box): its pet playing its state's scene (ph_card_scene) in a
// side x side square, else its 72 px logo, else a ">_" outline on `fill`.
// An engine's logo at exactly `size` (a baked one: 44 or 72) at (x, y), else a ">_" outline box of that size on `fill` (0xRRGGBB).
void ph_engine_logo(ht_scene_t *, int x, int y, int size, const char *engine, unsigned fill);
// Home's Notices card (ph_overview.c header): while pod_notice_count > 0 it is the page before tab 0; the TABS frame's scroll is the tab index, POD_HOME_NOTICES (-2) the Notices card.
// A tap on it is one POD_A_INBOX hit.
// Home's Working card: the working agents newest turn first (the least pod_agent_secs, ties in model order); returns how many are listed (at most cap).
int ph_working_list(const pod_model_t *, const pod_agent_t **out, int cap, uint32_t now_ms);
// The card colours of an engine (the tab cards' mapping; NULL or an unknown engine: the grey pair), and the Working card's: Codex's blue.
void ph_engine_tint(const char *engine, unsigned *c1, unsigned *c2);
// A tab's main engine, whose colours its card and tile wear: the one with the most of its agents, a tie to the first in pane order; NULL
// for a tab with none.
const char *ph_tab_engine(const pod_model_t *, const pod_tab_t *);
// A stroke at 45 degrees from (x0, y0) to (x1, y1) in 16ths of a px, o 16ths to each side along each axis (‹'s arms).
void ph_stroke45(ht_scene_t *, int x0, int y0, int x1, int y1, int o, uint16_t ink);
void ph_working_tint(const pod_model_t *, unsigned *c1, unsigned *c2);
void ph_card_art(ht_scene_t *, int cx, int cy, int side, const pod_model_t *, const pod_agent_t *, unsigned fill, uint32_t now_ms);

// ---- Agent, Recap, Talk, Notices, Update (ph_agent.c, ph_recap.c, ph_talk.c, ph_inbox.c, ph_ota.c) ----
// Agent and Recap draw the pet's room (ph_room, below): no bar, the agent's name, its pet and its bubble.
void ph_view_agent(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Recap (mockup "the pet signs it", group centred): a finished or failed agent's recap on the Max's black (PH_AGENT_BG), no title: a speech bubble (x 60, 600 wide, only as
// tall as its text: 28 px above and below, 34 at the sides, at most 8 ph_rg_36 rows 46 px apart; failed: pink). A tail under its bottom left, then the who
// row: the pet (RELAX, REST when failed) in a 150 px box at x 16 and the agent's name (ph_sb_34) beside it, centred on the pet. The group is centred
// vertically (40 px clear at least; 6 px under PH_HEAD_END_BAND while the Needs you band shows, #4933). 8 rows or fewer: no hit, no scroll, a vertical drag scrolls the host's pane. Longer: up to 16 rows (row 16 lighter and
// cut with an ellipsis when the text goes on) in a window of 8 at the top frame's scroll (px), fades at the edges with more beyond, and one drag-only
// POD_A_RECAP_TEXT hit over the bubble, arg the scroll end, id the wrap of the text drawn (a new text, or another agent's, is a new wrap).
// A new text of the same agent sets the frame's scroll back to 0.
void ph_view_recap(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Talk, in the room: only the pet and the agent's name (centred on top). Listening = the LISTEN scene at 2x, sending = the SEND scene at 2x. No bubbles, dots or wave;
// one full-screen POD_A_TALK hit while listening.
void ph_view_talk(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Ms to its next change (ph_talk_scene_next_ms): a pet's LISTEN scene wakes every 33 ms frame (POD_PET_STEP_MS: its waves move with the
// clock, and a frame costs ~3 ms on the Pro); a name without a pet, its effect's own steps; anything else the pet's next step, never
// sooner than the 66 ms beat.
uint32_t ph_talk_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// Today's listening (sending) screen for that name and engine, for a voice reply to any agent; started_ms is the recording's (the send's) start. Adds the
// full-screen POD_A_TALK hit while not sending, last. name NULL or "": the black ground (PH_AGENT_BG) alone. ph_view_talk and ph_talk_next_ms call these with the frame's agent.
void ph_talk_scene(pod_out_frame_t *, const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms);
// The same, its name cut at name_w px (ph_title): Talk's frame in the Inbox mode keeps it to PH_NEEDS_TITLE_W, under the lists' ‹.
void ph_talk_scene_w(pod_out_frame_t *, const char *engine, const char *name, int name_w, bool sending, uint32_t started_ms, uint32_t now_ms);
uint32_t ph_talk_scene_next_ms(const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms);
// Notices: "Notices" at the left with "N new" after it, then rows from y 120, 170 px apart, three visible, scrolled by rows: the asking agents
// (model order, their question; POD_A_FOLLOW), then the unread entries newest first (the first sentence; POD_A_OPEN_NOTIF). With needs on, the
// Needs you rows take the asking agents' place (frame order, the row's line; POD_A_NEED with the row's index and id), and an agent holding a row
// has its entries wait. A row: a 110 px avatar box with the pet's REST frame (the logo or ">_" without a pet) and a speech bubble with a left
// tail holding the name and the age (a question or a row: "asks") in ph_sb_22, then the text in ph_sb_32, one or two rows. Nothing: "Nothing new".
void ph_view_inbox(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// The software update, drawn by the glue instead of the stack: pct 0..100, restarting after the image is verified.
void ph_view_ota(pod_out_frame_t *, const char *from, const char *to, int pct, bool restarting);
// Scroll geometry (rows) for the Inbox.
// Ms to the next change of what Notices shows: the earliest age text among the visible rows turning over (a minute, an hour or a day), else a minute.
uint32_t ph_inbox_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
int ph_inbox_pitch(void);
int ph_inbox_max_row(const pod_model_t *);
// The first `max` notices in the order Notices lists them (pod_notice_count of them in all), for Home's Notices card: the engine (the agent's; a
// Needs you row's own when the Pro does not hold its agent; else NULL), the name (a row's, else the agent's, else the entry's; "" when unknown) and the
// one-line text (an entry's first sentence, "Done" / "Failed" without one; a row's line; an asking agent's question). Returns how many were filled.
typedef struct { const char *engine, *name; char text[160]; } ph_notice_line_t;
int ph_notices_top(const pod_model_t *, int max, ph_notice_line_t *out);

// ---- The Needs you card's letter (ph_need_text.c) ----
enum { PH_LETTER_OFF = 0xD9D3C9, PH_LETTER_OFF_INK = 0x6D665C };   // the letter and its ink while the link is down
// Greedy word wrap in ph_rg_36 within 572 px; a word wider than that breaks by width. Each line whole letters, at most
// 127 B (a run's text), no leading space. At most `max` lines; the rest is dropped. Returns the count.
int ph_need_layout(const char *text, ht_need_line_t *out, int max);
// The letter at y `top` (100, or 146 under the daemon's line) whose text window is `window` px (HT_NEEDS_WINDOW or
// HT_NEEDS_WINDOW_LINE), its height min(n * 46, window) + 56 (`full`: window + 56, whatever n, the Inbox page's, D2),
// scrolled `scroll` px (clamped here): the rect, the lines that meet the window, the cover rects (letter colour over the
// 28 px padding bands, the scene's ground 18 px beyond the letter's top and bottom, all x 74..646 so the corners stay
// round), then the fades. Draw it before what sits within 18 px above or below it. Returns its height.
int ph_need_letter(ht_scene_t *, int top, int window, const char *text, const ht_need_line_t *lines, int n, int scroll, bool offline,
                   bool full);

// ---- The Needs you card screen (ph_need.c) ----
// Drawn by ph_render instead of the top frame while nav->card.up (mockup v3, frame 1). The page's row: its 44 px engine
// logo and name (ph_sb_32, centred in x 130..590, y 24..80), ✕ (a raised pill 84 x 56 at 612, 24), the daemon's line at
// y 100..146 when needs.line_id is the row's (the letter then from 146, window 326), the letter (the slot's whole text once
// held, laid out once: its lines 0 -> laid out; else the row's line), k/N (ph_sb_26, muted, y 546..590) when total >= 2,
// then by `act`: Reply (x 60) and Clarify (x 370), Reply alone (x 215), none: `Answer in <where>`, a pane row
// `Tap to open` (ph_sb_32, muted, y 604..688), a proceeding card nothing (A2). Reply reads `Again` while needs.again is the
// row's, Clarify `Sending` while its Clarify is on its way; while any send is out or the link is down both are mixed 40 %
// over the ground and add no hit. Hits, in this order (arg the page's index, id the row id): the letter and the name row
// (POD_A_NEED_OPEN), the buttons, ✕ (POD_A_NEED_IGNORE; no row: arg 0, no id). Writes m->needs_lines. While
// card.replying: ph_talk_scene for the kept engine and name alone.
void ph_view_need(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
uint32_t ph_need_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);   // the scene's while replying, else 60000
// The card's body for the page's row, all of the above from the daemon's line down (none: nothing, needs_lines 0); `full`: the letter
// is the whole window (ph_need_letter's). Hits: the letter, then the buttons. The card screen and the Inbox page draw it.
void ph_need_body(pod_out_frame_t *, pod_model_t *, bool full);
// t on one line within w px of f (control characters as spaces), cut with an ellipsis right after the last kept letter or word.
void ph_fit(char *out, size_t cap, const char *t, const ht_pro_font_t *f, int w);

// ---- The Needs mode's screens (ph_needs_page.c, ph_needs_calm.c, ph_needs_talk.c), mockup v7 ----
// v7's colours the three share: --ink2 (second lines, labels), --surf (list cards), --surf2 (pets' circles, ‹). Its orange (--o: the rim,
// the dots, "Needs you") is the Needs you band's, PH_LETTER_BADGE, so they match it (D27).
enum { PH_NEEDS_GREY = 0x8E8E93, PH_NEEDS_SURF = 0x1C1C1E, PH_NEEDS_SURF2 = 0x2C2C2E };

// ---- The Needs mode's Inbox page (ph_needs_page.c): something waits ----
// The page's row on black (PH_AGENT_BG), spec "The Inbox pages", mockup v7's head: its pet's asking loop (from the clock, at 1x) on a
// 72 px #2c2c2e circle at (28, 20) with a 3 px PH_LETTER_BADGE rim (no pet: its 44 px logo, else ">_"); its name (pod_model_need_who) in ph_sb_32 white
// from x 118 centred on y 38, cut with an ellipsis before x 692; on y 60..92 the app's 26 px icon (pod_app_style) at x 118, then
// "app · place · age" in ph_rg_24 #8e8e93, 10 px after it: the app's name (pod_model_app_name; no name: no app and no icon), the row's
// `where` unless it is the app's name, and pod_fmt_age(age_s + (now - got_ms) / 1000), an empty part with its " · " left out. Then
// ph_need_body, full. No ✕, mic or Talk button; no hit but the body's. While card.replying: ph_talk_scene alone, as ph_view_need.
void ph_needs_page(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Ms to the page's next change: the pet's next beat (pod_pet_next_beat_ms), the listening scene's while replying, else 60000 (no pet;
// the age's minute is the dispatch's to add).
uint32_t ph_needs_page_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// The sent check (v7's sentMark) alone on black: a white circle 160 px across at (280, 280) and v7's black check 90 px across in its
// middle (checkSvg: M5 12.5 l4.5 4.5 L19 7.5 in a 24-unit box, a 2.8-unit stroke, round caps and join; four triangles and three dots,
// 7 runs). No hits.
void ph_needs_sent(pod_out_frame_t *);
// Talk's frame in the Needs mode (#5127): a Talk row's tap opens Pets' own screens over the list, not a copy of them. TALK is
// ph_talk_scene_w for the frame's agent, or for a Recents agent the model does not hold the name and engine its row keeps (none: the
// black ground); AGENT ph_view_agent, RECAP ph_view_recap; the name cut to PH_NEEDS_TITLE_W on all of them, clear of the ‹ (ph_title,
// ph_room_chrome). ph_render then draws the band where Pets would and ph_needs_back over it all,
// moved down with the band, so the ‹'s hit is the last and wins over listening's full-screen send. Its next change: Pets' own
// (ph_talk_next_ms, ph_room_next_ms), the row's scene's for an agent not held.
void ph_needs_talk_frame(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
uint32_t ph_needs_talk_frame_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);

// ---- The Needs mode's calm screen (ph_needs_calm.c): nothing waits ----
// The scene nav->calm names, on black (PH_AGENT_BG), no hits (spec "Nothing waits", mockup v7):
// - StandBy: the wall clock (pod_clock_hhmm) in ph_num_230, white, centred on x 360 with its digits centred on y 270 (in 140..400), the colon
//   its own run, 13 px up, mixed 100 % -> 25 % -> 100 % over black every 2 s; the date (pod_clock_date) in ph_sb_30 #8e8e93 on y 442; then the small
//   equaliser (PH_ROOM_GREEN) and "N working" (pod_home_working) in ph_rg_28 #d1d1d6, the pair centred on x 360 and y 516; at 0 working
//   neither, only the time and the date (D24). Unlinked it keeps the time and date and draws ph_link_hint_line in ph_rg_28 PH_MUTED on
//   y 516 in place of the equaliser and "N working" (D23).
// - Orbit: 2 px rings 400 (#2c2c2e) and 260 (#1c1c1e) across, centred on (360, 360). Linked, with N working: a dot per working agent
//   (model order) in its engine's colour (ph_engine_tint's first), 22, 18, 20, 16 px across in turn, evenly spaced on the outer ring and
//   going round clockwise once in 24 s from 12 o'clock; the count in ph_num_96 white (baseline y 370) over "working" in ph_sb_26 #8e8e93
//   (y 404), the pair's ink (y 300..419) centred on the rings' y 360.
// Orbit linked, nobody working: Claude asleep in the middle. Its small pet, still (the rest loop's first step), at 1x: the 145 x 99 frame at
// (287, 322), its ink (x 287..431, y 323..420) centred on y 372 and, an odd 145 px wide, half a px left of the glass's middle (its middle
// column is x 359); 2 px higher for the second half of every 4 s (0..2 s level, 2..4 s up).
// Its eyes shut: each eye's box in the frame (PH_CALM_EYE_*: on the glass x 324..334 and 384..394, y 335..350 while level) covered in
// the body's colour, then a lid in the eye's dark 13 x 4 px, 1 px wider each side, 10 rows down (y 345..348). Three lowercase "z" in
// #8e8e93 mixed over black, each drifting over 6 s from centre (430, 290) to (464, 226), started 2 s apart: its ink 0 -> 90 % over the
// first 20 %, then back to 0 (a z at 0 is not drawn); in ph_sb_22 for its first 2 s, ph_sb_26 for the next, ph_sb_34 for the last.
// Only the pet and the z's move, all inside the 188 x 218 px box at (286, 204): no frame while asleep redraws more of the glass. The
// scene steps every 200 ms, not on the 33 ms frame (an asleep frame costs ~0.43 ms on the device): the z's are drawn at the time rounded
// down to a whole step, so frames within one step are the same pixels; the breath switches on 2 s edges, whole steps.
// Orbit unlinked (D22c, D23), nothing that may be untrue: the two rings and ph_link_hint_line in ph_rg_28 PH_MUTED on y 640 (nothing
// there without a hint); no dot, count or pet. The next frame after the link is back draws them all again.
// The eye's box in the pet's frame, in cells (1 px at 1x): the left eye's top-left, the right one PH_CALM_EYE_GAP further right.
enum { PH_CALM_EYE_COL = 37, PH_CALM_EYE_ROW = 13, PH_CALM_EYE_W = 11, PH_CALM_EYE_H = 16, PH_CALM_EYE_GAP = 60 };
void ph_needs_calm(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Ms to the scene's next change: the 33 ms frame (POD_PET_STEP_MS) while something moves (StandBy's colon; Orbit's dots), the next
// 200 ms step while Claude sleeps (1..200), 60000 for an unlinked Orbit, which holds still until a feed changes it.
uint32_t ph_needs_calm_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);

// ---- The Needs mode's Talk lists (ph_needs_talk.c): Talk, Harness's Tabs, and a tab's or an app's agents ----
// On black, spec "Talk" with mockup v7's talkHome, tabs and agents. While a Needs you row waits (needs on, the card down) the content sits
// 20 px lower, clear of the band (ph_render's to draw). Shared:
// - The title in ph_bd_36 white centred on x 360 and y 54, cut to the 500 px box x 110..610, after a 44 px lead and 14 px where it has one;
//   ‹ under the root: ph_needs_back.
// - List cards #1c1c1e at x 32, 656 wide, 34 px corners, a 2 px #38383a rule between rows from x 140; section labels in ph_sb_22 #8e8e93
//   at x 48, 35 px tall and 14 px over their card. Row names ph_sb_32 white, second lines ph_rg_24 #8e8e93, counts ph_rg_28 #8e8e93, the ›
//   in ph_rg_36 #636366 30 px in from the card's right, a grey mic (#636366, 22 x 29) there on agent rows.
// - A pet is its engine's REST face, still, in a #2c2c2e circle (no pet: its 44 px logo, else ">_").
// - The list scrolls in its window (the content's top to the glass's bottom) and rests on whole rows (ph_needs_list_pitch): the frame's
//   scroll, clamped to ph_needs_list_max so the content's end meets the glass's. A dragging finger holds it nav->drag_px off that row,
//   within the same ends. The last 60 px fade to black. Hits: each row on the glass, clipped to the window.
// Talk (POD_V_TALK_LIST): "Talk", then from y 100 "Recents" (only once a recents frame has rows: an old daemon sends none) over its rows
// 100 tall, newest first: a 64 px pet at x 56, the name at x 142 (cy 32 down the row), and on cy 74 "Needs you" (a 14 px PH_LETTER_BADGE dot,
// PH_LETTER_BADGE), "Working" (the small equaliser) or nothing for done and idle, then the app named by the apps frame (pod_model_app_name) after
// " · " with its 24 px icon (no name: neither, nor the " · "); the mic. POD_A_TALK_TO hits, arg the row, id the agent. A row whose agent
// the roster holds offline (D29) is drawn as an agents list's offline member: dimmed, no second line, no mic, no hit. Then, 28 px lower,
// "Apps" over the apps frame's rows: the 60 px icon at x 56, the name at x 138, the count, an orange dot where one waits, ›. Each row's
// hit has arg its index in m->apps and id the app: Harness's is POD_A_TABS_LIST, any other app's POD_A_TALK_APP.
void ph_needs_talk_list(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Tabs (POD_V_TABS_LIST): ‹, Harness's 44 px icon and "Harness", "Tabs" at y 110 (none without tabs) over the tabs from y 152: a 60 px tile (16 px corners)
// in the gradient of the tab's main engine (ph_tab_engine), the name, an orange dot where a member asks, the member count, ›.
// POD_A_TAB_AGENTS hits, arg the tab, id its swarm id.
void ph_needs_tabs_list(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Agents (POD_V_AGENTS_LIST, the frame's tab a tab index, or POD_TAB_APP with the app id in tab_id): ‹, the tab's 44 px tile (12 px
// corners) and name, or the app's 44 px icon and name (the apps frame names it while its list shows: pod_nav's sync pops it otherwise);
// from y 106 its agents (pod_nav_list: a tab's members in pane order, or the app's ring as pod_app_agents gives it), rows 112 tall: an
// 80 px pet at x 56, the name at x 158 (cy 38 down the row), "Needs you", "Working" or "Done" (done and idle) on cy 80, the mic; POD_A_TALK_TO hits, arg
// the row, id the agent. An offline member (D22b) keeps its place, its pet and name mixed 40 % over the card, with no second line, no
// mic and no hit.
void ph_needs_agents_list(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// The lists' ‹, `off` px lower (the band's 20 while it shows): a 60 px #2c2c2e round button at (28, 24), a 4 px white chevron in it, one
// POD_A_BACK hit over it. The lists draw it in their header; Talk's frame over Pets' screens (ph_needs_talk_frame).
void ph_needs_back(pod_out_frame_t *, int off);
// The top list's scroll geometry, for pod_scroll_pitch and pod_scroll_max: the px of one of its rows (100; 112 on an agents list; 0 for
// any other view), and its last row, from the same window the list draws in (the band's 20 px included).
int ph_needs_list_pitch(pod_view_t);
int ph_needs_list_max(const pod_nav_t *, const pod_model_t *);
// A drag on the top list (#5086): `px` off the row it rests on cut to what the list can show (0 for any other view), and the row
// whose place is nearest where it is drawn now, nav->drag_px included (the last row's place is the end, short of a whole pitch).
int ph_needs_list_drag(const pod_nav_t *, const pod_model_t *, int px);
int ph_needs_list_rest(const pod_nav_t *, const pod_model_t *);
// Ms to the top list's next change: the 66 ms beat (POD_PH_ANIM_MS) while a row it shows works (its equaliser; Tabs' rows have none),
// else 60000: nothing on it moves by itself, and every change comes by a feed, which redraws.
uint32_t ph_needs_list_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);

// ---- The notice toast (ph_toast.c) ----
// The toast for unread entry `u` over whatever the frame holds (call it last, as the glue draws it): see the file's header. shown_ms: when it appeared; it
// slides in over POD_TOAST_SLIDE_MS and its bar runs out at shown_ms + POD_TOAST_MS. Adds one POD_A_BANNER hit (arg 0, id = the agent). Returns the
// card's height. At most 9 runs.
int ph_toast(pod_out_frame_t *, const pod_model_t *, const pod_unread_t *u, uint32_t shown_ms, uint32_t now_ms);

// ---- Bubbles (ph_bubble.c): the speech, thought and "you" bubbles of the pet's room (mockup .sp .th .yo, .td, .bell) ----
typedef enum { PH_SPEECH, PH_SPEECH_BAD, PH_THOUGHT, PH_YOU } ph_bubble_kind_t;
// A bubble with its top-left at (x, y), w wide. SPEECH fill #F7F2EA / ink #1B1918 / muted #7B746C; SPEECH_BAD #F3D9DA / #9B5A5F;
// THOUGHT fill #2C2826 with a 2 px #6A625B edge (3.5:1 on the room's black, #4900), ink #EFE7DE, muted #ADA6AD; YOU #C6AAEF / #1D1426. Corner radius 30 (THOUGHT 40),
// padding 22 px above and below, 28 px left and right; rows are f->height apart.
// Tail: a 36 px square turned 45 degrees (the part that shows is one anti-aliased triangle, ~42 px wide, 22 px proud).
//   tail_dir 0: points DOWN from the bottom edge, its middle at x = tail_x (absolute screen x).
//   tail_dir 1: points LEFT from the left edge, its middle at y = tail_x (absolute screen y; the parameter name is shared).
//   any other tail_dir: no tail.
// Text: wrapped to the bubble's inner width in at most max_rows rows (clamped to 1..6); when it needs more, the last row is cut
// with "\xe2\x80\xa6". `muted` (may be NULL or empty) is ONE extra row below the text rows (6 px lower), outside the max_rows budget,
// in the muted ink and cut with the same ellipsis. Returns the bubble's height (not counting the tail): 44 + rows * f->height
// (+ 6 + f->height with muted). Runs: body 1 (THOUGHT 2) + tail 1 (THOUGHT 2) + one a text row + one for the muted row.
int ph_bubble(ht_scene_t *, ph_bubble_kind_t, int x, int y, int w, int tail_x, int tail_dir, const ht_pro_font_t *, const char *text,
              int max_rows, const char *muted);
// What ph_bubble would use for `text`, by its own wrapping (a placed bubble is sized by these, never by another wrapper): the rows, and the height
// (44 + rows * f->height, + 6 + f->height with a muted row).
int ph_bubble_rows(const ht_pro_font_t *, int w, const char *text, int max_rows);
int ph_bubble_height(const ht_pro_font_t *, int w, const char *text, int max_rows, bool muted);
// How many bubble layouts have been computed rather than looked up in the last-layouts cache (a test hook: a repeated text costs none).
unsigned ph_bubble_layouts(void);
// The first sentence of text: newlines, returns and tabs read as spaces, a short opener ("Done!") takes the next sentence too, no sentence end: the
// whole text. out may be text itself. (Room bubbles and Notices rows share it.)
void ph_first_sentence(char *out, size_t cap, const char *text);
// Just the bubble's body and tail (no text), h tall: ph_bubble's first part, for a bubble that sizes itself (the Story).
void ph_bubble_box(ht_scene_t *, ph_bubble_kind_t, int x, int y, int w, int h, int tail_x, int tail_dir);
// Two thought dots in the THOUGHT fill and edge: a 28 px circle centred on (x0, y0) and a 16 px one centred on (x1, y1).
void ph_thought_dots(ht_scene_t *, int x0, int y0, int x1, int y1);
// A bell glyph (18 x 22 px, top-left (x, y)) and `count` after it (ph_sb_26), both #006FFF.
void ph_bell(ht_scene_t *, int x, int y, int count);

// ---- The room (ph_chrome.c, ph_agent.c): one pet at a time, thinking or speaking in a bubble ---------------------
// The scene the room plays for the agent: WORK while working, ASK while asking, RELAX when it has a recap (or an unread FINISHED entry) and did not fail, else REST (failed, offline, nothing to say).
pod_scene_t ph_room_scene(const pod_model_t *, const pod_agent_t *);
// A working agent's scene, for the room and the Home card alike: the builder (WORK_ALT) when its turn drew it and its pet
// has one (pod_agent_t.work_alt, Claude's), else WORK.
pod_scene_t ph_work_scene(const pod_agent_t *);
// The agent's pet in `scene`, 2x, its feet on `foot`, centred on cx (an engine with no pet: its 72 px logo or the ">_" outline). Returns the top of what is drawn.
int ph_room_pet(ht_scene_t *, const pod_model_t *, const pod_agent_t *, pod_scene_t scene, int cx, int foot, uint32_t now_ms, uint32_t started_ms);
// The room's frame: the scene ground (PH_AGENT_BG), no glow (a flat block bands and shows its edge), the agent's name centred on x 360 (ph_title:
// ph_sb_26, cut with an ellipsis at PH_TITLE_W; PH_NEEDS_TITLE_W in the Inbox mode, whose rooms are Talk's frame under the lists' ‹) on y
// PH_NAME_CY, PH_NAME_CY_BAND while the band shows (ph_band_count). No dots.
void ph_room_chrome(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, const pod_agent_t *);
// The room itself (the Agent screen): chrome, the pet (2x, feet on y = foot) and the state's bubble and line.
void ph_room(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
// Ms to the room's next change: the pet scene's next step (never sooner than POD_PH_ANIM_MS: a 2x pet redraws a lot), and the status line's second.
uint32_t ph_room_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
