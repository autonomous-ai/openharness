#!/usr/bin/env python3
"""The Inbox mode is gone from the Pro and the Max (#5339): no firmware source reads or names what only it used.

Walks every *.c and *.h under the Pro's and the Max's main/. GONE_FILES are paths that must not exist; GONE are
regexes that must match no file, GONE_PRO no file of the Pro's. GONE_IN are words too common to ban everywhere (a
comment may say them), so each is banned only in the files that held it. STRUCTS are fields a struct must not hold, and
KEEP lines a file must. `"screen"` pins that nothing reads the NVS key a Pro set to Inbox may still hold: the stored
byte is ignored, not erased.

The naming trap: "Inbox" is also Pets' Notices screen (ph_inbox.c, POD_V_INBOX, POD_A_INBOX, the inbox* goldens), and
Pets has its own `need:*` cards and Recent tab (POD_TAB_RECENT, pod_model_recent). All of those stay, so no entry here
names them. The mode the code also calls "Needs" (needs:*, POD_MODE_NEEDS, ph_needs_*) is what goes."""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "../../../.."))
PRO_MAIN = os.path.join(REPO, "devices/harness-pro/firmware/main")
MAX_MAIN = os.path.join(REPO, "devices/harness-max/firmware/main")

GONE_FILES = [   # from the repository's root
    "devices/harness-pro/firmware/main/pod/home/ph_needs_page.c",
    "devices/harness-pro/firmware/main/pod/home/ph_needs_calm.c",
    "devices/harness-pro/firmware/main/pod/home/ph_needs_talk.c",
    "devices/harness-pro/firmware/main/pod/pod_calm.c",
    "devices/harness-pro/firmware/main/pod/pod_calm.h",
    "devices/harness-max/firmware/main/app/max_inbox_view.c",
]
GONE = [
    r"\bconfig_load_screen\b",
    r"\bconfig_save_screen\b",
    r"\bpro_app_screen\b",
    r"\bpro_app_talked\b",
    r"\bhandle_recents\b",
    r"\bscreen_apply_locked\b",
    r"\bs_held_screen\b",
    r'"recents"',
    r"\bpod_ui_screen\b",
    r"\bpod_ui_talk_capped\b",
    r"\bneeds_root_page\b",
    r'"needs:',
    r"\bpod_card_where\b",
    r"\bph_stroke45\b",
    r"\bpod_clock_hhmm\b",
    r"\bpod_clock_date\b",
    r"\bph_talk_scene_w\b",
    r"\bPH_NEEDS_",
    r"\bpod_calm_draw\b",
    r"\bph_sb_30\b",
    r"\bph_num_96\b",
    r"\bph_bd_36\b",
    r"\bPOD_MODE_",
    r"\bpod_mode_t\b",
    r"\bpod_model_mode\b",
    r"\bpod_talked",
    r"\bPOD_TALKED_",
    r"\bpod_calm_t\b",
    r"\bPOD_CALM_",
    r"\bpod_model_calm_pick\b",
    r"\bpod_model_rand\b",
    r"\bpod_model_talked",
    r"\bpod_model_tab_waits\b",
    r"\bpod_model_app_name\b",
    r"\bpod_nav_init_needs\b",
    r"\bneeds_mode\b",
    r"\bPOD_V_(CALM|TALK_LIST|TABS_LIST|AGENTS_LIST)\b",
    r"\bPOD_A_(NEEDS_TALK|NEEDS_HOME|TABS_LIST|TAB_AGENTS|TALK_APP|TALK_TO)\b",
    r"\bsent_check\b",
    r"\bcard\.sent_ms\b",   # Pets' own pod_agent_t.sent_ms stays: STRUCTS pins the card's
    r"\bPOD_SENT_MS\b",
    r"\bph_needs_",
    r"\b(pro_app|pod_model)_wall\([^)]*\bh24\b",   # the frame's h24 is still checked, and read by nothing
    # The Max's Inbox (#5337): its mode switch, screens, 28 and 56 px icons and its lists' second-line face.
    r"\bmax_feed_inbox\b",
    r"\bMAX_SCREEN_(INBOX|CALM|SENT|TALK_LIST)\b",
    r"\bmax_app_icon_(28|56)\b",
    r"\bmx_rg_24\b",
]
# Common words, each banned only in the files that held it, from the repository's root.
PRO = "devices/harness-pro/firmware/main/"
GONE_IN = [
    (r'"screen"', [PRO + "cable/pro_cable.c", PRO + "sys/config_store.c"]),
    (r"\bdrag_px\b", [PRO + "app/pod_glue.c", PRO + "pod/home/ph.h", PRO + "pod/pod_nav.h"]),
    (r"\bgot_ms\b", [PRO + "cable/pro_cable.c", PRO + "pod/home/ph.h", PRO + "pod/needs.h", PRO + "pod/pod_shared.c",
                     PRO + "pod/pod_view.c"]),
    (r"\bpod_check\b", [PRO + "pod/pod_draw.c", PRO + "pod/pod_draw.h",
                        "devices/harness-max/firmware/main/app/max_view.c"]),
]
# Fields a struct no longer has, as (header from the repository's root, struct, field regex): a line regex cannot tell
# these fields from a kept one of the same name in another struct.
STRUCTS = [
    ("devices/harness-pro/firmware/main/pod/pod_model.h", "pod_wall_t", r"\bh24\b"),
    ("devices/harness-pro/firmware/main/pod/pod_nav.h", "pod_card_t", r"\bsent_ms\b"),
    ("devices/harness-pro/firmware/main/pod/needs.h", "ht_need_t", r"\bapp\b"),
    ("devices/harness-pro/firmware/main/pod/needs.h", "ht_need_t", r"\bage_s\b"),
]
# Lines that must be there: Pets' stack holds 4 frames, the Inbox mode's fifth gone.
KEEP = [
    ("devices/harness-pro/firmware/main/pod/pod_nav.h", "enum { POD_NAV_DEPTH = 4 };"),
]
# The Pro's app icons are 72 px only. The Max's own set keeps its 44 px icon (max_app_icons.c's icon44).
GONE_PRO = [
    r"\bicon(44|60|26|24)\b",
]

