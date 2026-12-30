#!/usr/bin/env bash
# One command, and one folder: all that this installs is in home/, beside it. It changes no driver, package or setting of
# the computer, and may be run again. To undo it: rm -r home
#
# A server with an NVIDIA card (Linux on x86-64, driver 525 or newer), or a Mac with Apple silicon.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

stop() { echo "setup: $1" >&2; exit 1; }

UV=0.13.10
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    system=x86_64-unknown-linux-gnu check=sha256sum sum=bf65ac1a0af10f92c522d91ac096c7c0a39657647b155577e7836c2cbbb4526c
    driver=$(nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -1) || true
    [ -n "$driver" ] || stop "no NVIDIA card answers here (nvidia-smi)"
    [ "${driver%%.*}" -ge 525 ] || stop "the NVIDIA driver is $driver, and PyTorch needs 525 or newer" ;;
  Darwin-arm64) system=aarch64-apple-darwin check="shasum -a 256" sum=e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d ;;
  *) stop "not a computer this runs on: $(uname -sm)" ;;
esac

umask 077
mkdir -p home/bin home/tmp
export UV_NO_CACHE=1 UV_NO_CONFIG=1 UV_PYTHON_PREFERENCE=only-managed UV_PYTHON_INSTALL_DIR="$PWD/home/python" UV_PROJECT_ENVIRONMENT="$PWD/home/venv" TMPDIR="$PWD/home/tmp"

if [ "$(home/bin/uv --version 2>/dev/null | cut -d' ' -f2)" != "$UV" ]; then
  curl -fsSL --retry 3 -o home/tmp/uv.tar.gz "https://github.com/astral-sh/uv/releases/download/$UV/uv-$system.tar.gz"
  echo "$sum  home/tmp/uv.tar.gz" | $check -c - >/dev/null || stop "uv is not the one this was written for"
  # Whose they were where it was packed is nobody here.
  tar --no-same-owner -xzf home/tmp/uv.tar.gz -C home/bin --strip-components 1
fi

# Every version is in uv.lock, with its checksum.
home/bin/uv sync --frozen --no-dev
home/venv/bin/python -m unittest
# The model this computer trains, by its revision; and that the card can work with it.
HF_HUB_OFFLINE=0 home/venv/bin/python model.py
rm -r home/tmp
