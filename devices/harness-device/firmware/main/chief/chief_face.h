#pragma once
// Chief's face, as today's firmware sees it: the Pro's screens (pod_ui) in two scenes of their own. No type of the Pro's is named here, as both
// firmwares have types of those names. One face, under the display lock but where it says otherwise. It is the caller who says when it is on
// (ui/habitat/faces.h): nothing here is called before chief_face_begin.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct { int x, y, w, h; } chief_part_t;
enum { CHIEF_PARTS_MAX = 24 };

size_t chief_face_size(void);
// Starts on the light, with nobody there. `room`: chief_face_size() bytes, zero as it is taken, which may be those of the last time.
void chief_face_begin(void *room);
// He goes. On the cable's reader, which begins him too: no frame of his is looked into after it, his clip stops, and a recording is dropped.
void chief_face_end(void);
// After the end: true once the speaker and the recorder have let go of `room`, which may then be freed. Asked again until then.
bool chief_face_ended(void);
void chief_face_link(bool up);
// True: something on the glass changes by it.
bool chief_face_touch(bool down, int x, int y, uint32_t now_ms);
void chief_face_touch_cancel(void);
// The side button, on a glass that is lit: a press, as it comes, talks to Chief; held until the glass turns dark, it sends nothing.
void chief_face_button(uint32_t now_ms);
void chief_face_button_held(void);
// A talk with Chief is open: what they say is recorded.
bool chief_face_talking(void);
// A microphone is open, or he speaks.
bool chief_face_busy(void);
// In place of the next picture while the glass is dark: nothing is drawn, and the rest goes on. When to call it again.
uint32_t chief_face_dark(void);
// The next picture, where one is due or the glass wants the whole. False: there is none.
bool chief_face_take(uint32_t now_ms, bool whole);
uint32_t chief_face_wake_ms(uint32_t now_ms);
// For the log: the screen he is on, by a fixed name, or "talk" in one, and whether what his face needs is still being worked out.
const char *chief_face_screen(void);
bool chief_face_making(void);

// His end of the cable, on the reader (cable/pro_cable.h): the frames that are his, those that the dial answers itself, and the time.
struct cJSON;
void pro_cable_on_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t payload_len, void *ctx);
void pro_cable_passes(const struct cJSON *root);
void chief_face_tick(void *ctx);

// The render task alone, without the lock, after a take that gave a picture: which parts of the glass it changes, and one of them in the panel's order.
int chief_face_changed(bool whole, chief_part_t part[CHIEF_PARTS_MAX]);
void chief_face_raster(chief_part_t, uint16_t *out);