failures = [f"{p}: still exists" for p in GONE_FILES if os.path.exists(os.path.join(REPO, p))]
for path, name, field in STRUCTS:
    with open(os.path.join(REPO, path), encoding="utf-8") as fh:
        src = fh.read()
    end = src.find("} " + name + ";")
    body = src[src.rfind("typedef struct {", 0, end):end] if end >= 0 else ""
    if not body or re.search(field, re.sub(r"//[^\n]*", "", body)):
        failures.append(f"{path}: {name} {'not found' if not body else 'still has ' + field}")
for path, line in KEEP:
    with open(os.path.join(REPO, path), encoding="utf-8") as fh:
        if line not in fh.read().splitlines():
            failures.append(f"{path}: no line {line!r}")
for gone, paths in GONE_IN:
    for path in paths:
        with open(os.path.join(REPO, path), encoding="utf-8") as fh:
            for n, line in enumerate(fh, 1):
                if re.search(gone, line):
                    failures.append(f"{path}:{n}: {gone}")
for root, gone in ((PRO_MAIN, GONE + GONE_PRO), (MAX_MAIN, GONE)):
    patterns = [re.compile(g) for g in gone]
    for dirpath, dirs, files in os.walk(root):
        dirs.sort()
        for f in sorted(files):
            if not f.endswith((".c", ".h")):
                continue
            path = os.path.join(dirpath, f)
            with open(path, encoding="utf-8", errors="replace") as fh:
                for n, line in enumerate(fh, 1):
                    for p in patterns:
                        if p.search(line):
                            failures.append(f"{os.path.relpath(path, REPO)}:{n}: {p.pattern}")

if failures:
    print("\n".join(failures))
    print("FAIL")
    sys.exit(1)
print("PASS")
