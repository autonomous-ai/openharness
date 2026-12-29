"""Actual roster/catalog handlers with exact production capacities and cJSON.

An overlong opaque identifier must be rejected, never turned into another target.
"""
from pathlib import Path
import os
import re
import subprocess
import tempfile
from native_shapes import MAIN, typedef

source = Path(os.environ.get('CABLE_SOURCE', MAIN/'cable_client.c')).read_text()
json_dir = Path(os.environ['IDF_PATH'])/'components/json/cJSON'


def function(name):
    match = re.search(r'^[^\n]*\b'+name+r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match[0]+'\n'


code = r'''
#define _POSIX_C_SOURCE 200809L
#include <limits.h>
enum { native_name_max = NAME_MAX };
#include "cable_client.h"
#include "ui/habitat/needs.h"
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
_Static_assert(NAME_MAX == native_name_max, "protocol header must not redefine POSIX NAME_MAX");
_Static_assert(CABLE_NAME_MAX == 40, "wire name capacity must be independent of system headers");
_Static_assert(sizeof(((project_t *)0)->name) == 40, "UI names retain protocol capacity");
'''
code += typedef('cable_agent_t',source)
code += r'''
_Static_assert(sizeof(((cable_agent_t *)0)->name) == 40, "roster names retain protocol capacity");
_Static_assert(sizeof(((cable_agent_t *)0)->machine) == 40, "machine names retain protocol capacity");
_Static_assert(sizeof(((ht_need_t *)0)->agent) == ID_MAX, "a needs row holds whole every agent the roster can");
_Static_assert(sizeof(((ht_need_t *)0)->name) == CABLE_NAME_MAX, "needs names retain protocol capacity");
_Static_assert(sizeof(((ht_need_t *)0)->machine) == CABLE_NAME_MAX, "needs machines retain protocol capacity");
#define EXT_RAM_BSS_ATTR
#define portMAX_DELAY 0
static struct { uint64_t before; cable_agent_t rows[CABLE_MAX_AGENTS]; uint64_t after; } storage;
static cable_agent_t *s_agents=storage.rows;
static int s_agents_lock=1,s_agent_count,held;
static bool s_agents_building=true;
static int s_needs_list=-1;
static int s_models_sem=2,s_models_n,s_models_max;
static bool s_models_replied;
static char s_models_agent[ID_MAX]="agent";
static uint32_t s_models_request=5;
static model_item_t models[4],*s_models_out=models;
static unsigned swarm_calls,notice_calls,sem_gives;
static int swarm_count,notice_count;
static cable_swarm_t swarms[SWARMS_MAX];
static cable_notif_t notices[8];
static char selected[ID_MAX];
static void xSemaphoreTake(int lock,int delay) { (void)delay;assert(lock==1&&!held);held=1; }
static void xSemaphoreGive(int lock) { if(lock==1){assert(held);held=0;}else{assert(lock==2);sem_gives++;} }
static void ui_swarms_replace(const cable_swarm_t *rows,int n,const char *id) {
    assert(!held&&n>=0&&n<=SWARMS_MAX);swarm_calls++;swarm_count=n;
    memcpy(swarms,rows,(size_t)n*sizeof *rows);snprintf(selected,sizeof selected,"%s",id?id:"");
}
static void ui_notif_replace(const cable_notif_t *rows,int n) {
    assert(!held&&n>=0&&n<=8);notice_calls++;notice_count=n;memcpy(notices,rows,(size_t)n*sizeof *rows);
}
static unsigned app_calls;
static int app_count;
static cable_app_t apps[CABLE_MAX_APPS];
static char app_shown[64];
static void ui_apps_replace(const cable_app_t *rows,int n,const char *shown) {
    assert(!held&&n>=0&&n<=CABLE_MAX_APPS&&shown);app_calls++;app_count=n;
    memcpy(apps,rows,(size_t)n*sizeof *rows);snprintf(app_shown,sizeof app_shown,"%s",shown);
}
static unsigned shows,beeps;
static bool shown_list;
static char shown_request[80];
static bool ui_question_show(const char *id,const char *name,const char *machine,const char *request,const cJSON *questions,bool list) {
    (void)name;(void)machine;assert(id&&questions);shows++;shown_list=list;
    snprintf(shown_request,sizeof shown_request,"%s",request?request:"");return !list;
}
static void audio_notify_done(void) { beeps++; }
static unsigned need_calls;
static int need_count;
static ht_need_t need_rows[HT_NEEDS_MAX];
static bool ui_needs_replace(const ht_need_t *rows,int n,int total) {
    (void)total;assert(!held&&n>=0&&n<=HT_NEEDS_MAX);need_calls++;need_count=n;
    memcpy(need_rows,rows,(size_t)n*sizeof *rows);return false;
}
static uint32_t welcome_features;
bool cable_client_supports(uint32_t features) { return (welcome_features & features) == features; }
'''
for name in ['str_of','bool_of','caps_of','handle_agent','handle_swarms','handle_notifications','handle_models','count_of','handle_apps','handle_question','need_text','handle_needs']:
    code += function(name)
code += r'''
static cJSON *object(const char *key,const char *value) {
    cJSON *p=cJSON_CreateObject();assert(p&&cJSON_AddStringToObject(p,key,value));return p;
}
static void add(cJSON *items,const char *key,const char *value) { assert(cJSON_AddItemToArray(items,object(key,value))); }
static void bounds(void) { assert(!held&&storage.before==0xaabbccdd&&storage.after==0x11223344); }
int main(void) {
    storage.before=0xaabbccdd;storage.after=0x11223344;
    char exact[ID_MAX],longer[ID_MAX+1];memset(exact,'a',sizeof exact-1);exact[sizeof exact-1]=0;
    snprintf(longer,sizeof longer,"%sx",exact);
    cJSON *p=object("id",exact);handle_agent(p);cJSON_Delete(p);
    assert(s_agent_count==1&&!strcmp(s_agents[0].id,exact));bounds();
    p=object("id",longer);handle_agent(p);cJSON_Delete(p);
    assert(s_agent_count==1); // formerly a second row aliased the exact ID above
    p=object("id",exact);handle_agent(p);cJSON_Delete(p);assert(s_agent_count==1);
    p=object("id","normal");assert(cJSON_AddStringToObject(p,"machineId",longer));
    assert(cJSON_AddStringToObject(p,"model","a-model-name-beyond-the-old-field-capacity"));
    handle_agent(p);cJSON_Delete(p);assert(s_agent_count==2);
    assert(!s_agents[1].machine_id[0]&&!s_agents[1].model[0]);bounds();
    for(int i=0;i<CABLE_MAX_AGENTS*2;i++) {
        char id[24];snprintf(id,sizeof id,"row-%d",i);p=object("id",id);handle_agent(p);cJSON_Delete(p);
    }
    assert(s_agent_count==CABLE_MAX_AGENTS);bounds();
    for(int kind=0;kind<2;kind++) {
        const char *key=kind?"agentId":"id";
        p=object("selected",longer);cJSON *items=cJSON_AddArrayToObject(p,"items");assert(items);
        add(items,key,longer);add(items,key,exact);add(items,key,exact);add(items,key,"");add(items,key,"second");
        if(kind) { handle_notifications(p);assert(notice_count==2&&!strcmp(notices[0].agent_id,exact)); }
        else { handle_swarms(p);assert(swarm_count==2&&!strcmp(swarms[0].id,exact)&&!selected[0]); }
        cJSON_Delete(p);bounds();
        unsigned calls=kind?notice_calls:swarm_calls;
        p=cJSON_CreateObject();assert(p);
        if(kind)handle_notifications(p);else handle_swarms(p);
        assert((kind?notice_calls:swarm_calls)==calls); // missing list cannot clear current state
        assert(cJSON_AddItemToObject(p,"items",cJSON_CreateObject()));
        if(kind)handle_notifications(p);else handle_swarms(p);
        assert((kind?notice_calls:swarm_calls)==calls);
        assert(cJSON_ReplaceItemInObjectCaseSensitive(p,"items",cJSON_CreateArray()));
        if(kind){handle_notifications(p);assert(notice_count==0);}else{handle_swarms(p);assert(swarm_count==0);}
        cJSON_Delete(p);
    }
    p=cJSON_Parse("{\"selected\":\"tab\",\"items\":[],\"tiles\":[{\"x1\":0,\"y1\":0,\"x2\":1000,\"y2\":1000},{\"x1\":-1,\"y1\":0,\"x2\":1000,\"y2\":1000},{\"x1\":0,\"y1\":0,\"x2\":1e300,\"y2\":1000},{\"x1\":0,\"y1\":0,\"x2\":10,\"y2\":1e999}]}");
    assert(p);handle_swarms(p);cJSON_Delete(p);assert(swarm_count==0 && !strcmp(selected,"tab")); // Round firmware ignores legacy spatial tiles.
    p=cJSON_Parse("{\"items\":[{\"agentId\":\"failed\",\"failed\":true},{\"agentId\":\"question\",\"question\":true},{\"agentId\":\"legacy\"}]}");
    assert(p);handle_notifications(p);cJSON_Delete(p);
    assert(notice_count==3 && notices[0].failed && !notices[0].question &&
           notices[1].question && !notices[1].failed && !notices[2].question && !notices[2].failed);
    p=cJSON_Parse("{\"items\":[{\"agentId\":\"failed\"}]}");
    assert(p);handle_notifications(p);cJSON_Delete(p);assert(notice_count==1&&!notices[0].failed);
    // An agent's question and its news are two rows (the drawer keeps a row per agent and kind), in either order.
    // A second row of one agent and kind is still dropped. A row carries no question id: the kind is the whole key.
    p=cJSON_Parse("{\"items\":[{\"agentId\":\"a\",\"question\":true,\"summary\":\"Ship it?\"},{\"agentId\":\"a\",\"summary\":\"Built.\"},"
        "{\"agentId\":\"a\",\"question\":true,\"summary\":\"Again?\"},{\"agentId\":\"a\",\"summary\":\"Again.\"},{\"agentId\":\"b\",\"summary\":\"Done.\"}]}");
    assert(p);handle_notifications(p);cJSON_Delete(p);
    assert(notice_count==3 && notices[0].question && !strcmp(notices[0].summary,"Ship it?") &&
           !notices[1].question && !strcmp(notices[1].agent_id,"a") && !strcmp(notices[1].summary,"Built.") &&
           !strcmp(notices[2].agent_id,"b"));
    p=cJSON_Parse("{\"items\":[{\"agentId\":\"a\",\"summary\":\"Built.\"},{\"agentId\":\"a\",\"question\":true,\"summary\":\"Ship it?\"}]}");
    assert(p);handle_notifications(p);cJSON_Delete(p);
    assert(notice_count==2 && !notices[0].question && notices[1].question);
    for(int len=0;len<=65;len++) {
        char token[66];memset(token,'t',len);token[len]=0;
        p=cJSON_CreateObject();assert(p);cJSON *entries=cJSON_AddArrayToObject(p,"items");
        cJSON *row=cJSON_CreateObject();assert(cJSON_AddItemToArray(entries,row));
        assert(cJSON_AddStringToObject(row,"agentId","receipt"));
        assert(cJSON_AddStringToObject(row,"readToken",token));handle_notifications(p);
        assert(notice_count==1 && strlen(notices[0].read_token)==(len>0&&len<64?(size_t)len:0));
        cJSON_Delete(p);bounds();
    }
    char profile[sizeof models[0].id],bad_profile[sizeof models[0].id+1];
    memset(profile,'p',sizeof profile-1);profile[sizeof profile-1]=0;
    snprintf(bad_profile,sizeof bad_profile,"%sx",profile);
    p=object("agentId","agent");cJSON *items=cJSON_AddArrayToObject(p,"items");assert(items);
    add(items,"id",bad_profile);add(items,"id",profile);add(items,"id","second");
    s_models_max=4;handle_models(p);cJSON_Delete(p);
    assert(s_models_replied&&sem_gives==1&&s_models_n==2&&!strcmp(models[0].id,profile));bounds();
    // apps: two apps and shown are handed on, in the daemon's order.
    p=cJSON_Parse("{\"shown\":\"vscode\",\"apps\":[{\"id\":\"ghostty\",\"name\":\"Ghostty\",\"count\":3,\"waiting\":0},"
                  "{\"id\":\"vscode\",\"name\":\"VS Code\",\"count\":2,\"waiting\":1}]}");
    assert(p);handle_apps(p);cJSON_Delete(p);
    assert(app_calls==1&&app_count==2&&!strcmp(app_shown,"vscode"));
    assert(!strcmp(apps[0].id,"ghostty")&&!strcmp(apps[0].name,"Ghostty")&&apps[0].count==3&&apps[0].waiting==0);
    assert(!strcmp(apps[1].id,"vscode")&&!strcmp(apps[1].name,"VS Code")&&apps[1].count==2&&apps[1].waiting==1);
    // A shown that is no entry's id is kept as it came; an absent one is none.
    p=cJSON_Parse("{\"shown\":\"orca\",\"apps\":[{\"id\":\"ghostty\",\"name\":\"Ghostty\",\"count\":1,\"waiting\":0}]}");
    assert(p);handle_apps(p);cJSON_Delete(p);assert(app_calls==2&&app_count==1&&!strcmp(app_shown,"orca"));
    p=cJSON_Parse("{\"apps\":[]}");assert(p);handle_apps(p);cJSON_Delete(p);assert(app_calls==3&&!app_count&&!app_shown[0]);
    // The 17th entry is dropped.
    p=cJSON_CreateObject();assert(p&&cJSON_AddStringToObject(p,"shown","a0"));
    cJSON *list=cJSON_AddArrayToObject(p,"apps");assert(list);
    for(int i=0;i<CABLE_MAX_APPS+1;i++) { char id[8];snprintf(id,sizeof id,"a%d",i);add(list,"id",id); }
    handle_apps(p);cJSON_Delete(p);assert(app_count==CABLE_MAX_APPS&&!strcmp(apps[CABLE_MAX_APPS-1].id,"a15"));
    // An id of 16 characters is dropped, not cut: it is what the dial sends back. So is a missing or empty one.
    p=cJSON_Parse("{\"shown\":\"x\",\"apps\":[{\"id\":\"abcdefghijklmnop\"},{\"name\":\"No id\"},{\"id\":\"\"},{\"id\":7},"
                  "\"not an object\",{\"id\":\"abcdefghijklmno\",\"name\":\"Fifteen\"}]}");
    assert(p);handle_apps(p);cJSON_Delete(p);assert(app_count==1&&!strcmp(apps[0].id,"abcdefghijklmno"));
    // A count of 5000 is 999; a negative or non-number count is 0.
    p=cJSON_Parse("{\"shown\":\"a\",\"apps\":[{\"id\":\"a\",\"count\":5000,\"waiting\":-3},{\"id\":\"b\",\"count\":\"7\",\"waiting\":1e300}]}");
    assert(p);handle_apps(p);cJSON_Delete(p);
    assert(app_count==2&&apps[0].count==999&&apps[0].waiting==0&&apps[1].count==0&&apps[1].waiting==999);
    // A name that does not fit is cut on a character: 22 letters and an é (24 bytes) keep the 22 letters.
    p=cJSON_Parse("{\"shown\":\"a\",\"apps\":[{\"id\":\"a\",\"name\":\"aaaaaaaaaaaaaaaaaaaaaa\xc3\xa9\"},{\"id\":\"b\",\"name\":\"aaaaaaaaaaaaaaaaaaaa\xc3\xa9\"}]}");
    assert(p);handle_apps(p);cJSON_Delete(p);
    assert(app_count==2&&!strcmp(apps[0].name,"aaaaaaaaaaaaaaaaaaaaaa")&&!strcmp(apps[1].name,"aaaaaaaaaaaaaaaaaaaa\xc3\xa9"));
    // A duplicate id keeps its first row: a pick names one app.
    p=cJSON_Parse("{\"shown\":\"a\",\"apps\":[{\"id\":\"a\",\"count\":1},{\"id\":\"b\"},{\"id\":\"a\",\"count\":2}]}");
    assert(p);handle_apps(p);cJSON_Delete(p);
    assert(app_count==2&&!strcmp(apps[0].id,"a")&&apps[0].count==1&&!strcmp(apps[1].id,"b"));
    // apps that is missing or not an array keeps the dial's apps, as every other malformed list does.
    unsigned calls=app_calls;
    p=cJSON_Parse("{\"shown\":\"b\"}");assert(p);handle_apps(p);cJSON_Delete(p);
    p=cJSON_Parse("{\"shown\":\"b\",\"apps\":{\"id\":\"b\"}}");assert(p);handle_apps(p);cJSON_Delete(p);
    assert(app_calls==calls&&app_count==2&&!strcmp(app_shown,"a"));bounds();
    welcome_features=CABLE_FEATURE_QUESTION_TIER;
    // `question` with tier "list" files a silent row: no beep. With no tier, or any other, it is an alert.
    p=cJSON_Parse("{\"id\":\"q1\",\"tier\":\"list\",\"questions\":[{\"key\":\"\",\"q\":\"Ship it?\",\"options\":[]}]}");
    assert(p);handle_question(p,"a");cJSON_Delete(p);assert(shows==1&&shown_list&&!beeps&&!strcmp(shown_request,"q1"));
    const char *alerts[]={"{\"id\":\"q1\",\"questions\":[]}","{\"id\":\"q1\",\"tier\":\"alert\",\"questions\":[]}",
        "{\"id\":\"q1\",\"tier\":\"silent\",\"questions\":[]}","{\"id\":\"q1\",\"tier\":5,\"questions\":[]}",
        "{\"id\":\"q1\",\"tier\":\"LIST\",\"questions\":[]}"};
    for(unsigned i=0;i<sizeof alerts/sizeof *alerts;i++) {
        p=cJSON_Parse(alerts[i]);assert(p);handle_question(p,"a");cJSON_Delete(p);
        assert(shows==2+i&&!shown_list&&beeps==1+i);
    }
    // No questions, or no agent: nothing, as before.
    p=cJSON_Parse("{\"id\":\"q1\",\"tier\":\"list\"}");assert(p);handle_question(p,"a");cJSON_Delete(p);
    p=cJSON_Parse("{\"id\":\"q1\",\"questions\":[]}");assert(p);handle_question(p,NULL);cJSON_Delete(p);
    assert(shows==6&&beeps==5);
    // A welcome without question.tier (an older daemon, or no welcome yet): tier "list" is an alert.
    const uint32_t without[]={0,~(uint32_t)CABLE_FEATURE_QUESTION_TIER};
    for(unsigned i=0;i<sizeof without/sizeof *without;i++) {
        unsigned shows_before=shows,beeps_before=beeps;welcome_features=without[i];
        p=cJSON_Parse("{\"id\":\"q1\",\"tier\":\"list\",\"questions\":[]}");assert(p);handle_question(p,"a");cJSON_Delete(p);
        assert(shows==shows_before+1&&!shown_list&&beeps==beeps_before+1);
    }
    // A needs row's agent and id are what a press names back: a whole agent of the roster's capacity is held, and one that
    // is longer is no row at all, as is one whose id is longer than a row's.
    welcome_features=CABLE_FEATURE_NEEDS;
    p=cJSON_CreateObject();assert(p);items=cJSON_AddArrayToObject(p,"items");assert(items);
    const char *agents[]={longer,exact,exact,"agent"},*ids[]={"0123abcd","0123abcde","0123456789abcdef","0123456789abcde"};
    for(int i=0;i<4;i++) {
        cJSON *row=object("id",ids[i]);assert(cJSON_AddItemToArray(items,row));
        assert(cJSON_AddStringToObject(row,"agentId",agents[i])&&cJSON_AddStringToObject(row,"text","Ship it?")&&
            cJSON_AddStringToObject(row,"kind","card")&&cJSON_AddNumberToObject(row,"ageS",0));
    }
    handle_needs(p);cJSON_Delete(p);bounds();
    assert(need_calls==1&&need_count==2&&!strcmp(need_rows[0].agent,exact)&&!strcmp(need_rows[0].id,"0123abcde"));
    assert(!strcmp(need_rows[1].agent,"agent")&&!strcmp(need_rows[1].id,"0123456789abcde"));
    p=cJSON_CreateObject();assert(p);handle_needs(p);assert(need_calls==1);
    assert(cJSON_AddItemToObject(p,"items",cJSON_CreateObject()));handle_needs(p);assert(need_calls==1);
    assert(cJSON_ReplaceItemInObjectCaseSensitive(p,"items",cJSON_CreateArray()));handle_needs(p);assert(need_calls==2&&!need_count);
    cJSON_Delete(p);
    printf("Protocol identities: exact %u-byte targets / %zu-byte profiles, overlong/duplicate rejection, malformed lists preserve state, fixed row bounds PASS\n",ID_MAX-1,sizeof profile-1);
}
'''
with tempfile.TemporaryDirectory(prefix='harness-identities-') as folder:
    out=Path(folder);(out/'test.c').write_text(code)
    subprocess.run(['cc','-std=c11','-Wall','-Wextra','-Werror','-Wno-deprecated-declarations','-O1','-g',
        '-fsanitize='+os.environ.get('SANITIZERS','undefined,bounds'),'-I',str(json_dir),'-I',str(MAIN),
        str(out/'test.c'),str(json_dir/'cJSON.c'),'-o',str(out/'test')],check=True)
    subprocess.run([str(out/'test')],check=True)
