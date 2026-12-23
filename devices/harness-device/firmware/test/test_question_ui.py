"""Production decision handlers/renderers with deterministic transport and cJSON accessor doubles.

The doubles construct already-decoded trees; JSON parsing and real USB are outside this fixture.
"""
from pathlib import Path
import os
import re
import subprocess
import tempfile
from native_shapes import defines, typedef

native = Path(__file__).resolve().parent / '../main/ui/habitat'
source = (native / 'ui_habitat.c').read_text()
def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match.group(0) + '\n'

code = r'''
#include "terminal.h"
#include "needs.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <assert.h>
#include <time.h>
#include "../../cable_features.h"
static bool cable_client_supports(uint32_t features) { (void)features; return true; }
'''
code += defines('ID_MAX','CABLE_NAME_MAX','CABLE_READ_TOKEN_MAX','CABLE_CAP_V','CABLE_CAP_A')
code += defines('QUESTION_MAX','OPTION_MAX','PANE_RESULT_BYTES','UI_FONT','Q_ROWS','NOTICES','QUESTION_TEXT_BYTES','PROMPT_HANG',source=source)
code += defines('FACE_CX', source=source)
code += source[source.index('typedef enum {'):source.index('typedef struct {\n    char id[ID_MAX], name[CABLE_NAME_MAX]')]
code += source[source.index('typedef struct {\n    char key[QUESTION_TEXT_BYTES + 1]'):source.index('static EXT_RAM_BSS_ATTR struct {')]
code += typedef('cable_notif_t')
code += r'''
typedef struct cJSON { const char *string, *valuestring; int type; double valuedouble; struct cJSON *child, *next; } cJSON;
enum { JSTRING=1, JTRUE=2, JARRAY=3, JOBJECT=4, JNUMBER=5 };
static bool cJSON_IsString(const cJSON *v) { return v && v->type==JSTRING; }
static bool cJSON_IsNumber(const cJSON *v) { return v && v->type==JNUMBER; }
static bool cJSON_IsTrue(const cJSON *v) { return v && v->type==JTRUE; }
static const cJSON *cJSON_GetObjectItemCaseSensitive(const cJSON *v,const char *key) {
    for (const cJSON *p=v ? v->child : NULL;p;p=p->next) if (p->string && !strcmp(p->string,key)) return p;
    return NULL;
}
static const cJSON *cJSON_GetArrayItem(const cJSON *v,int index) {
    const cJSON *p=v ? v->child : NULL; while (p && index--) p=p->next; return p;
}
#define cJSON_ArrayForEach(it,v) for ((it)=(v) ? (v)->child : NULL;(it);(it)=(it)->next)
static cJSON object(cJSON *children,int n) {
    for (int i=0;i<n;i++) children[i].next=i+1<n ? &children[i+1] : NULL;
    return (cJSON){.type=JOBJECT,.child=n ? children : NULL};
}
static struct { question_t q; bool voice_open,voice_waiting,touch_down; uint32_t voice_question_revision; int voice_question_index; view_t voice_return; char title[80],message[256]; view_t view; int offset,pressed,hit_count,active; char pending_focus[ID_MAX]; bool connected; hit_t hits[24]; notice_receipt_t notice_reads[NOTICES]; } s;
typedef struct { char id[64],name[96]; } agent_t;
static agent_t agents[2]={{.id="a",.name="Research helper"},{.id="b",.name="Remote helper"}};
static bool b_known;
static struct { bool available,pending; char agent[64]; } visit;
static void ht_visit_close(void *v) { (void)v; visit.available=false; }
static bool is_question(const char *id) { return !strcmp(id,"b"); }
// This harness keeps no per-agent caps (test_touch_ui covers the gate), so every agent may speak.
static bool agent_allows(const char *id,uint8_t cap) { (void)id;(void)cap;return true; }
static int find(const char *id) { return !strcmp(id,"a") ? 0 : b_known && !strcmp(id,"b") ? 1 : -1; }
static question_submit_t packet;
static uint32_t now=100,random_value=1;
static int gesture;
static int guarded;
static void ht_gesture_guard(int *g,uint32_t time) { *g=(int)time; guarded++; }
static bool congested,transport_ok=true,pending_receipt;
static action_t queued;
static int queued_answers,sent_answers,removed,notices,reads;
static uint8_t sent_choices[4];
static char sent_draft[48];
static agent_t *active(void) { return &agents[s.active]; }
static uint32_t ms(void) { return now; }
static uint32_t esp_random(void) { return random_value++; }
static void change(void) {}
static void input_cancel(void) { s.pressed=-1; }
static void view(view_t v) { input_cancel(); s.view=v; s.offset=0; }
static void voice_close(void) { s.voice_open=s.voice_waiting=false; }
// open_asked reads the agent's newest Needs you row. None is filed here, so a focus opens the question screen;
// test_touch_ui runs a wait's row through the real needs_enter.
static ht_needs_t needs;
static void needs_enter(const char *id,bool by_itself,uint32_t at) { (void)id;(void)by_itself;(void)at;assert(!"no needs row"); }
static void display_lock(void) {}
static void display_unlock(void) {}
static int wakes;
static void display_wake(void) { wakes++; }
static bool queue(action_t a) {
    if (congested) return false;
    queued=a; if (a.kind==A_ANSWER) queued_answers++; return true;
}
static cable_notif_t filed;
static int forgets;
static cable_notif_t *notice_add(const char *id,const char *name,const char *machine,const char *text,bool question,bool failed) {
    assert(!failed); // Asking a question cannot manufacture a failure notification.
    (void)name;(void)machine;assert(question);notices++;
    memset(&filed,0,sizeof filed);snprintf(filed.agent_id,sizeof filed.agent_id,"%s",id);
    snprintf(filed.summary,sizeof filed.summary,"%s",text);filed.question=true;return &filed;
}
static void notice_forget_read(const char *id,bool questions_too) { assert(id && *id && questions_too);forgets++; }
static void notice_remove_question(const char *id) { assert(id && *id);removed++; }
static void cable_client_question_read(const char *id,const char *fetch) { assert(id && fetch);reads++; }
static bool cable_client_answer_reviewed(const char *id,const char *fetch,const char *token,const uint8_t *choices,const char drafts[][48],int n) {
    assert(!strcmp(id,"a") && fetch[0] && !strcmp(token,"token-a") && n>0 && n<=4);
    snprintf(sent_draft,sizeof sent_draft,"%s",drafts[0]); memcpy(sent_choices,choices,(size_t)n);sent_answers++;return transport_ok;
}
#include "theme.h"
#define BG ht_rgb(HT_THEME_FOCUS_CANVAS)
#define FG ht_rgb(HT_THEME_TEXT)
#define DIM ht_rgb(HT_THEME_SECONDARY)
#define ACCENT ht_rgb(HT_THEME_ACCENT)
#define ERROR ht_rgb(HT_THEME_ERROR)
#define SEL ht_rgb(HT_THEME_SELECTION)
#define COPY(dst,src) copy(dst,sizeof(dst),src)
'''
# The production helpers set every page in Inter (focus_skin is gone: Focus is the only character).
code += '#include <limits.h>\n#include "focus_faces.h"\n'
for name in ['focus_face_for','focus_chord','focus_put','focus_span','focus_take','focus_rows','ui_rows','ui_can_display','ui_wrap','text_in']:
    code += function(name)
