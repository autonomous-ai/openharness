// The camera: the Himax's power, its sscma client, and every frame turned 180° before anyone sees it (the camera is
// mounted upside down, #5153). One task owns the client and the Himax's power and reset pins; these calls hand it
// commands, in the order the machine's actions give them.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "core/eye_post.h"

#define EYE_JPEG_QUALITY 80   // the re-encode's quality, 1..100. Set on the bench (Task 20).

// After eye_board_init (SPI2 is the camera's bus). Starts the camera task, which makes the sscma client with the Himax
// unpowered and held in reset.
void eye_camera_init(eye_post_fn post);
// on: the Himax powered for the capture `gen`, the size set, then EV_CAM_READY or EV_CAM_FAIL carrying `gen` (bound:
// EYE_CAM_READY_MS). Returns at once. off: the running job stopped, then the Himax held in reset and unpowered;
// returns when it is. `gen` is for on only.
void eye_camera_power(bool on, uint32_t gen);
void eye_camera_look(uint32_t gen);   // one sample → EV_FRAME (turned jpeg + turned preview) or EV_CAM_FAIL
void eye_camera_live(uint32_t gen);   // samples until stop → EV_FRAME (turned preview only, jpeg NULL), one in flight
void eye_camera_stop(void);           // returns when the camera task writes and posts no more
void eye_camera_frame_taken(void);    // the app calls it on each EV_FRAME: live mode then samples the next
