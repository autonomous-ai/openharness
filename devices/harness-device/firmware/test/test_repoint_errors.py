"""repoint.py (devices/firmware-release/repoint.py) when gcloud itself fails: missing, or past its timeout (#5434).

Its manifest calls go through scripts/gcs_manifest.py, whose gcloud raises FileNotFoundError and TimeoutExpired as
they come. Each must end in a refusal someone can act on, never a traceback, and a write whose outcome is unknown says
so and names the manifest to check. test_repoint.py, which runs the tool against a fake bucket, is unchanged.
"""
import importlib.util
import subprocess
import unittest
from pathlib import Path

REPOINT = Path(__file__).resolve().parents[3] / 'firmware-release' / 'repoint.py'
URL = 'gs://fake/harness/esp32/ota/metadata.json'


def load():
    spec = importlib.util.spec_from_file_location('repoint_under_test', REPOINT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def failing(error):
    def run(*args, **kwargs):
        raise error
    return run


class GcloudFailures(unittest.TestCase):
    def setUp(self):
        self.repoint = load()
        self.said = []

    def stop(self, why):
        self.said.append(why)
        raise SystemExit(1)

    def test_a_manifest_read_with_gcloud_missing_or_timing_out_refuses_by_name(self):
        for error in (FileNotFoundError(2, 'No such file or directory', 'gcloud'),
                      subprocess.TimeoutExpired(['gcloud', 'storage'], 900)):
            with self.subTest(error=type(error).__name__):
                self.said.clear()
                self.repoint.manifests.gcloud = failing(error)
                with self.assertRaises(SystemExit):
                    self.repoint.read_manifest(URL, self.stop)
                self.assertEqual(len(self.said), 1)
                self.assertIn('gcloud', self.said[0])

    def test_a_write_whose_outcome_is_unknown_says_to_check_the_manifest(self):
        def times_out(*args, **kwargs):
            raise subprocess.TimeoutExpired(['gcloud', 'storage', 'cp'], 900)
        self.repoint.manifests.write = times_out
        with self.assertRaises(SystemExit) as stopped:
            self.repoint.write_manifest(URL, 'harness-pro', {'version': '0.1.35'}, 7)
        self.assertIn(f'check {URL}', str(stopped.exception.code))
        self.assertIn('may have landed', str(stopped.exception.code))


if __name__ == '__main__':
    unittest.main()
