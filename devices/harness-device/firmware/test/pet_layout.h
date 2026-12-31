// The pets are built with today's dial's headers and drawn by Chief with the Pro's (POD_PETS_DIAL): each of the two halves of test_chief_beside.c says with this how large
// each type is to it, and where in it each field lies and how large that is.
#include <stddef.h>
#define FIELD(t, f) offsetof(t, f), sizeof((t){0}.f)
#define PET_LAYOUT { \
    sizeof(ht_cell_frame_t), FIELD(ht_cell_frame_t, cols), FIELD(ht_cell_frame_t, rows), FIELD(ht_cell_frame_t, cell), FIELD(ht_cell_frame_t, palette), \
        FIELD(ht_cell_frame_t, cells), FIELD(ht_cell_frame_t, row_at), \
    sizeof(ht_icon_t), FIELD(ht_icon_t, w), FIELD(ht_icon_t, h), FIELD(ht_icon_t, px), FIELD(ht_icon_t, a), \
    sizeof(ht_pet_step_t), FIELD(ht_pet_step_t, frame), FIELD(ht_pet_step_t, dy), \
    sizeof(ht_pet_overlay_t), FIELD(ht_pet_overlay_t, frames), FIELD(ht_pet_overlay_t, loop), FIELD(ht_pet_overlay_t, at), \
    sizeof(ht_pet_bars_t), FIELD(ht_pet_bars_t, x), FIELD(ht_pet_bars_t, cy), FIELD(ht_pet_bars_t, w), FIELD(ht_pet_bars_t, radius), FIELD(ht_pet_bars_t, min_h), \
        FIELD(ht_pet_bars_t, swing), FIELD(ht_pet_bars_t, fill), FIELD(ht_pet_bars_t, period_ms), FIELD(ht_pet_bars_t, phase), \
    sizeof(ht_pet_waves_t), FIELD(ht_pet_waves_t, cx16), FIELD(ht_pet_waves_t, cy16), FIELD(ht_pet_waves_t, r_far16), FIELD(ht_pet_waves_t, r_near16), \
        FIELD(ht_pet_waves_t, w16), FIELD(ht_pet_waves_t, half_deg), FIELD(ht_pet_waves_t, count), FIELD(ht_pet_waves_t, rgb), FIELD(ht_pet_waves_t, period_ms), \
        FIELD(ht_pet_waves_t, gap16), \
    sizeof(ht_pet_shape_t), FIELD(ht_pet_shape_t, cx16), FIELD(ht_pet_shape_t, cy16), FIELD(ht_pet_shape_t, r16), FIELD(ht_pet_shape_t, w16), \
        FIELD(ht_pet_shape_t, mid_deg), FIELD(ht_pet_shape_t, half_deg), FIELD(ht_pet_shape_t, rgb), \
    sizeof(ht_pet_shapes_t), FIELD(ht_pet_shapes_t, count), FIELD(ht_pet_shapes_t, at), \
    sizeof(ht_pet_scene_t), FIELD(ht_pet_scene_t, w), FIELD(ht_pet_scene_t, h), FIELD(ht_pet_scene_t, frames), FIELD(ht_pet_scene_t, loop), FIELD(ht_pet_scene_t, steps), \
        FIELD(ht_pet_scene_t, step_ms), FIELD(ht_pet_scene_t, overlay), FIELD(ht_pet_scene_t, dx), FIELD(ht_pet_scene_t, dy), FIELD(ht_pet_scene_t, bars), \
        FIELD(ht_pet_scene_t, waves), FIELD(ht_pet_scene_t, step_dy), FIELD(ht_pet_scene_t, count_at), FIELD(ht_pet_scene_t, shapes), \
    sizeof(ht_pet_t), FIELD(ht_pet_t, engine), FIELD(ht_pet_t, w), FIELD(ht_pet_t, h), FIELD(ht_pet_t, frames), FIELD(ht_pet_t, loops), FIELD(ht_pet_t, step_ms), \
        FIELD(ht_pet_t, working_scene), FIELD(ht_pet_t, listening_scene), FIELD(ht_pet_t, sending_scene), FIELD(ht_pet_t, cells), FIELD(ht_pet_t, alert_scene), \
        FIELD(ht_pet_t, steps), FIELD(ht_pet_t, relaxing_scene), FIELD(ht_pet_t, working_alt), \
    HT_PET_STATES, HT_PET_STEPS, HT_PET_SCENE_LEVELS, HT_CELL_COLS_MAX }
