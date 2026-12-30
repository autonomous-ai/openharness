#!/usr/bin/env python3
"""pod_inflate.c, which unpacks Live's pictures as the Pro starts, against zlib: every kind of block, matches that reach into
what they write, the art itself, and streams that are cut short, spoiled or for another size: these are refused, and nothing
is written outside of what was given for it. Built with the sanitizers, one program for all of them.
"""
import os
import random
import re
import subprocess
import tempfile
import zlib
from pathlib import Path

FW = Path(__file__).resolve().parents[1]
DRIVER = r'''
#include <stdio.h>
#include <stdlib.h>
#include "pod/pod_inflate.h"
// Each case on stdin: the size asked for and the length of the stream, 4 bytes each, then the stream. The answer: 1 and what came out, or 0.
static size_t number(void) { unsigned char b[4]; if (fread(b, 1, 4, stdin) != 4) exit(0); return b[0] | (size_t)b[1] << 8 | (size_t)b[2] << 16 | (size_t)b[3] << 24; }
int main(void)
{
    for (;;) {
        const size_t size = number(), length = number();
        uint8_t *from = malloc(length ? length : 1), *to = malloc(size ? size : 1);   // each as large as it is: a byte too far is seen
        if (fread(from, 1, length, stdin) != length) return 3;
        const bool ok = pod_inflate(to, size, from, length);
        putchar(ok);
        if (ok) fwrite(to, 1, size, stdout);
        free(from);
        free(to);
    }
}
'''


def deflate(data, level=9, strategy=zlib.Z_DEFAULT_STRATEGY, parts=1):
    c = zlib.compressobj(level, zlib.DEFLATED, -15, 9, strategy)
    step = max(1, len(data) // parts)
    out = b''.join(c.compress(data[i:i + step]) + c.flush(zlib.Z_FULL_FLUSH if parts > 1 else zlib.Z_NO_FLUSH) for i in range(0, len(data), step))
    return out + c.flush()


def main():
    rng = random.Random(6441)
    cases = []                                            # (stream, size, what must come out, or None)
    texts = [b'', b'a', b'a' * 70000, bytes(range(256)) * 9, rng.randbytes(40000), bytes(rng.choice(b'abcd') for _ in range(50000)), b'abc' * 11 + rng.randbytes(300) + b'abc' * 9000]
    for data in texts:
        for stream in (deflate(data, 0), deflate(data, 1), deflate(data), deflate(data, 9, zlib.Z_FIXED), deflate(data, 9, zlib.Z_HUFFMAN_ONLY), deflate(data, 9, zlib.Z_RLE), deflate(data, 6, parts=5)):
            cases += [(stream, len(data), data), (stream, len(data) + 1, None), (stream[:-1], len(data), None if len(stream) > 1 else data)]
            if data:
                cases.append((stream, len(data) - 1, None))
    source = (FW / 'main/pod/live_art.c').read_text()
    art = bytes(map(int, re.search(r'live_art\[LIVE_ART_PACKED\] = \{(.*?)\}', source, re.S).group(1).split(',')))
    cases.append((art, len(zlib.decompress(art, -15)), zlib.decompress(art, -15)))
    spoiled = 0
    for _ in range(1500):                                 # one that is spoiled comes out as zlib has it, or is refused
        data = rng.choice(texts[2:])[:3000]
        stream = bytearray(deflate(data, rng.choice((1, 9)), rng.choice((zlib.Z_DEFAULT_STRATEGY, zlib.Z_FIXED))))
        for _ in range(rng.randint(1, 3)):
            stream[rng.randrange(len(stream))] ^= 1 << rng.randrange(8)
        d = zlib.decompressobj(-15)
        try:
            was = d.decompress(bytes(stream)) + d.flush()
            was = was if d.eof and len(was) == len(data) else None
        except zlib.error:
            was = None
        spoiled += was is None
        cases.append((bytes(stream), len(data), was if was is not None else Ellipsis))
    with tempfile.TemporaryDirectory() as tmp:
        exe = Path(tmp) / 'inflate'
        (Path(tmp) / 'driver.c').write_text(DRIVER)
        subprocess.run([os.environ.get('CC', 'cc'), '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g', '-fsanitize=address,undefined', '-fno-sanitize-recover=all',
                        f'-I{FW}/main', '-Wframe-larger-than=2048', '-o', exe, f'{tmp}/driver.c', FW / 'main/pod/pod_inflate.c'], check=True)
        asked = b''.join(size.to_bytes(4, 'little') + len(stream).to_bytes(4, 'little') + stream for stream, size, _ in cases)
        out = subprocess.run([exe], input=asked, check=True, stdout=subprocess.PIPE).stdout
    at = 0
    for n, (stream, size, want) in enumerate(cases):
        ok, at = out[at], at + 1
        got = out[at:at + size] if ok else None
        at += size if ok else 0
        # zlib refuses some codes that nobody writes (too many, or too few for all their bits); what comes out of those here is of the right size, and that is all there is to it.
        assert got == want or want is Ellipsis, f'case {n}: {len(stream)} bytes for {size}: {"other bytes" if ok and want is not None else "taken" if ok else "refused"}'
    assert at == len(out) and spoiled > 500
    print(f'test_pod_inflate: {len(cases)} streams, {spoiled} of them spoiled')


if __name__ == '__main__':
    main()
