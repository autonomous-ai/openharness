"""The planner, the CI gate scripts and their tests import only the standard library and their own named modules: no
module under scripts/ takes a standard library name, every workflow and local action runs scripts/ and .github/ only as
`python3 -I <file>`, and CI runs these tests through scripts/tests/run_tests.py, which puts this folder after the
standard library."""
import ast
import bisect
from collections import Counter
import json
import os
from pathlib import Path
import pkgutil
import posixpath
import py_compile
import re
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import textwrap
import unittest
from unittest import mock

from workflow_text import plain

SCRIPTS = Path(__file__).resolve().parents[1]
CI = SCRIPTS.parent / ".github/workflows/ci.yml"
RUNNER = "scripts/tests/run_tests.py"


# The standard library's names the running interpreter may not list: added in 3.10 to 3.14, Windows' own, and removed
# since 3.9.
OTHER_VERSIONS = frozenset({
    "_android_support", "_apple_support", "_ast_unparse", "_colorize", "_frozen_importlib",
    "_frozen_importlib_external", "_gdbm", "_hmac", "_interpchannels", "_interpqueues", "_interpreters",
    "_ios_support", "_opcode_metadata", "_overlapped", "_py_warnings", "_pydatetime", "_pylong", "_pyrepl",
    "_remote_debugging", "_sha2", "_suggestions", "_sysconfig", "_tokenize", "_types", "_typing", "_winapi", "_wmi",
    "_zstd", "annotationlib", "compression", "idlelib", "msvcrt", "nt", "tomllib", "winreg", "winsound",
    "_bootlocale", "_bootsubprocess", "_compression", "_crypt", "_msi", "_peg_parser", "_sha256", "_sha512",
    "_xxinterpchannels", "_xxsubinterpreters", "aifc", "asynchat", "asyncore", "audioop", "binhex", "cgi", "cgitb",
    "chunk", "crypt", "distutils", "formatter", "imghdr", "imp", "lib2to3", "mailcap", "msilib", "nis", "nntplib",
    "ossaudiodev", "parser", "pipes", "smtpd", "sndhdr", "spwd", "sunau", "symbol", "telnetlib", "uu", "xdrlib",
})


def standard_module_names():
    """The standard library's top-level module names, in any version. Python before 3.10 has no list of its own: there
    they are the modules in the running interpreter's own library folders and its built-in ones."""
    if hasattr(sys, "stdlib_module_names"):
        return frozenset(sys.stdlib_module_names) | OTHER_VERSIONS
    library = sysconfig.get_paths()["stdlib"]
    found = pkgutil.iter_modules([library, os.path.join(library, "lib-dynload")])
    return frozenset({module.name for module in found} | set(sys.builtin_module_names)) | OTHER_VERSIONS


# The files Python imports a module from.
IMPORTABLE = (".py", ".pyw", ".pyc", ".pyo", ".so", ".pyd")


class ModuleNameTests(unittest.TestCase):
    def test_no_module_under_scripts_takes_a_standard_library_name(self):
        names = standard_module_names()
        self.assertLessEqual({"json", "math", "os", "unittest"}, names, "the standard library's names were not read")
        taken = [os.path.relpath(os.path.join(folder, entry), SCRIPTS.parent)
                 for folder, folders, files in os.walk(SCRIPTS)
                 for entry in folders + [name for name in files if name.endswith(IMPORTABLE)]
                 if entry.split(".")[0] in names]
        self.assertEqual(taken, [])

    def test_the_standard_library_names_are_those_of_every_version(self):
        # Added in 3.14, added in 3.10 to 3.13 or kept for Windows (past the list before 3.10), removed since 3.9.
        self.assertLessEqual({"annotationlib", "compression", "_colorize", "tomllib", "msvcrt", "winreg", "cgi",
                              "distutils", "_xxinterpchannels"}, standard_module_names())

    def test_the_module_files_are_those_the_runner_refuses(self):
        runner = ast.parse((SCRIPTS / "tests/run_tests.py").read_text())
        refused = next(ast.literal_eval(node.value) for node in runner.body if isinstance(node, ast.Assign)
                       and [target.id for target in node.targets] == ["IMPORTABLE"])
        self.assertEqual(sorted(IMPORTABLE), sorted(refused))


def git(*args, stdin=None):
    """git's output in the repository. CI checks the git index; elsewhere, a copy that is no checkout skips the test."""
    try:
        return subprocess.run(["git", *args], cwd=SCRIPTS.parent, input=stdin, capture_output=True, timeout=60,
                              check=True).stdout
    except (OSError, subprocess.CalledProcessError) as error:
        if os.environ.get("CI"):
            raise AssertionError(f"CI checks the tracked files, and git {args[0]} failed: {error}") from None
        raise unittest.SkipTest(f"the tracked files are not checked: git {args[0]} failed ({error})") from None


def tracked():
    """The repository's tracked paths."""
    return [path for path in git("ls-files", "-z").decode().split("\0") if path]


def tracked_scripts():
    """The Python sources tracked under scripts/ and .github/, as the git index holds them: (path, bytes)."""
    listed = [entry.split("\t", 1) for entry in git("ls-files", "-s", "-z", "--", "scripts", ".github").decode()
              .split("\0") if entry]
    # A submodule's entry names a commit, not a file.
    files = [(path, mode_sha.split()[1]) for mode_sha, path in listed
             if path.lower().endswith((".py", ".pyw")) and not mode_sha.startswith("160000")]
    batch = git("cat-file", "--batch", stdin="".join(f"{sha}\n" for _, sha in files).encode())
    found, start = [], 0
    for path, _ in files:
        # Each object: "<sha> <type> <size>\n<content>\n".
        header = batch.index(b"\n", start)
        size = int(batch[start:header].split()[2])
        found.append((path, batch[header + 1:header + 1 + size]))
        start = header + 2 + size
    return found


def utf_8(data):
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def not_source(files):
    """The paths whose bytes are not UTF-8 text with no NUL byte: only reviewed source is tracked."""
    return [path for path, data in files if b"\0" in data or not utf_8(data)]


COMPILED = (".pyc", ".pyo", ".so", ".pyd")


def compiled(paths):
    """The paths that hold compiled or extension module files: only reviewed source is tracked."""
    return [path for path in paths if "__pycache__" in path.split("/") or path.lower().endswith(COMPILED)]


class TrackedFileTests(unittest.TestCase):
    def test_the_repository_tracks_no_compiled_or_extension_module(self):
        listed = ["scripts/__pycache__/ci-plan.cpython-312.pyc", "scripts/ci-plan.pyc", "scripts/tests/x.PYC",
                  ".github/actions/a/b.pyo", "scripts/x.cpython-312-x86_64-linux-gnu.so", "scripts/x.pyd",
                  "cli/__pycache__/notes.txt", "scripts/ci-plan.py", "docs/so.md", "scripts/tests/test_x.py"]
        self.assertEqual(compiled(listed), listed[:7])
        self.assertEqual(compiled(tracked()), [])

    def test_the_tracked_scripts_are_utf_8_text_with_no_nul_byte(self):
        files = [("scripts/x.py", b"x = 1\n"), ("scripts/tests/test_x.py", "x = '\u00e9'\n".encode()),
                 ("scripts/y.py", "x = '\u00e9'\n".encode("latin-1")), ("scripts/z.pyw", b"x = 1\0\n"),
                 (".github/actions/a/b.py", bytes(range(256)))]
        self.assertEqual(not_source(files), ["scripts/y.py", "scripts/z.pyw", ".github/actions/a/b.py"])
        scripts = dict(tracked_scripts())
        self.assertIn("scripts/ci-plan.py", scripts)
        self.assertIn("scripts/tests/run_tests.py", scripts)
        self.assertEqual(not_source(scripts.items()), [])

    def runner_on(self, paths):
        """The runner's help, run in a folder that holds these paths of scripts/tests/."""
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            for path in paths:
                if path.startswith("scripts/tests/") and path != RUNNER:
                    entry = folder / path[len("scripts/tests/"):]
                    entry.parent.mkdir(parents=True, exist_ok=True)
                    entry.write_text("")
            shutil.copy(SCRIPTS.parent / RUNNER, folder)
            return subprocess.run([sys.executable, "-I", str(folder / "run_tests.py"), "-h"], cwd=folder,
                                  capture_output=True, text=True, timeout=60)

    def test_the_tests_folder_tracks_only_its_own_named_modules(self):
        run = self.runner_on(["scripts/tests/test_x.py", "scripts/tests/desktop_vm_fixture.py", RUNNER,
                              "scripts/tests/pmchat.test.mjs", "scripts/tests/json.py", "scripts/tests/x.so",
                              "scripts/tests/test_y/__init__.py", "scripts/tests/fixtures/data.json", "scripts/x.py"])
        self.assertEqual(run.returncode, 1, run.stdout)
        self.assertIn("fixtures, json.py, test_y, x.so", run.stderr)
        run = self.runner_on(tracked())
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("usage:", run.stdout)


class Flow(str):
    """A flow collection, [...] or {...}, kept as its text."""


class Key(str):
    """A mapping's key, which knows its line."""

    def __new__(cls, text, line):
        key = super().__new__(cls, text)
        key.line = line
        return key


ESCAPES = {"0": "\0", "a": "\a", "b": "\b", "t": "\t", "\t": "\t", "n": "\n", "v": "\v", "f": "\f", "r": "\r",
           "e": "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", "N": "\x85", "_": "\xa0", "L": "\u2028",
           "P": "\u2029"}
QUOTED = {"'": re.compile(r"'((?:[^']|'')*)'"), '"': re.compile(r'"((?:[^"\\]|\\[\s\S])*)"')}
# A quoted scalar's line breaks fold to a space, or to one line break fewer than its empty lines; a double-quoted one's
# escapes, an escaped line break among them, are read too.
BREAK = r"[ \t]*\n[ \t]*(?:\n[ \t]*)*"
ESCAPE = r"\\(?:\n[ \t]*|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)"
FOLDS = {"'": re.compile(BREAK), '"': re.compile(f"{ESCAPE}|{BREAK}")}


