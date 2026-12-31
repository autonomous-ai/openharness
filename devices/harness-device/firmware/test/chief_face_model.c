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
bool model_linked(const void *room) { return ((const pod_ui_t *)room)->model.linked; }
bool model_talks(const void *room) { return ((const pod_ui_t *)room)->model.chief.talk; }
bool model_down(const void *room) { return ((const pod_ui_t *)room)->down; }
