"""Runs these tests: `python3 -I scripts/tests/run_tests.py <unittest arguments>`, the arguments of `python3 -m unittest`.

-I leaves this folder and the environment's paths off sys.path; this folder then goes after the standard library, so the
tests import only the standard library and their own named modules. The folder holds only those, as source files: its
tests, this runner and the fixtures the tests import. discover runs from this folder alone, under the path sys.path
holds, so it leaves the folder where it is.

discover runs each test module in its own process, several at once (#5398: one after another, process-checks hit its
3-minute bound): a module's files, ports, environment and working folder are its own. Each module's output prints whole
when all have ended, in name order, and the run fails naming every module that failed."""
import atexit
import concurrent.futures
import fnmatch
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
RULE = "these tests import only the standard library and their own named modules"
FIXTURES = ("desktop_vm_fixture.py",)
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
    """How many modules run at once: the CPU count, at most 4 (a CI runner's), and HARNESS_TEST_WORKERS lowers it on a
    shared machine."""
    count = min(4, os.cpu_count() or 1)
    asked = os.environ.get("HARNESS_TEST_WORKERS", "")
    return max(1, min(count, int(asked))) if asked.isdigit() else count


def run_modules(names, verbosity):
    """Runs each module in its own python3 -I run_tests.py, largest file first, and returns the exit status."""
    flags = ["-v"] if verbosity > 1 else ["-q"] if verbosity < 1 else []
    count = workers()
    print(f"{len(names)} test modules, {count} at once", file=sys.stderr, flush=True)

    def run(name):
        began = time.monotonic()
        done = subprocess.run([sys.executable, "-I", os.path.join(HERE, "run_tests.py"), *flags, name], cwd=HERE,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        return done.returncode, done.stdout.decode(errors="replace"), time.monotonic() - began

    order = sorted(names, key=lambda name: -os.path.getsize(os.path.join(HERE, name + ".py")))
    with concurrent.futures.ThreadPoolExecutor(count) as pool:
        results = dict(zip(order, pool.map(run, order)))
    failed = []
    for name in sorted(names):
        status, output, seconds = results[name]
        print(f"== {name}\n{output.rstrip()}\n== {name}: {'ok' if status == 0 else 'FAILED'} in {seconds:.1f}s",
              file=sys.stderr, flush=True)
        if status != 0:
            failed.append(name)
    print(f"FAILED: {', '.join(failed)}" if failed else f"OK: {len(names)} test modules", file=sys.stderr, flush=True)
    return 1 if failed else 0


class Program(unittest.TestProgram):
    def createTests(self, from_discovery=False, Loader=None):
        if from_discovery:
            if self.top is not None or os.path.realpath(self.start) != HERE:
                sys.exit(f"run_tests.py: {RULE}; it discovers its own folder alone, with no -t")
            names = sorted(name[:-3] for name in os.listdir(HERE)
                           if name.endswith(".py") and name[:-3].isidentifier() and fnmatch.fnmatch(name, self.pattern))
            if not names:
                sys.exit("run_tests.py: no test module matches " + self.pattern)
            sys.exit(run_modules(names, self.verbosity))
        super().createTests(from_discovery, Loader)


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