code += 'static void dispatch(action_t a);\n'
for name in ['copy','control','text','center','heading','question_view','question_rows',
             'question_text','question_words','prompt_take','prompt_rows_in','prompt_rows','question_fit','question_reads','question_page','render_question','render_choices','render_answer_review',
             'open_question','open_asked','question_answer','question_move','send_answer',
             'question_load','notice_question_read','ui_question_show','ui_question_state','ui_answer_receipt','ui_question_close','ui_focus_project','ui_voice_question']:
    code += function(name)
actions = source.split('    case A_QUESTION_CHOICES:\n',1)[1].split('    case A_INBOX:',1)[0]
# A voice discard only ends voice here: test_voice_ui runs the real one.
code += 'static void dispatch(action_t a) { switch(a.kind) { case A_VOICE_ABORT: voice_close(); view(HOME); break;\n'
code += 'case A_QUESTION_CHOICES:\n'+actions+'default: break; } }\n'
worker = source.split('static void worker(',1)[1].split('        case A_QUESTION_READ:',1)[1].split('        default:',1)[0]
code += 'static void work(action_t a) { switch(a.kind) { case A_QUESTION_READ:'+worker+'default: break; } }\n'
code += r'''
static void act(action_kind_t kind,int value) {
    action_t a={.kind=kind,.value=value,.revision=s.q.revision,.dy=s.q.index};COPY(a.id,s.q.agent);dispatch(a);
}
/** A permission takes no words of the person's own: its question has choices alone. */
static bool permission;
static void state(const char *id,const char *fetch,const char *token,bool multi,const char *prompt) {
    cJSON options[3]={{.type=JSTRING,.valuestring="This file only"},
        {.type=JSTRING,.valuestring="The whole project"},{.type=JSTRING,.valuestring="Leave it as it is"}};
    cJSON array=object(options,3);array.type=JARRAY;
    cJSON fields[]={{.string="key",.type=JSTRING,.valuestring=prompt},
        {.string="q",.type=JSTRING,.valuestring=prompt},
        {.string="multi",.type=multi ? JTRUE : 0},
        {.string="options",.type=JARRAY,.child=array.child},
        {.string="canText",.type=multi || permission ? 0 : JTRUE}};
    cJSON question=object(fields,5),questions={.type=JARRAY,.child=&question};
    cJSON reply[]={{.string="agentId",.type=JSTRING,.valuestring=id},
        {.string="requestId",.type=JSTRING,.valuestring=fetch},
        {.string="id",.type=JSTRING,.valuestring="q-a"},
        {.string="token",.type=JSTRING,.valuestring=token},
        {.string="ok",.type=JTRUE},
        {.string="questions",.type=JARRAY,.child=questions.child}};
    cJSON root=object(reply,6);ui_question_state(&root);
}
static void receipt(const char *token,bool ok) {
    cJSON reply[]={{.string="agentId",.type=JSTRING,.valuestring="a"},
        {.string="requestId",.type=JSTRING,.valuestring=s.q.fetch},
        {.string="token",.type=JSTRING,.valuestring=token},
        {.string="ok",.type=ok ? JTRUE : 0},
        {.string="error",.type=JSTRING,.valuestring="Question changed. Check the terminal."},
        {.string="pending",.type=pending_receipt ? JTRUE : 0}};
    cJSON root=object(reply,6);ui_answer_receipt(&root);
}
static void spoken(const char *token,const char *text) {
    cJSON reply[]={{.string="agentId",.type=JSTRING,.valuestring="a"},
        {.string="token",.type=JSTRING,.valuestring=token},
        {.string="questionIndex",.type=JNUMBER,.valuedouble=0},
        {.string="draftId",.type=JSTRING,.valuestring="draft-1"},
        {.string="text",.type=JSTRING,.valuestring=text}};
    cJSON root=object(reply,5);ui_voice_question(&root);
}
static void recording(void) {
    s.voice_open=s.voice_waiting=true;s.voice_return=QUESTION;
    s.voice_question_revision=s.q.revision;s.voice_question_index=0;s.view=VOICE;
}
static const char *long_question="The helper found three related places using the old token. Should this change apply only to this file, across the whole project including tests, or should we leave the current behavior in place until the next release?";
/** A question as it opens: one longer than its page has not been read to its end. */
static void fresh(bool multi,const char *prompt);
/** The same, read to its end and back at its start: its answers are there. */
static void reset(bool multi) {
    fresh(multi,long_question);assert(s.q.supported);question_move(10000);assert(s.q.item[0].read);s.offset=0;
}
static void fresh(bool multi,const char *long_question) {
    memset(&s,0,sizeof s);s.connected=true;s.pressed=-1;
    congested=pending_receipt=false;transport_ok=true;queued_answers=sent_answers=removed=reads=0;
    open_question();assert(s.q.loading && s.view==QUESTION);work(queued);assert(reads==1);
    state("wrong",s.q.fetch,"token-a",multi,long_question);assert(s.q.loading);
    state("a","old-read","token-a",multi,long_question);assert(s.q.loading);
    state("a",s.q.fetch,"token-a",multi,long_question);assert(s.q.valid && !s.q.loading);
}
static void render(const char *dir,const char *name) {
    ht_scene_t scene;ht_scene_clear(&scene,BG);s.hit_count=0;
    if(s.view==QUESTION) render_question(&scene);
    else if(s.view==CHOICE) render_choices(&scene);
    else render_answer_review(&scene);
    assert(scene.count<=HT_RUNS);
    if(!dir)return;
    static uint16_t pixels[HT_WIDTH*HT_HEIGHT];ht_raster(&scene,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},pixels);
    char path[512];snprintf(path,sizeof path,"%s/%s.ppm",dir,name);FILE *out=fopen(path,"wb");assert(out);
    fprintf(out,"P6\n466 466\n255\n");
    for(int y=0;y<466;y++)for(int x=0;x<466;x++) {
        uint16_t v=pixels[y*466+x];v=(uint16_t)((v<<8)|(v>>8));
        unsigned char rgb[3]={(unsigned char)((v>>11)*255/31),(unsigned char)(((v>>5)&63)*255/63),(unsigned char)((v&31)*255/31)};
        if((x-233)*(x-233)+(y-233)*(y-233)>233*233)memset(rgb,0,3);
        fwrite(rgb,1,3,out);
    }
    fclose(out);
}
static bool shows(const char *words) {
    static ht_scene_t scene;ht_scene_clear(&scene,BG);s.hit_count=0;render_question(&scene);
    for(int i=0;i<scene.count;i++) if(strstr(scene.runs[i].text,words)) return true;
    return false;
}
/** The same agent's question opened again with [prompt], what was read before kept as the dial keeps it. */
static void again(const char *id,const char *prompt) {
    (void)id;s.view=HOME;s.offset=0;open_question();work(queued);state("a",s.q.fetch,"token-a",false,prompt);
    assert(s.q.valid && !s.q.loading);
}
/** Where the row of the page that holds [words] starts, -1 with none. */
static int row_x(const char *words) {
    static ht_scene_t scene;ht_scene_clear(&scene,BG);s.hit_count=0;render_question(&scene);
    for(int i=0;i<scene.count;i++) if(strstr(scene.runs[i].text,words)) return scene.runs[i].x;
    return -1;
}
/** Whether the page offers a control that does [kind]. */
static bool offers(action_kind_t kind) {
    static ht_scene_t scene;ht_scene_clear(&scene,BG);s.hit_count=0;render_question(&scene);
    for(int i=0;i<s.hit_count;i++) if(s.hits[i].action==kind && s.hits[i].enabled) return true;
    return false;
}
/** A question longer than its page takes no answer before its last row was on screen (#6066). */
static void long_questions(const char *dir) {
    // The longest the dial takes: 1,000 bytes of a command, as it is approved.
    static char command[QUESTION_TEXT_BYTES+2];
    const char *part="git fetch origin main && npm ci --prefer-offline && npm run build -- --mode production && ";
    snprintf(command,sizeof command,"Allow: cd /Users/ada/work/app && ");
    const char *tail="echo the-very-end";
    while(strlen(command)+strlen(part)+strlen(tail)<=QUESTION_TEXT_BYTES-8) strcat(command,part);
    strcat(command,"true ");while(strlen(command)+strlen(tail)+3<QUESTION_TEXT_BYTES) strcat(command,"x");
    strcat(command,"&& ");strcat(command,tail);assert(strlen(command)==QUESTION_TEXT_BYTES);
    fresh(false,command);assert(s.q.supported && !strcmp(s.q.item[0].prompt,command));
    int fit=question_fit(),last=prompt_rows(command)-fit;assert(fit==5 && last>10);
    render(dir,"long-start");
    // At every place before the end: no answer is drawn, and none is taken, picked or spoken.
    for(int at=0;at<last;at++) {
        assert(s.offset==at && !s.q.item[0].read && !shows("the-very-end"));
        assert(!offers(A_QUESTION_CHOICES) && !offers(A_QUESTION_SAY) && !offers(A_QUESTION_REVIEW) && offers(A_HOME));
        act(A_QUESTION_CHOICES,0);assert(s.view==QUESTION);
        act(A_QUESTION_SAY,0);assert(s.view==QUESTION && !s.voice_open);
        act(A_QUESTION_REVIEW,0);act(A_CHOICE,0);act(A_ANSWER,0);
        assert(s.view==QUESTION && !s.q.item[0].selected && !queued_answers);
        if(at==last/2) render(dir,"long-middle");
        question_move(40);
    }
    assert(s.offset==last && s.q.item[0].read && shows("the-very-end"));render(dir,"long-end");
    assert(offers(A_QUESTION_CHOICES) && offers(A_QUESTION_SAY));
    // Dragged back up, it keeps its answers.
    question_move(-400);assert(s.offset<last && offers(A_QUESTION_CHOICES));
    act(A_QUESTION_CHOICES,0);assert(s.view==CHOICE);
    // One byte more is the desktop's, as before; so is a key that long.
    strcat(command,"!");fresh(false,command);assert(!s.q.supported && !offers(A_QUESTION_CHOICES));
    // A question that is all on screen opens with its answers: five rows, nobody drags.
    const char *five="Run the migration on the staging database now, or wait until the nightly backup has finished?";
    fresh(false,five);assert(prompt_rows(five)>3 && prompt_rows(five)<=5 && !s.q.item[0].read);
    assert(offers(A_QUESTION_CHOICES) && offers(A_QUESTION_SAY) && shows("finished?"));render(dir,"five-rows");
    act(A_QUESTION_CHOICES,0);assert(s.view==CHOICE);
    // The pictures the page is judged by: a real command of about 300 bytes, and an ordinary question of six rows.
    const char *real="Allow: cd /Users/ada/work/app && git fetch origin main && git rebase origin/main && npm ci --prefer-offline && npm run build -- --mode production && rsync -az --delete dist/ deploy@staging.example.invalid:/srv/app/ && ssh deploy@staging.example.invalid 'sudo systemctl restart app && curl -fsS http://localhost:8080/health'";
    fresh(false,real);assert(strlen(real)>280 && strlen(real)<340 && !offers(A_QUESTION_CHOICES));render(dir,"command-300-start");
    question_move(10000);assert(offers(A_QUESTION_CHOICES));render(dir,"command-300-end");
    const char *six="The importer found two date formats in the old files. Should it keep each one as it is, or rewrite every date to the ISO form while it copies them over?";
    fresh(false,six);assert(prompt_rows(six)==6 && !offers(A_QUESTION_CHOICES));render(dir,"six-rows-start");
    question_move(40);assert(s.q.item[0].read && offers(A_QUESTION_CHOICES));render(dir,"six-rows-end");
    // A row that only wrapped hangs to the right; a new line of the command starts at the margin.
    const char *lines="Allow: cd /srv/app && git pull --ff-only origin main\nnpm ci\nnpm run build -- --mode production --out-dir /srv/app/releases/next";
    fresh(false,lines);
    int margin=row_x("Allow:");assert(margin>=0 && row_x("npm ci")==margin && row_x("npm run build")==margin);
    assert(row_x("origin main")==margin+PROMPT_HANG);
    // With no line of its own, every row starts at the margin.
    fresh(false,real);assert(prompt_rows(real)>5 && row_x("Allow:")==margin && row_x("fetch")==margin);
    // A word wider than its row breaks after the last / . - _ : = that fits, never inside a name where one is.
    const char *path="/Users/ada/work/harness-openharness-monorepo/packages/desktop-app/build/output/release-candidate.tar.gz";
    const ht_font_t *face=focus_face_for(UI_FONT);const char *at=path,*end=prompt_take(&at,face,348);
    assert(end>path && strchr("/.-_:=",end[-1]) && at==end);
    const char *solid="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";at=solid;end=prompt_take(&at,face,348);
    assert(end>solid && end<solid+strlen(solid));
    // At its end the page says where it is, and no more how to get there.
    command[QUESTION_TEXT_BYTES]=0;fresh(false,command);assert(shows("drag to the end"));question_move(10000);
    assert(!shows("drag to") && shows(" / "));
    // Later stands in one place, reading and answering.
    permission=true;fresh(false,real);
    int later=-1;render(NULL,"");for(int i=0;i<s.hit_count;i++) if(s.hits[i].action==A_HOME && s.hits[i].rect.y>300) later=s.hits[i].rect.x;
    question_move(10000);render(NULL,"");
    for(int i=0;i<s.hit_count;i++) if(s.hits[i].action==A_HOME && s.hits[i].rect.y>300) assert(s.hits[i].rect.x==later);
    assert(later>=0 && offers(A_QUESTION_CHOICES) && !offers(A_QUESTION_SAY));
    // The pictures the page is judged by. A permission has choices alone.
    fresh(false,real);render(dir,"command-300-start");question_move(10000);render(dir,"command-300-end");
    fresh(false,command);render(dir,"long-start");question_move(40*(prompt_rows(command)/2));render(dir,"long-middle");
    question_move(10000);render(dir,"long-end");
    fresh(false,lines);render(dir,"command-lines");
    permission=false;
    const char *rows5="The importer found two date formats in the old files. Keep each one as it is, or rewrite every date to the ISO form as it copies?";
    fresh(false,rows5);assert(prompt_rows(rows5)==5 && offers(A_QUESTION_CHOICES));render(dir,"five-rows");
    fresh(false,six);render(dir,"six-rows-start");question_move(40);render(dir,"six-rows-end");
    // In a set its line stays, and the page holds four rows under it.
    fresh(false,six);s.q.count=3;s.q.index=1;s.q.item[1]=s.q.item[0];s.q.item[2]=s.q.item[0];
    assert(question_fit()==4 && shows("question 2 / 3") && !offers(A_QUESTION_CHOICES));render(dir,"set-start");
    question_move(10000);assert(s.q.item[1].read && !s.q.item[0].read && offers(A_QUESTION_CHOICES));render(dir,"set-end");
    // Read belongs to the question, not the visit: left with later and opened again, it has its answers. The same
    // agent's question in other words, and another agent's in the same words, start again.
    fresh(false,long_question);guarded=0;question_move(10000);assert(s.q.item[0].read && guarded==1);
    question_move(-10000);question_move(10000);assert(guarded==1);
    again("a",long_question);assert(s.q.item[0].read && offers(A_QUESTION_CHOICES));
    again("a",command+1);assert(!s.q.item[0].read && !offers(A_QUESTION_CHOICES));
    again("a",long_question);question_move(10000);assert(s.q.item[0].read);
    COPY(s.q.read_agent,"b");again("a",long_question);assert(!s.q.item[0].read && !offers(A_QUESTION_CHOICES));
    question_move(10000);
}
static int us_order(const void *a,const void *b) { long x=*(const long *)a,y=*(const long *)b;return (x>y)-(x<y); }
/** One question frame as the dial makes it, timed: the scene, its damage against the frame before, the damage rastered. */
static long question_frame_us(ht_scene_t *previous,bool first) {
    static uint16_t patch[HT_WIDTH*HT_HEIGHT];static ht_scene_t scene;
    struct timespec start,end;clock_gettime(CLOCK_MONOTONIC,&start);
    ht_scene_clear(&scene,BG);s.hit_count=0;render_question(&scene);
    ht_damage_t damage;ht_damage(first ? NULL : previous,&scene,&damage);
    for(int i=0;i<damage.count;i++) ht_raster(&scene,damage.rect[i],patch);
    clock_gettime(CLOCK_MONOTONIC,&end);
    *previous=scene;
    return (end.tv_sec-start.tv_sec)*1000000L+(end.tv_nsec-start.tv_nsec)/1000;
}
/** Rule 4's numbers for the question page, with no dial. It prints, never fails: the harness builds with UBSan, so a
 *  number is only compared with one from the same machine and flags. A question of [bytes], read row by row to its
 *  end and back. */
static void question_timing(int bytes) {
    enum { PASSES=20 };
    static long frame_us[PASSES*2*80];static ht_scene_t previous;
    static char words[QUESTION_TEXT_BYTES+1];
    const char *part="npm run build -- --mode production && ";
    words[0]=0;while((int)(strlen(words)+strlen(part))<=bytes) strcat(words,part);
    fresh(false,words);assert(s.q.supported);
    question_move(100000);int last=s.offset,frames=0;assert(last<80);
    for(int pass=0;pass<PASSES;pass++) for(int step=0;step<=2*last;step++) {
        s.offset=step<=last ? step : 2*last-step;
        frame_us[frames]=question_frame_us(&previous,!frames);frames++;
    }
    qsort(frame_us,(size_t)frames,sizeof *frame_us,us_order);
    printf("question page: %d bytes, %d places, %ld us a frame, %ld us max, %d frames, state %zu bytes\n",
        (int)strlen(words),last+1,frame_us[frames/2],frame_us[frames-1],frames,sizeof(question_t));
}
int main(int argc,char **argv) {
    const char *dir=argc>1 ? argv[1] : NULL;
    reset(false);assert(s.q.item[0].can_text);recording();
    spoken("token-a","Only update the parser. Keep the existing public API and add a regression test for empty input. Please leave the unrelated formatting alone and keep this change in one commit.");
    assert(!s.voice_open && s.view==ANSWER_REVIEW && !s.q.item[0].selected && s.q.item[0].draft[0] && !queued_answers);
    render(dir,"spoken-review");question_move(500);assert(s.offset>0 && !queued_answers);
    act(A_ANSWER,0);work(queued);assert(!sent_choices[0] && !strcmp(sent_draft,"draft-1") && sent_answers==1);
    reset(false);spoken("token-a","Unsolicited");assert(!s.q.item[0].draft[0] && s.view==QUESTION);
    recording();spoken("wrong","Wrong question");assert(s.view==MESSAGE && !s.voice_open && !queued_answers);
    reset(false);recording();s.q.revision++;spoken("token-a","Late");assert(s.view==MESSAGE && !s.q.item[0].draft[0]);
    reset(false);recording();spoken("token-a","Unsupported \xe9\x9b\xaa");
    assert(s.view==QUESTION && s.q.speech_error[0] && !s.q.item[0].draft[0]);
    reset(false);recording();spoken("token-a","A new answer");act(A_QUESTION_BACK,0);
    assert(s.view==QUESTION);act(A_QUESTION_REVIEW,0);assert(s.view==ANSWER_REVIEW && s.q.item[0].draft[0]);
    act(A_QUESTION_BACK,0);act(A_QUESTION_CHOICES,0);act(A_CHOICE,1);assert(!s.q.item[0].draft[0] && s.q.item[0].selected==2);
    long_questions(dir);
    question_timing(255);question_timing(QUESTION_TEXT_BYTES);
    reset(false);assert(prompt_rows(long_question)>6);render(dir,"question");
    question_move(10000);assert(s.offset==prompt_rows(long_question)-question_fit());render(dir,"question-end");
    act(A_ANSWER,0);assert(!queued_answers); // Prompt never sends, and no default is selected.
    act(A_QUESTION_CHOICES,0);assert(s.view==CHOICE && !s.q.item[0].selected);
    act(A_QUESTION_REVIEW,0);assert(s.view==CHOICE);
    question_move(40);assert(s.q.choice==1 && !s.q.item[0].selected);render(dir,"choice");
    action_t stale={.kind=A_CHOICE,.value=2,.revision=s.q.revision-1,.id="a"};dispatch(stale);
    assert(!s.q.item[0].selected);
    act(A_CHOICE,1);assert(s.q.item[0].selected==2 && !queued_answers);
    act(A_QUESTION_REVIEW,0);assert(s.view==ANSWER_REVIEW);render(dir,"review");
    congested=true;act(A_ANSWER,0);assert(!s.q.pending && !queued_answers);
    congested=false;act(A_ANSWER,0);assert(s.q.pending && queued_answers==1);
    act(A_ANSWER,0);assert(queued_answers==1);work(queued);
    assert(sent_answers==1 && sent_choices[0]==2 && s.q.pending && s.q.valid); // USB write is not completion.
    gesture=0;receipt("old-token",true);assert(s.q.pending && !removed);
    pending_receipt=true;receipt("token-a",true);assert(s.q.pending && s.q.valid && !removed);pending_receipt=false;
    receipt("token-a",false);assert(s.q.pending && s.q.uncertain && s.q.error[0]);render(dir,"refused");
    assert(!gesture); // None of these moved the screen, so none guards it.
    act(A_ANSWER,0);assert(queued_answers==1);
    reset(true);act(A_QUESTION_CHOICES,0);act(A_CHOICE,0);act(A_CHOICE,2);
    act(A_QUESTION_REVIEW,0);assert(!strcmp(s.q.item[0].answer,"This file only\n\nLeave it as it is"));
    render(dir,"multi-review");act(A_ANSWER,0);work(queued);assert(sent_choices[0]==5);
    gesture=0;receipt("token-a",true);assert(!s.q.valid && s.view==HOME && removed==1);
    assert(gesture==(int)now); // The receipt moved the screen home: a tap on its way must not start a voice.
    reset(false);act(A_QUESTION_CHOICES,0);act(A_CHOICE,1);act(A_QUESTION_REVIEW,0);act(A_ANSWER,0);work(queued);
    view(HOME);gesture=0;receipt("token-a",true);assert(!s.q.valid && s.view==HOME && !gesture); // Already left.
    reset(false);act(A_QUESTION_CHOICES,0);act(A_CHOICE,1);act(A_QUESTION_REVIEW,0);act(A_ANSWER,0);
    action_t old=queued;ui_question_close("a","old-question");assert(s.q.valid);
    ui_question_show("b","Other","M2","q-b",NULL,false);assert(s.q.valid && s.q.pending && !strcmp(s.q.agent,"a"));
    ui_question_show("a","Research","M2","q-new",NULL,false);assert(!s.q.valid && s.q.error[0]);
    work(old);assert(!sent_answers); // Queued command cannot answer a replacement question.
    // "Open the alert again." points at the new question: once it closes, the screen goes with it.
    assert(s.view==QUESTION);ui_question_close("a","q-new");assert(s.view==HOME);
    // The load deadline's screen holds no question id; that agent's close still takes it.
    memset(&s,0,sizeof s);s.connected=true;s.pressed=-1;open_question();assert(s.q.loading && s.view==QUESTION);
    s.q.loading=false;strcpy(s.q.error,"Question did not arrive. Open the alert again.");
    ui_question_close("a","q-late");assert(s.view==HOME);
    // Voice open over the question when it closes: voice ends and the dial goes home, so the speech result that
    // follows is dropped, not "Question changed" pointing at an alert row already gone.
    reset(false);recording();ui_question_close("a","q-a");assert(!s.voice_open && s.view==HOME);
    spoken("token-a","Late");assert(s.view==HOME && !s.q.item[0].draft[0]);
    // A new question of the agent replacing it still says "Question changed": the alert to open again is the new one.
    reset(false);recording();ui_question_show("a","Research","M2","q-new",NULL,false);
    gesture=0;spoken("token-a","Late");assert(s.view==MESSAGE && !strcmp(s.title,"Question changed") && !s.voice_open);
    assert(gesture==(int)now); // The screen moved by itself: a finger already on its way must not act on it.
    reset(false);view(HOME);state("a",s.q.fetch,"token-a",false,long_question);assert(s.view==HOME);
    reset(false);s.view=MESSAGE;visit.available=true;strcpy(visit.agent,"b");b_known=false;
    ui_focus_project("b");assert(!strcmp(s.pending_focus,"b") && s.view==MESSAGE);
    b_known=true;ui_focus_project("b");assert(s.view==QUESTION && s.q.loading && !strcmp(s.q.agent,"b"));
    // A question does NOT change the screen — the home face shows it in the recap's place — but it
    // does wake the display and files a notice. The round counts it nowhere: the pill counts only Needs you rows.
    reset(false);view(HOME);wakes=0;notices=0;
    assert(ui_question_show("b","Other","M2","q-b2",NULL,false) && s.view==HOME && wakes==1 && notices==1);
    // Filed again with no ring (tier list: a question the dial was told, back on its drawer): no wake, no beep, the
    // receipts kept, and the row read when a receipt holds that agent's question with the same words, whatever its token.
    {
        cJSON fields[]={{.string="key",.type=JSTRING,.valuestring=""},
            {.string="q",.type=JSTRING,.valuestring="Deploy now?"}};
        cJSON question=object(fields,2),questions={.type=JARRAY,.child=&question};
        reset(false);view(HOME);wakes=0;notices=0;forgets=0;
        assert(!ui_question_show("b","Other","M2","q-b4",&questions,true) && s.view==HOME && !wakes && notices==1 && !forgets);
        assert(!filed.read_on_dial);                          // never read: it comes back unread
        notice_receipt_t *r=&s.notice_reads[3];
        strcpy(r->id,"b");strcpy(r->summary,"Deploy now?");strcpy(r->token,"turn-7");r->question=true;
        assert(!ui_question_show("b","Other","M2","q-b4",&questions,true) && filed.read_on_dial && !forgets);
        strcpy(r->summary,"Deploy later?");                   // other words: another question
        assert(!ui_question_show("b","Other","M2","q-b4",&questions,true) && !filed.read_on_dial);
        strcpy(r->summary,"Deploy now?");r->question=false;   // its news's receipt is not its question's
        assert(!ui_question_show("b","Other","M2","q-b4",&questions,true) && !filed.read_on_dial);
        r->question=true;strcpy(r->id,"c");                   // another agent's
        assert(!ui_question_show("b","Other","M2","q-b4",&questions,true) && !filed.read_on_dial);
        // An alert still forgets the read, wakes and asks for the beep.
        strcpy(r->id,"b");wakes=0;
        assert(ui_question_show("b","Other","M2","q-b4",&questions,false) && wakes==1 && forgets==1 && !filed.read_on_dial);
        // The question being read on screen is left as it is.
        reset(false);wakes=0;
        assert(!ui_question_show("a","Research","M2","q-a",&questions,true) && s.view==QUESTION && s.q.valid && !s.q.error[0] && !wakes);
    }
    // A permission prompt that waits in the agent's own app (the host's services/devices.ts): one option, which the host's
    // inbox needs, and no canText. Filed with its prompt for the face, drawable on the question screen, closed by its id.
    {
        cJSON option={.type=JSTRING,.valuestring="In Orca"};
        cJSON fields[]={{.string="key",.type=JSTRING,.valuestring="prompt"},
            {.string="q",.type=JSTRING,.valuestring="printf hi \xc2\xb7 answer in Orca"},
            {.string="options",.type=JARRAY,.child=&option}};
        cJSON question=object(fields,3),questions={.type=JARRAY,.child=&question};
        reset(false);view(HOME);wakes=0;notices=0;removed=0;
        assert(ui_question_show("b","in-orca","M2","shown:p1",&questions,false) && s.view==HOME && wakes==1 && notices==1);
        question_load(&questions);
        assert(s.q.valid && s.q.supported && s.q.count==1 && s.q.item[0].count==1 && !s.q.item[0].can_text);
        view(QUESTION);render(dir,"shown-only");
        ui_question_close("b","shown:p1");assert(removed==1);
    }
    // A question the dial cannot answer says what is asked: its first question's words, then [ on desktop ].
    {
        static const char *plan="Approve this plan? It moves the parser into its own module, deletes the old reader, renames the public API, rewrites every test that touches them and ends on the word zebra";
        cJSON fields[]={{.string="key",.type=JSTRING,.valuestring=""},
            {.string="q",.type=JSTRING,.valuestring=plan},
            {.string="options",.type=JARRAY}};
        cJSON question=object(fields,3),questions={.type=JARRAY,.child=&question};
        reset(false);question_load(&questions);view(QUESTION);
        assert(s.q.valid && !s.q.supported && ui_rows(plan,UI_FONT,336)>5);
        assert(shows("Approve this") && !shows("This question needs") && shows("[ on desktop ]") && s.hit_count==2);
        assert(!shows("zebra"));                               // cut at the five lines
        render(dir,"unanswerable");
        // A letter Inter does not draw: the sentence, as before.
        fields[1].valuestring="Approve \xe9\x9b\xaa?";question_load(&questions);
        assert(!s.q.supported && shows("This question needs") && !shows("Approve") && shows("[ on desktop ]"));
        // No words, an error, or a question answered elsewhere: as before.
        fields[1].valuestring="";question_load(&questions);assert(shows("This question needs"));
        fields[1].valuestring="Approve this plan?";question_load(&questions);
        COPY(s.q.error,"Could not load the question.");assert(shows("Could not load") && !shows("Approve"));
        s.q.error[0]=0;s.q.valid=false;assert(shows("Answered elsewhere.") && !shows("Approve"));
    }
    // The ESP32 compiler's -O0 restrict analysis sees the enclosing global s,
    // not the disjoint options/answer fields. Exercise every selected subset
    // at their real capacities and prove that no neighboring state changes.
    unsigned combinations=0;
    for(int index=0;index<QUESTION_MAX;index++) for(int options=1;options<=OPTION_MAX;options++)
        for(unsigned mask=1;mask<(1u<<options);mask++) for(int length_case=0;length_case<4;length_case++) {
            static const size_t lengths[]={1,127,254,255};
            memset(&s.q,0,sizeof s.q);s.q.supported=true;s.q.index=index;
            question_item_t *q=&s.q.item[index];q->count=options;q->selected=mask;
            _Static_assert(OPTION_MAX*255+(OPTION_MAX-1)*2+1<=sizeof q->answer,"all full options fit the review buffer");
            memset(q->answer,0x55,sizeof q->answer);
            for(int i=0;i<options;i++) {memset(q->options[i],'A'+i,lengths[length_case]);q->options[i][lengths[length_case]]=0;}
            question_t before=s.q;
            char expected[sizeof q->answer];size_t used=0;
            for(int i=0;i<options;i++) if(mask&(1u<<i)) {
                if(used) {expected[used++]='\n';expected[used++]='\n';}
                memset(expected+used,'A'+i,lengths[length_case]);used+=lengths[length_case];
            }
            expected[used]=0;
            assert(question_answer() && !strcmp(q->answer,expected));
            for(size_t i=used+1;i<sizeof q->answer;i++) assert(q->answer[i]==0x55);
            memcpy(q->answer,before.item[index].answer,sizeof q->answer);
            assert(!memcmp(&s.q,&before,sizeof s.q));combinations++;
        }
    printf("question UI: PASS (full prompt, focused choices, explicit review, correlated reads/receipts, stale commands, spoken drafts, pending and multi-select; %u full-capacity subsets preserve adjacent state); state=%zu bytes\n",combinations,sizeof(question_t));
}
'''
with tempfile.TemporaryDirectory(prefix='harness-question-ui-') as tmp:
    out=Path(tmp);(out/'question_ui.c').write_text(code)
    subprocess.run(['cc','-std=c11', '-D_POSIX_C_SOURCE=200809L','-Wall','-Wextra','-Werror','-O1','-g',
        '-fsanitize='+os.environ.get('SANITIZERS','undefined,bounds'),'-I',str(native),
        str(out/'question_ui.c'),str(native/'terminal.c'),str(native/'needs.c'),str(native/'fonts.c'),str(native/'focus_faces.c'),str(native/'lvgl_fonts.c'),'-o',str(out/'test')],check=True)
    args=[str(out/'test')]
    if os.environ.get('HABITAT_PREVIEW_DIR'):
        dest=Path(os.environ['HABITAT_PREVIEW_DIR']);dest.mkdir(parents=True,exist_ok=True);args.append(str(dest))
    subprocess.run(args,check=True)
