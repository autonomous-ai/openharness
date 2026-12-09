"""Exercise production draft packet validators and callbacks with decoded JSON trees."""
from pathlib import Path
import os
import re
import subprocess
import tempfile
from native_shapes import defines
native = Path(__file__).resolve().parent / '../main/ui/habitat'
source = (native/'ui_habitat.c').read_text()
def function(name):
    m=re.search(r'^[^\n]*\b'+name+r'\([^;]*?\)\n\{.*?^\}',source,re.M|re.S)
    assert m,name
    return m.group(0)+'\n'
code=r'''
#include "terminal.h"
#include "draft.h"
#include "carry.h"
#include "selection.h"
#include "form.h"
#include "needs.h"
#include "needs_glow.h"
#include "workspace.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <assert.h>
enum {HOME,DRAFT,DRAFT_OPTIONS,VOICE,MESSAGE,FORM,SELECTION,INBOX,NEEDS,TABS,APPS,SETTINGS,AGENT};
typedef int view_t;
typedef struct cJSON {const char *string,*valuestring;int type,valueint;double valuedouble;struct cJSON *child,*next;} cJSON;
enum {STRING=1,TRUE=2,NUMBER=3};
static bool cJSON_IsString(const cJSON *v){return v && v->type==STRING;}
static bool cJSON_IsNumber(const cJSON *v){return v && v->type==NUMBER;}
static bool cJSON_IsTrue(const cJSON *v){return v && v->type==TRUE;}
static const cJSON *cJSON_GetObjectItemCaseSensitive(const cJSON *v,const char *key){
    for(const cJSON *p=v?v->child:NULL;p;p=p->next)if(p->string && !strcmp(p->string,key))return p;return NULL;
}
static cJSON object(cJSON *children,int n){for(int i=0;i<n;i++)children[i].next=i+1<n?&children[i+1]:NULL;return(cJSON){.child=children};}
static ht_draft_t draft;
static ht_carry_t carry;
static ht_selection_t selection;
static ht_form_t form;
static ht_needs_t needs;
static ht_need_texts_t need_texts;
static void needs_texts_sync(void){}   // no daemon here says needsText
static ht_tab_carousel_t inbox_carousel,needs_carousel;
static struct {bool voice_open,voice_waiting,voice_review;int voice_return,view,offset;uint32_t voice_draft_revision;char title[80],message[256];
    bool needs_under,needs_news,clarify_shut;int needs_from,needs_offset,notice_count,tab_count,pressed,active;uint32_t voice_retry_until,error_until;
    char voice_need[16],selected_tab[64],opening_notice[48];ht_needs_pulse_t needs_pulse;ht_needs_known_t needs_known;} s;
static int gesture,changes;
static uint32_t ms(void){return 1000;}
static void change(void){changes++;}
static void input_cancel(void){}
static void display_lock(void){}
static void display_unlock(void){}
static void voice_close(void){s.voice_open=s.voice_waiting=s.voice_review=false;}
static void ht_gesture_guard(int *g,uint32_t t){(void)g;(void)t;}
static bool draft_emit(const ht_draft_command_t *c,void *ctx){(void)c;(void)ctx;return true;}
#define COPY(dst,src) snprintf(dst,sizeof(dst),"%s",src)
static int find(const char *id){return id && !strcmp(id,"a")?0:-1;}
static int workspace_index(const char *id){(void)id;return 0;}
static void tabs_open(void){assert(false);}
static void apps_open(void){assert(false);}
static bool hold_picks_app(void){return false;}
static bool apps_switch(void){return false;}
static int notice_pages(void){return 0;}
static int notice_page(int row){return row;}
'''
code += defines('UI_FONT', source=source)
code += defines('FACE_CX', source=source)
# The production helpers set every page in Inter (focus_skin is gone: Focus is the only character).
code += '#include <limits.h>\n#include "focus_faces.h"\n'
for name in ['focus_face_for','focus_span','focus_take','focus_rows','ui_rows','ui_can_display']:
    code += function(name)
for name in ['needs_here','view','needs_closed','needs_back','needs_return','needs_resume','needs_face','needs_reached','message_over',
             'copy','question_rows','draft_page','ui_voice_draft','ui_draft_state']:
    code+=function(name)
