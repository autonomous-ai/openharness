#pragma once
// The Eye's log line as the host takes it (agreed with M2, #5157): printable ASCII, 1-EYE_LOG_MAX characters, no CR/LF
// and no colour codes. M2 drops and counts any other line, so every line is made to fit here, on the Eye, whatever
// produced it. What a line may say (fixed words and numbers, never a name or content) is the callers' rule.
// Pure: no hardware, no allocation.
#include <stddef.h>

#include "core/eye_machine.h"   // EYE_LOG_MAX

// A log line as the host takes it: printable ASCII only (any other byte becomes '?'), CR/LF and trailing spaces cut,
// at most EYE_LOG_MAX (200) characters. Returns its length; 0 means send nothing. The cut is at the end (ESP_LOG's own
// newline); a CR or LF inside the line becomes '?' like any control byte, so one frame is always one line. out is
// NUL-terminated when cap > 0, and holds at most cap - 1 characters.
size_t eye_log_line(char *out, size_t cap, const char *in, size_t len);
