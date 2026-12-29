#!/usr/bin/env python3
"""scripts/usb_neighbours.py names every other Espressif board under the target port's parent hub, or passes.

Offline: the USB device lists are fixtures/usb/*.plist, shaped as `ioreg -p IOUSB -l -a` prints them (the controller
nodes as recorded on a MacBook; the hub and board nodes with made-up serials), or built in the same shape by
device_list. No ioreg runs here except as a fake.
"""
from pathlib import Path
import os
import plistlib
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "scripts" / "usb_neighbours.py"
USB = HERE / "fixtures" / "usb"
PRO = "/dev/cu.usbmodem31101"


def run(*args, env=None):
    p = subprocess.run([sys.executable, "-I", str(SCRIPT), *args], capture_output=True, text=True, env=env)
    return p.returncode, p.stdout, p.stderr


def check(name, ok, detail):
    if not ok:
        raise SystemExit(f"FAIL {name}: {detail}")


def controller(location, *children):
    return {"IOObjectClass": "AppleT6000USBXHCI", "IORegistryEntryName": "AppleT6000USBXHCI", "locationID": location,
            "IORegistryEntryChildren": list(children)}


def usb_hub(location, *children):
    return {"IOObjectClass": "IOUSBHostDevice", "IORegistryEntryName": "USB2.1 Hub", "idVendor": 0x05E3,
            "idProduct": 0x0610, "locationID": location, "IORegistryEntryChildren": list(children)}


def board(location, serial):
    return {"IOObjectClass": "IOUSBHostDevice", "IORegistryEntryName": "USB JTAG_serial debug unit",
            "USB Product Name": "USB JTAG/serial debug unit", "USB Serial Number": serial, "idVendor": 0x303A,
            "idProduct": 0x1001, "locationID": location}


def device_list(tmp, *controllers):
    """The controllers as `ioreg -p IOUSB -l -a` prints them, in a file; its path."""
    path = tmp / "ioreg.plist"
    path.write_bytes(plistlib.dumps({"IORegistryEntryName": "Root", "IORegistryEntryChildren": list(controllers)}))
    return str(path)


def test_5086_layout_refuses_naming_the_dial_and_the_max():
    rc, out, err = run("--port", PRO, "--ioreg-plist", str(USB / "hub_5086.plist"))
    check("5086", rc == 1, f"rc={rc}, want 1: {out}{err}")
    check("5086 names", out.splitlines() == [
        "/dev/cu.usbmodem31301 (location 0x03130000, serial AA:BB:CC:00:00:02)",
        "/dev/cu.usbmodem31401 (location 0x03140000, serial AA:BB:CC:00:00:03)",
    ], out)


def test_pro_alone_passes():
    rc, out, err = run("--port", PRO, "--ioreg-plist", str(USB / "pro_alone.plist"))
    check("alone", rc == 0 and "31301" not in out and "31401" not in out, f"rc={rc}: {out}{err}")


def test_boards_under_other_hubs_pass():
    # A board on the same controller under another hub (32) and one on another controller (21): the same parent hub
    # only, nothing stricter (#5115).
    rc, out, err = run("--port", PRO, "--ioreg-plist", str(USB / "other_hubs.plist"))
    check("other hubs", rc == 0, f"rc={rc}: {out}{err}")


def test_a_hub_on_controller_0_is_told_from_controller_1(tmp):
    # A port name drops the controller byte's leading zero: the Pro straight into controller 1 (0x01100000) and a board
    # on port 1 of a hub on controller 0 (0x00110000) are both usbmodem1101. The dial on that hub's port 2 (0x00120000)
    # shares no hub with the first Pro, and shares one with the second.
    dial = board(0x00120000, "AA:BB:CC:00:00:02")
    usb = device_list(tmp, controller(0, usb_hub(0x00100000, dial)),
                      controller(0x01000000, board(0x01100000, "AA:BB:CC:00:00:01")))
    rc, out, err = run("--port", "/dev/cu.usbmodem1101", "--ioreg-plist", usb)
    check("pro on controller 1", rc == 0 and not out, f"rc={rc}: {out}{err}")
    usb = device_list(tmp, controller(0, usb_hub(0x00100000, board(0x00110000, "AA:BB:CC:00:00:01"), dial)),
                      controller(0x01000000))
    rc, out, err = run("--port", "/dev/cu.usbmodem1101", "--ioreg-plist", usb)
    check("pro on controller 0's hub", rc == 1 and out.splitlines() == [
        "/dev/cu.usbmodem1201 (location 0x00120000, serial AA:BB:CC:00:00:02)"], f"rc={rc}: {out}{err}")


