#!/usr/bin/env python3
"""Turn the keys file into stt_keys.h in the build folder (#5617, test only).

    gen_keys.py KEYS_ENV OUT_HEADER

KEYS_ENV holds KEY=VALUE lines and # comments; an empty value is allowed. The header gets every byte as an
octal escape, so no value can break the C string. Writes only when the header would change, mode 600.
Prints key NAMES only: no value, and no line of the file, ever reaches the build log.
"""
import os
import sys

NAMES = ('WIFI_SSID', 'WIFI_PASSWORD', 'DEEPGRAM_API_KEY', 'NVIDIA_API_KEY', 'OPENAI_API_KEY')


def c_string(value):
    return '"' + ''.join('\\%03o' % b for b in value.encode('utf-8')) + '"'


def main():
    src, dst = sys.argv[1], sys.argv[2]
    values = {name: '' for name in NAMES}
    with open(src, encoding='utf-8') as f:
        for number, line in enumerate(f, 1):
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('export '):
                line = line[len('export '):]
            key, sep, value = line.partition('=')
            key, value = key.strip(), value.strip()
            if not sep or not key:
                sys.exit(f'stt-test: {src} line {number} is not KEY=VALUE')
            if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
                value = value[1:-1]
            if key in values:
                values[key] = value
    body = '// Generated from the keys file by gen_keys.py. Build folder only: never commit, print or copy.\n'
    body += '#pragma once\n'
    for name in NAMES:
        body += f'#define STT_{name} {c_string(values[name])}\n'
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        with open(dst, encoding='utf-8') as f:
            if f.read() == body:
                return
    except FileNotFoundError:
        pass
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(body)
    os.chmod(dst, 0o600)
    empty = [name for name in NAMES if not values[name]]
    print('stt-test: keys header written' + (f'; empty: {", ".join(empty)}' if empty else ''))


if __name__ == '__main__':
    main()
