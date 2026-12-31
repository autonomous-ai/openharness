#!/usr/bin/env python3
"""The round dial's light looks as the Pro's does at the same size, however it is cut into strips, and without its fast memory too."""
import os
import subprocess
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
main = here.parent / "main"
pro = here.parents[2] / "harness-pro/firmware/main"

# The Pro's own file, at this size. What it draws to and where is a stub here: only its picture is looked at.
PRO = """
static ht_scene_t scene;
bool ht_pro_image(ht_scene_t *s, int x, int y, const ht_pro_bitmap_t *b) { (void)s; (void)x; (void)y; (void)b; return true; }
void pod_key_light(ht_scene_t *s, int x, int y, const ht_pro_bitmap_t *b, unsigned much) { (void)s; (void)x; (void)y; (void)b; (void)much; }
const uint16_t *pro_picture(uint32_t now, ph_motion_t m, int energy, int open);
const uint16_t *pro_picture(uint32_t now, ph_motion_t m, int energy, int open) { pro_ph_light(&scene, now, m, energy, open); pro_ph_light_paint(); return frame; }
void pro_sent(uint32_t now);
void pro_sent(uint32_t now) { pro_ph_light(&scene, now - 50, PH_LIGHT_IDLE, 0, 0); pro_ph_light_paint(); pro_ph_sent_light(&scene, now, 0); pro_ph_light_paint(); }
const uint16_t *pro_sent_picture(uint32_t now);
const uint16_t *pro_sent_picture(uint32_t now) { pro_ph_sent_light(&scene, now, 160); pro_ph_light_paint(); return frame; }
"""
NAMES = ("ph_light", "ph_line_light", "ph_sent_light", "ph_light_back", "ph_no", "ph_off_light", "ph_light_paint")

with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    text = (pro / "pod/home/ph_light.c").read_text()
    assert text.count("LARGE=400,") == 1, "ph_light.c no longer names its size as this test expects"
    (tmp / "pro.c").write_text('#include "pod/home/ph.h"\n' + "".join(f"#define {n} pro_{n}\n" for n in NAMES)
                               + "void pro_ph_light(ht_scene_t *, uint32_t, ph_motion_t, int, int); void pro_ph_line_light(ht_scene_t *, int, int, unsigned, uint32_t, ph_motion_t, int);\n"
                               + "void pro_ph_sent_light(ht_scene_t *, uint32_t, uint32_t); void pro_ph_light_back(ht_scene_t *, uint32_t); int pro_ph_no(uint32_t);\n"
                               + "void pro_ph_off_light(ht_scene_t *, uint32_t, uint32_t); void pro_ph_light_paint(void);\n"
                               + text.replace("LARGE=400,", "LARGE=374,") + PRO)
    # The Pro's folders for its own headers alone: the dial has a terminal.h too.
    cc = [*os.environ.get("CC", "cc").split(), "-std=c11", "-D_DEFAULT_SOURCE", "-Wall", "-Wextra", "-Werror", "-O1", "-g",
          f"-fsanitize={os.environ.get('SANITIZERS', 'undefined,bounds')}", f"-I{pro}", f"-I{pro}/display", f"-I{main}"]
    subprocess.run([*cc, "-o", tmp / "t", here / "test_round_light.c", main / "ui/light/round_light.c", tmp / "pro.c", "-lm"], check=True)
    for env in ({}, {"NO_BLOCK": "1"}):
        subprocess.run([tmp / "t"], check=True, env={**os.environ, **env})