def test_a_root_port_shares_no_hub(tmp):
    # An Intel Mac's controller (0x14) has several root ports. The Pro straight into one is under no hub, and a board on
    # another port of the same controller is allowed (#5115), straight in (0x14200000) or behind a hub (0x14310000).
    usb = device_list(tmp, controller(0x14000000, board(0x14100000, "AA:BB:CC:00:00:01"),
                                      board(0x14200000, "AA:BB:CC:00:00:02"),
                                      usb_hub(0x14300000, board(0x14310000, "AA:BB:CC:00:00:03"))))
    rc, out, err = run("--port", "/dev/cu.usbmodem14101", "--ioreg-plist", usb)
    check("root port", rc == 0 and not out, f"rc={rc}: {out}{err}")


def test_a_target_missing_from_the_list_still_checks_its_hub():
    # Port 31501 is not plugged in: the warning says so, and the boards on its hub (31) are still named.
    rc, out, err = run("--port", "/dev/cu.usbmodem31501", "--ioreg-plist", str(USB / "hub_5086.plist"))
    check("missing target", rc == 1 and "not in the USB device list" in err and len(out.splitlines()) == 3,
          f"rc={rc}: {out}{err}")
    rc, out, err = run("--port", "/dev/cu.usbmodem31501", "--ioreg-plist", str(USB / "pro_alone.plist"))
    check("missing target alone", rc == 1 and "31101" in out, f"rc={rc}: {out}{err}")


def test_a_missing_root_port_target_shares_no_hub(tmp):
    # usbmodem14101 is not plugged in. Its name is root port 1 of controller 0x14 (0x14100000), port 1 of a hub on root
    # port 4 of controller 1 (0x01410000) or on controller 0 (0x00141000). None of those hubs has a board: another root
    # port of controller 0x14 (0x14200000) and a hub there (0x14310000) are no shared hub, as when the Pro is listed.
    usb = device_list(tmp, controller(0x14000000, board(0x14200000, "AA:BB:CC:00:00:02"),
                                      usb_hub(0x14300000, board(0x14310000, "AA:BB:CC:00:00:03"))))
    rc, out, err = run("--port", "/dev/cu.usbmodem14101", "--ioreg-plist", usb)
    check("missing root port", rc == 0 and not out and "not in the USB device list" in err, f"rc={rc}: {out}{err}")
    # Port 2 of a hub on controller 1's root port 4 (0x01420000) is that name's hub, and is named.
    usb = device_list(tmp, controller(0x01000000, usb_hub(0x01400000, board(0x01420000, "AA:BB:CC:00:00:02"))))
    rc, out, err = run("--port", "/dev/cu.usbmodem14101", "--ioreg-plist", usb)
    check("missing target's hub", rc == 1 and out.splitlines() == [
        "/dev/cu.usbmodem14201 (location 0x01420000, serial AA:BB:CC:00:00:02)"], f"rc={rc}: {out}{err}")


def test_no_ioreg_passes_with_a_warning(tmp):
    rc, out, err = run("--port", PRO, env={"PATH": str(tmp)})
    check("no ioreg", rc == 0 and "ioreg" in err, f"rc={rc}: {out}{err}")


def test_runs_ioreg_itself(tmp):
    fake = tmp / "ioreg"
    fake.write_text(f'#!/bin/sh\n[ "$*" = "-p IOUSB -l -a" ] || exit 9\ncat "{USB / "hub_5086.plist"}"\n')
    fake.chmod(0o755)
    rc, out, err = run("--port", PRO, env={"PATH": f"{tmp}{os.pathsep}/usr/bin:/bin"})
    check("own ioreg", rc == 1 and "31401" in out, f"rc={rc}: {out}{err}")


def test_an_unreadable_list_is_an_error(tmp):
    bad = tmp / "bad.plist"
    bad.write_text("not a plist")
    rc, out, err = run("--port", PRO, "--ioreg-plist", str(bad))
    check("bad plist", rc == 2 and not out, f"rc={rc}: {out}{err}")


def test_a_port_that_is_no_usb_modem_is_an_error():
    # Its hub cannot be told from the name, so the check fails closed, as an unreadable list does.
    for port in ("/dev/cu.Bluetooth-Incoming-Port", "/dev/cu.usbmodem1", ""):
        rc, out, err = run("--port", port, "--ioreg-plist", str(USB / "pro_alone.plist"))
        check(f"port {port!r}", rc == 2 and not out and "usbmodem" in err, f"rc={rc}: {out}{err}")


if __name__ == "__main__":
    for name, test in list(globals().items()):
        if name.startswith("test_"):
            with tempfile.TemporaryDirectory() as tmp:
                test(*([Path(tmp)] if test.__code__.co_argcount else []))
    print("test_usb_neighbours: ok")