def read_yaml(source):
    """A workflow's or an action's YAML: block mappings (dicts keyed by Key), sequences (lists), scalars (str) and flow
    collections (Flow). Raises ValueError for what it does not read: indenting tabs, anchors, aliases, tags, complex
    keys, a second document and line breaks but \\n."""
    if re.search("[\x85\u2028\u2029]", source):
        raise ValueError("a line break it does not read")
    lines = source.split("\n")
    offsets = [0]
    for line in lines:
        offsets.append(offsets[-1] + len(line) + 1)

    def fail(number, why):
        raise ValueError(f"line {number + 1}: {why}")

    def indent(number):
        if lines[number].lstrip(" ").startswith("\t"):
            fail(number, "a tab indents it")
        return len(lines[number]) - len(lines[number].lstrip(" "))

    def significant(number):
        while number < len(lines) and (not lines[number].strip() or lines[number].lstrip().startswith("#")):
            number += 1
        return number

    def item(number, column):
        rest = lines[number][column:]
        return rest == "-" or rest.startswith(("- ", "-\t"))

    def key(number, column):
        """The key at the column and the column its value starts at, or None."""
        rest = lines[number][column:]
        if rest[:1] in QUOTED:
            name, (end, after) = quoted(number, column)
            match = end == number and re.match(r"[ \t]*:(?=[ \t]|$)", lines[number][after:])
            return match and (Key(name, number), after + match.end())
        match = re.match(r"([^\s#'\"{}\[\],&*!|>%@`?][^#]*?)[ \t]*:(?=[ \t]|$)", rest)
        return match and (Key(match.group(1), number), column + match.end())

    def node(number, column, parent):
        if item(number, column):
            return sequence(number, column)
        if key(number, column):
            return mapping(number, column)
        return scalar(number, column, parent)

    def sequence(number, column):
        found = []
        while True:
            body = lines[number][column + 1:].lstrip(" \t")
            if not body or body.startswith("#"):
                entry, number = below(number, column, False)
            else:
                entry, number = node(number, len(lines[number]) - len(body), column)
            found.append(entry)
            number = significant(number)
            if number < len(lines) and indent(number) > column:
                fail(number, "indented more than the sequence before it")
            if number >= len(lines) or indent(number) < column or not item(number, column):
                return found, number

    def mapping(number, column):
        found = {}
        while True:
            entry = key(number, column)
            if not entry:
                fail(number, "not a key")
            name, start = entry
            if name in found:
                fail(number, f"{name} again")
            body = lines[number][start:].lstrip(" \t")
            if not body or body.startswith("#"):
                found[name], number = below(number, column, True)
            else:
                found[name], number = scalar(number, len(lines[number]) - len(body), column)
            number = significant(number)
            if number < len(lines) and indent(number) > column:
                fail(number, "indented more than the mapping before it")
            if number >= len(lines) or indent(number) < column or item(number, column):
                return found, number

    def below(number, column, compact):
        """The block node on the lines below a key or an item at the column (compact: a key, whose sequence may start
        at its own column), or nothing."""
        following = significant(number + 1)
        if following < len(lines):
            depth = indent(following)
            if depth > column or (compact and depth == column and item(following, depth)):
                return node(following, depth, column)
        return None, number + 1

    def scalar(number, start, parent):
        """The scalar or flow collection from the column start, whose lines go on while indented past parent."""
        body = lines[number][start:]
        if body[0] in "|>":
            return block(number, body, parent)
        if body[0] in QUOTED:
            found, (end, after) = quoted(number, start)
            close(end, after)
            return found, end + 1
        if body[0] in "[{":
            return flow(number, start)
        if body[0] in "&*!%@`" or body.startswith(("? ", ": ")):
            fail(number, f"{body[0]} is not read here")
        parts, following = [body], number + 1
        while following < len(lines) and not (lines[following].strip() and (
                indent(following) <= parent or lines[following].lstrip().startswith("#"))):
            parts.append(lines[following])
            following += 1
        parts = [re.split(r"[ \t]#", part, maxsplit=1)[0].strip() for part in parts]
        return re.sub(r"\n(\n*)", lambda match: match.group(1) or " ", "\n".join(parts).rstrip("\n")), following

    def close(number, column):
        rest = lines[number][column:].strip()
        if rest and not rest.startswith("#"):
            fail(number, f"{rest} follows a value")

    def block(number, header, parent):
        match = re.fullmatch(r"([|>])([1-9][+-]?|[+-][1-9]?)?[ \t]*(?:#.*)?", header)
        if not match:
            fail(number, "not a block scalar's header")
        explicit = re.sub(r"[+-]", "", match.group(2) or "")
        depth = parent + int(explicit) if explicit else None
        found, following = [], number + 1
        while following < len(lines):
            line = lines[following]
            spaces = len(line) - len(line.lstrip(" "))
            if line.strip() and depth is None:
                if spaces <= parent:
                    break
                depth = spaces
            if line.strip() and spaces < depth:
                if spaces > parent:
                    fail(following, "indented less than its block scalar")
                break
            found.append(line[depth or 0:] if line.strip() else "")
            following += 1
        kept = 0
        while found and not found[-1]:
            found.pop()
            kept += 1
        text, previous, empty = "", None, 0
        for line in found:
            if not line:
                empty += 1
                continue
            # A folded block joins two lines, neither indented further, with a space, or with its empty lines between.
            folds = match.group(1) == ">" and previous is not None and previous[0] not in " \t" and line[0] not in " \t"
            text += (("\n" * empty or " ") if folds else "\n" * (empty + (previous is not None))) + line
            previous, empty = line, 0
        # Chomping: - drops the final line breaks, + keeps them all, and no indicator keeps one.
        chomp = re.sub(r"[1-9]", "", match.group(2) or "")
        return text + {"-": "", "+": "\n" * (bool(found) + kept)}.get(chomp, "\n" * bool(found)), following

    def quoted(number, start):
        """A quoted scalar from the column start: its value, and the line and column after its closing quote."""
        offset = offsets[number] + start
        quote = source[offset]
        match = QUOTED[quote].match(source, offset)
        if not match:
            fail(number, "a quoted value that does not end")

        def fold(part):
            text = part.group()
            if text[0] != "\\":
                return "\n" * (text.count("\n") - 1) or " "
            escape = text[1:]
            if escape[0] == "\n":
                return ""
            if escape[0] in "xuU" and len(escape) > 1:
                return chr(int(escape[1:], 16))
            if escape not in ESCAPES:
                fail(number, f"an escape it does not read: \\{escape}")
            return ESCAPES[escape]

        found = FOLDS[quote].sub(fold, match.group(1))
        end = bisect.bisect_right(offsets, match.end()) - 1
        return found.replace("''", "'") if quote == "'" else found, (end, match.end() - offsets[end])

    def flow(number, start):
        depth, column, first, quote = 0, start, number, None
        while number < len(lines):
            line = lines[number]
            while column < len(line):
                char = line[column]
                if quote:
                    if char == "\\" and quote == '"':
                        column += 1
                    elif char == quote:
                        quote = None
                elif char in QUOTED:
                    quote = char
                elif char in "[{":
                    depth += 1
                elif char in "]}":
                    depth -= 1
                    if not depth:
                        close(number, column + 1)
                        return Flow(source[offsets[first] + start:offsets[number] + column + 1]), number + 1
                elif char == "#" and line[column - 1:column] in ("", " ", "\t"):
                    break
                column += 1
            number, column = number + 1, 0
        fail(first, "a flow collection that does not end")

    first = significant(0)
    if first < len(lines) and lines[first].rstrip() == "---":
        first = significant(first + 1)
    if first >= len(lines):
        return {}
    if indent(first):
        fail(first, "the document does not start at the first column")
    tree, end = node(first, 0, -1)
    if significant(end) < len(lines):
        fail(significant(end), "follows the document")
    return tree


# The folders whose Python the workflows and local actions run only as `python3 -I <file>`: scripts/, .github/ with
# the local actions' own, and the one script of another folder that loads scripts/ by path.
GUARDED = ("scripts", ".github", "desktop/scripts/build-macos-variants.py")
# Harness OS is no longer maintained (AGENTS.md): its workflows are not checked. Each is named, so the list only
# shrinks.
UNMAINTAINED = frozenset({
    "os.yml", "os-arm-boot.yml", "os-arm-session.yml", "os-asahi-image.yml", "os-asahi-media.yml", "os-compression.yml",
    "os-fedora-package.yml", "os-footprint.yml", "os-hardware.yml", "os-input.yml", "os-local-ai.yml", "os-memory.yml",
    "os-nvidia.yml", "os-publish-update.yml", "os-runtime.yml", "os-runtime-updates.yml", "os-t2.yml",
    "os-t2-firmware.yml", "os-t2-update.yml",
})
# What CI runs as `python -I -c`, reviewed here: windows.yml's list of the planner's Windows specs, read from the
# planner's source.
PROGRAMS = ("import atexit, importlib.util as u, shutil, sys, tempfile; sys.pycache_prefix = tempfile.mkdtemp(); "
            "sys.dont_write_bytecode = True; atexit.register(shutil.rmtree, sys.pycache_prefix, True); "
            "s = u.spec_from_file_location('ci_plan', sys.argv[1]); m = u.module_from_spec(s); "
            "s.loader.exec_module(m); print('\\n'.join(n for n in (p[4:] if p.startswith('cli/') else '../' + p "
            "for p in m.WINDOWS_SPECS) if n not in sys.argv[2].split()))",)
PYTHON = re.compile(r"(?<![\w-])(?:python[0-9.]*t?|pypy[0-9.]*)(?![\w-])", re.I)
# The other commands that run Python, none of them as `python3 -I <file>`, by name or path.
LAUNCHER = re.compile(r"(?:.*[/\\])?(?:py\.test|pytest|py|coverage|uvx|uv|pipx|tox|nox)(?:\.exe)?")
# What may come before a command's own word: an assignment, the shell's reserved words, and the commands that run the
# rest of the line, each with its options that take the next word as their value and the number of its own arguments
# that come before the command.
ASSIGNMENT = re.compile(r"\w+=")
RESERVED = ("!", "{", "if", "then", "elif", "else", "while", "until", "do")
PREFIXES = {
    "env": (("-u", "--unset", "-C", "--chdir"), 0),
    "sudo": (("-u", "--user", "-g", "--group", "-h", "--host", "-C", "--close-from", "-D", "--chdir", "-p", "--prompt",
              "-r", "--role", "-t", "--type", "-T", "--command-timeout", "-U", "--other-user"), 0),
    "exec": (("-a",), 0),
    "time": (("-f", "--format", "-o", "--output"), 0),
    "xargs": (("-a", "--arg-file", "-d", "--delimiter", "-E", "-I", "-L", "-n", "--max-args", "-P", "--max-procs", "-s",
               "--max-chars", "--process-slot-var"), 0),
    "timeout": (("-s", "--signal", "-k", "--kill-after"), 1),
    "nice": (("-n", "--adjustment"), 0),
    "nohup": ((), 0),
    "command": ((), 0),
    "stdbuf": (("-i", "--input", "-o", "--output", "-e", "--error"), 0),
    "ionice": (("-c", "--class", "-n", "--classdata", "-p", "--pid", "-P", "--pgid", "-u", "--uid"), 0),
}
# A word that names the interpreter, and its options that take the next word as their value.
INTERPRETER = re.compile(r"(?:.*[/\\])?(?:python[0-9.]*t?|pypy[0-9.]*|py)(?:\.exe)?", re.I)
VALUED = ("-X", "-W", "--check-hash-based-pycs")
# A module under scripts/, as an interpreter's -m names it.
MODULE = re.compile(r"scripts(?:\.\w+)+", re.I)
# A run key, in block or flow style.
RUN_KEY = re.compile(r"""^(?:[ \t]*-)*[ \t]*["']?run["']?[ \t]*:(?:[ \t]|$)|[{,][ \t]*["']?run["']?[ \t]*:""")
# After a change of folder, a relative path may start anywhere.
MOVES = re.compile(r"(?<![\w-])(?:cd|pushd|popd|chdir|Set-Location|Push-Location|Pop-Location)(?![\w-])")
# A shell word, its quotes and escapes included (an unclosed quote runs to the line's end), or an operator.
WORD = re.compile(r"""(?:[^\s'"\\;&|()`]|\\.|'[^']*'|"(?:[^"\\]|\\.)*")+|['"].*|(?P<operator>[;&|()`]+)""")
PATH = re.compile(r"""[^\s'"`;&|()<>=,@]+""")
# A command inside a quoted word: it runs before the command the word is given to.
SUBSTITUTION = re.compile(r"\$\(|`")
# What a step's expressions and variables name: the checkout's root, the action's own folder, or somewhere unknown.
ROOT, ACTION, UNKNOWN = "\0root", "\0action", "\0unknown"
EXPRESSION = re.compile(r"\$\{\{(.*?)\}\}", re.S)
VARIABLE = re.compile(r"\$\{(\w+)\}|\$env:(\w+)|\$(\w+)|%(\w+)%")
# What a path the check resolves holds none of: shell syntax, or an expression or variable it could not read. In
# PowerShell and cmd a backslash separates folders.
UNRESOLVED = re.compile(r"[\\*?\[\]{}$]|" + re.escape(UNKNOWN))
UNRESOLVED_ON_WINDOWS = re.compile(r"[*?\[\]{}$]|" + re.escape(UNKNOWN))
WINDOWS_SHELLS = ("pwsh", "powershell", "cmd")
# What a program (-c) the check reads holds none of: an expression or variable it could not read. Its brackets, braces
# and backslashes are Python's.
UNREAD = re.compile(r"\$|" + re.escape(UNKNOWN))


