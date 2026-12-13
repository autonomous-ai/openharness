"""`upload-flasher.sh --dry-run` finds the flasher by default and lists the mirror uploads (#5169).

The script runs with FLASHER unset, so its default FLASHER must resolve to the repository's flasher
script, which carries the esptool version to mirror. A fake `curl` first on PATH writes a few bytes to
its -o path (no network), and a fake `gcloud` records any call: a dry run must only print the
`gcloud storage cp` lines, never run them.
"""
from pathlib import Path
import os
import re
import subprocess
import tempfile
import unittest

FIRMWARE = Path(__file__).resolve().parent.parent
SCRIPT = FIRMWARE / 'scripts/upload-flasher.sh'

FAKE_CURL = '''#!/bin/sh
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift; fi
  shift
done
[ -n "$out" ] || exit 1
printf 'fake esptool bytes' > "$out"
'''

FAKE_GCLOUD = '''#!/bin/sh
echo "$*" >> "$FAKE_GCLOUD_LOG"
'''

HEADER = re.compile(r'^>> mirroring esptool (\d+\.\d+\.\d+) \(as required by flash-circle\.sh\)$', re.M)
DRY_CP = re.compile(r'^ +\[dry-run\] gcloud storage cp --quiet \S+ (gs://\S+)$', re.M)


class UploadFlasherDryRun(unittest.TestCase):
    def test_dry_run_finds_the_flasher_by_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = Path(tmp) / 'bin'
            bin_dir.mkdir()
            for name, body in (('curl', FAKE_CURL), ('gcloud', FAKE_GCLOUD)):
                (bin_dir / name).write_text(body)
                (bin_dir / name).chmod(0o755)
            gcloud_log = Path(tmp) / 'gcloud.log'
            env = {k: v for k, v in os.environ.items() if k != 'FLASHER'}
            env['PATH'] = f'{bin_dir}{os.pathsep}{env.get("PATH", "")}'
            env['FAKE_GCLOUD_LOG'] = str(gcloud_log)

            res = subprocess.run(['bash', str(SCRIPT), '--dry-run'], env=env,
                                 capture_output=True, text=True, timeout=60)

            self.assertEqual(res.returncode, 0, f'stdout:\n{res.stdout}\nstderr:\n{res.stderr}')
            header = HEADER.search(res.stdout)
            self.assertIsNotNone(header, res.stdout)
            ver = header.group(1)
            dests = DRY_CP.findall(res.stdout)
            self.assertTrue(dests, res.stdout)
            for dest in dests:
                self.assertIn(f'/esptool/{ver}/esptool-v{ver}-', dest)
            self.assertFalse(gcloud_log.exists(), 'a dry run must not call gcloud')


if __name__ == '__main__':
    unittest.main()
