// The Chief half of chief_switch_check.py: built with chief_build.h. What the wire tells of Chief, told to the face, and what its model then says.
#include "app/pro_app.h"
#include "pro_app_api.h"

void model_chief(bool there) { there ? pro_app_chief_ready(true, true) : pro_app_chief_gone(); }
bool model_linked(void) { return pro_app_test_pod()->model.linked; }
bool model_talks(void) { return pro_app_test_pod()->model.chief.talk; }
bool model_down(void) { return pro_app_test_pod()->down; }
bool model_there(void) { return pro_app_test_pod()->model.chief.ready; }
// No microphone opens here, so the talk that a tap begins is over with it. That there was one is known by its end.
bool model_tapped(void) { return pro_app_test_pod()->model.chief.ended_at == pro_app_test_pod()->model.clock_ms && pro_app_test_pod()->model.clock_ms; }
void model_talk(void) { pro_app_test_pod()->model.chief.talk = true; }