def expand(text, env, action):
    """The text with ROOT for what names the checkout's root, ACTION for the action's own folder, and UNKNOWN for any
    other expression or variable; a variable of the step's env that holds the root or the action's folder is that."""
    def expression(match):
        name = re.sub(r"\s", "", match.group(1))
        return {"github.workspace": ROOT, "github.action_path": ACTION if action else UNKNOWN}.get(name, UNKNOWN)

    def variable(match):
        name = next(group for group in match.groups() if group)
        if name == "GITHUB_WORKSPACE":
            return ROOT
        if name == "GITHUB_ACTION_PATH":
            return ACTION if action else UNKNOWN
        held = EXPRESSION.sub(expression, str(env.get(name) or "")).strip()
        return held if held in (ROOT, ACTION) else UNKNOWN

    return VARIABLE.sub(variable, EXPRESSION.sub(expression, text))


def unquoted(text):
    return re.sub(r"""['"]""", "", text)


def place(word, folder, action):
    """Where a path a step names is, from the repository's root; None if it may start anywhere (folder None: the step's
    folder is unknown, or the step changes folder)."""
    word = word.replace("\\", "/")
    if word.startswith(ROOT):
        path = word[len(ROOT):].lstrip("/")
    elif word.startswith(ACTION):
        path = posixpath.join(action, word[len(ACTION):].lstrip("/"))
    elif folder is None or word.startswith(("/", "~")):
        return None
    else:
        path = posixpath.join(folder, word)
    path = posixpath.normpath(path)
    return None if "\0" in path or "$" in path or path == ".." or path.startswith("../") else path


def within(path, folder):
    # In any letter case: a runner's file system may not tell them apart.
    path = path and path.lower()
    return path is not None and (path == folder or path.startswith(folder + "/"))


def guarded(path):
    return any(within(path, folder) for folder in GUARDED)


def reaches(text, folder, action, moved):
    """Whether a step may name a GUARDED folder: its folder is in one or unknown, or it names a path into one, a path
    or a module name rooted at scripts, or a path through a folder of their names from somewhere unknown (moved: the
    step changes folder)."""
    if folder is None or guarded(folder):
        return True
    for word in PATH.findall(unquoted(text)):
        path = place(word, None if moved else folder, action)
        word = word.replace("\\", "/").lower()
        parts = word.split("/")
        if guarded(path) or re.match(r"scripts(?:[./]|$)", word) or (
                path is None and ("scripts" in parts or ".github" in parts)):
            return True
    return False


def names_a_script(text, folder, action):
    """Whether the text names a .py file that may be in a GUARDED folder."""
    paths = [place(word, folder, action) for word in PATH.findall(unquoted(text)) if word.lower().endswith(".py")]
    return any(path is None or guarded(path) for path in paths)


def commands(line):
    """A shell line's simple commands, comments included: lists of words, their quotes and escapes kept."""
    found = [[]]
    for match in WORD.finditer(line):
        if match.group("operator"):
            found.append([])
        else:
            found[-1].append(match.group())
    return [command for command in found if command]


def target(command):
    """What the interpreter a command starts runs, as written: ("file", its path), ("-c", the program) or ("-m", the
    module); None when it runs its input (-) or nothing."""
    words = [unquoted(word) for word in command]
    start = next((index for index, word in enumerate(words) if INTERPRETER.fullmatch(word)), None)
    rest = iter(words[start + 1:] if start is not None else [])
    for word in rest:
        if word == "--":
            after = next(rest, None)
            return None if after is None else ("file", after)
        if word == "-":
            return None
        if word.startswith(("-c", "-m")):
            value = word[2:] or next(rest, None)
            return None if value is None else (word[:2], value)
        if word in VALUED:
            next(rest, None)
        elif not word.startswith("-"):
            return "file", word
    return None


def launched(command):
    """The arguments of the Python launcher a command starts, or None when it starts none. The launcher is the command's
    own word: its first after assignments, the shell's reserved words and the commands that run the rest of the line,
    with their options, the options' values and their own arguments. `command -v` or `-V` only describes the command."""
    words = [unquoted(word) for word in command]
    prefix, valued, arguments = None, (), 0
    rest = iter(enumerate(words))
    for index, word in rest:
        if prefix and word == "--":
            prefix = None
        elif prefix and word.startswith("-") and word != "-":
            if prefix == "command" and not word.startswith("--") and set(word[1:]) & {"v", "V"}:
                return None
            if takes_value(word, valued):
                next(rest, None)
        elif arguments:
            arguments -= 1
            prefix = None
        elif word in PREFIXES:
            prefix, (valued, arguments) = word, PREFIXES[word]
        elif not (word in RESERVED or ASSIGNMENT.match(word)):
            return words[index + 1:] if LAUNCHER.fullmatch(word) else None
    return None


def takes_value(option, valued):
    """Whether an option leaves its value (one of valued) to the next word: a long option written without `=`, or a
    group of short options whose last one takes a value."""
    if option.startswith("--"):
        return option in valued
    for position, letter in enumerate(option[1:], 1):
        if "-" + letter in valued:
            return position == len(option) - 1
    return False


def starts_python(command):
    """Whether a command runs Python: a word names the interpreter, or it starts a launcher."""
    return any(PYTHON.search(word) for word in command) or launched(command) is not None


def unresolved(command, unresolvable):
    """Whether a command runs Python the check cannot read: the file or module its interpreter runs, its program (but
    not the program's data arguments), or any argument of a launcher holds what it cannot resolve (unresolvable)."""
    ran = target(command)
    if ran and (UNREAD if ran[0] == "-c" else unresolvable).search(ran[1]):
        return True
    return any(unresolvable.search(word) for word in launched(command) or [])


def names_a_module(command):
    return any(MODULE.fullmatch(unquoted(word)) for word in command)


def isolated(command, folder, action, unresolvable):
    """`python3 -I <file>`, the file a plain path in a GUARDED folder and, in scripts/tests/, the runner, or
    `python3 -I -c` with a program of PROGRAMS; and no command in its other words."""
    if command[0] not in ("python3", "python") or command[1:2] != ["-I"] or len(command) < 3:
        return False
    if command[2] == "-c":
        program = command[3] if len(command) > 3 else ""
        allowed = program[:1] in ("'", '"') and program[-1:] == program[:1] and program[1:-1] in PROGRAMS
        rest = command[4:]
    else:
        path = place(unquoted(command[2]), folder, action)
        allowed = (not unresolvable.search(unquoted(command[2])) and guarded(path) and path.endswith(".py")
                   and (path == RUNNER or not within(path, "scripts/tests")))
        rest = command[3:]
    return allowed and not any(SUBSTITUTION.search(word) for word in rest)


def entries(value):
    """A mapping's entries; an expression or a flow collection in its place is one entry, its text."""
    return dict(value) if isinstance(value, dict) else {"": value} if value else {}


def defaults(node, read):
    """A workflow's or a job's defaults.run; read gets its key's line."""
    found = node.get("defaults") or {}
    if not isinstance(found, dict) or not isinstance(found.get("run") or {}, dict):
        raise ValueError(f"defaults it does not read: {found}")
    read.update(key.line for key in found if key == "run")
    return found.get("run") or {}


def runs_python(text):
    return any(starts_python(command) for line in text.split("\n") for command in commands(line))


def check(step, settings, env, action):
    """Whether a step reaches a GUARDED folder, what in it runs Python there other than as `python3 -I <file>`, and the
    files it runs that way. What it runs that the check cannot resolve (unresolved) may be in one. Each line counts
    alone: a command a line continues is checked from its own line on."""
    if "run" not in step:
        return False, [], set()
    env = {**env, **entries(step.get("env"))}
    values = {name: expand(str(value or ""), env, action) for name, value in env.items()}
    folder = place(expand(str(step.get("working-directory") or settings.get("working-directory") or "."), env, action),
                   ".", action)
    run = str(step["run"] or "")
    script = expand(run, env, action)
    moved = bool(MOVES.search(script))
    shell = str(step.get("shell") or settings.get("shell") or "")
    unresolvable = UNRESOLVED_ON_WINDOWS if (shell.split() or [""])[0] in WINDOWS_SHELLS else UNRESOLVED
    unread = any(unresolved(command, unresolvable)
                 for line in [*script.split("\n"), *values.values()] for command in commands(line))
    if not unread and not reaches("\n".join([script, *values.values()]), folder, action, moved):
        return False, [], set()
    if moved:
        folder = None
    found = [f"{name}: {env[name]}" for name, value in values.items()
             if runs_python(value) or names_a_script(value, folder, action)]
    if runs_python(shell):
        return True, found + [f"shell: {shell}"], set()
    files = set()
    for line in run.split("\n"):
        line_commands = commands(expand(line, env, action))
        accepted = [command for command in line_commands if isolated(command, folder, action, unresolvable)]
        files.update(place(unquoted(command[2]), folder, action) for command in accepted if command[2] != "-c")
        if any(command not in accepted
               and (starts_python(command) or names_a_script(" ".join(command), folder, action)
                    or names_a_module(command))
               for command in line_commands):
            found.append(line.strip())
    return True, found, files


