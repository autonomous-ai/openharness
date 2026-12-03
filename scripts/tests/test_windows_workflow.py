"""The Windows workflow's steps that do not gate the job cannot fail it either."""
from pathlib import Path
import re
import unittest

from test_cli_e2e_workflow import jobs

WINDOWS = Path(__file__).resolve().parents[2] / ".github/workflows/windows.yml"


class WindowsWorkflowTests(unittest.TestCase):
    def test_every_step_that_may_fail_has_a_timeout_of_its_own(self):
        # A hung continue-on-error step runs into the job's limit and fails the job it was not to gate (run 47042959568).
        found = 0
        for job_id, job in jobs(WINDOWS.read_text()).items():
            for step in re.split(r"(?m)^      - ", job)[1:]:
                if not re.search(r"(?m)^        continue-on-error: ", step):
                    continue
                found += 1
                with self.subTest(job=job_id, step=step.splitlines()[0]):
                    self.assertRegex(step, r"(?m)^        timeout-minutes: \d+$")
        self.assertGreater(found, 0)


if __name__ == "__main__":
    unittest.main()
