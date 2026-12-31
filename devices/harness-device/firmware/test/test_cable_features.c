#include "cable_features.h"
#include "cJSON.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

static unsigned allocations;
static void *allocate(size_t bytes) { allocations++; return malloc(bytes); }
static void check(const char *json, uint32_t expected)
{
    cJSON *welcome = cJSON_Parse(json);
    assert(welcome);
    unsigned before = allocations;
    assert(cable_features_parse(welcome) == expected);
    assert(allocations == before);
    cJSON_Delete(welcome);
}
int main(void)
{
    cJSON_Hooks hooks = {.malloc_fn=allocate, .free_fn=free};
    cJSON_InitHooks(&hooks);
    assert(!cable_features_parse(NULL));
    check("{}", 0);
    check("{\"features\":null}", 0);
    check("{\"features\":true}", 0);
    check("{\"features\":\"form\"}", 0);
    check("{\"features\":[]}", 0);
    check("{\"features\":[\"form\",\"form\",\"future\"]}", CABLE_FEATURE_FORM);
    check("{\"features\":[\"Form\",\"FORM\",\"form.2\"]}", 0);
    check("{\"features\":[\"form\",null]}", 0);
    check("{\"features\":[\"form\",{}]}", 0);
    check("{\"features\":[\"form\",[\"visit\"]]}", 0);
    check("{\"features\":[\"agents.refresh\"]}", CABLE_FEATURE_AGENTS_REFRESH);
    check("{\"features\":[\"apps.switch\"]}", CABLE_FEATURE_APPS_SWITCH);
    check("{\"features\":[\"Apps.switch\",\"apps.Switch\",\"apps\",\"switch\",\"apps.switch.2\"]}", 0);
    check("{\"features\":[\"question.tier\"]}", CABLE_FEATURE_QUESTION_TIER);
    check("{\"features\":[\"Question.tier\",\"question.Tier\",\"question\",\"tier\",\"questionTier\",\"question.tier.2\"]}", 0);
    // The daemon's fullest round-dial welcome sets every bit.
    check("{\"features\":[\"voice.draft\",\"agents.refresh\",\"form\",\"selection\",\"visit\","
          "\"question.review\",\"apps.switch\",\"question.tier\",\"needs\",\"needsText\",\"settings\"]}", 2047u);
    // Every name any welcome can carry (13) is read: the two this build does not know are skipped.
    check("{\"features\":[\"voice.draft\",\"agents.refresh\",\"player.library\",\"resync\",\"form\",\"selection\","
          "\"visit\",\"question.review\",\"apps.switch\",\"question.tier\",\"needs\",\"needsText\",\"settings\"]}", 2047u);
    assert(!(CABLE_FEATURE_APPS_SWITCH & (CABLE_FEATURE_SETTINGS | 63u)));
    assert(!(CABLE_FEATURE_QUESTION_TIER & 255u));
    check("{\"features\":[\"needs\"]}", CABLE_FEATURE_NEEDS);
    check("{\"features\":[\"Needs\",\"NEEDS\",\"need\",\"needs.2\",\"needs \"]}", 0);
    assert(!(CABLE_FEATURE_NEEDS & 511u));
    check("{\"features\":[\"needsText\"]}", CABLE_FEATURE_NEEDS_TEXT);
    check("{\"features\":[\"NeedsText\",\"needstext\",\"needs.text\",\"needsText.2\"]}", 0);
    assert(CABLE_FEATURE_NEEDS_TEXT == 1024u);
    check("{\"features\":[\"form\",\"chief\"]}", CABLE_FEATURE_FORM | CABLE_FEATURE_CHIEF);
    check("{\"features\":[\"Chief\",\"chief.2\",\"chiefs\",\"chie\"]}", 0);
    assert(CABLE_FEATURE_CHIEF == 2048u);
    static const char *names[] = {"form", "selection", "visit", "voice.draft", "question.review", "agents.refresh"};
    for (unsigned mask=0; mask<64; mask++) {
        cJSON *root=cJSON_CreateObject(), *array=cJSON_AddArrayToObject(root,"features");
        assert(root && array);
        for (unsigned i=0;i<6;i++) if (mask & (1u<<i))
            assert(cJSON_AddItemToArray(array,cJSON_CreateString(names[i])));
        assert(cable_features_parse(root)==mask);
        cJSON_Delete(root);
    }
    cJSON *root=cJSON_CreateObject(), *array=cJSON_AddArrayToObject(root,"features");
    assert(root && array);
    for (int i=0;i<16;i++) assert(cJSON_AddItemToArray(array,cJSON_CreateString("form")));
    assert(cable_features_parse(root)==CABLE_FEATURE_FORM);
    assert(cJSON_AddItemToArray(array,cJSON_CreateString("form")));
    assert(cable_features_parse(root)==0);
    cJSON_Delete(root);
    // A later daemon may say names this build does not know. Sixteen in all are read; a seventeenth takes all twelve
    // known ones away, so the daemon holds its count under that.
    static const char *known[] = {"voice.draft","agents.refresh","form","selection","visit","question.review",
        "apps.switch","question.tier","settings","needs","needsText","chief"};
    for (int unknown=4; unknown<=5; unknown++) {
        root=cJSON_CreateObject(); array=cJSON_AddArrayToObject(root,"features");
        assert(root && array);
        for (int i=0;i<unknown;i++) assert(cJSON_AddItemToArray(array,cJSON_CreateString("future")));
        for (int i=0;i<12;i++) assert(cJSON_AddItemToArray(array,cJSON_CreateString(known[i])));
        assert(cable_features_parse(root)==(unknown==4 ? 4095u : 0));
        cJSON_Delete(root);
    }
    puts("host features: PASS (legacy default, 64 combinations, unknown/type/size bounds, no allocations)");
}