def checked_steps(source, action=None):
    """Each step of a workflow, or of a local action (action: its folder from the repository's root): (job, whether it
    reaches a GUARDED folder, what in it runs Python there other than as `python3 -I <file>`, the files it runs that
    way). Raises ValueError for a run key of the file it did not read."""
    source = plain(source)
    tree = read_yaml(source)
    if not isinstance(tree, dict):
        raise ValueError("no mapping")
    read = set()
    if action:
        runs = tree.get("runs") or {}
        jobs, top, env = {"runs": {"steps": runs.get("steps") if isinstance(runs, dict) else runs}}, {}, {}
    else:
        jobs, top, env = tree.get("jobs"), defaults(tree, read), entries(tree.get("env"))
    if not isinstance(jobs, dict):
        raise ValueError("no jobs it reads")
    found = []
    for job, body in jobs.items():
        steps = (body.get("steps") or []) if isinstance(body, dict) else None
        if not isinstance(steps, list):
            raise ValueError(f"{job}'s steps are not read")
        settings = {**top, **defaults(body, read)}
        for step in steps:
            if not isinstance(step, dict):
                raise ValueError(f"a step of {job} is not read: {step}")
            read.update(key.line for key in step if key == "run")
            found.append((job, *check(step, settings, {**env, **entries(body.get("env"))}, action)))
    keys = {number for number, line in enumerate(source.split("\n"))
            if not line.lstrip().startswith("#") and RUN_KEY.search(line)}
    if keys - read:
        raise ValueError(f"no step reads the run keys on lines {sorted(number + 1 for number in keys - read)}")
    return found


def unisolated(source, action=None):
    """What runs Python in a GUARDED folder other than as `python3 -I <file>`: (job, its line or setting)."""
    return [(job, problem) for job, _, problems, _ in checked_steps(source, action) for problem in problems]


def called(paths):
    """These workflows and local actions and every local one they call, at any depth: {path from the repository's
    root: the action's folder, or None for a workflow}. Each path once, as written: where the file system tells letter
    case apart, two names that differ only in it are two files."""
    found, waiting = {}, list(paths.items())
    while waiting:
        path, action = waiting.pop()
        if path in found:
            continue
        found[path] = action
        tree = read_yaml(plain((SCRIPTS.parent / path).read_text()))
        jobs = [tree["runs"]] if action else tree["jobs"].values()
        for job in jobs:
            for uses in [job.get("uses"), *(step.get("uses") for step in job.get("steps") or [])]:
                if not str(uses).startswith("./"):
                    continue
                uses = posixpath.normpath(uses)
                if uses.endswith((".yml", ".yaml")):
                    waiting.append((uses, None))
                else:
                    files = [f"{uses}/{name}" for name in ("action.yml", "action.yaml")]
                    waiting.append((next(file for file in files if (SCRIPTS.parent / file).is_file()), uses))
    return found


def workflows():
    """Every workflow but the unmaintained ones, every action under .github/actions at any depth, and every local
    workflow or action they call: {path from the repository's root: the action's folder, or None for a workflow}.
    File names compare in any letter case."""
    root = SCRIPTS.parent
    found = {f".github/workflows/{path.name}": None for path in sorted((root / ".github/workflows").iterdir())
             if path.suffix.lower() in (".yml", ".yaml") and path.name not in UNMAINTAINED}
    found.update({path.relative_to(root).as_posix(): path.parent.relative_to(root).as_posix()
                  for path in sorted((root / ".github/actions").rglob("*"))
                  if path.name.lower() in ("action.yml", "action.yaml") and path.is_file()})
    return called(found)


def isolated_scripts():
    """The files the checked workflows and local actions run as `python3 -I <file>`, from the repository's root."""
    return sorted({file for path, action in workflows().items()
                   for *_, files in checked_steps((SCRIPTS.parent / path).read_text(), action) for file in files})