code+=r'''
#define S(key,v) {.string=key,.type=STRING,.valuestring=v}
#define N(key,v) {.string=key,.type=NUMBER,.valueint=v,.valuedouble=v}
#define B(key) {.string=key,.type=TRUE}
// A card's voice reviewed before it is sent (Diego, 2026-11-30): its page is under the draft. A row is its letter: a
// capital's agent, "a", is on the roster, a small one's, "gone", is off it; p proceeds. The screen came from SETTINGS, two
// rows down.
static void needs_list(const char *letters){
    ht_need_t rows[HT_NEEDS_MAX]={0};int n=0;
    for(;letters[n];n++){rows[n].id[0]=letters[n];COPY(rows[n].agent,letters[n]<'a'?"a":"gone");rows[n].act=letters[n]=='p'?0:HT_NEED_VOICE;}
    ht_needs_replace(&needs,rows,n,n,ms());
}
static bool page_is(const char *id){
    const ht_need_t *row=ht_needs_page(&needs);
    needs_closed();
    // It came by itself: it takes no touch of a contact that began before it, or in its first 0.7 s (P2).
    return s.view==NEEDS && row && !strcmp(row->id,id) && row->state==HT_NEED_OPENED && !needs.sending[0] &&
        ht_needs_dead(&needs,ms()+HT_NEEDS_DEAD_MS-1,ms()+5000) && !ht_needs_dead(&needs,ms()+HT_NEEDS_DEAD_MS,ms()+5000);
}
static bool back_where_it_came_from(void){needs_closed();return s.view==SETTINGS && s.offset==2;}
static int card_state(void){for(int i=0;i<needs.count;i++)if(!strcmp(needs.row[i].id,s.voice_need))return needs.row[i].state;return -1;}
static void draft_state(const char *agent,uint32_t request,bool ok,bool active,bool sent,bool locked){
    char serial[32];snprintf(serial,sizeof serial,"draft-%lu",(unsigned long)request);
    cJSON fields[]={S("id","draft-one"),N("revision",1),S("requestId",serial),S("text","Keep it."),S("agentId",agent),N("position",1),
        N("total",1),S("name","Row A"),B("canSend"),S("error",ok?"":"Claude Code has not taken your last words yet."),
        {.string="ok",.type=ok?TRUE:0},{.string="active",.type=active?TRUE:0},{.string="sent",.type=sent?TRUE:0},
        {.string="locked",.type=locked?TRUE:0}};
    cJSON p=object(fields,sizeof fields/sizeof *fields);
    if(request)ui_draft_state(&p);else ui_voice_draft(&p);
}
// The draft is up: of that card's voice, or with no card of one from the face.
static void drafted(const char *letters,const char *card){
    ht_needs_forget(&needs);ht_draft_reset(&draft);memset(&s,0,sizeof s);memset(&carry,0,sizeof carry);
    s.active=-1;needs_list(letters);view(SETTINGS);s.offset=2;
    if(card){
        s.needs_from=SETTINGS;s.needs_offset=2;view(NEEDS);assert(ht_needs_open(&needs,card,false,1));
        assert(ht_needs_send(&needs,card,HT_NEED_VOICE,"",1));COPY(s.voice_need,card);
    }else view(HOME);
    s.voice_return=s.view;view(VOICE);s.voice_open=s.voice_waiting=s.voice_review=true;
    const char *agent=card && card[0]>='a'?"gone":"a";
    // Its voice is over when the draft comes (the real voice_close ends the send, test_voice_ui.py).
    ht_needs_result(&needs,s.voice_need,"",false,"");draft_state(agent,0,true,true,false,false);
    assert(s.view==DRAFT && draft.page.active && !s.voice_open && !strcmp(draft.page.agent,agent));
    needs_closed();
    if(card)assert(card_state()==HT_NEED_OPENED);
}
static void command(ht_draft_op_t op){assert(ht_draft_command(&draft,op,1,0,ms()));}
static void needs_checks(void){
    // Send, as a voice that reached: that agent's face, whatever other rows wait behind the bell (Diego, 2026-12-03); an
    // agent off the roster has none: the page of the next row that waits on the person, else where the screen came from.
    // The list without the card comes first, or is lost, or came while the draft was read. Learned by asking how it stands
    // too.
    static const struct{const char *rows,*card,*after,*page;}sent[]={{"Ab","A","b",NULL},{"ab","a","b","b"},{"bA","A","b",NULL},
        {"cAb","A","cb",NULL},{"A","A","",NULL},{"a","a","",NULL},{"Apb","A","pb",NULL},{"bpA","A","bp",NULL},{"pA","A","p",NULL},
        {"Ap","A","p",NULL},{"ap","a","p",NULL},{"ba","a","b","b"},{"cab","a","cb","b"},{"apb","a","pb","b"},{"bpa","a","bp","b"},
        {"pa","a","p",NULL}};
    for(unsigned k=0;k<sizeof sent/sizeof *sent;k++)for(int lost=0;lost<3;lost++)for(int asked=0;asked<2;asked++)for(int options=0;options<2;options++){
        bool on=sent[k].card[0]<'a';const char *agent=on?"a":"gone";
        drafted(sent[k].rows,sent[k].card);
        if(options)view(DRAFT_OPTIONS);
        if(lost==2)needs_list(sent[k].after);
        command(asked?HT_DRAFT_STATE:HT_DRAFT_SEND);
        if(!lost)needs_list(sent[k].after);
        needs_closed();assert(s.view==(options?DRAFT_OPTIONS:DRAFT));
        draft_state(agent,draft.request,true,false,true,false);
        assert(!draft.page.active);
        if(on){needs_closed();assert(s.view==AGENT && s.active==0);}
        else if(sent[k].page)assert(page_is(sent[k].page) && s.active==-1);
        else assert(back_where_it_came_from() && s.active==-1);
        if(lost==1)assert(card_state()!=HT_NEED_AHEAD && card_state()!=HT_NEED_BEHIND);
    }
    // Discard, or the close of one that was refused: the page. Its row gone while it was read: a page that was up before it,
    // else where the screen came from. What is behind the bell stays there.
    for(int gone=0;gone<2;gone++)for(int others=0;others<3;others++){
        drafted(others?"Ab":"A","A");if(others==2)needs.row[1].state=HT_NEED_OPENED;
        if(gone)needs_list(others?"b":"");
        command(HT_DRAFT_DISCARD);draft_state("a",draft.request,true,false,false,false);
        if(gone && others<2){assert(back_where_it_came_from());if(others)assert(needs.row[0].state==HT_NEED_BEHIND);}
        else assert(page_is(gone?"b":"A") && !needs.again[0] && !needs.line_id[0]);
    }
    // Gone, and a new one came while it was read: it was on nobody's glass, and waits as any does.
    drafted("A","A");needs_list("");needs_list("c");command(HT_DRAFT_DISCARD);draft_state("a",draft.request,true,false,false,false);
    assert(back_where_it_came_from() && needs.row[0].state==HT_NEED_BEHIND);
    // Refused: the draft stays and says why, then closes to the page.
    drafted("Ab","A");command(HT_DRAFT_SEND);draft_state("a",draft.request,false,true,false,true);
    needs_closed();assert(s.view==DRAFT && draft.page.active && draft.failed && draft.page.locked && card_state()==HT_NEED_OPENED);
    command(HT_DRAFT_DISCARD);draft_state("a",draft.request,true,false,false,false);assert(page_is("A"));
    // No longer there: its sentence, then the page, if there is one.
    for(int gone=0;gone<2;gone++){
        drafted("A","A");command(HT_DRAFT_STATE);draft_state("a",draft.request,false,false,false,false);
        needs_closed();assert(s.view==MESSAGE && !strcmp(s.title,"Draft") && s.message[0] && card_state()==HT_NEED_OPENED);
        if(gone)needs_list("");
        assert(message_over());
        if(gone)assert(back_where_it_came_from());else assert(page_is("A"));
    }
    // A draft that is of no card ends as it did, whatever rows there are: at home, or with its sentence and then home.
    for(int rows=0;rows<2;rows++)for(int end=0;end<3;end++){
        drafted(rows?"Ab":"",NULL);assert(!s.needs_under);
        if(rows)COPY(s.voice_need,"A");   // of an earlier voice
        command(end==0?HT_DRAFT_SEND:end==1?HT_DRAFT_DISCARD:HT_DRAFT_STATE);
        draft_state("a",draft.request,end<2,false,end==0,false);needs_closed();
        assert(s.view==(end==2?MESSAGE:HOME) && s.active==-1 && !message_over());
        for(int i=0;i<needs.count;i++)assert(needs.row[i].state==HT_NEED_BEHIND);
    }
    puts("draft UI: a needs page's draft, each end of it PASS");
}
int main(void){
    cJSON fields[]={S("id","draft-one"),N("revision",1),B("active"),S("text","Keep the API."),S("agentId","a"),
        N("position",1),N("total",1),S("name","Original recipient"),B("canSend"),B("ok"),S("requestId","draft-1"),B("sent"),S("carryId","quote")};
    cJSON p=object(fields,sizeof fields/sizeof *fields);
    ht_draft_page_t page={0};assert(draft_page(&p,&page));assert(page.active && page.can_send && page.revision==1);
    fields[1].valuedouble=1.5;assert(!draft_page(&p,&page));fields[1].valuedouble=1;
    fields[5].valueint=fields[5].valuedouble=0;assert(!draft_page(&p,&page));fields[5].valueint=fields[5].valuedouble=1;
    char oversized[500];memset(oversized,'x',sizeof oversized-1);oversized[sizeof oversized-1]=0;
    fields[3].valuestring=oversized;assert(!draft_page(&p,&page));fields[3].valuestring="Unicode emoji \xf0\x9f\x90\x88";
    assert(draft_page(&p,&page) && !page.can_send);fields[3].valuestring="Keep the API.";
    s.voice_open=s.voice_waiting=true;s.voice_return=HOME;
    ui_voice_draft(&p);assert(!draft.page.active); // Normal tap-to-send cannot consume a draft reply.
    s.voice_review=true;ui_voice_draft(&p);
    assert(draft.page.active && !s.voice_open && s.view==DRAFT && !strcmp(draft.page.name,"Original recipient"));
    // An edit reply must match both the retained draft and the recording's revision.
    s.voice_open=s.voice_waiting=s.voice_review=true;s.voice_return=DRAFT;s.voice_draft_revision=1;
    fields[0].valuestring="wrong";fields[1].valueint=fields[1].valuedouble=2;ui_voice_draft(&p);assert(s.voice_open);
    fields[0].valuestring="draft-one";fields[3].valuestring="New exact words.";ui_voice_draft(&p);
    assert(!s.voice_open && draft.page.revision==2 && !strcmp(draft.page.text,"New exact words."));
    assert(ht_draft_command(&draft,HT_DRAFT_SEND,2,0,1000));
    char request[32];snprintf(request,sizeof request,"draft-%lu",(unsigned long)draft.request);fields[10].valuestring=request;
    fields[2].type=0;carry.active=true;strcpy(carry.id,"different");ui_draft_state(&p);
    assert(!draft.page.active && s.view==HOME && carry.active); // Only the accepted carry is cleared.
    fields[2].type=TRUE;assert(draft_page(&p,&page));ht_draft_open(&draft,&page,draft_emit,NULL);
    strcpy(carry.id,"quote");assert(ht_draft_command(&draft,HT_DRAFT_SEND,2,0,1000));
    snprintf(request,sizeof request,"draft-%lu",(unsigned long)draft.request);fields[2].type=0;ui_draft_state(&p);
    assert(!draft.page.active && !carry.active);
    fields[2].type=TRUE;assert(draft_page(&p,&page));ht_draft_open(&draft,&page,draft_emit,NULL);
    s.view=DRAFT;assert(ht_draft_command(&draft,HT_DRAFT_MOVE,2,1,1000));
    fields[10].valuestring="draft-0";ui_draft_state(&p);assert(draft.pending);
    fields[10].valuestring="draft-1junk";ui_draft_state(&p);assert(draft.pending);
    snprintf(request,sizeof request,"draft-%lu",(unsigned long)draft.request);fields[10].valuestring=request;
    fields[0].valuestring="different";ui_draft_state(&p);assert(draft.pending);
    fields[0].valuestring="draft-one";fields[1].valueint=fields[1].valuedouble=3;ui_draft_state(&p);
    assert(!draft.pending && draft.page.revision==3 && changes>0);
    needs_checks();
    puts("draft UI: PASS (production validators/callbacks; bounded text, edit revision, voice ownership, receipt correlation and carry ownership)");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-draft-ui-') as d:
    root=Path(d);(root/'test.c').write_text(code)
    subprocess.run(['cc','-std=c11', '-D_POSIX_C_SOURCE=200809L','-Wall','-Wextra','-Werror','-O1','-g','-fsanitize='+os.environ.get('SANITIZERS','undefined,bounds'),
        '-I',str(native),str(root/'test.c'),str(native/'draft.c'),str(native/'carry.c'),str(native/'selection.c'),str(native/'form.c'),str(native/'needs.c'),str(native/'needs_glow.c'),str(native/'needs_bubble.c'),str(native/'workspace.c'),str(native/'terminal.c'),str(native/'fonts.c'),str(native/'focus_faces.c'),str(native/'lvgl_fonts.c'),'-o',str(root/'test')],check=True)
    subprocess.run([str(root/'test')],check=True)
