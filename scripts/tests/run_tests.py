"""Runs these tests: `python3 -I scripts/tests/run_tests.py <unittest arguments>`, the arguments of `python3 -m unittest`.

-I leaves this folder and the environment's paths off sys.path; this folder then goes after the standard library, so the
tests import only the standard library and their own named modules. The folder holds only those, as source files: its
tests, this runner and the fixtures the tests import. unittest's discover finds the folder already on sys.path and leaves
it where it is."""
import atexit
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
RULE = "these tests import only the standard library and their own named modules"
FIXTURES = ("desktop_publication_fixture.py", "desktop_vm_fixture.py")
# The files Python imports a module from.
IMPORTABLE = (".py", ".pyw", ".pyc", ".pyo", ".so", ".pyd")


def own(name):
    return name == "run_tests.py" or name in FIXTURES or (name.startswith("test_") and name.endswith(".py"))


def strangers(folder):
    """What Python could import from the folder besides its own sources: any folder but __pycache__, whose files it
    does not read here, and any other module file."""
    return sorted(entry.name for entry in os.scandir(folder)
                  if (entry.name != "__pycache__" if entry.is_dir()
                      else entry.name.lower().endswith(IMPORTABLE) and not own(entry.name)))


refused = strangers(HERE)
if refused:
    sys.exit(f"run_tests.py: {RULE}; {HERE} holds {', '.join(refused)}")
# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)
sys.path.append(HERE)
unittest.main(module=None)
