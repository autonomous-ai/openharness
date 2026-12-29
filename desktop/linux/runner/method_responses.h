#ifndef RUNNER_METHOD_RESPONSES_H_
#define RUNNER_METHOD_RESPONSES_H_

#include <flutter_linux/flutter_linux.h>

// A success answer that owns its value: fl_method_success_response_new takes a reference of its own, so the
// caller's would leak.
static inline FlMethodResponse* success_response(FlValue* value) {
  g_autoptr(FlValue) owned = value;
  return FL_METHOD_RESPONSE(fl_method_success_response_new(owned));
}

#endif  // RUNNER_METHOD_RESPONSES_H_