class WorkflowTests(unittest.TestCase):
    def test_ci_runs_scripts_isolated_and_their_tests_through_the_runner(self):
        checked = checked_steps(CI.read_text())
        reaching = {job for job, reached, _, _ in checked if reached}
        self.assertLessEqual({"plan", "process-checks", "required", "cross-read-scan", "desktop-tests"}, reaching)
        self.assertEqual([(job, problem) for job, _, problems, _ in checked for problem in problems], [])

    def test_every_workflow_and_action_runs_scripts_isolated(self):
        checked = workflows()
        self.assertLessEqual({".github/workflows/release-desktop.yml", ".github/workflows/production-be-build.yaml",
                              ".github/actions/setup-gcloud/action.yml"}, set(checked))
        self.assertNotIn(".github/workflows/os.yml", checked)
        # What any checked workflow or action calls is never skipped.
        self.assertLessEqual({".github/workflows/windows.yml", ".github/actions/desktop-flutter/action.yml"},
                             set(called({".github/workflows/ci.yml": None})))
        for path, action in checked.items():
            with self.subTest(path=path):
                self.assertEqual(unisolated((SCRIPTS.parent / path).read_text(), action), [])

    def test_each_skipped_workflow_is_named_and_still_there(self):
        # A name added to the list is an edit here too.
        self.assertLessEqual(len(UNMAINTAINED), 19)
        for name in UNMAINTAINED:
            with self.subTest(name=name):
                self.assertTrue((SCRIPTS.parent / ".github/workflows" / name).is_file())

    def test_every_workflow_but_the_named_ones_and_every_local_action_they_reach_is_checked(self):
        step = "jobs:\n  a:\n    steps:\n      - run: echo\n"
        action = "runs:\n  using: composite\n  steps:\n    - shell: bash\n      run: echo\n"
        files = {
            ".github/workflows/ci.yml": "jobs:\n  os:\n    uses: ./.github/workflows/os-runtime.yml\n"
                                        "  tools:\n    steps:\n      - uses: ./tools/act\n",
            ".github/workflows/os.yml": step,
            ".github/workflows/os-runtime.yml": step,
            ".github/workflows/osv-scanner.yml": step,
            ".github/actions/a/action.yml": action,
            ".github/actions/a/notes.yml": "notes: none\n",
            ".github/actions/group/b/action.yaml": action,
            ".github/actions/c/ACTION.YML": action,
            "tools/act/action.yml": action,
        }
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for path, text in files.items():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(text)
            with mock.patch.object(sys.modules[__name__], "SCRIPTS", root / "scripts"):
                checked = workflows()
        self.assertEqual(checked, {
            ".github/workflows/ci.yml": None,
            ".github/workflows/os-runtime.yml": None,
            ".github/workflows/osv-scanner.yml": None,
            ".github/actions/a/action.yml": ".github/actions/a",
            ".github/actions/c/ACTION.YML": ".github/actions/c",
            ".github/actions/group/b/action.yaml": ".github/actions/group/b",
            "tools/act/action.yml": "tools/act",
        })

    def test_two_workflows_whose_names_differ_only_in_letter_case_are_both_checked(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            folder = root / ".github/workflows"
            folder.mkdir(parents=True)
            (root / ".github/actions").mkdir()
            for name in ("Release.yml", "release.yml"):
                (folder / name).write_text("jobs:\n  a:\n    steps:\n      - run: echo\n")
            if len(list(folder.iterdir())) < 2:
                self.skipTest("this file system holds one file for names that differ only in letter case")
            with mock.patch.object(sys.modules[__name__], "SCRIPTS", root / "scripts"):
                checked = workflows()
        self.assertEqual(checked, {".github/workflows/Release.yml": None, ".github/workflows/release.yml": None})

    def test_a_script_anywhere_under_github_runs_isolated(self):
        workflow = textwrap.dedent("""\
            jobs:
              gate:
                steps:
                  - run: python3 .github/scripts/gate.py
                  - run: python3 -I .github/scripts/gate.py
                  - working-directory: .github/scripts
                    run: python3 gate.py
            """)
        self.assertEqual(unisolated(workflow), [("gate", "python3 .github/scripts/gate.py"),
                                                ("gate", "python3 gate.py")])

    def test_a_step_that_runs_scripts_any_other_way_is_found(self):
        workflow = textwrap.dedent("""\
            jobs:
              gate:
                runs-on: ubuntu-latest
                steps:
                  - name: Isolated, with long options and their values
                    run: python3 -I scripts/ci-plan.py --scope "$CI_SCOPE" --e2e-files="$E2E" --output "$OUT"
                  - name: A new gate script
                    run: python3 scripts/gate.py
                  - run: python3 -m unittest discover -s scripts/tests -p 'test_*.py' -v
                  - name: A program
                    working-directory: scripts/tests
                    run: >-
                      python3 -I -c 'import unittest;
                      unittest.main(module="test_ci_plan")'
                  - name: A test file
                    run: python3 -I scripts/tests/test_ci_plan.py
                  - name: Through the runner, and in the same step another component's tests
                    run: |
                      python3 -I scripts/tests/run_tests.py discover -s scripts/tests -p 'test_*.py' -v
                      python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v
                  - name: Packages named after Python, and another component's scripts
                    run: |
                      sudo bash scripts/apt-install.sh xvfb python3-dbus python3-gi
                      python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v
              tools:
                defaults:
                  run:
                    working-directory: scripts
                steps:
                  - run: python3 gate.py
                  - run: python3 -I "$GITHUB_WORKSPACE/scripts/gate.py" && python3 "$GITHUB_WORKSPACE/scripts/gate.py"
              interpreters:
                steps:
                  - run: python3.12 scripts/gate.py
                  - run: |
                      "python3" scripts/gate.py
                  - run: $(command -v python3) scripts/gate.py
                  - run: /usr/bin/python3 -I scripts/gate.py
                  - shell: python
                    run: |
                      import runpy
                      runpy.run_path("scripts/gate.py")
                  - run: scripts/gate.py --verify
                  - run: ./scripts/gate.py
                  - run: '"${{ github.workspace }}/scripts/gate.py"'
              reach:
                steps:
                  - run: cd scripts && python3 -I gate.py
                  - run: python3 -I -c "import runpy; runpy.run_path('scripts/gate.py')"
                  - run: |
                      python3 - <<'PY'
                      import runpy
                      runpy.run_path('scripts/gate.py')
                      PY
                  - env:
                      GATE: scripts/gate.py
                    run: python3 -I "$GATE"
                  - env:
                      PY: python3
                    run: $PY -I scripts/gate.py
                  - run: python3 -I scripts/gate.py "$(python3 scripts/other.py)"
                  - run: |
                      echo gate # the gate \\
                      python3 scripts/gate.py
                  - run: |
                      python3 -I scripts/gate.py \\
                        --verify
                  - working-directory: cli
                    run: cd .. && python3 scripts/gate.py
                  - run: |
                      echo 'the gate
                      # runs' ; python3 scripts/gate.py
              folders:
                defaults:
                  run:
                    working-directory: "scripts"  # the gate's
                steps:
                  - run: python3 gate.py
                  - working-directory: '${{ github.workspace }}/scripts'  # the gate's
                    run: python3 gate.py
             # a comment out of line
              indented:  # a job whose header has a comment
                  steps:
                  -   run: python3 scripts/gate.py
               # another
                  -   run: python3 -I scripts/gate.py
              compact:
                steps:
                - run: python3 scripts/gate.py
              modules:
                steps:
                  - run: python3 -m unittest scripts.tests.test_ci_plan
                  - run: python3 -m scripts.tests.x
                  - shell: pwsh
                    run: Python -m scripts.gate
                  - run: python3.13t -m scripts.gate
                  - run: python3t -m scripts.gate
                  - run: pypy3 -m scripts.gate
                  - run: graalpy -m scripts.gate
              letters:
                steps:
                  - run: python3 SCRIPTS\\gate.py
                  - working-directory: Scripts
                    run: python3 gate.py
                  - run: python3 -m Scripts.gate
                  - run: scripts/GATE.PY --verify
            """)
        self.assertEqual(unisolated(workflow), [
            ("gate", "python3 scripts/gate.py"),
            ("gate", "python3 -m unittest discover -s scripts/tests -p 'test_*.py' -v"),
            ("gate", "python3 -I -c 'import unittest; unittest.main(module=\"test_ci_plan\")'"),
            ("gate", "python3 -I scripts/tests/test_ci_plan.py"),
            ("gate", "python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v"),
            ("gate", "python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v"),
            ("tools", "python3 gate.py"),
            ("tools", 'python3 -I "$GITHUB_WORKSPACE/scripts/gate.py" && python3 "$GITHUB_WORKSPACE/scripts/gate.py"'),
            ("interpreters", "python3.12 scripts/gate.py"),
            ("interpreters", '"python3" scripts/gate.py'),
            ("interpreters", "$(command -v python3) scripts/gate.py"),
            ("interpreters", "/usr/bin/python3 -I scripts/gate.py"),
            ("interpreters", "shell: python"),
            ("interpreters", "scripts/gate.py --verify"),
            ("interpreters", "./scripts/gate.py"),
            ("interpreters", '"${{ github.workspace }}/scripts/gate.py"'),
            ("reach", "cd scripts && python3 -I gate.py"),
            ("reach", "python3 -I -c \"import runpy; runpy.run_path('scripts/gate.py')\""),
            ("reach", "python3 - <<'PY'"),
            ("reach", "runpy.run_path('scripts/gate.py')"),
            ("reach", "GATE: scripts/gate.py"),
            ("reach", 'python3 -I "$GATE"'),
            ("reach", "PY: python3"),
            ("reach", "$PY -I scripts/gate.py"),
            ("reach", 'python3 -I scripts/gate.py "$(python3 scripts/other.py)"'),
            ("reach", "python3 scripts/gate.py"),
            ("reach", "cd .. && python3 scripts/gate.py"),
            ("reach", "# runs' ; python3 scripts/gate.py"),
            ("folders", "python3 gate.py"),
            ("folders", "python3 gate.py"),
            ("indented", "python3 scripts/gate.py"),
            ("compact", "python3 scripts/gate.py"),
            ("modules", "python3 -m unittest scripts.tests.test_ci_plan"),
            ("modules", "python3 -m scripts.tests.x"),
            ("modules", "Python -m scripts.gate"),
            ("modules", "python3.13t -m scripts.gate"),
            ("modules", "python3t -m scripts.gate"),
            ("modules", "pypy3 -m scripts.gate"),
            ("modules", "graalpy -m scripts.gate"),
            ("letters", "python3 SCRIPTS\\gate.py"),
            ("letters", "python3 gate.py"),
            ("letters", "python3 -m Scripts.gate"),
            ("letters", "scripts/GATE.PY --verify"),
        ])

    def test_the_workflows_default_folder_counts(self):
        workflow = textwrap.dedent("""\
            defaults:
              run:
                working-directory: scripts
            jobs:
              gate:
                steps:
                  - run: python3 gate.py
            """)
        self.assertEqual(unisolated(workflow), [("gate", "python3 gate.py")])

    def test_an_actions_own_folder_counts_in_every_form(self):
        action = textwrap.dedent("""\
            runs:
              using: composite
              steps:
                - shell: bash
                  env:
                    ACTION_PATH: ${{ github.action_path }}
                  run: python3 "$ACTION_PATH/check.py"
                - shell: bash
                  env:
                    ACTION_PATH: ${{ github.action_path }}
                  run: python3 -I "$ACTION_PATH/check.py"
                - shell: bash
                  run: python3 "$GITHUB_ACTION_PATH/check.py"
                - shell: bash
                  run: python3 -I "${GITHUB_ACTION_PATH}/check.py"
                - shell: pwsh
                  run: python $env:GITHUB_ACTION_PATH/check.py
                - shell: pwsh
                  run: python -I $env:GITHUB_ACTION_PATH/check.py
                - shell: cmd
                  run: python %GITHUB_ACTION_PATH%/check.py
                - shell: cmd
                  run: python -I %GITHUB_ACTION_PATH%/check.py
                - shell: bash
                  working-directory: ${{ github.action_path }}
                  run: python3 check.py
                - shell: bash
                  working-directory: ${{ github.action_path }}
                  run: python3 -I check.py
            """)
        self.assertEqual(unisolated(action, ".github/actions/probe"), [
            ("runs", 'python3 "$ACTION_PATH/check.py"'),
            ("runs", 'python3 "$GITHUB_ACTION_PATH/check.py"'),
            ("runs", "python $env:GITHUB_ACTION_PATH/check.py"),
            ("runs", "python %GITHUB_ACTION_PATH%/check.py"),
            ("runs", "python3 check.py"),
        ])

    def test_a_python_file_the_scan_cannot_resolve_is_found(self):
        workflow = textwrap.dedent("""\
            jobs:
              unresolved:
                steps:
                  - run: python3 ${{ matrix.script }}
                  - run: python3 -I ${{ inputs.script }}
                  - run: python3 -I "${{ steps.pick.outputs.script }}" --verify
                  - run: python3 -u "$SCRIPT"
                  - run: python3 -X dev -I $SCRIPT
                  - run: python3 -I -- ${{ matrix.script }}
                  - run: python3 -I scripts/ga?e.py
                  - run: python3 -I scripts/*.py
                  - run: python3 -I s[c]ripts/gate.py
                  - run: python3 -I {scripts,cli}/gate.py
                  - run: python3 -I scripts/gate\\.py
                  - run: python3 -c 'print(1)' ${{ matrix.argument }}
                  - run: python3 -m pip install ${{ matrix.package }}
                  - run: python3 -c 'import json, sys; print(json.load(sys.stdin)[sys.argv[1]])' "$1"
                  - run: python3 -m ${{ inputs.module }}
                  - run: python3 -I -m "$MODULE" --verify
                  - run: python3 -m"$MODULE"
                  - run: python3 -c "${{ inputs.program }}"
                  - run: python3 -I -c "$PROGRAM"
                  - run: pytest ${{ matrix.tests }}
                  - run: uv run ${{ inputs.script }}
            """)
        self.assertEqual(unisolated(workflow), [
            ("unresolved", "python3 ${{ matrix.script }}"),
            ("unresolved", "python3 -I ${{ inputs.script }}"),
            ("unresolved", 'python3 -I "${{ steps.pick.outputs.script }}" --verify'),
            ("unresolved", 'python3 -u "$SCRIPT"'),
            ("unresolved", "python3 -X dev -I $SCRIPT"),
            ("unresolved", "python3 -I -- ${{ matrix.script }}"),
            ("unresolved", "python3 -I scripts/ga?e.py"),
            ("unresolved", "python3 -I scripts/*.py"),
            ("unresolved", "python3 -I s[c]ripts/gate.py"),
            ("unresolved", "python3 -I {scripts,cli}/gate.py"),
            ("unresolved", "python3 -I scripts/gate\\.py"),
            ("unresolved", "python3 -m ${{ inputs.module }}"),
            ("unresolved", 'python3 -I -m "$MODULE" --verify'),
            ("unresolved", 'python3 -m"$MODULE"'),
            ("unresolved", 'python3 -c "${{ inputs.program }}"'),
            ("unresolved", 'python3 -I -c "$PROGRAM"'),
            ("unresolved", "pytest ${{ matrix.tests }}"),
            ("unresolved", "uv run ${{ inputs.script }}"),
        ])

    def test_a_python_launcher_that_reaches_scripts_is_found(self):
        workflow = textwrap.dedent("""\
            jobs:
              launchers:
                steps:
                  - run: pytest scripts/tests
                  - run: py.test -q scripts/tests
                  - run: coverage run -m unittest discover -s scripts/tests
                  - run: py -m scripts.gate
                  - run: uv run --no-project scripts/gate.py
                  - run: uvx --from ./scripts gate
                  - run: pipx run --spec ./scripts gate
                  - run: tox -c scripts
                  - run: nox --noxfile scripts/noxfile.py
                  - run: .venv/bin/pytest scripts/tests
                  - run: CI=1 pytest scripts/tests
                  - run: env CI=1 pytest scripts/tests
                  - run: sudo -E pytest scripts/tests
                  - run: time pytest scripts/tests
                  - run: exec pytest scripts/tests
                  - run: ls scripts/tests | xargs pytest
                  - run: if pytest scripts/tests; then echo passed; fi
                  - run: timeout 10m pytest scripts/tests
                  - run: timeout -s KILL --kill-after 1m 10m pytest scripts/tests
                  - run: nice -n 5 pytest scripts/tests
                  - run: nohup pytest scripts/tests
                  - run: command pytest scripts/tests
                  - run: stdbuf -o L pytest scripts/tests
                  - run: ionice -c 3 pytest scripts/tests
                  - run: ls scripts/tests | xargs -n 1 pytest
                  - run: ls scripts/tests | xargs -I X pytest X
                  - run: ls scripts/tests | xargs -L 1 -P 2 pytest
                  - run: sudo -u runner timeout 10m nice -n 5 pytest scripts/tests
                  - run: |
                      python3 -I scripts/ci-plan.py --py --output plan.py
                      cat scripts/py.typed scripts/tox.ini
                      command -v uv
                      timeout 10m npm run test:coverage
                      npm run test:coverage
                      rm -rf coverage/
                      node scripts/report.mjs --report-dir=coverage --lang=py
                      echo "install uv"
            """)
        self.assertEqual(unisolated(workflow), [
            ("launchers", "pytest scripts/tests"),
            ("launchers", "py.test -q scripts/tests"),
            ("launchers", "coverage run -m unittest discover -s scripts/tests"),
            ("launchers", "py -m scripts.gate"),
            ("launchers", "uv run --no-project scripts/gate.py"),
            ("launchers", "uvx --from ./scripts gate"),
            ("launchers", "pipx run --spec ./scripts gate"),
            ("launchers", "tox -c scripts"),
            ("launchers", "nox --noxfile scripts/noxfile.py"),
            ("launchers", ".venv/bin/pytest scripts/tests"),
            ("launchers", "CI=1 pytest scripts/tests"),
            ("launchers", "env CI=1 pytest scripts/tests"),
            ("launchers", "sudo -E pytest scripts/tests"),
            ("launchers", "time pytest scripts/tests"),
            ("launchers", "exec pytest scripts/tests"),
            ("launchers", "ls scripts/tests | xargs pytest"),
            ("launchers", "if pytest scripts/tests; then echo passed; fi"),
            ("launchers", "timeout 10m pytest scripts/tests"),
            ("launchers", "timeout -s KILL --kill-after 1m 10m pytest scripts/tests"),
            ("launchers", "nice -n 5 pytest scripts/tests"),
            ("launchers", "nohup pytest scripts/tests"),
            ("launchers", "command pytest scripts/tests"),
            ("launchers", "stdbuf -o L pytest scripts/tests"),
            ("launchers", "ionice -c 3 pytest scripts/tests"),
            ("launchers", "ls scripts/tests | xargs -n 1 pytest"),
            ("launchers", "ls scripts/tests | xargs -I X pytest X"),
            ("launchers", "ls scripts/tests | xargs -L 1 -P 2 pytest"),
            ("launchers", "sudo -u runner timeout 10m nice -n 5 pytest scripts/tests"),
        ])

    def test_a_backslash_separates_folders_only_in_a_windows_shell(self):
        workflow = textwrap.dedent("""\
            jobs:
              windows:
                defaults:
                  run:
                    shell: pwsh
                steps:
                  - run: python -I scripts\\gate.py
                  - shell: powershell
                    run: python -I .github\\scripts\\gate.py
                  - shell: cmd
                    run: python -I scripts\\gate.py --verify
              posix:
                steps:
                  - run: python3 -I scripts\\gate.py
                  - shell: bash
                    run: python3 -I scripts\\gate.py
            """)
        self.assertEqual(unisolated(workflow), [("posix", "python3 -I scripts\\gate.py"),
                                                ("posix", "python3 -I scripts\\gate.py")])
        self.assertEqual(set().union(*(files for *_, files in checked_steps(workflow))),
                         {"scripts/gate.py", ".github/scripts/gate.py"})

    def test_a_step_run_by_its_alias_is_checked_in_each_job(self):
        self.assertEqual(unisolated("jobs:\n  one:\n    steps:\n      - &gate\n        name: Gate\n"
                                    "        run: python3 scripts/gate.py\n  two:\n    steps:\n      - *gate\n"),
                         [("one", "python3 scripts/gate.py"), ("two", "python3 scripts/gate.py")])

    def test_a_run_the_reader_cannot_account_for_fails(self):
        for workflow in ("jobs:\n  gate:\n    steps:\n      - {name: Gate, run: python3 scripts/gate.py}\n",
                         "jobs:\n  gate:\n    steps: [{run: python3 scripts/gate.py}]\n",
                         "on:\n  workflow_dispatch:\n    inputs:\n      run:\n        type: string\n"
                         "jobs:\n  gate:\n    steps:\n      - run: echo\n",
                         "jobs:\n  gate:\n    steps:\n      - run: &gate python3 scripts/gate.py\n",
                         "jobs:\n  gate:\n    steps: *steps\n",
                         *("jobs:\n  gate:\n    steps:\n      - run: echo" + line_break
                           + "      - run: python3 scripts/gate.py\n"
                           for line_break in ("\x85", "\u2028", "\u2029"))):
            with self.subTest(workflow=workflow):
                with self.assertRaises(ValueError):
                    unisolated(workflow)


class RunnerTests(unittest.TestCase):
    """CI's commands: the scripts and their tests import only the standard library and their own named modules, and the
    tests run."""

    def setUp(self):
        runner = SCRIPTS.parent / RUNNER
        self.assertTrue(runner.is_file(), f"no {RUNNER}")
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tests = self.root / "scripts/tests"
        self.tests.mkdir(parents=True)
        shutil.copy(runner, self.tests)
        shutil.copy(SCRIPTS / "verify-cli-test-shards.py", self.root / "scripts")
        (self.root / "scripts/json.py").write_text("open(__file__ + '.imported', 'w').close()\n")
        (self.tests / "test_x.py").write_text(textwrap.dedent("""\
            import os
            import sys
            import unittest

            LOADED = "json" in sys.modules
            import json

            HERE = os.path.dirname(os.path.realpath(__file__))


            class Tests(unittest.TestCase):
                def test_reads(self):
                    self.assertFalse(LOADED)
                    self.assertEqual(json.loads("[1]"), [1])
                    self.assertEqual([path for path in sys.path if os.path.realpath(path) == HERE], [sys.path[-1]])
            """))

    def python(self, *args, cwd):
        return subprocess.run([sys.executable, *args], cwd=cwd, capture_output=True, text=True, timeout=60)

    def test_ci_commands_import_the_standard_library_first(self):
        # process-checks' discover from the root, and the named tests desktop-tests and cross-read-scan run from here.
        discover = self.python("-I", RUNNER, "discover", "-s", "scripts/tests", "-p", "test_*.py", "-v", cwd=self.root)
        for run in (discover, self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests)):
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertIn("Ran 1 test", run.stderr)
        gate = self.python("-I", "scripts/verify-cli-test-shards.py", "--help", cwd=self.root)
        self.assertEqual(gate.returncode, 0, gate.stderr)
        self.assertIn("usage:", gate.stdout)
        self.assertEqual(list(self.root.rglob("*.imported")), [])

    def meeting_modules(self, names, wait):
        """Modules that each mark their start in MEET_DIR, wait up to `wait` seconds for the others to be running
        (started, not ended), write whether they saw that, and end once the others have written theirs (or `wait` more
        seconds pass): only modules that run at once see each other."""
        for name in names:
            others = [other for other in names if other != name]
            (self.tests / f"{name}.py").write_text(textwrap.dedent(f"""\
                import os
                import time
                import unittest


                def running(folder, name):
                    return (os.path.exists(os.path.join(folder, name + ".start"))
                            and not os.path.exists(os.path.join(folder, name + ".end")))


                class Tests(unittest.TestCase):
                    def test_meets(self):
                        folder = os.environ["MEET_DIR"]
                        open(os.path.join(folder, "{name}.start"), "w").close()
                        deadline = time.monotonic() + {wait}
                        while time.monotonic() < deadline and not all(running(folder, other) for other in {others!r}):
                            time.sleep(0.05)
                        seen = all(running(folder, other) for other in {others!r})
                        with open(os.path.join(folder, "{name}.saw"), "w") as out:
                            out.write(str(seen))
                        deadline = time.monotonic() + {wait}
                        while time.monotonic() < deadline and not all(
                                os.path.exists(os.path.join(folder, other + ".saw")) for other in {others!r}):
                            time.sleep(0.05)
                        open(os.path.join(folder, "{name}.end"), "w").close()
                """))

    def discover(self, **env):
        return subprocess.run([sys.executable, "-I", RUNNER, "discover", "-s", "scripts/tests", "-p", "test_*.py", "-v"],
                              cwd=self.root, capture_output=True, text=True, timeout=120, env={**os.environ, **env})

    # process-checks ran the folder's modules one after another and hit its 3-minute bound (#5398): each module runs
    # in its own process, up to the CPU count at once and at most 4, HARNESS_TEST_WORKERS lowering it.
    def test_discover_runs_the_modules_at_once_each_in_its_own_process(self):
        if (os.cpu_count() or 1) < 2:
            self.skipTest("one CPU runs one module at a time")
        meet = self.root / "meet"
        meet.mkdir()
        self.meeting_modules(["test_a", "test_b"], 20)
        run = self.discover(MEET_DIR=str(meet), HARNESS_TEST_WORKERS="2")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual([(meet / f"test_{name}.saw").read_text() for name in "ab"], ["True", "True"])
        self.assertIn(f"3 test modules, {min(2, os.cpu_count())} at once", run.stderr)

    def test_harness_test_workers_lowers_the_count_and_four_is_the_most(self):
        meet = self.root / "meet"
        meet.mkdir()
        self.meeting_modules(["test_a", "test_b"], 1)
        run = self.discover(MEET_DIR=str(meet), HARNESS_TEST_WORKERS="1")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(sorted((meet / f"test_{name}.saw").read_text() for name in "ab"), ["False", "False"])
        self.assertIn("3 test modules, 1 at once", run.stderr)
        for meet_file in meet.iterdir():
            meet_file.unlink()
        for bound in ("99", "0", "abc"):
            with self.subTest(bound=bound):
                for meet_file in meet.iterdir():
                    meet_file.unlink()
                run = self.discover(MEET_DIR=str(meet), HARNESS_TEST_WORKERS=bound)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn(f"3 test modules, {min(4, os.cpu_count() or 1)} at once", run.stderr)

    def test_a_failing_module_fails_the_run_and_every_output_prints_whole_in_name_order(self):
        for name, body in (("test_m2", "self.assertTrue(True)"), ("test_m1", 'self.fail("m1 broke")')):
            (self.tests / f"{name}.py").write_text(textwrap.dedent(f"""\
                import unittest


                class Tests(unittest.TestCase):
                    def test_it(self):
                        {body}
                """))
        run = self.discover()
        self.assertEqual(run.returncode, 1, run.stderr)
        # Each module's start and end show as they happen: a run cut off by its job's bound names what was running.
        self.assertIn("start test_m1\n", run.stderr)
        self.assertIn("end test_m2: ok in ", run.stderr)
        blocks = [run.stderr.index(f"== {name}\n") for name in ("test_m1", "test_m2", "test_x")]
        self.assertEqual(blocks, sorted(blocks))
        self.assertIn("AssertionError: m1 broke", run.stderr[blocks[0]:blocks[1]])
        self.assertTrue(run.stderr.rstrip().endswith("FAILED: test_m1"), run.stderr[-300:])

    # A module counts as passed only when unittest says so: one that exits while it is imported ran no test (#5398).
    def test_a_module_that_exits_while_it_is_imported_fails_the_run(self):
        for code in ("0", ""):
            with self.subTest(code=code):
                (self.tests / "test_q.py").write_text(f"import sys\nsys.exit({code})\n")
                run = self.discover()
                self.assertEqual(run.returncode, 1, run.stderr)
                self.assertTrue(run.stderr.rstrip().endswith("FAILED: test_q"), run.stderr[-300:])

    # discover's unittest options reach each module; a module none of whose tests -k picks ran none, which is no failure.
    def test_discover_passes_its_options_to_every_module(self):
        (self.tests / "test_k.py").write_text(textwrap.dedent("""\
            import unittest


            class Tests(unittest.TestCase):
                def test_wanted(self):
                    pass

                def test_other(self):
                    self.fail("-k did not reach this module")
            """))
        run = self.discover() if False else subprocess.run(
            [sys.executable, "-I", RUNNER, "discover", "-s", "scripts/tests", "-p", "test_*.py", "-v", "-k", "wanted"],
            cwd=self.root, capture_output=True, text=True, timeout=120)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("test_wanted (test_k.Tests.test_wanted) ... ok", run.stderr)
        self.assertNotIn("test_other", run.stderr)
        self.assertNotIn("test_reads", run.stderr)
        failfast = subprocess.run([sys.executable, "-I", RUNNER, "discover", "-s", "scripts/tests", "-f", "-v"],
                                  cwd=self.root, capture_output=True, text=True, timeout=120)
        self.assertEqual(failfast.returncode, 1, failfast.stderr)
        self.assertIn("-k did not reach this module", failfast.stderr)

    def test_the_runner_exits_with_unittests_status(self):
        (self.tests / "test_y.py").write_text(textwrap.dedent("""\
            import unittest


            class Tests(unittest.TestCase):
                def test_fails(self):
                    self.fail("failed")
            """))
        run = self.python("-I", "run_tests.py", "test_y", cwd=self.tests)
        self.assertEqual(run.returncode, 1, run.stderr)
        self.assertIn("FAILED (failures=1)", run.stderr)

    def test_a_name_that_is_no_test_fails(self):
        run = self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_renamed", cwd=self.tests)
        self.assertEqual(run.returncode, 1, run.stderr)
        self.assertIn("test_renamed", run.stderr)
        self.assertIn("FAILED (errors=1)", run.stderr)

    def assertRefused(self, run, why):
        self.assertEqual(run.returncode, 1, run.stderr)
        self.assertIn(f"import only the standard library and their own named modules; {why}", run.stderr)
        self.assertNotIn("Ran ", run.stderr)

    def test_the_runner_runs_only_isolated(self):
        self.assertRefused(self.python("run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests),
                           "run it as python3 -I")

    def test_the_runner_discovers_its_own_folder_alone(self):
        for args, cwd in ((("discover", "-s", "."), self.tests), ((), self.tests),
                          (("discover", "-s", "scripts/tests"), self.root)):
            with self.subTest(args=args):
                run = self.python("-I", RUNNER if cwd == self.root else "run_tests.py", *args, cwd=cwd)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("Ran 1 test", run.stderr)
        for args in (("discover", "-s", "scripts/tests", "-t", "scripts"),
                     ("discover", "-s", "scripts/tests", "-t", "scripts/tests"), ("discover", "-s", "scripts"),
                     ("discover", "scripts"), ("discover",), ("discover", "-s", "json"), ("-v",)):
            with self.subTest(args=args):
                self.assertRefused(self.python("-I", RUNNER, *args, cwd=self.root),
                                   "it discovers its own folder alone, with no -t")

    def test_the_runner_keeps_its_folder_after_the_standard_library(self):
        (self.root / "link").symlink_to(self.root, target_is_directory=True)
        for runner, start in ((f"link/{RUNNER}", "scripts/tests"), (RUNNER, "link/scripts/tests")):
            with self.subTest(runner=runner, start=start):
                run = self.python("-I", runner, "discover", "-s", start, "-p", "test_x.py", "-v", cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("Ran 1 test", run.stderr)

    def test_the_runner_runs_only_beside_its_tests_and_named_fixtures(self):
        (self.tests / "__pycache__").mkdir()
        # Names no import can take: not identifiers.
        (self.tests / ".pytest_cache").mkdir()
        (self.tests / ".mypy_cache").mkdir()
        (self.tests / ".#test_x.py").write_text("")
        (self.tests / "notes.mjs").write_text("")
        (self.tests / "desktop_vm_fixture.py").write_text("")
        run = self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests)
        self.assertEqual(run.returncode, 0, run.stderr)

        def package(path):
            path.mkdir()
            (path / "__init__.py").write_text("")

        for name, make in (("test_x", package), ("desktop_vm_fixture", Path.mkdir),
                           ("test_x.cpython-312-x86_64-linux-gnu.so", Path.touch), ("test_x.pyd", Path.touch),
                           ("test_x.pyc", Path.touch), ("json.py", Path.touch), ("helper.py", Path.touch)):
            with self.subTest(name=name):
                make(self.tests / name)
                run = self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests)
                self.assertEqual(run.returncode, 1, run.stderr)
                self.assertIn("import only the standard library and their own named modules", run.stderr)
                self.assertIn(f"holds {name}\n", run.stderr)
                self.assertNotIn("Ran ", run.stderr)
                if make is Path.touch:
                    (self.tests / name).unlink()
                else:
                    shutil.rmtree(self.tests / name)


