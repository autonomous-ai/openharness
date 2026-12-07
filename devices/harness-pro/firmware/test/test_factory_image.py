#!/usr/bin/env python3
"""scripts/factory_image.py merges a release build into one image for 0x0, or refuses with a reason and writes nothing.

Offline: synthetic parts in a temp build dir and a fake app check, so no esptool and no upload-firmware.sh run here.
"""
from pathlib import Path
import contextlib
import importlib.util
import io
import tempfile

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("factory_image", HERE.parent / "scripts" / "factory_image.py")
fi = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fi)

FLASH_OPTS = "--flash_mode dio --flash_freq 80m --flash_size 16MB"
LINES = [
    "0x2000 bootloader/bootloader.bin",
    "0x8000 partition_table/partition-table.bin",
    "0xf000 ota_data_initial.bin",
    "0x20000 harness_pro.bin",
]


def bootloader(chip_id=18, size=0x100):
    b = bytearray(b"\xb1" * size)
    b[12:14] = chip_id.to_bytes(2, "little")
    return bytes(b)


def app():
    a = bytearray(b"\x5a" * 0x400)
    a[0x30:0x37] = b"0.1.96\0"
    return bytes(a)


def build(root, name="build", lines=LINES, boot=None):
    """A release build dir as ESP-IDF leaves it; returns the dir and its parts by offset."""
    d = root / name
    parts = {
        0x2000: ("bootloader/bootloader.bin", boot if boot is not None else bootloader()),
        0x8000: ("partition_table/partition-table.bin", b"\xaa" * 0xC00),
        0xF000: ("ota_data_initial.bin", b"\x0d" * 0x2000),
        0x20000: ("harness_pro.bin", app()),
    }
    for path, data in parts.values():
        (d / path).parent.mkdir(parents=True, exist_ok=True)
        (d / path).write_bytes(data)
    (d / "flash_args").write_text("\n".join([FLASH_OPTS, *lines]) + "\n")
    return d, parts


class Check:
    """A fake app check: records the app it was given, returns the reason it was set up with."""

    def __init__(self, reason=None):
        self.reason, self.got = reason, []

    def __call__(self, path):
        self.got.append(path)
        return self.reason


def outputs(d):
    return sorted(p.name for p in d.glob("*factory*"))


def refused(d, want, check=None):
    try:
        fi.make(d, check or Check())
    except fi.Refused as e:
        assert want in str(e), (want, str(e))
        assert outputs(d) == [], outputs(d)
        return
    raise AssertionError("not refused: want %r" % want)


def test_good_build(root):
    d, parts = build(root)
    check = Check()
    out = fi.make(d, check)
    assert out == d / "harness-pro-0.1.96-factory.bin", out
    img = out.read_bytes()
    assert len(img) == 0x20000 + len(app()), hex(len(img))
    covered = set()
    for off, (_, data) in parts.items():
        assert img[off:off + len(data)] == data, hex(off)
        covered.update(range(off, off + len(data)))
    assert all(img[i] == 0xFF for i in range(len(img)) if i not in covered), "gaps are not 0xFF"
    assert check.got == [d / "harness_pro.bin"], check.got


def test_line_order(root):
    a = fi.make(build(root, "a")[0], Check()).read_bytes()
    b = fi.make(build(root, "b", lines=[LINES[3], LINES[1], LINES[0], LINES[2]])[0], Check()).read_bytes()
    assert a == b


def test_missing_part(root):
    d, _ = build(root)
    (d / "ota_data_initial.bin").unlink()
    refused(d, "ota_data_initial.bin")


def test_empty_part(root):
    d, _ = build(root)
    (d / "partition_table/partition-table.bin").write_bytes(b"")
    refused(d, "empty")


def test_wrong_offset(root):
    d, _ = build(root, lines=LINES[:3] + ["0x10000 harness_pro.bin"])
    refused(d, "0x10000")


def test_extra_part(root):
    d, _ = build(root, lines=LINES + ["0x1000 extra.bin"])
    (d / "extra.bin").write_bytes(b"\x01")
    refused(d, "extra.bin")


def test_bootloader_chip(root):
    d, _ = build(root, boot=bootloader(chip_id=13))
    refused(d, "13")


def test_app_check_refuses(root):
    d, _ = build(root)
    refused(d, "not plain X.Y.Z", Check("not plain X.Y.Z"))


def test_no_build_dir(root):
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        rc = fi.main([str(root / "nope")])
    assert rc == 1, rc
    assert err.getvalue().startswith("refused: "), err.getvalue()
    assert "Traceback" not in err.getvalue()


def test_no_flash_args(root):
    d, _ = build(root)
    (d / "flash_args").unlink()
    refused(d, "flash_args")


def test_part_overlaps_next(root):
    d, _ = build(root, boot=bootloader(size=0x7000))
    refused(d, "overlaps")


def test_offset_twice(root):
    d, _ = build(root, lines=LINES + [LINES[3]])
    refused(d, "0x20000")


if __name__ == "__main__":
    for name, test in list(globals().items()):
        if name.startswith("test_"):
            with tempfile.TemporaryDirectory() as tmp:
                test(Path(tmp))
    print("test_factory_image: ok")
