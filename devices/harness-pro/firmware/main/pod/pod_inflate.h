#pragma once
// DEFLATE (RFC 1951) unpacked in one go, for the art in the image. The Pro's ROM has it too; this is the same code on the Pro and in every test.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// `from` is one whole stream without a header. True once it has filled `to` to its last byte; false for anything else, and nothing outside of `to` was written.
bool pod_inflate(uint8_t *to, size_t size, const uint8_t *from, size_t length);