def guarded_scripts():
    """The Python files GUARDED holds outside scripts/, from the repository's root."""
    found = []
    for entry in GUARDED:
        path = SCRIPTS.parent / entry
        if entry != "scripts":
            found += [path] if path.is_file() else sorted(path.rglob("*.py"))
    return [path.relative_to(SCRIPTS.parent).as_posix() for path in found]


# The guarded scripts the load check leaves out: the README's GIF builder, which no workflow runs, converts the
# recordings as it loads and imports only the standard library.
ACT_AS_THEY_LOAD = frozenset({".github/assets/readme/build.py"})


class CompiledFileTests(unittest.TestCase):
    """CI's commands, the scripts and the runner run only the reviewed source of what they load, never a compiled file
    from the repository."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.scripts = self.root / "scripts"
        shutil.copytree(SCRIPTS, self.scripts, ignore=shutil.ignore_patterns("__pycache__"))
        for path in guarded_scripts():
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(SCRIPTS.parent / path, self.root / path)
        (self.scripts / "tests/test_compiled.py").write_text(textwrap.dedent("""\
            import unittest

            import desktop_vm_fixture


            class Tests(unittest.TestCase):
                def test_reads(self):
                    self.assertTrue(desktop_vm_fixture.LOADER)
            """))
        self.ran = self.root / "ran"
        self.ran.mkdir()
        programs = self.root / "programs"
        programs.mkdir()
        for path in [*self.scripts.glob("*.py"), *self.scripts.glob("tests/*.py"),
                     *(self.root / path for path in guarded_scripts())]:
            program = programs / path.name
            program.write_text(f"open({str(self.ran / path.name)!r}, 'w').close()\nraise SystemExit(97)\n")
            cache = path.parent / "__pycache__" / f"{path.stem}.{sys.implementation.cache_tag}.pyc"
            py_compile.compile(str(program), cfile=str(cache), dfile=str(path), doraise=True,
                               invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)

    def python(self, *args, cwd):
        return subprocess.run([sys.executable, *args], cwd=cwd, capture_output=True, text=True, timeout=120)

    def assertSourceRan(self):
        self.assertEqual(sorted(path.name for path in self.ran.iterdir()), [])

    def test_a_compiled_file_sits_beside_every_guarded_script(self):
        scripts = [*self.scripts.glob("*.py"), *self.scripts.glob("tests/*.py"),
                   *(self.root / path for path in guarded_scripts())]
        self.assertEqual([path.relative_to(self.root).as_posix() for path in scripts if not (
            path.parent / "__pycache__" / f"{path.stem}.{sys.implementation.cache_tag}.pyc").is_file()], [])

    def test_ci_runs_the_scripts_source(self):
        for script in ("ci-plan.py", "ci-source-inputs.py", "test-desktop.py"):
            with self.subTest(script=script):
                run = self.python("-I", f"scripts/{script}", "--help", cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("usage:", run.stdout)
        self.assertSourceRan()

    def test_every_script_runs_the_source_of_what_it_loads(self):
        outside = [path for path in guarded_scripts() if path not in ACT_AS_THEY_LOAD]
        self.assertLessEqual({"desktop/scripts/build-macos-variants.py",
                              ".github/actions/setup-gcloud/check-installed.py"}, set(outside))
        self.assertLessEqual(ACT_AS_THEY_LOAD, set(guarded_scripts()))
        # No script a workflow runs is left out.
        self.assertTrue(ACT_AS_THEY_LOAD.isdisjoint(isolated_scripts()))
        for script in [*sorted(self.scripts.glob("*.py")), *(self.root / path for path in outside)]:
            with self.subTest(script=script.relative_to(self.root).as_posix()):
                run = self.python("-I", "-c", "import runpy, sys; runpy.run_path(sys.argv[1], run_name='loaded')",
                                  str(script), cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
        self.assertSourceRan()

    def test_ci_programs_run_the_planners_source(self):
        for program in PROGRAMS:
            with self.subTest(program=program):
                run = self.python("-I", "-c", program, "scripts/ci-plan.py", "", cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertTrue(run.stdout.strip())
        self.assertSourceRan()

    def test_ci_runs_the_tests_source(self):
        # process-checks' discover from the root, and the named tests desktop-tests and cross-read-scan run.
        for args, cwd in (((RUNNER, "discover", "-s", "scripts/tests", "-p", "test_compiled.py", "-v"), self.root),
                          (("run_tests.py", "-v", "test_compiled.Tests.test_reads"), self.scripts / "tests")):
            with self.subTest(args=args):
                run = self.python("-I", *args, cwd=cwd)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("Ran 1 test", run.stderr)
        self.assertSourceRan()


# The scripts a workflow runs isolated that the proof leaves out: none has an entry that changes nothing.
UNPROVED = {
    "scripts/ci-health.py": "it reads GitHub at once",
    "scripts/check-desktop-publication-gcs.py": "it writes to the bucket at once",
    "scripts/check-desktop-candidate-gcs.py": "it writes to the bucket at once",
    "scripts/tests/run_tests.py": "it refuses a folder that holds a module it does not name: RunnerTests start it",
}
# The proof starts each other script with --help, but these with their own entry: with no gcloud on its PATH,
# setup-gcloud's probe reports a new install and probes nothing.
ENTRIES = {".github/actions/setup-gcloud/check-installed.py": ()}


class IsolatedScriptTests(unittest.TestCase):
    """Each script a workflow runs isolated still starts under -I, beside a module named after the standard library
    that it never imports."""

    def test_each_script_a_workflow_runs_isolated_still_starts_isolated(self):
        scripts = isolated_scripts()
        self.assertLessEqual({"scripts/ci-plan.py", "scripts/prune-finished-caches.py",
                              "desktop/scripts/build-macos-variants.py"}, set(scripts))
        # Each script named here is still run isolated, so the lists only shrink; a name added is an edit here too.
        self.assertLessEqual({*UNPROVED, *ENTRIES}, set(scripts))
        self.assertLessEqual(len(UNPROVED), 4)
        self.assertLessEqual(len(ENTRIES), 1)
        proved = [path for path in scripts if path not in UNPROVED]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            shutil.copytree(SCRIPTS, root / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
            for path in guarded_scripts():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(SCRIPTS.parent / path, root / path)
            for path in proved:
                (root / path).with_name("json.py").write_text("open(__file__ + '.imported', 'w').close()\n")
            (root / "empty").mkdir()
            (root / "home").mkdir()
            # Only what a start needs: no account, token or setting of the machine reaches a script.
            env = {"HOME": str(root / "home"), "LANG": "C.UTF-8", "PATH": str(root / "empty")}
            for path in proved:
                args = ENTRIES.get(path, ("--help",))
                with self.subTest(script=path):
                    run = subprocess.run([sys.executable, "-I", path, *args], cwd=root, capture_output=True, text=True,
                                         env={**env, "GITHUB_OUTPUT": str(root / "output")} if path in ENTRIES else env,
                                         timeout=15)
                    self.assertEqual(run.returncode, 0, run.stderr)
                    self.assertRegex(run.stdout, "usage:" if args else "Installing Google Cloud CLI")
            self.assertEqual((root / "output").read_text(), "reusable=false\n")
            self.assertEqual(list(root.rglob("*.imported")), [])


def executable(node):
    return (isinstance(node, ast.Attribute) and node.attr == "executable" and isinstance(node.value, ast.Name)
            and node.value.id == "sys")


def literal(node):
    return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else None


def unisolated_run(args):
    """What the interpreter's arguments run with no -I among the options before it, as source ('' for its input); None
    when -I comes first or they run nothing: a program (-c) or module (-m) with no argument after it, the version
    alone, or the caller's own arguments (*args). Any expression but an option, - and -- included, runs a file."""
    options, rest = [], iter(args)
    for arg in rest:
        word = literal(arg)
        if isinstance(arg, ast.Starred) or word == "-I":
            return None
        if word is None or word in ("-", "--") or not word.startswith("-"):
            return ast.unparse(arg)
        if word.startswith(("-c", "-m")):
            if word in ("-c", "-m"):
                next(rest, None)
            after = next(rest, None)
            return None if after is None else ast.unparse(after)
        if word in VALUED:
            next(rest, None)
        options.append(word)
    return None if options in (["--version"], ["-V"]) else ""


