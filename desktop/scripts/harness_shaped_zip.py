#!/usr/bin/env python3
"""The bridge's Harness-shaped Windows zip, made from Tim's (desktop/RELEASE.md, "Tim: the bridge release").

  harness_shaped_zip.py <Tim zip> <out zip>

Every entry of Tim's zip, in its order, with the launcher and icon at the root named as before Tim: Tim.exe and Tim.ico
become Harness.exe and Harness.ico, the only root names an old Windows updater takes. The one rename both the release
(upload-desktop-windows.sh --bridge) and the update pair (update-pair/windows.ps1) run.

Each entry's compressed bytes are copied as they are, never compressed again, and every header field this writes is
fixed (time, mode, version), so the same Tim zip gives the same bytes on any runner and any zlib: a rerun of the release
uploads nothing new, and put_once accepts it. Signatures and the file catalog are inside the files, untouched.

Standard library only; run as `python3 -I`.
"""
import os
import struct
import sys
import zipfile

ROOT_NAMES = {"Tim.exe": "Harness.exe", "Tim.ico": "Harness.ico"}
# 1980-01-01 00:00:00, the first time a zip can name: no entry carries when it was made.
DOS_TIME, DOS_DATE = 0, (1 << 5) | 1
VERSION = 20  # 2.0: deflate, folders
MADE_BY = (3 << 8) | VERSION  # Unix, so the modes below are read
FILE_MODE = 0o100644 << 16
FOLDER_MODE = (0o40755 << 16) | 0x10
UTF8 = 0x800
LOCAL, CENTRAL, END = 0x04034B50, 0x02014B50, 0x06054B50
LIMIT = 0xFFFFFFFF


class Refused(Exception):
    pass


def harness_shaped_zip(source, target):
    with zipfile.ZipFile(source) as tim, open(source, "rb") as raw:
        infos = tim.infolist()
        names = [info.filename for info in infos]
        missing = [name for name in ROOT_NAMES if name not in names]
        if missing:
            raise Refused(f"{source} has no {', '.join(missing)} at its root")
        taken = [name for name in ROOT_NAMES.values() if name in names]
        if taken:
            raise Refused(f"{source} already holds {', '.join(taken)}")
        if len(infos) >= 0xFFFF:
            raise Refused(f"{source} has too many entries for a zip without zip64")
        central = []
        with open(target, "wb") as out:
            for info in infos:
                if info.flag_bits & 0x1:
                    raise Refused(f"{source} has an encrypted entry {info.filename!r}")
                if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    raise Refused(f"{source} has an entry {info.filename!r} compressed another way")
                offset = out.tell()
                if max(info.compress_size, info.file_size, offset) >= LIMIT:
                    raise Refused(f"{source} needs zip64 for {info.filename!r}")
                # Where the entry's data starts: after its own local header, whose name and extra lengths may differ
                # from the central directory's.
                raw.seek(info.header_offset)
                header = raw.read(30)
                if len(header) != 30 or struct.unpack("<I", header[:4])[0] != LOCAL:
                    raise Refused(f"{source} has no local header for {info.filename!r}")
                name_length, extra_length = struct.unpack("<HH", header[26:30])
                raw.seek(info.header_offset + 30 + name_length + extra_length)
                name = ROOT_NAMES.get(info.filename, info.filename).encode("utf-8")
                flags = 0 if name.isascii() else UTF8
                fields = (flags, info.compress_type, DOS_TIME, DOS_DATE, info.CRC, info.compress_size, info.file_size,
                          len(name))
                out.write(struct.pack("<IHHHHHIIIHH", LOCAL, VERSION, *fields, 0) + name)
                left = info.compress_size
                while left:
                    block = raw.read(min(left, 1 << 20))
                    if not block:
                        raise Refused(f"{source} ends inside {info.filename!r}")
                    out.write(block)
                    left -= len(block)
                mode = FOLDER_MODE if info.is_dir() else FILE_MODE
                central.append(struct.pack("<IHHHHHHIIIHHHHHII", CENTRAL, MADE_BY, VERSION, *fields, 0, 0, 0, 0, mode,
                                           offset) + name)
            start = out.tell()
            for record in central:
                out.write(record)
            size = out.tell() - start
            if out.tell() >= LIMIT:
                raise Refused(f"{source} needs zip64")
            out.write(struct.pack("<IHHHHIIH", END, 0, 0, len(central), len(central), size, start, 0))
    with zipfile.ZipFile(target) as harness:
        bad = harness.testzip()
        if bad is not None:
            raise Refused(f"{target} has a corrupt entry {bad}")


def main(argv):
    if len(argv) != 2:
        print(__doc__.split("\n\n")[1], file=sys.stderr)
        return 2
    source, target = argv
    try:
        harness_shaped_zip(source, target)
    except (Refused, OSError, zipfile.BadZipFile, struct.error, ValueError, NotImplementedError) as error:
        # A half-written zip must not reach an upload.
        try:
            os.remove(target)
        except OSError:
            pass
        print(f"harness_shaped_zip: {error}", file=sys.stderr)
        return 1
    print(f"harness_shaped_zip: {target} is {source} with Harness.exe and Harness.ico")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
