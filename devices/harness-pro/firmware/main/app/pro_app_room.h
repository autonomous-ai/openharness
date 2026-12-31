#pragma once
// pro_app.c's big tables, in one block: about 1.8 MB of PSRAM on the Pro. There they are its own from the start. The round dial has less, and a
// dial without Chief pays nothing for him: built with PRO_APP_ROOM, pro_app.c takes the block it is given (pro_app_begin). For pro_app.c alone,
// which goes on naming each table as before. A new table of more than a few KB belongs in here.
#include "audio/audio_capture.h"
#include "cable/cable_machines.h"
#include "pod_glue.h"
#include "pro_app_api.h"

typedef struct {
    pod_ui_t pod;
    pod_roster_row_t rows[POD_AGENTS_MAX];   // not on the cable_link stack (P9)
    struct { char id[ID_MAX], machine_id[ID_MAX]; } info[POD_AGENTS_MAX];   // the roster's machine ids
    char busy[POD_AGENTS_MAX][ID_MAX];       // agents in a live turn ("" = free slot)
    char quest[POD_AGENTS_MAX][ID_MAX];      // agents with an open question
    char quest_req[POD_AGENTS_MAX][64];      // its request id by quest's slot ("" unknown: one of 64 B or more, which no close can name)
    // Agents whose open question already woke the glass, and a hash of its prompt. A link drop does not clear it: the daemon
    // re-sends the open question after the relink and that must not beep again. A close (answered, withdrawn) clears it.
    char alerted[POD_AGENTS_MAX][ID_MAX];
    cable_machine_t mach[CABLE_MAX_MACHINES];
    ht_need_t need_rows[HT_NEEDS_MAX];       // a needs frame's rows, cleaned: they do not fit the cable_link task's 1 KB frames
    decision_t decisions[DEC_MAX];           // a list of DECISIONS until its last page
    int16_t clip_pcm[16 * AUDIO_SAMPLE_RATE];
} pro_app_room_t;

#ifdef PRO_APP_ROOM
static pro_app_room_t *s_room;
#else
static EXT_RAM_BSS_ATTR pro_app_room_t s_room[1];
#endif
#define s_pod (s_room->pod)
#define s_rows (s_room->rows)
#define s_info (s_room->info)
#define s_busy (s_room->busy)
#define s_quest (s_room->quest)
#define s_quest_req (s_room->quest_req)
#define s_alerted (s_room->alerted)
#define s_mach (s_room->mach)
#define s_need_rows (s_room->need_rows)
#define s_decisions (s_room->decisions)
#define s_clip_pcm (s_room->clip_pcm)