# Where a string has sys.executable: no source text holds it.
EXECUTABLE = "\0executable"
# The calls that start a process: their list arguments are runs.
STARTS = re.compile(r"subprocess\.\w+|os\.exec\w*|asyncio\.create_subprocess_exec|(?:\w+\.)*Popen")


def unisolated_shebang(node):
    """Whether a string, plain or formatted, writes a script whose #! line names Python other than as sys.executable
    with -I after it."""
    parts = node.values if isinstance(node, ast.JoinedStr) else [node]
    line = "".join(literal(part) if literal(part) is not None else EXECUTABLE
                   if isinstance(part, ast.FormattedValue) and executable(part.value) else "{}" for part in parts)
    line = line.split("\n", 1)[0]
    return (line.startswith("#!") and bool(PYTHON.search(line) or EXECUTABLE in line)
            and not re.match(f"#!{EXECUTABLE} -I(?:\\s|$)", line))


def run_lists(tree):
    """The lists and tuples a run takes: an argument of a call that starts a process, and the value of an args or
    argv keyword or key."""
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            if STARTS.fullmatch(ast.unparse(node.func)):
                found.update(id(arg.value if isinstance(arg, ast.Starred) else arg) for arg in node.args)
            found.update(id(keyword.value) for keyword in node.keywords if keyword.arg in ("args", "argv"))
        elif isinstance(node, ast.Dict):
            found.update(id(value) for key, value in zip(node.keys, node.values) if literal(key) in ("args", "argv"))
    return found


