#pragma once
#include "terminal.h"
// Model is protected by display_lock; DMA never holds that lock.
bool habitat_scene_take(ht_scene_t *out);
void habitat_tick(void);
uint32_t habitat_next_wake_ms(void);
void habitat_touch(bool down, int x, int y, uint32_t now_ms);
// The driver calls this on an untrusted sample, then swallows contact until a real release.
void habitat_touch_cancel(void);
// The touch driver's way in: today's face or Chief's, whichever the finger came down on (faces.h).
void habitat_face_touch(bool down, int x, int y, uint32_t now_ms);
void habitat_face_touch_cancel(void);
// Chief's face is on the glass. Else habitat_scene_take has the picture.
bool habitat_chief_shown(void);
// The render task, between two pictures: frees the memory of a face that is gone.
void habitat_chief_let_go(void);
// Under the display lock: lets go of what today's pictures are drawn from, once the one that is being painted is through. None is kept that may point at
// it, so the next is drawn whole.
void habitat_pictures_drop(void (*let_go)(void));
void habitat_render_notify(void);
void habitat_input_stamp(int64_t now_us);
typedef struct {
    uint32_t frames, bytes, raster_max_us, frame_max_us, input_last_us, input_max_us;
} habitat_perf_t;
void habitat_perf_get(habitat_perf_t *out);
