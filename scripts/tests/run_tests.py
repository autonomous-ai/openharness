"""Runs these tests: `python3 -I scripts/tests/run_tests.py <unittest arguments>`, the arguments of `python3 -m unittest`.

-I leaves this folder and the environment's paths off sys.path; this folder then goes after the standard library, so the
tests import only the standard library and their own named modules. unittest's discover finds the folder already on
sys.path and leaves it where it is."""
import atexit
import os
import shutil
import sys
import tempfile
import unittest

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
unittest.main(module=None)
