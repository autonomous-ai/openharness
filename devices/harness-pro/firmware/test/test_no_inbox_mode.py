#!/usr/bin/env python3
"""The Inbox mode is gone from the Pro and the Max (#5339): no firmware source reads or names what only it used.

Walks every *.c and *.h under the Pro's and the Max's main/. GONE_FILES are paths that must not exist; GONE are
regexes that must match no file, GONE_PRO no file of the Pro's. `"screen"` pins that nothing reads the NVS key a Pro
set to Inbox may still hold: the stored byte is ignored, not erased.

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
]
GONE = [
    r"\bconfig_load_screen\b",
    r"\bconfig_save_screen\b",
    r"\bpro_app_screen\b",
    r"\bpro_app_talked\b",
    r"\bhandle_recents\b",
    r"\bscreen_apply_locked\b",
    r"\bs_held_screen\b",
    r'"screen"',
    r'"recents"',
    r"\bpod_ui_screen\b",
    r"\bpod_ui_talk_capped\b",
    r"\bneeds_root_page\b",
    r'"needs:',
    r"\bpod_check\b",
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
]
# The Pro's app icons are 72 px only. The Max's own set keeps its 44 px icon (max_app_icons.c's icon44).
GONE_PRO = [
    r"\bicon(44|60|26|24)\b",
]

failures = [f"{p}: still exists" for p in GONE_FILES if os.path.exists(os.path.join(REPO, p))]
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
