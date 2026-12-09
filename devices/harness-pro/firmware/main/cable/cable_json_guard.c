#include "cable_json_guard.h"

static bool refuse(cable_guard_why_t *why, cable_guard_why_t reason)
{
    if (why) *why = reason;
    return false;
}

bool cable_json_guard(const uint8_t *bytes, size_t length, cable_guard_why_t *why)
{
    if (why) *why = CABLE_GUARD_OK;
    if (!bytes || !length || length >= CABLE_JSON_MAX) return refuse(why, CABLE_GUARD_SIZE);
    uint8_t stack[CABLE_JSON_DEPTH];
    unsigned depth = 0, tokens = 0;
    bool string = false, escaped = false, started = false, finished = false, atom = false;
    for (size_t i = 0; i < length; i++) {
        const uint8_t c = bytes[i];
        if (string) {
            if (c < 0x20) return refuse(why, CABLE_GUARD_CONTROL);
            if (escaped) escaped = false;
            else if (c == '\\') escaped = true;
            else if (c == '"') string = false;
            continue;
        }
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') { atom = false; continue; }
        if (c < 0x20) return refuse(why, CABLE_GUARD_CONTROL);
        if (finished) return refuse(why, CABLE_GUARD_TRAILING);
        if (!started) {
            if (c != '{') return refuse(why, CABLE_GUARD_START);
            started = true;
        }
        if (c == '"') {
            if (++tokens > CABLE_JSON_TOKENS) return refuse(why, CABLE_GUARD_TOKENS);
            string = true; atom = false;
        }
        else if (c == '{' || c == '[') {
            if (++tokens > CABLE_JSON_TOKENS) return refuse(why, CABLE_GUARD_TOKENS);
            if (depth == CABLE_JSON_DEPTH) return refuse(why, CABLE_GUARD_DEPTH);
            stack[depth++] = c;
            atom = false;
        } else if (c == '}' || c == ']') {
            if (!depth || stack[depth - 1] != (c == '}' ? '{' : '[')) return refuse(why, CABLE_GUARD_BRACKET);
            if (!--depth) finished = true;
            atom = false;
        } else if (c == ':' || c == ',') atom = false;
        else if (!atom) {
            if (++tokens > CABLE_JSON_TOKENS) return refuse(why, CABLE_GUARD_TOKENS);
            atom = true;
        }
    }
    return finished && !string && !depth ? true : refuse(why, CABLE_GUARD_UNFINISHED);
}

const char *cable_guard_why_name(cable_guard_why_t why)
{
    switch (why) {
    case CABLE_GUARD_OK: return "ok";
    case CABLE_GUARD_SIZE: return "size";
    case CABLE_GUARD_START: return "start";
    case CABLE_GUARD_CONTROL: return "control";
    case CABLE_GUARD_BRACKET: return "bracket";
    case CABLE_GUARD_TRAILING: return "trailing";
    case CABLE_GUARD_UNFINISHED: return "unfinished";
    case CABLE_GUARD_DEPTH: return "depth";
    case CABLE_GUARD_TOKENS: return "tokens";
    }
    return "?";
}