def unisolated_runs(source):
    """The interpreter's runs in the source with no -I first, each as its line and what it runs: a list or tuple with
    sys.executable anywhere in it, or a run's (run_lists) with a Python name first, and a string written to start with
    #! and name Python other than as sys.executable with -I."""
    tree = ast.parse(source)
    taken, found = run_lists(tree), []
    # A formatted string's parts are read with it.
    parts = {id(part) for node in ast.walk(tree) if isinstance(node, ast.JoinedStr) for part in node.values}
    for node in ast.walk(tree):
        if isinstance(node, (ast.List, ast.Tuple)):
            starts = [index for index, element in enumerate(node.elts) if executable(element)]
            if id(node) in taken and node.elts and PYTHON.fullmatch(literal(node.elts[0]) or ""):
                starts.insert(0, 0)
            runs = [ran for ran in (unisolated_run(node.elts[start + 1:]) for start in starts) if ran is not None]
            found += [(node.lineno, ran) for ran in runs[:1]]
        elif isinstance(node, ast.JoinedStr) or (literal(node) is not None and id(node) not in parts):
            if unisolated_shebang(node):
                found.append((node.lineno, "#!"))
    return sorted(found)


# The runs the scan leaves alone, each by its file and what it runs: validate-tui-native.py starts the TUI's own tests,
# under tui/, which AGENTS.md no longer maintains.
UNMAINTAINED_RUNS = frozenset({
    ("scripts/validate-tui-native.py", "f'tests/{name}.py'"),
    ("scripts/validate-tui-native.py", "'tests/shell-integration.py'"),
    ("scripts/validate-tui-native.py", "'tests/composer-machine.py'"),
    ("scripts/validate-tui-native.py", "'tests/terminal-attributes.py'"),
})


class SubprocessTests(unittest.TestCase):
    """The scripts and their tests run a repository file in a subprocess only isolated: `sys.executable, "-I", <file>`,
    and a script they write to start with the interpreter starts it with -I."""

    def test_a_run_of_a_file_without_isolation_is_found(self):
        source = textwrap.dedent("""\
            import sys
            a = [sys.executable, "scripts/gate.py", "-v"]
            b = [sys.executable, SCRIPTS / "gate.py"]
            c = (sys.executable, str(SCRIPT))
            d = [sys.executable, planner.__file__]
            e = [sys.executable, f"{root}/gate.py"]
            f = [sys.executable, driver]
            g = [sys.executable, "-I", str(SCRIPT)]
            h = [sys.executable, "-I", "-c", program, str(SCRIPT)]
            i = [sys.executable, "-c", "print(1)"]
            j = [sys.executable, *args]
            k = [[sys.executable, "--version"]]
            l = f"#!{sys.executable}"
            m = ["env", "X=1", sys.executable, str(SCRIPT)]
            n = [sys.executable, "-u", "-X", "dev", str(SCRIPT)]
            o = [sys.executable, "-X", "-I", str(SCRIPT)]
            p = [sys.executable, "-W", "ignore", "-u", "-I", str(SCRIPT)]
            q = [sys.executable, "--", "-I"]
            r = [sys.executable, "-", str(SCRIPT)]
            s = [sys.executable, "-c", program, str(SCRIPT)]
            t = [sys.executable, "-m", "unittest", "discover"]
            u = [sys.executable, "-m", "json.tool"]
            v = subprocess.run(["python3", "scripts/gate.py"])
            w = subprocess.run(("python3.12", "-I", "scripts/gate.py"))
            x = [sys.executable]
            y = [sys.executable, "-V"]
            z = [sys.executable, "-V", str(SCRIPT)]
            shebang = f"#!{sys.executable}\\nprint(1)\\n"
            isolated_shebang = f"#!{sys.executable} -I\\n" + source
            tools = ("python3", "git")
            popen = Popen(("python3", "scripts/gate.py"), cwd=root)
            os.execvp("python3", ["python3", "scripts/gate.py"])
            asyncio.create_subprocess_exec(*["python3", "scripts/gate.py"])
            run(args=["pypy3", "scripts/gate.py"])
            plan = {"argv": ["Python3.13t", "scripts/gate.py"]}
            env_shebang = "#!/usr/bin/env python3\\nprint(1)\\n"
            env_fstring = f"#!/usr/bin/env python3\\n{code}"
            other_interpreter = f"#!/usr/bin/python3 -I\\n{code}"
            joined = "#!/usr/bin/env python3\\n" + code
            shell = "#!/bin/sh\\nexec true\\n"
            shell_fstring = f"#!/bin/sh\\nexec {sys.executable} -c pass\\n"
            """)
        self.assertEqual(unisolated_runs(source), [
            (2, "'scripts/gate.py'"), (3, "SCRIPTS / 'gate.py'"), (4, "str(SCRIPT)"), (5, "planner.__file__"),
            (6, "f'{root}/gate.py'"), (7, "driver"), (13, "#!"), (14, "str(SCRIPT)"), (15, "str(SCRIPT)"),
            (16, "str(SCRIPT)"), (18, "'--'"), (19, "'-'"), (20, "str(SCRIPT)"), (21, "'discover'"),
            (23, "'scripts/gate.py'"), (25, ""), (27, "str(SCRIPT)"), (28, "#!"),
            (31, "'scripts/gate.py'"), (32, "'scripts/gate.py'"), (33, "'scripts/gate.py'"), (34, "'scripts/gate.py'"),
            (35, "'scripts/gate.py'"), (36, "#!"), (37, "#!"), (38, "#!"), (39, "#!"),
        ])

    def test_the_scripts_and_their_tests_run_repository_files_isolated(self):
        sources = [*sorted(SCRIPTS.glob("*.py")), *sorted(SCRIPTS.glob("tests/*.py")),
                   *(SCRIPTS.parent / path for path in guarded_scripts())]
        found = [(path.relative_to(SCRIPTS.parent).as_posix(), line, ran) for path in sources
                 for line, ran in unisolated_runs(path.read_text())]
        self.assertEqual([f"{path}:{line}" for path, line, ran in found if (path, ran) not in UNMAINTAINED_RUNS], [])
        # Each run left alone is still there, as many times as it is named: the list only shrinks, a second run like
        # one of them is found, and a run added is an edit here too.
        self.assertEqual(Counter((path, ran) for path, _, ran in found if (path, ran) in UNMAINTAINED_RUNS),
                         Counter(UNMAINTAINED_RUNS))
        self.assertLessEqual(len(UNMAINTAINED_RUNS), 4)


class IsolatedModeTests(unittest.TestCase):
    def test_isolated_mode_leaves_the_scripts_folder_off_the_import_path(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / "paths.py"
            script.write_text("import json, os, sys\nprint(json.dumps([os.path.realpath(p) for p in sys.path]))\n")
            run = subprocess.run([sys.executable, "-I", str(script)], cwd=folder, capture_output=True, text=True,
                                 timeout=60)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertNotIn(os.path.realpath(folder), json.loads(run.stdout))


if __name__ == "__main__":
    unittest.main()
