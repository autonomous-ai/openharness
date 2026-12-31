// The Chief half of chief_switch_check.py: built with chief_build.h. What the wire will tell of Chief, put into the model of the face in `room`.
#include "app/pod_glue.h"

void model_chief(void *room, bool there)
{
    pod_ui_t *ui = room;   // chief_face_t begins with it
    struct pod_chief *c = &ui->model.chief;
    c->gone_at = c->ready && !there ? ui->model.clock_ms : 0;
    c->ready = there;
    ui->dirty = true;
}
// What the face has asked of the app since the last time: a letter each, of a microphone that opens, what it heard that goes, and what is thrown away.
const char *model_asked(void *room)
{
    static char asked[9];
    pod_out_t out[8];
    int n = 0;
    for (int i = 0, all = pod_ui_take_outs(room, out, 8); i < all; i++) {
        if (out[i].fx == POD_FX_VOICE_BEGIN) asked[n++] = 'o';
        if (out[i].fx == POD_FX_VOICE_END) asked[n++] = 's';
        if (out[i].fx == POD_FX_VOICE_ABORT) asked[n++] = 'x';
    }
    asked[n] = 0;
    return asked;
}
bool model_linked(const void *room) { return ((const pod_ui_t *)room)->model.linked; }
bool model_talks(const void *room) { return ((const pod_ui_t *)room)->model.chief.talk; }
bool model_down(const void *room) { return ((const pod_ui_t *)room)->down; }
