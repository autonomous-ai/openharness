"""Runs these tests: `python3 -I scripts/tests/run_tests.py <unittest arguments>`, the arguments of `python3 -m unittest`.

-I leaves this folder and the environment's paths off sys.path; this folder then goes after the standard library, so the
tests import only the standard library and their own named modules. The folder holds only those, as source files: its
tests, this runner and the fixtures the tests import. discover runs from this folder alone, under the path sys.path
holds, so it leaves the folder where it is.

discover takes the modules unittest's rules name here and runs each in its own `python3 -I run_tests.py <module>`,
with discover's options, several at once (#5398: one after another, process-checks hit its 3-minute bound): a module's
environment and working folder are its own. Each module's start and end print as they happen, its whole output in name
order once all have ended, and the run fails naming every module that failed."""
import atexit
import concurrent.futures
import fnmatch
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.loader import VALID_MODULE_NAME

HERE = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
RULE = "these tests import only the standard library and their own named modules"
FIXTURES = ("desktop_vm_fixture.py", "git_fixture.py", "workflow_text.py")
# The files Python imports a module from.
IMPORTABLE = (".py", ".pyw", ".pyc", ".pyo", ".so", ".pyd")


def own(name):
    return name == "run_tests.py" or name in FIXTURES or (name.startswith("test_") and name.endswith(".py"))


def strangers(folder):
    """What Python could import from the folder besides its own sources: any folder but __pycache__, whose files it
    does not read here, and any other module file. A name whose stem is no identifier, no import can take."""
    return sorted(entry.name for entry in os.scandir(folder)
                  if (entry.name.isidentifier() and entry.name != "__pycache__" if entry.is_dir()
                      else entry.name.split(".")[0].isidentifier() and entry.name.lower().endswith(IMPORTABLE)
                      and not own(entry.name)))


def workers():
    """How many modules run at once: the CPU count, at most 4 (a CI runner's). A machine several agents share keeps every
    run to one bound, HARNESS_TEST_WORKERS, as scripts/test-desktop.py does: it only lowers the count, and anything but
    a whole number of workers is no bound."""
    count = min(4, os.cpu_count() or 1)
    bound = os.environ.get("HARNESS_TEST_WORKERS", "")
    return min(count, int(bound)) if re.fullmatch(r"[1-9][0-9]{0,3}", bound) else count


# unittest's own summary: a module passed only when it says so, never because its process exited 0 (one that exits
# while it is imported runs no test).
PASSED = re.compile(r"^Ran \d+ tests? in [\d.]+s\n\n(OK|NO TESTS RAN)\b", re.MULTILINE)


def run_modules(names, program):
    """Runs each module in its own python3 -I run_tests.py with discover's options, largest file first; prints each
    module's start and end as they happen and its whole output, in name order, once all have ended. The exit status."""
    flags = ["-v"] if program.verbosity > 1 else ["-q"] if program.verbosity < 1 else []
    flags += ["-f"] * bool(program.failfast) + ["-b"] * bool(program.buffer) + ["--locals"] * bool(program.tb_locals)
    flags += ["--durations", str(program.durations)] if getattr(program, "durations", None) is not None else []
    for pattern in program.testNamePatterns or []:
        flags += ["-k", pattern.strip("*")]
    count = workers()
    print(f"{len(names)} test modules, {count} at once", file=sys.stderr, flush=True)
    logs = tempfile.mkdtemp()
    atexit.register(shutil.rmtree, logs, True)

    def run(name):
        print(f"start {name}", file=sys.stderr, flush=True)
        began = time.monotonic()
        with open(os.path.join(logs, name), "wb") as log:
            status = subprocess.run([sys.executable, "-I", os.path.join(HERE, "run_tests.py"), *flags, name], cwd=HERE,
                                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT).returncode
        with open(os.path.join(logs, name), encoding="utf-8", errors="replace") as log:
            text = log.read()
        # -k may leave a module none of its tests: unittest exits 5 then, and that alone is no failure.
        ok = PASSED.search(text) is not None and (status == 0 or status == 5 and bool(program.testNamePatterns))
        seconds = time.monotonic() - began
        print(f"end {name}: {'ok' if ok else 'FAILED'} in {seconds:.1f}s", file=sys.stderr, flush=True)
        return ok, text

    order = sorted(names, key=lambda name: -os.path.getsize(os.path.join(HERE, name + ".py")))
    with concurrent.futures.ThreadPoolExecutor(count) as pool:
        results = dict(zip(order, pool.map(run, order)))
    failed = [name for name in sorted(names) if not results[name][0]]
    for name in sorted(names):
        ok, text = results[name]
        print(f"== {name}\n{text.rstrip()}\n== {name}: {'ok' if ok else 'FAILED'}", file=sys.stderr, flush=True)
    print(f"FAILED: {', '.join(failed)}" if failed else f"OK: {len(names)} test modules", file=sys.stderr, flush=True)
    return 1 if failed else 0


class Program(unittest.TestProgram):
    def createTests(self, from_discovery=False, Loader=None):
        if from_discovery:
            if self.top is not None or os.path.realpath(self.start) != HERE:
                sys.exit(f"run_tests.py: {RULE}; it discovers its own folder alone, with no -t")
            # unittest's own name rule; a name it takes that no import can is refused, never skipped.
            found = sorted(name for name in os.listdir(HERE)
                           if VALID_MODULE_NAME.match(name) and fnmatch.fnmatch(name, self.pattern))
            unimportable = [name for name in found if not name[:-3].isidentifier()]
            if unimportable:
                sys.exit(f"run_tests.py: {RULE}; no import can take {', '.join(unimportable)}")
            if not found:
                sys.exit("run_tests.py: no test module matches " + self.pattern)
            sys.exit(run_modules([name[:-3] for name in found], self))
        super().createTests(from_discovery, Loader)
        # A named module comes from this folder, never from one earlier on sys.path with the same name.
        for name in {name.split(".")[0] for name in self.testNames or []}:
            module = sys.modules.get(name)
            if module is not None and os.path.dirname(os.path.realpath(getattr(module, "__file__", "") or "")) != HERE:
                sys.exit(f"run_tests.py: {RULE}; {name} was imported from outside {HERE}")


if not sys.flags.isolated:
    sys.exit(f"run_tests.py: {RULE}; run it as python3 -I")
refused = strangers(HERE)
if refused:
    sys.exit(f"run_tests.py: {RULE}; {HERE} holds {', '.join(refused)}")
# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)
sys.path.append(HERE)
Program(module=None)
