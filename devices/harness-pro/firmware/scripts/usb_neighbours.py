#!/usr/bin/env python3
"""Name every other Espressif board (a Pro, Max or round dial) under the same parent USB hub as PORT. A PORT straight
into a computer's own port is under no hub, and has no such board.

    python3 -I usb_neighbours.py --port /dev/cu.usbmodem31101 [--ioreg-plist FILE]

Flashing a Pro dropped mid-write while other boards shared its hub (#5086), so a flash wants one board per hub. It only
reads macOS's USB device list (`ioreg -p IOUSB -l -a`, or FILE). Exit 0: no other board there; 1: one line per board
on stdout; 2: the list or the port cannot be read. No ioreg (not macOS): a warning and exit 0.
"""
import argparse
import plistlib
import re
import subprocess
import sys

ESPRESSIF = 0x303A


def digits(location):
    """A port name's location digits: the locationID in hex without its trailing zeros (0x03110000 -> 311)."""
    return f"{location:x}".rstrip("0")


def locations(loc_digits):
    """Every locationID a port name's digits can be. The name drops the controller byte's leading zeros, so 311 is
    0x31100000, 0x03110000 or 0x00311000; a location with no port nibble (0x31000000) is a controller, not a board."""
    n = int(loc_digits, 16)
    return {n << s for s in range(0, 32, 4) if n << s <= 0xFFFFFFFF and n << s & 0xF00000}


def hub(location):
    """The locationID of the hub a board hangs off: its last port nibble cleared (0x03110000 -> 0x03100000)."""
    for shift in range(0, 24, 4):
        if location >> shift & 0xF:
            return location & ~(0xF << shift)
    return location


def fail(message):
    print(f"usb_neighbours: {message}", file=sys.stderr)
    sys.exit(2)


def boards(node):
    if node.get("idVendor") == ESPRESSIF and isinstance(node.get("locationID"), int):
        yield node
    for child in node.get("IORegistryEntryChildren", []):
        yield from boards(child)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", required=True)
    ap.add_argument("--ioreg-plist")
    args = ap.parse_args()
    # The name is the location digits and a 2-digit interface number: /dev/cu.usbmodem31101 is location 311.
    m = re.fullmatch(r"/dev/(?:cu|tty)\.usbmodem([0-9a-fA-F]+)[0-9]{2}", args.port)
    if not m:
        fail(f"{args.port!r} is no /dev/cu.usbmodem port: its hub cannot be told")
    target = m[1].lower()
    try:
        if args.ioreg_plist:
            with open(args.ioreg_plist, "rb") as f:
                raw = f.read()
        else:
            raw = subprocess.run(["ioreg", "-p", "IOUSB", "-l", "-a"], capture_output=True, check=True,
                                 timeout=30).stdout
        tree = plistlib.loads(raw)
    except FileNotFoundError as e:
        if args.ioreg_plist:
            fail(e)
        print("usb_neighbours: no ioreg (macOS only): the USB hub was not checked", file=sys.stderr)
        return 0
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException, ValueError) as e:
        fail(f"cannot read the USB device list: {e}")
    found = list(boards(tree)) if isinstance(tree, dict) else []
    names = locations(target)
    mine = {b["locationID"] for b in found if b["locationID"] in names}
    if not mine:
        print(f"usb_neighbours: {args.port} is not in the USB device list", file=sys.stderr)
    # The name drops the controller byte's leading zero (0x00110000 and 0x01100000 are both 11), so the hub is told
    # from the listed board's locationID; a port missing from the list could be any location its name allows. A root
    # port's hub is its controller (no port nibbles), which is no shared hub: another port of the same controller is
    # allowed (#5115).
    hubs = {hub(location) for location in (mine or names) if hub(location) & 0xFFFFFF}
    others = [b for b in found if b["locationID"] not in mine and hub(b["locationID"]) in hubs]
    for b in others:
        print(f"/dev/cu.usbmodem{digits(b['locationID'])}01 (location 0x{b['locationID']:08x}, "
              f"serial {b.get('USB Serial Number', 'unknown')})")
    return 1 if others else 0


if __name__ == "__main__":
    sys.exit(main())
