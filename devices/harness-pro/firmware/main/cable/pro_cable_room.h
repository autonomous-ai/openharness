#pragma once
// pro_cable.c's big tables. On the Pro they are its own from the start: the first struct in PSRAM, the second inside the chip. A round dial
// without Chief pays nothing for them: built with PRO_CABLE_ROOM, pro_cable.c takes both in the block it is given (pro_cable_begin). For
// pro_cable.c alone, which goes on naming each table as before. A new table of more than a few hundred bytes belongs in here.
#include "cable_types.h"
#include "pod/pod_mem.h"
#include "pod/pod_model.h"
#include "pro_app_api.h"

#define LIB_ROWS 12   // the most that a page of the library holds

typedef struct {
    char id[ID_MAX], name[CABLE_NAME_MAX], engine[12], machine_id[ID_MAX], machine[CABLE_NAME_MAX], host[16];
    uint8_t caps_off;
} agent_store_t;
typedef struct { char id[ID_MAX], machine_id[ID_MAX], name[96], engine[16], status[16], app[CABLE_APP_ID_MAX]; int32_t age; uint8_t caps_off; } lib_store_t;

typedef struct {
    agent_store_t agent_store[POD_AGENTS_MAX];
    pro_agent_row_t agent_rows[POD_AGENTS_MAX];
    cable_swarm_members_t swarm_members;   // 24 x 24 x 48 B = 27 KB, and each one's name
    char text[PRO_RECAP_BYTES], recap[PRO_RECAP_BYTES], full[PRO_RECAP_BYTES];
    ht_need_t need_rows[HT_NEEDS_MAX];
    decision_t page[12];                   // of DECISIONS
} pro_cable_far_t;
typedef struct {
    cable_swarm_t swarm_rows[SWARMS_MAX];
    cable_tile_t tiles[SWARM_TILES_MAX];
    cable_app_t apps[CABLE_APPS_MAX];
    lib_store_t lib_store[LIB_ROWS];
    pro_library_row_t lib_rows[LIB_ROWS];
} pro_cable_near_t;

#ifdef PRO_CABLE_ROOM
typedef struct { pro_cable_far_t far; pro_cable_near_t near; } pro_cable_room_t;
static pro_cable_room_t *s_both;
#define s_room (&s_both->far)
#define s_near (&s_both->near)
#else
static EXT_RAM_BSS_ATTR pro_cable_far_t s_room[1];
static pro_cable_near_t s_near[1];
#endif
#define s_agent_store (s_room->agent_store)
#define s_agent_rows (s_room->agent_rows)
#define s_swarm_members (s_room->swarm_members)
#define s_text (s_room->text)
#define s_recap (s_room->recap)
#define s_full (s_room->full)
#define s_swarm_rows (s_near->swarm_rows)
#define s_tiles (s_near->tiles)
#define s_apps (s_near->apps)
#define s_lib_store (s_near->lib_store)
#define s_lib_rows (s_near->lib_rows)
