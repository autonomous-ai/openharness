#pragma once
// The Eye's face and icons, baked by scripts/gen_eye_art.py from the mockup's shapes into eye_art.c.
// Faces are 160 x 140, Eye off's icon 56 x 56 in grey, Too dark's sun 32 x 32 in amber: as the mockup draws them on
// the 412 px glass.
#include "terminal.h"

extern const ht_pro_bitmap_t eye_face;          // Ready
extern const ht_pro_bitmap_t eye_face_happy;    // Aimed
extern const ht_pro_bitmap_t eye_face_sleep;    // Unplugged, Lens covered
extern const ht_pro_bitmap_t eye_icon_eyeoff;   // Eye off
extern const ht_pro_bitmap_t eye_icon_sun;      // Too dark
