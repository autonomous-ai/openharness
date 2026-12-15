// pro_hold.h: the boot guard's one line (#5470), painted once through pro_frame with no app and no render task.
#include "pro_hold.h"

#include "pro_canvas.h"
#include "pro_frame.h"

void pro_hold_line(const char *line)
{
    static ht_scene_t s;   // static: a scene is large, and this boot has no render task to own one
    ht_scene_clear(&s, ht_rgb(0x000000));
    const ht_pro_font_t *f = &ht_pro_24;
    const int w = ht_pro_width(f, line);
    ht_pro_text(&s, (HT_WIDTH - w) / 2, (HT_HEIGHT - f->height) / 2, w + 2, f, ht_rgb(0xFFFFFF), line);
    (void)pro_frame_present(NULL, &s, NULL);
}
