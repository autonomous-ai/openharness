import ast
import collections
import copy
import fnmatch
import hashlib
import importlib.util
import inspect
import io
import itertools
import json
import os
from pathlib import Path
import posixpath
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

import git_fixture
from workflow_text import plain
import test_release_reads_no_tests as release_reads

spec = importlib.util.spec_from_file_location("ci_plan", Path(__file__).resolve().parents[1] / "ci-plan.py")
planner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(planner)

# Harness Device's four debug packages, in device-app-build's order.
FOUR_BUILDS = [{"bundle": "appimage", "arch": "x64"}, {"bundle": "appimage", "arch": "arm64"},
               {"bundle": "nsis", "arch": "x64"}, {"bundle": "nsis", "arch": "arm64"}]
# A plan whose linux-e2e does not run.
NO_LINUX_E2E = {"linux_files": [], "linux_shards": 0, "linux_full": False}
# The checkout the full-checkout tests read.
REPOSITORY = Path(__file__).resolve().parents[2]
# The dial app eval's tier B files, the held-out one last (docs/plans/2026-11-22-dial-eval-vscode-cursor-design.md,
# docs/plans/2026-11-22-dial-eval-orca-design.md).
APP_EVAL_FILES = ("cli/e2e/dialAppEvalClaude.e2e.ts", "cli/e2e/dialAppEvalChatgpt.e2e.ts",
                  "cli/e2e/dialAppEvalVscode.e2e.ts", "cli/e2e/dialAppEvalCursor.e2e.ts",
                  "cli/e2e/dialAppEvalOrca.e2e.ts", "cli/e2e/dialAppEvalHeldOut.e2e.ts")
# The dial app eval's iTerm2 file: macOS only, run by the tester (docs/plans/2026-11-22-dial-eval-iterm2-design.md).
ITERM_EVAL_FILE = "cli/e2e/dialAppEvalIterm.e2e.ts"
# The e2e files that drive an Orca terminal through the stand-in but skip off macOS: no PR CI suite runs them.
MACOS_ONLY_ORCA_E2E = ("cli/e2e/dialVscodeFollow.e2e.ts", "cli/e2e/deviceHerdrApp.e2e.ts",
                       "cli/e2e/dialHerdrTerminal.e2e.ts", "cli/e2e/dialTmuxTerminal.e2e.ts")
# An e2e file that starts an agent in an Orca terminal: InOrca given the terminal's handle.
IN_ORCA_TERMINAL = re.compile(r"new InOrca\([^)]*\bORCA_TERMINAL_HANDLE\b")


def full_checkout(test, *paths):
    """Skip a test whose files are not in this checkout (process-checks' is sparse); in ci.yml's cross-read-scan job
    (CROSS_READ_SCAN_REQUIRED=1), which exists to run it on a full one, fail naming them: a skip there reads as a pass."""
    missing = [path for path in paths if not (REPOSITORY / path).exists()]
    if not missing:
        return
    message = f"needs a full checkout: {', '.join(missing)} not in {REPOSITORY}"
    if os.environ.get("CROSS_READ_SCAN_REQUIRED") == "1":
        test.fail(message)
    test.skipTest(message)


# A TypeScript import by a relative path: `from './x.js'`, `import './x.js'`, `import('./x.js')`.
RELATIVE_IMPORT = re.compile(r"""(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}/[^'"]+)['"]""")


def imported(root, source, specifier):
    """The file a relative import in `source` names, or None."""
    path = posixpath.normpath(posixpath.join(posixpath.dirname(source), specifier))
    stem = re.sub(r"\.[mc]?js$", "", path)
    return next((name for name in (stem + ".ts", stem + ".tsx", stem + ".mts", stem + ".cts", path, stem + "/index.ts")
                 if (root / name).is_file()), None)


def imports_from(root, sources, within):
    """The sources and every file under the `within` folders they import, through files under those folders alone."""
    seen, todo = set(), list(sources)
    while todo:
        source = todo.pop()
        if source in seen:
            continue
        seen.add(source)
        for spec in RELATIVE_IMPORT.findall((root / source).read_text()):
            found = imported(root, source, spec)
            if found and found.startswith(within):
                todo.append(found)
    return seen


# A named import's names when each is a type, `{ type A, type B as C }`: the import is erased with them.
TYPE_NAMES = r"\{\s*type\s+[\w$]+(?:\s+as\s+[\w$]+)?(?:\s*,\s*type\s+[\w$]+(?:\s+as\s+[\w$]+)?)*\s*,?\s*\}"
# A relative path as a literal: quoted, or in backticks with no `${`, which a dynamic import may take.
RELATIVE_LITERAL = r"""(?:'(\.{1,2}/[^']+)'|"(\.{1,2}/[^"]+)"|`(\.{1,2}/(?:[^`$]|\$(?!\{))+)`)"""
# Where a statement may start: a line, or after `;`, `}` or `*/` on one.
STATEMENT = r"""(?:^|[;}]|\*/)\s*"""
# An import or export clause, `a, { b, c as d }` or `* as e`: at most one brace group, so a match does not run on
# from an earlier statement into a type-only import.
CLAUSE = r"""[^'"`;(){}=]*?(?:\{[^'"`;(){}=]*\}[^'"`;(){}=]*?)?"""
# What a file loads by a relative path when run: a static import or re-export (`export { a } from`, `export * from`)
# but a type-only one (`import type`, `export type`, or one whose names are all types), which is erased and runs
# nothing; an import() of a literal but inside `typeof`; a vi.importActual(), which runs the real module vitest.setup.ts
# stands in for; a vi.mock() or vi.doMock(), whose module runs when a factory loads the original or no factory is
# given (vitest automocks it from the real one), counted whatever the factory, as only a parser could tell them apart
# and a fully mocked module counted is an extra selection, never a missed one; and a `new URL('...', import.meta.url)`
# a child process loads. A statement may follow another on its
# line, with no space before a brace or quote.
LOADED = re.compile(r"""(?m)""" + STATEMENT + r"""(?:import|export)(?!\s+type\s)(?!\s*""" + TYPE_NAMES
                    + r"""\s*from\b)\b\s*""" + CLAUSE + r"""\bfrom\s*""" + RELATIVE_LITERAL
                    + r"""|""" + STATEMENT + r"""import\s*""" + RELATIVE_LITERAL
                    + r"""|(?<!typeof )\b(?:import|vi\.(?:importActual|mock|doMock)(?:<[^>]*>)?)\s*\(\s*"""
                    + RELATIVE_LITERAL
                    + r"""|\bnew URL\(\s*""" + RELATIVE_LITERAL + r"""\s*,\s*import\.meta\.url""")
# A type-only import or re-export, which loads nothing, and any `from` of a relative path: each such `from` must end one
# LOADED or TYPE_ONLY reads, or runtime_imports reports it, as a statement it could not read may load the file.
TYPE_ONLY = re.compile(r"""(?m)""" + STATEMENT + r"""(?:import|export)(?:\s+type\b\s*""" + CLAUSE
                       + r"""|\s*""" + TYPE_NAMES + r"""\s*)\bfrom\s*""" + RELATIVE_LITERAL)
RELATIVE_FROM = re.compile(r"""\bfrom\s*""" + RELATIVE_LITERAL)
# A load runtime_imports cannot follow: an import() of anything but a literal, a require() of anything but a package's
# name, createRequire (it cannot see the calls of the function it makes) and import.meta.resolve.
UNFOLLOWED = re.compile(r"""\bimport\s*\((?!\s*(?:'[^']*'|"[^"]*"|`(?:[^`$]|\$(?!\{))*`))"""
                        r"""|\brequire\s*\((?!\s*(?:'[^'./][^']*'|"[^"./][^"]*"))"""
                        r"""|\bcreateRequire\b|\bimport\.meta\.resolve\b""")


def loads(root, path):
    """The files `path` loads by a relative path when run (LOADED), and each load it could not follow, as 'file: what':
    a form it does not read, a relative path that names no file, or one into node_modules, an installed package's file,
    which is reported whether the package is installed or not, so what is reported is the same on every checkout."""
    text = (root / path).read_text()
    read = {match.end() for pattern in (LOADED, TYPE_ONLY) for match in pattern.finditer(text)}
    unread = [*UNFOLLOWED.finditer(text), *(match for match in RELATIVE_FROM.finditer(text) if match.end() not in read)]
    files, unfollowed = [], [f"{path}: {text[match.start():match.start() + 60].splitlines()[0]}" for match in unread]
    for groups in LOADED.findall(text):
        spec = next(group for group in groups if group)
        if "node_modules" in spec.split("/"):
            unfollowed.append(f"{path}: {spec} is an installed package's")
        elif found := imported(root, path, spec):
            files.append(found)
        else:
            unfollowed.append(f"{path}: {spec} names no file")
    return files, unfollowed


def runtime_imports(root, source):
    """The source and every file it loads when run, through the relative imports and re-exports of each in turn: not a
    type-only one, which TypeScript's loaders (tsx, vitest) erase. With it, each load it could not follow (loads), so a
    missed file fails, not passes."""
    seen, todo, unfollowed = set(), [source], []
    while todo:
        path = todo.pop()
        if path in seen:
            continue
        seen.add(path)
        files, unread = loads(root, path)
        todo += files
        unfollowed += unread
    return seen, unfollowed


def windows_yml_suite_command(workflow):
    """The Python program windows.yml's contract suite step runs to list its specs, and REAL_BUILD_SPECS, the two real
    builds' specs it leaves out."""
    builds = re.search(r"(?m)^      REAL_BUILD_SPECS: (.+)$", workflow)
    program = re.search(r"""(?m)^ +\$paths = @\(python -I -c "([^"]+)" \.\./scripts/ci-plan\.py \$env:REAL_BUILD_SPECS\)$""",
                        workflow)
    return program.group(1), builds.group(1)


def windows_yml_paths(root):
    """The cli/-relative filters each `npx vitest run @paths` in windows.yml gives vitest: the contract suite's from the
    checkout's scripts/ci-plan.py, run as the step runs it, and the two real builds' REAL_BUILD_SPECS."""
    program, builds = windows_yml_suite_command((root / ".github/workflows/windows.yml").read_text())
    suite = subprocess.run([sys.executable, "-I", "-c", program, "../scripts/ci-plan.py", builds], cwd=root / "cli",
                           check=True, capture_output=True, text=True).stdout.splitlines()
    return [suite, builds.split(" ")]


def vitest_glob(pattern):
    """A vitest include glob as a regex on a path from the config's folder: `**/` any folders, `*` within a name. Any
    other glob syntax raises, as a pattern read in part would take no file and drop its specs silently."""
    if re.search(r"[?{}\[\]!()|\\]|\*\*(?!/)|[^/]\*\*", pattern):
        raise ValueError(f"not a glob of **/ and * alone: {pattern}")
    return re.compile("".join({"**/": "(?:[^/]+/)*", "*": "[^/]*"}.get(part, re.escape(part))
                              for part in re.split(r"(\*\*/|\*)", pattern)) + r"\Z")


# The loads of the specs windows.yml runs that windows_spec_imports cannot read, each as loads reports it: none hides a
# module a spec runs. Exact, each as often as it occurs: a new one, or one that no longer occurs, fails the walk.
WINDOWS_SPEC_UNREAD = (
    # A folder by new URL, a root a spec runs or reads from: no module.
    "cli/src/devices/codexPluginTrust.spec.ts: ../../../plugins/harness-device names no file",
    "cli/src/devices/codexPluginTrust.spec.ts: ../../../plugins/harness-device names no file",
    "cli/src/harnessDevicePlugin.spec.ts: ../.. names no file",
    "cli/src/lib/tied.spec.ts: ../.. names no file",
    "cli/src/lib/uninstall/removal.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/claudeLists.windows.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/codexQueue.windows.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/dataFolderClaim.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/engineAccount.windows.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/engineProcess.windows.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/noWindow.spec.ts: ../.. names no file",
    "cli/src/lib/windows/oneshot.windows.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/powershellModules.spec.ts: ../.. names no file",
    "cli/src/lib/windows/providerMove.windows.real.spec.ts: ../../.. names no file",
    "cli/src/lib/windows/systemProgram.spec.ts: ../.. names no file",
    # A scratch folder by new URL, which the spec writes into.
    "cli/src/messages/command.windows.spec.ts: ../.tmp/ names no file",
    # tsx's loader by new URL, for a child process: an installed package, no file of the repository.
    "cli/src/lib/engineCommand.spec.ts: ../../node_modules/tsx/dist/loader.mjs is an installed package's",
    "cli/src/lib/engineRuns.spec.ts: ../../node_modules/tsx/dist/loader.mjs is an installed package's",
    "cli/src/lib/fileLock.spec.ts: ../../node_modules/tsx/dist/loader.mjs is an installed package's",
    "cli/src/lib/windows/engineCommand.windows.real.spec.ts: ../../../node_modules/tsx/dist/loader.mjs is an installed "
    "package's",
    # An import() in a child process's script, of a module the spec names by new URL, which the walk reads: the
    # variable named is that URL.
    "cli/src/cable/windowsSerial.spec.ts: import(${JSON.stringify(source)})",
    "cli/src/deviceClaude/codexTurn.spec.ts: import(${JSON.stringify(reader)})",
    "cli/src/lib/engineCommand.spec.ts: import(${JSON.stringify(SOURCE)})",
    "cli/src/lib/engineRuns.spec.ts: import(${JSON.stringify(SOURCE)})",
    "cli/src/lib/fileLock.spec.ts: import(${JSON.stringify(SOURCE)})",
    "cli/src/lib/windows/claudeLists.windows.real.spec.ts: import(${q(LISTS)})",
    "cli/src/lib/windows/claudeLists.windows.real.spec.ts: import(${q(PROCESS)})",
    "cli/src/lib/windows/codexQueue.windows.real.spec.ts: import(${q(QUEUE)})",
    "cli/src/lib/windows/engineAccount.windows.real.spec.ts: import(${JSON.stringify(ACCOUNT)})",
    "cli/src/lib/windows/engineAccount.windows.real.spec.ts: import(${JSON.stringify(PROCESS)})",
    "cli/src/lib/windows/engineCommand.windows.real.spec.ts: import(${JSON.stringify(RECORD)})",
    "cli/src/lib/windows/engineCommand.windows.real.spec.ts: import(${JSON.stringify(SOURCE)})",
    "cli/src/lib/windows/engineProcess.windows.real.spec.ts: import(${JSON.stringify(SOURCE)})",
    "cli/src/lib/windows/oneshot.windows.real.spec.ts: import(${q(SOURCE)})",
    "cli/src/lib/windows/providerMove.windows.real.spec.ts: import(${q(MOVES)})",
    # createRequire, imported and called once to find tsx's path: a package, no file of the repository.
    "cli/src/deviceClaude/codexTurn.spec.ts: createRequire } from 'node:module'",
    "cli/src/deviceClaude/codexTurn.spec.ts: createRequire(import.meta.url).resolve('tsx')).href",
    # A comment's words: "a fresh import (vi.resetModules)".
    "cli/src/hookServer.wait.spec.ts: import (vi.resetModules).",
)


def windows_spec_imports(root, allowed=()):
    """Each tracked test file windows.yml runs, whatever its name, with the tracked files it imports directly but other
    test files. Vitest takes each of windows.yml's filters as a case-insensitive substring of a test file's path from
    cli/, among the files cli/vitest.config.ts includes. A load the walk cannot read (loads) could hide a module a spec
    runs, so it raises unless `allowed` names it, as often as it occurs; one `allowed` names that does not occur raises
    too, so no allowance outlives its load."""
    tracked = {path for path in git_fixture.git(root, "ls-files", "-z").split("\0") if path}
    include = [vitest_glob(glob) for glob in config_list((root / "cli/vitest.config.ts").read_text(), "include")]
    tests = {path for path in tracked if any(glob.match(posixpath.relpath(path, "cli")) for glob in include)}
    filters = [entry for listed in windows_yml_paths(root) for entry in listed]
    imports, unread = {}, []
    for spec in sorted(path for path in tests
                       if any(entry.lower() in posixpath.relpath(path, "cli").lower() for entry in filters)):
        files, unfollowed = loads(root, spec)
        imports[spec] = {path for path in files if path in tracked and path not in tests}
        unread += unfollowed
    new, stale = collections.Counter(unread) - collections.Counter(allowed), \
        collections.Counter(allowed) - collections.Counter(unread)
    if new or stale:
        raise ValueError("a Windows spec loads these by a form or path the walk cannot read: name the module by a "
                         "literal path, or add the load to WINDOWS_SPEC_UNREAD with why it hides none:\n"
                         + "\n".join(sorted(new.elements()))
                         + "\nWINDOWS_SPEC_UNREAD allows these, which no spec loads any more: remove them:\n"
                         + "\n".join(sorted(stale.elements())))
    return imports


def config_list(config, key):
    """The single-quoted entries of a vitest config's `key: [...]` list. A list read in part drops entries silently, so
    a second `key:`, or anything in the brackets besides those entries (a spread, a variable), fails instead."""
    lists = re.findall(rf"\b{key}: \[([^\]]*)\]", re.sub(r"(?m)^\s*//.*$", "", config))
    if len(lists) != 1 or re.sub(r"'[^']+'|[\s,]", "", lists[0]):
        raise ValueError(f"{key}: not one list of single-quoted entries: {lists}")
    return re.findall(r"'([^']+)'", lists[0])


def windows_e2e_drives(config):
    """The Windows e2e config's `include` files, from the repository root, once each has its WINDOWS_E2E_DRIVES entry
    and each entry is for one of them: a file with none would prove code on Windows that no change to it runs."""
    files = [posixpath.normpath(posixpath.join("cli", name)) for name in config_list(config, "include")]
    missing = sorted(set(files) - set(planner.WINDOWS_E2E_DRIVES))
    stale = sorted(set(planner.WINDOWS_E2E_DRIVES) - set(files))
    if missing or stale:
        raise ValueError("say in WINDOWS_E2E_DRIVES what each Windows e2e file drives through the daemon it starts:\n"
                         + "".join(f"{path}: no entry\n" for path in missing)
                         + "".join(f"{path}: an entry, not in the config's include\n" for path in stale))
    return files


def yaml_entries(text):
    """A YAML mapping's keys at its first key's indent, each with the rest of its line and the lines indented below it;
    comment lines left out."""
    text = re.sub(r"(?m)^[ \t]*#.*\n", "", text)
    first = re.search(r"(?m)^([ \t]*)[\w-]", text)
    if first is None:
        return {}
    indent = first.group(1)
    return dict(re.findall(rf"(?m)^{indent}([\w-]+):(.*\n(?:(?:{indent}[ \t]+.*)?\n)*)", text))


def ci_jobs(text):
    """ci.yml's jobs: each id under `jobs:` and its definition."""
    return yaml_entries(yaml_entries(text).get("jobs", ""))


# The store/tools/ entries ci.yml's store-checks job names: the files it runs, and the folder whose package it tests.
STORE_CHECKS_ENTRY = re.compile(r"store/tools/[\w./-]+")
# How a file names another: a quoted path, beside it or from the repository root ('./x.mjs',
# new URL('x.mjs', import.meta.url), 'store/tools/x.mjs'), or a Python module it imports.
QUOTED_NAME = re.compile(r"""['"`]([^'"`\s]*[\w-][^'"`\s]*)['"`]""")
PYTHON_IMPORT = re.compile(r"(?m)^\s*(?:from\s+\.?(\w+)\s+import|import\s+(\w+(?:\s*,\s*\w+)*))")


def store_checks_files(root):
    """store/tools/'s files, and those store-checks runs (a folder it names: every file in it) or reads by name, through
    those files alone. The scan sees only `../` and root-quoted reads; this follows the reads beside a file too."""
    tracked = {path for path in git_fixture.git(root, "ls-files", "-z", "--", "store/tools/").split("\0") if path}

    def named(name):
        return {path for path in tracked if path == name or path.startswith(name.rstrip("/") + "/")}

    job = ci_jobs((root / ".github/workflows/ci.yml").read_text())["store-checks"]
    todo = [path for entry in STORE_CHECKS_ENTRY.findall(job) for path in named(entry)]
    read = set()
    while todo:
        source = todo.pop()
        if source in read:
            continue
        read.add(source)
        text = (root / source).read_bytes().decode(errors="replace")
        names = QUOTED_NAME.findall(text) + [f"{module.strip()}.py" for found in PYTHON_IMPORT.findall(text)
                                             for modules in found for module in modules.split(",") if module.strip()]
        for name in names:
            # From the repository root, a path names a folder as the planner's QUOTED_PATH does: a word alone is no path.
            for target in (posixpath.join(posixpath.dirname(source), name), *(("/" in name) * [name])):
                todo += named(posixpath.normpath(target))
    return tracked, read


def max_build_cmakelists(root):
    """The Max's CMakeLists.txt files its build_reads parses, each with the bases its paths start from (main/'s, and
    every bootloader component's: IDF links each one into the bootloader by itself) and the files it compiles unnamed
    (none: the Max names its sources)."""
    pro, fw = (root / "devices/harness-pro/firmware").resolve(), (root / "devices/harness-max/firmware").resolve()
    return [(fw / "main/CMakeLists.txt", {"${PRO_MAIN}": pro / "main", "${PRO_FW}": pro, '"': fw / "main"}, ()),
            *((path, {"${PRO_FW}": pro}, ()) for path in sorted(fw.glob("bootloader_components/*/CMakeLists.txt")))]


def max_build_reads(root):
    """The Pro's files Harness Max's builds read: build_reads over its CMakeLists.txt files and test scripts."""
    pro, fw = (root / "devices/harness-pro/firmware").resolve(), (root / "devices/harness-max/firmware").resolve()
    bases = {"$pro": pro, "$fw": fw, "$here": fw / "test"}
    return build_reads(root, fw, max_build_cmakelists(root),
                       [(fw / script, bases, ()) for script in ("test/run.sh", "test/golden.sh")])


def eye_build_cmakelists(root):
    """The Eye's CMakeLists.txt its build_reads parses: main/'s, whose quoted paths start from main/, the dial's main/
    or the Pro's firmware/, and which compiles every source under main/ by a glob, not by name: a symlink as the file it
    names."""
    eye, dial, pro = eye_folders(root)
    return [(eye / "main/CMakeLists.txt", {"${DIAL_MAIN}": dial / "main", "${PRO_FW}": pro, '"': eye / "main"},
             sorted(path for path in (eye / "main").rglob("*") if path.is_file()))]


def eye_folders(root):
    return tuple((root / f"devices/{name}/firmware").resolve() for name in ("harness-eye", "harness-device", "harness-pro"))


# A device folder's name, and the ones the Eye's firmware may name: its own, the two the walk follows, and its mockup's
# file (harness-eye-ui.html), which is outside the repository.
DEVICE_FOLDER = re.compile(r"harness-\w+(?:-\w+)*")
EYE_NAMES = {"harness-eye", "harness-pro", "harness-device", "harness-eye-ui"}


def eye_build_reads(root):
    """The Pro's and the dial's files Harness Eye's builds read: build_reads over main/CMakeLists.txt and the test
    scripts (golden.sh builds through eye_render.sh), which compile every source under main/ and test/ by a glob. The
    walk follows the Pro's and the dial's folders only, so a tracked Eye file (vendored components/seeed/'s text aside)
    that names another device's, or a tracked Eye symlink that resolves outside the three, fails it."""
    eye, dial, pro = eye_folders(root)
    tracked = git_fixture.git(root, "ls-files", "-z", "--", "devices/harness-eye/firmware").split("\0")
    reached = set()
    for path in filter(None, tracked):
        if (root / path).is_symlink():
            # By where it resolves, not by its text: a link through a Pro symlink names only the Pro.
            target = (root / path).resolve()
            if not any(target.is_relative_to(folder) for folder in (eye, dial, pro)):
                reached.add(target.relative_to(root.resolve()).as_posix() if target.is_relative_to(root.resolve())
                            else str(target))
        elif not path.startswith("devices/harness-eye/firmware/components/seeed/"):
            reached |= set(DEVICE_FOLDER.findall((root / path).read_bytes().decode(errors="replace"))) - EYE_NAMES
    if reached:
        raise ValueError(f"devices/harness-eye/firmware reaches {', '.join(sorted(reached))}: declare its reads in "
                         "ci-plan.py's DEPENDS and PR_READS, and teach eye_build_reads its folder")
    bases = {"$pro": pro, "$dial": dial, "$fw": eye, "$here": eye / "test"}
    seeds = sorted(path for folder in ("main", "test") for path in (eye / folder).rglob("*") if path.is_file())
    return build_reads(root, eye, eye_build_cmakelists(root),
                       [(eye / script, bases, seeds) for script in ("test/run.sh", "test/golden.sh", "test/eye_render.sh")])


def includes(source, folders):
    """The files a C source's includes reach: #include "x" beside the source (search_folders) and then in the include
    folders its build names, #include <x> in those folders only, as a compiler's -I. A <x> in none of them is the
    toolchain's (a system header); one in them is read, a board header that shadows a system one too (#5393). Each
    include checks only the named folders and, when quoted, the source's own one or two: nothing walks the repository."""
    text = source.read_text()
    quoted = re.findall(r'(?m)^\s*#\s*include\s*"([^"]+)"', text)
    angled = re.findall(r"(?m)^\s*#\s*include\s*<([^>]+)>", text)
    return ([as_named(folder / name) for name in quoted for folder in (*search_folders(source), *folders)
             if (folder / name).is_file()]
            + [as_named(folder / name) for name in angled for folder in folders if (folder / name).is_file()])


TIM_ICONS = "docs/branding/tim/build_icons.py"


def tim_icon_paths(root):
    """The tracked files TIM_ICONS writes or reads, from the paths its source names: a constant, ROOT or HERE joined
    with /, or an f-string whose other parts stand for any name. It imports Pillow, which this job lacks, so it is read
    as source, not run."""
    tree = ast.parse((root / TIM_ICONS).read_text())
    names = {"ROOT": "", "HERE": posixpath.dirname(TIM_ICONS)}
    names.update({node.targets[0].id: node.value.value for node in tree.body if isinstance(node, ast.Assign)
                  and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                  and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)})

    def path_of(node):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, ast.Name):
            return names.get(node.id)
        if isinstance(node, ast.JoinedStr):
            return "".join(part.value if isinstance(part, ast.Constant) else
                           (names.get(part.value.id, "*") if isinstance(part.value, ast.Name) else "*")
                           for part in node.values)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            left, right = path_of(node.left), path_of(node.right)
            return None if left is None or right is None else "/".join(p for p in (left, right) if p)
        return None

    patterns = {path for path in map(path_of, ast.walk(tree))
                if path and re.fullmatch(r"(?:\.github|desktop|docs|mobile)/[\w.*/-]+", path)}
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=root, text=True).split("\0")
    return {path for path in tracked if path and any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns)}


def stale_reads(entries, reads):
    """The entries under devices/ that cover none of a board's reads: PR_READS lines its builds no longer read."""
    return [entry for entry in entries
            if entry.startswith("devices/") and not any(planner.covers(entry, path) for path in reads)]


def as_named(path):
    """A path with its folder resolved and its own name kept, so a symlink stays one: a build reads it where it points,
    but looks for what it names beside it as named."""
    return path.parent.resolve() / path.name


def search_folders(path):
    """The folders a file's quoted names are looked for in (a compiler's #include "x.h", gen_fonts.py's fonts): a
    tool looks beside the file as named, a symlink's folder; its target's too, in case one resolves it."""
    return tuple(dict.fromkeys((path.parent, path.resolve().parent)))


def build_reads(root, fw, bases, scripts):
    """The files outside a device's firmware folder fw that its builds read: each path its CMakeLists.txt files
    (`bases`: each with the bases its paths start from and the files it compiles without naming them) and its test
    scripts (`scripts`: the same, for each script) name, and each file an #include reaches from those (includes():
    "x" beside the source too, <x> only) through the folders named in the same command (CMakeLists.txt is one; a script, one per line, with the words of each array it
    expands). A quoted path in CMakeLists.txt is in the device's main/."""
    # A CMakeLists.txt or script that is a symlink is read where it points.
    read = {path.resolve().relative_to(root.resolve()).as_posix()
            for path in [path for path, _, _ in bases] + [script for script, _, _ in scripts]
            if fw not in path.resolve().parents}
    commands = [(path.read_text(), named, seeds) for path, named, seeds in bases]
    for script, named, seeds in scripts:
        text = script.read_text().replace("\\\n", " ")
        # An array set over several lines (run.sh's voice_inc) names the include folders of the command that expands it.
        # The match ends at the first `)`, so an array must not hold one.
        arrays = {name: words.replace("\n", " ") for name, words in re.findall(r"(?m)^(\w+)=\(([^)]*)\)", text)}
        text = re.sub(r"\$\{(\w+)\[@\]\}", lambda found: arrays.get(found[1], found[0]), text)
        commands += [(line, named, seeds) for line in text.splitlines()]
    for text, named_bases, seeds in commands:
        named = [as_named(named_bases[base] / path)
                 for base, path in re.findall(rf"({'|'.join(map(re.escape, named_bases))})/?([\w./-]+)", text)]
        folders = [path.resolve() for path in dict.fromkeys(named) if path.is_dir()]
        # Seeds walked in a command that names folders follow their own folder's includes too: one that names none adds
        # nothing.
        todo, seen = [path for path in named if path.is_file()] + (list(seeds) if folders else []), set()
        while todo:
            source = todo.pop()
            if source in seen:
                continue
            seen.add(source)
            if fw not in source.resolve().parents:
                read.add(source.resolve().relative_to(root.resolve()).as_posix())
            if source.suffix in (".c", ".h", ".inc"):
                todo += includes(source, folders)
    return read


def pro_sim_reads(root):
    """The files the Pro sim's build reads: test/pro_sim.sh, each file it names under $m (firmware/main), $here
    (firmware/test) or $fw (firmware), globs expanded, one real file of each folder it names, each file a quoted
    #include reaches (includes(): "x" through the source's own folder and those folders, <x> through those folders), and each file a Python input names by a quoted
    name in a named file's folder (gen_fonts.py bakes more fonts than --font). cJSON comes from ESP-IDF, outside the
    repo."""
    fw = (root / "devices/harness-pro/firmware").resolve()
    script = fw / "test/pro_sim.sh"
    bases = {"m": fw / "main", "here": fw / "test", "fw": fw}
    named = [script]
    for base, path in re.findall(r'"?\$(m|here|fw)\b"?(?:/([\w./*-]+))?', script.read_text()):
        named += sorted(map(as_named, bases[base].glob(path))) if "*" in path else [as_named(bases[base] / path)]
    folders = [path.resolve() for path in dict.fromkeys(named) if path.is_dir()]
    todo = [path for path in named if path.is_file()]
    todo += [min(path for path in folder.iterdir() if path.is_file()) for folder in folders]
    beside = {folder for path in todo for folder in search_folders(path)}
    read, seen = set(), set()
    while todo:
        source = todo.pop()
        if source in seen:
            continue
        seen.add(source)
        read.add(source.resolve().relative_to(root.resolve()).as_posix())
        if source.suffix in (".c", ".h", ".inc"):
            todo += includes(source, folders)
        if source.suffix == ".py":
            for name in re.findall(r"""['"]([\w.-]+\.\w+)['"]""", source.read_text()):
                todo += [as_named(folder / name) for folder in beside if (folder / name).is_file()]
    return read


class SelectionTests(unittest.TestCase):
    def test_backend_changes_run_the_integration_shards_and_nothing_else_does(self):
        # Task #2459: the Super Tab integration suite runs in PR CI for backend changes only.
        self.assertEqual(planner.JOBS["backend"], {"backend-desk", "backend-integration"})
        self.assertEqual(planner.select(["backend/integration/superTabs.test.ts"])[0], {"backend", "cross-read-scan"})
        others = set().union(*(jobs for suite, jobs in planner.JOBS.items() if suite != "backend"))
        self.assertNotIn("backend-integration", others)
        self.assertNotIn("backend", planner.NOT_READ)

    def test_a_desktop_file_the_phone_tests_read_runs_mobile_checks(self):
        # The phone's tests compare these; a desktop-only PR that changed one such file passed its own CI and failed two
        # batches later (River, 2026-11-03).
        # The CLI's engineLabs.spec.ts reads engine_identity.dart too (#5214).
        # The phone's sign-in page check and catcher are copies of the Desktop's, and its page check is held to the
        # daemon's pins (#5897).
        for path, also in [("desktop/lib/widgets/engine_identity.dart", {"cli"}),
                           ("desktop/test/support/real_fonts.dart", set()),
                           ("desktop/lib/accounts/redirect_catcher.dart", set()),
                           ("desktop/lib/accounts/sign_in_page.dart", set())]:
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], {"cross-read-scan", "desktop", "mobile"} | also)
        self.assertIn("mobile", planner.select(["cli/src/lib/engineSignIn.ts"])[0])
        self.assertEqual(planner.select(["desktop/lib/main.dart"])[0], {"cross-read-scan", "desktop"})

    def test_a_desktop_change_on_main_keeps_backends_result_only_when_backend_reads_none_of_it(self):
        # Task #4511: a backend test reads only the desktop files it declares; declaring more reran backend after every
        # Update branch that brought a desktop change.
        for path in ["desktop/lib/widgets/pane_grid.dart", "desktop/lib/screens/swarm_screen.dart"]:
            with self.subTest(path=path):
                self.assertFalse(planner.reads("backend", path))
        for path in ["desktop/lib/measurement/setup_transport.dart"]:
            with self.subTest(path=path):
                self.assertTrue(planner.reads("backend", path))
        # remoteWindows.spec.ts imports terminalRelay.ts: its window bound fails when the relay's buckets change.
        for path in ["backend/src/lib/deviceAckCore.ts", "backend/src/lib/desk.ts", "backend/src/lib/terminalRelay.ts",
                     "backend/src/routes/voice.ts"]:
            with self.subTest(path=path):
                self.assertTrue(planner.reads("cli", path))
                self.assertTrue(planner.reads("windows-e2e", path))
                self.assertIn("cli", planner.select([path])[0])
        # The CLI holds the backend's panes a tab (agentClient/deskTab.spec.ts), so that file alone runs its suite (#5656).
        self.assertEqual(planner.select(["backend/src/lib/desk.ts"])[0],
                         {"backend", "cli", "cross-read-scan", "mobile", "website"})

    def test_every_desktop_file_the_phone_tests_read_selects_mobile(self):
        # The phone's tests name what they read as '../desktop/<path>', or an import of '../../desktop/<path>'.
        root = REPOSITORY
        full_checkout(self, "mobile/test")
        tests = sorted((root / "mobile/test").rglob("*.dart"))
        named = set()
        for test in tests:
            text = test.read_text()
            named |= {"desktop/" + m for m in re.findall(r"'(?:\.\./)+desktop/([\w/.-]+\.dart)'", text)}
        self.assertIn("desktop/lib/widgets/engine_identity.dart", named)
        for path in sorted(named):
            with self.subTest(path=path):
                self.assertTrue((root / path).exists(), path)
                self.assertIn("mobile", planner.select([path])[0])

    def test_pr_integration_shards_restore_a_mongod_cache_that_main_saves(self):
        # A cache a PR saves is visible to that PR only; one saved on main is visible to every PR (review of #2804).
        workflows = Path(__file__).resolve().parents[2] / ".github/workflows"
        ci = (workflows / "ci.yml").read_text()
        job = re.search(r"(?m)^  backend-integration:\n((?:(?:    .*)?\n)+)", ci).group(1)
        self.assertIn("actions/cache/restore@", job)
        self.assertNotRegex(job, r"actions/cache(/save)?@")
        key = re.search(r"(?m)^\s+key: (super-tab-mongod-.+)$", job).group(1)
        saver = (workflows / "backend-cache.yml").read_text()
        self.assertRegex(saver, r"(?ms)^on:.*^  push:\n    branches: \[main\]")
        self.assertIn("actions/cache/save@", saver)
        # A manual run from another branch would save a cache only that branch reads (review of #2822).
        self.assertRegex(saver, r"(?m)^  mongod:\n    if: github\.ref == 'refs/heads/main'$")
        self.assertIn(f"key: {key}", saver)
        self.assertIn("path: /tmp/harness-super-tab-mongodb-binaries", job)
        self.assertIn("path: /tmp/harness-super-tab-mongodb-binaries", saver)

    def test_docs_workflows_scripts_and_unknown_paths_need_only_process_checks(self):
        # README.md is no example: the agents page links it, so the website reads it (LISTING_FILES).
        for path in ["docs/guide.md", "CHANGELOG.md", "scripts/whatever.py", ".github/workflows/ci.yml", "Makefile",
                     "surprise.py"]:
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], set())

    def test_each_component_owns_only_its_own_suite(self):
        # What else a path selects is what other suites declare reading (DEPENDS), tested below.
        for path, expected in {
            "cli/src/lib/relayFrames.ts": {"cli"}, "tests/fixture.ts": {"cli"},
            "desktop/test/log_redact_test.dart": {"desktop"}, "tui/src/main.rs": {"tui"},
            "backend/src/app.ts": {"backend"}, "companions/src/a.ts": {"companions"},
            "website/app/page.tsx": {"website"}, "os/root/usr/lib/session": {"os"},
            "provider/spec.md": {"provider"}, "devices/harness-device/firmware/main/main.c": {"firmware"},
            "devices/harness-pro/firmware/main/app/pro_app.c": {"firmware", "pro"},
            "devices/harness-pro/README.md": {"firmware", "pro"}, "devices/harness-pro-other/x.c": {"firmware"},
            "mobile/pubspec.lock": {"mobile"}, "daemons/tools/card.mjs": {"daemons"},
            "pty/src/stream.rs": {"pty"},
            "device-app/src-tauri/src/lib.rs": {"device-app"}, "device-app/ui/src/main.ts": {"device-app"},
        }.items():
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), expected)

    def test_harness_max_runs_its_own_jobs_on_its_own_paths_and_on_the_pro_files_it_compiles(self):
        # Max compiles Pro files where they are: a PR that changes one runs Max's jobs too (PR_READS), any other Pro
        # change runs none of them. A Max PR updated from main reruns them after any Pro change there (DEPENDS).
        self.assertEqual(planner.JOBS["max"], {"max-host-checks", "max-firmware-build", "max-golden"})
        self.assertEqual(planner.MANUAL["max"], {"max"})
        # Max owns only its own folder: the Pro's stays the Pro's.
        for path, expected in {"devices/harness-max/firmware/main/app/max_app.c": {"firmware", "max"},
                               "devices/harness-max-other/x.c": {"firmware"},
                               "devices/harness-pro/firmware/main/app/pro_app.c": {"firmware", "pro"}}.items():
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), expected)
        # (cross-read-scan: any change to a component's own file runs it, as on main. cli: any Pro firmware change runs
        # the dial app eval's tier A, which builds the Pro sim in cli-tests.)
        scan = {"cross-read-scan"}
        self.assertEqual(planner.select(["devices/harness-max/firmware/main/app/max_app.c"])[0], {"firmware", "max"} | scan)
        self.assertEqual(planner.select(["devices/harness-pro/firmware/main/cable/pro_cable.c"])[0],
                         {"cli", "firmware", "pro", "max"} | scan)
        self.assertEqual(planner.select(["devices/harness-pro/firmware/main/app/pro_app.c"])[0],
                         {"cli", "firmware", "pro"} | scan)
        self.assertEqual(planner.select(["devices/harness-pro/firmware/main/display/terminal.c"])[0],
                         {"cli", "firmware", "pro", "max", "eye"} | scan)
        self.assertEqual(planner.select(["devices/harness-device/firmware/main/main.c"])[0], {"firmware"} | scan)
        # A Pro change on main is an input of Max's result, so Update branch does not reuse it.
        self.assertTrue(planner.reads("max", "devices/harness-pro/firmware/main/display/terminal.h"))
        self.assertFalse(planner.reads("pro", "devices/harness-max/firmware/main/app/max_app.c"))

    def test_every_pro_file_the_max_builds_read_selects_max(self):
        # A Pro file the Max starts to compile or include must run Max's jobs on a Pro-only PR, or a Pro change breaks
        # the Max build unseen until the next Max PR.
        full_checkout(self, "devices/harness-max/firmware", "devices/harness-pro/firmware")
        read = max_build_reads(REPOSITORY)
        # Talk compiles the Pro's voice where it is: on the board, and on the host over the host_esp stubs run.sh names
        # in its voice_inc array.
        for path in ("devices/harness-pro/firmware/main/display/terminal.h", "devices/harness-pro/firmware/main/pod/pod_mem.h",
                     "devices/harness-pro/firmware/scripts/gen_fonts.py", "devices/harness-pro/firmware/test/host_esp/esp_log.h",
                     "devices/harness-pro/firmware/main/audio/pro_voice.c",
                     "devices/harness-pro/firmware/test/host_esp/esp_random.h"):
            self.assertIn(path, read)
        self.assertNotIn("devices/harness-pro/firmware/main/app/pro_app.c", read)
        # The Max's bootloader compiles the Pro's wdt_pc hook where it is; c5_hold is the Pro module's alone. Every
        # bootloader component is parsed, so a Max one that compiled c5_hold.c would put it in `read`.
        self.assertIn("devices/harness-pro/firmware/bootloader_components/wdt_pc/wdt_pc.c", read)
        self.assertEqual([p for p in read if "/c5_hold/" in p], [])
        # A Max CMakeLists.txt that names the Pro is parsed above or its reads are listed by hand below; one that is
        # neither would read Pro files the scan never sees.
        parsed = {path.relative_to(REPOSITORY.resolve()).as_posix() for path, _, _ in max_build_cmakelists(REPOSITORY)}
        by_hand = {"devices/harness-max/firmware/CMakeLists.txt"}
        cmakelists = subprocess.check_output(["git", "ls-files", "-z", "--", "devices/harness-max/*CMakeLists.txt"],
                                             cwd=REPOSITORY, text=True).split("\0")
        for path in sorted(path for path in cmakelists if path and "harness-pro" in (REPOSITORY / path).read_text()):
            with self.subTest(cmakelists=path):
                self.assertIn(path, parsed | by_hand)
        # Two reads the scan cannot see: the top-level CMakeLists.txt puts the Pro's patched USB-Serial-JTAG driver in
        # place of IDF's (EXTRA_COMPONENT_DIRS), and test_max_icons.py runs gen_app_icons.py --max --check. The build
        # takes the driver's whole folder, so every file in it must select max, not one picked to stand for it.
        driver = subprocess.check_output(["git", "ls-files", "-z", "--",
                                          "devices/harness-pro/firmware/components/esp_driver_usb_serial_jtag/"],
                                         cwd=REPOSITORY, text=True).split("\0")
        unscanned = {path for path in driver if path} | {"devices/harness-pro/firmware/scripts/gen_app_icons.py"}
        self.assertGreater(len(unscanned), 2)
        for path in sorted(read | unscanned):
            with self.subTest(path=path):
                self.assertIn("max", planner.select([path])[0])
        self.assertEqual(stale_reads(planner.PR_READS["max"], read | unscanned), [],
                         "PR_READS['max'] lists Pro paths the Max's builds no longer read: drop them, or, for a read the "
                         "scan cannot see, add it to `unscanned` here with its reason")

    def test_every_file_tims_icon_script_writes_or_reads_runs_the_firmware_checks(self):
        # firmware-checks runs the Pro's test_app_icons.py, which runs build_icons.py --check over every icon it draws
        # for the apps and the devices from the one master. #6229 took one of them away in a mobile-only PR, its plan
        # left firmware-checks out, and main's check went red. A deletion selects by these same paths.
        full_checkout(self, TIM_ICONS, "mobile/android/app/src/main/res", "desktop/macos/Runner")
        paths = tim_icon_paths(REPOSITORY) | {TIM_ICONS}
        for path in ("desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json",
                     "desktop/macos/Runner/AppIcon.icon/icon.json", "desktop/windows/runner/resources/app_icon.ico",
                     "docs/branding/tim/tim-framed.svg", "mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher.png",
                     "mobile/android/app/src/main/res/drawable/ic_launcher_monochrome.xml",
                     "mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-20x20@1x.png"):
            self.assertIn(path, paths)
        self.assertNotIn("mobile/android/app/src/main/res/values/styles.xml", paths)
        for path in sorted(paths):
            with self.subTest(path=path):
                self.assertIn("firmware", planner.select([path])[0])
                # Reuse: a change under .github/ already reruns every suite.
                self.assertTrue(path.startswith(".github/") or planner.reads("firmware", path))

    def test_harness_max_adds_jobs_of_its_own_and_leaves_the_dial_and_pro_jobs_as_they_were(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
        jobs = dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", workflow))
        # A Max failure never fails a Dial or Pro job: no job's definition names the Max. firmware-checks reads the Max's
        # hello on purpose (#5049), through the Pro's test_upload_checks.sh.
        for job in ("firmware-checks", "pro-firmware-build", "pro-golden"):
            with self.subTest(job=job):
                self.assertNotIn("harness-max", jobs[job])
                self.assertNotIn("max", re.findall(r"needs\.plan\.outputs\.(\w+)", jobs[job]))
        # Max's host contracts run in its own job, set up as the firmware host job is; its image must fit ota_0, and its
        # golden is checked on macOS arm64, where it is recorded, as the Pro's.
        for job, texts in {"max-host-checks": ("needs.plan.outputs.max == 'true'", "clang-18", "pillow==12.1.1",
                                               "bash devices/harness-max/firmware/test/run.sh"),
                           "max-firmware-build": ("harness_max.bin", "ota_0"),
                           "max-golden": ("macos-15", "bash test/golden.sh --check")}.items():
            for text in texts:
                with self.subTest(job=job, text=text):
                    self.assertIn(text, jobs.get(job, ""))

    def test_harness_eye_runs_its_own_jobs_on_its_own_paths_and_on_the_shared_files_it_compiles(self):
        # The Eye compiles the Pro's compositor and the dial's cable where they are: a PR that changes one of those runs
        # the Eye's jobs too (PR_READS), any other Pro or dial change runs none. An Eye PR updated from main reruns them
        # after any Pro or dial firmware change there (DEPENDS).
        self.assertEqual(planner.JOBS["eye"], {"eye-host-checks", "eye-firmware-build", "eye-golden"})
        self.assertEqual(planner.MANUAL["eye"], {"eye"})
        self.assertEqual(planner.owners("devices/harness-eye/firmware/main/core/eye_machine.c"), {"firmware", "eye"})
        self.assertEqual(planner.select(["devices/harness-eye/firmware/main/core/eye_machine.c"])[0],
                         {"firmware", "eye", "cross-read-scan"})
        for path in ("devices/harness-pro/firmware/main/display/pro_frame.c", "devices/harness-device/firmware/main/cable_frame.c",
                     "devices/harness-device/firmware/main/hello_pace.c",
                     "devices/harness-device/firmware/test/vectors/cable_frame.txt"):
            with self.subTest(path=path):
                self.assertIn("eye", planner.select([path])[0])
        self.assertNotIn("eye", planner.select(["devices/harness-pro/firmware/main/app/pro_app.c"])[0])
        # A Pro or dial change on main is an input of the Eye's result, so Update branch does not reuse it.
        self.assertTrue(planner.reads("eye", "devices/harness-pro/firmware/main/app/pro_app.c"))
        self.assertTrue(planner.reads("eye", "devices/harness-device/firmware/main/main.c"))
        self.assertFalse(planner.reads("pro", "devices/harness-eye/firmware/main/core/eye_machine.c"))

    def test_every_shared_file_the_eye_builds_read_selects_eye(self):
        # A Pro or dial file the Eye starts to compile or include must run the Eye's jobs on a PR that changes only it,
        # or that PR breaks the Eye's build unseen until the next Eye PR.
        full_checkout(self, "devices/harness-eye/firmware", "devices/harness-pro/firmware", "devices/harness-device/firmware")
        read = eye_build_reads(REPOSITORY)
        for path in ("devices/harness-pro/firmware/main/display/pro_frame.c", "devices/harness-pro/firmware/main/display/terminal.h",
                     "devices/harness-pro/firmware/main/pod/pod_draw.c", "devices/harness-pro/firmware/scripts/gen_fonts.py",
                     "devices/harness-pro/firmware/fonts/LiberationSans-Regular.ttf",
                     "devices/harness-pro/firmware/test/host_esp/esp_log.h",
                     "devices/harness-device/firmware/main/cable_frame.c", "devices/harness-device/firmware/main/hello_pace.c",
                     "devices/harness-device/firmware/scripts/gen_cable_vectors.py",
                     "devices/harness-device/firmware/test/test_cable_frame.c",
                     "devices/harness-device/firmware/test/vectors/cable_frame.txt"):
            self.assertIn(path, read)
        self.assertNotIn("devices/harness-pro/firmware/main/app/pro_app.c", read)
        # An Eye CMakeLists.txt that names the Pro or the dial is parsed above; one that is not would read files the scan
        # never sees.
        parsed = {path.relative_to(REPOSITORY.resolve()).as_posix() for path, _, _ in eye_build_cmakelists(REPOSITORY)}
        cmakelists = subprocess.check_output(["git", "ls-files", "-z", "--", "devices/harness-eye/*CMakeLists.txt"],
                                             cwd=REPOSITORY, text=True).split("\0")
        for path in sorted(path for path in cmakelists
                           if path and re.search(r"harness-(pro|device)", (REPOSITORY / path).read_text())):
            with self.subTest(cmakelists=path):
                self.assertIn(path, parsed)
        for path in sorted(read):
            with self.subTest(path=path):
                self.assertIn("eye", planner.select([path])[0])
        self.assertEqual(stale_reads(planner.PR_READS["eye"], read), [],
                         "PR_READS['eye'] lists Pro or dial paths the Eye's builds no longer read: drop them, or, for a "
                         "read the scan cannot see, teach eye_build_reads to see it")

    def eye_tree(self, root, files):
        """A small Eye, Pro and dial in a git checkout at root: the base files, then `files` (a str is a file's text, a
        Path a symlink's target)."""
        eye = "devices/harness-eye/firmware"
        base = {f"{eye}/main/CMakeLists.txt": 'idf_component_register(SRCS "${PRO_FW}/main/display/frame.c"\n'
                                              '    INCLUDE_DIRS "." "${PRO_FW}/main/display")\n',
                # A product name in copy, and the mockup's, are no folder; vendored code is left out.
                f"{eye}/main/core/eye.c": "// harness-eye draws the mockup's (harness-eye-ui.html) look; the dial is "
                                          "harness-device, the Pro harness-pro.\n",
                f"{eye}/components/seeed/sscma_client/README.md": "Tested beside harness-max.\n",
                **{f"{eye}/test/{script}": "" for script in ("run.sh", "golden.sh", "eye_render.sh")},
                "devices/harness-pro/firmware/main/display/frame.c": "",
                "devices/harness-pro/firmware/main/app/pro_app.c": "",
                "devices/harness-device/firmware/main/cable_frame.c": ""}
        for path, content in {**base, **files}.items():
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            if isinstance(content, Path):
                (root / path).symlink_to(content)
            else:
                (root / path).write_text(content)
        git_fixture.init(root)
        git_fixture.git(root, "add", "-A")

    def test_the_scan_follows_an_angle_include_through_the_builds_include_folders(self):
        # A board header named like a system one shadows it through the build's include folders (#5393): the Eye's
        # <string.h> is the Pro's display/string.h, and a change to it must run the Eye's jobs. A system header found
        # in none of those folders is the toolchain's, outside the repository.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.eye_tree(root, {"devices/harness-eye/firmware/main/core/eye.c": "#include <string.h>\n#include <stdio.h>\n",
                                 # No space after include is C too, in both forms.
                                 "devices/harness-pro/firmware/main/display/string.h": '#include<frame_api.h>\n'
                                                                                       '#include"frame_x.h"\n',
                                 "devices/harness-pro/firmware/main/display/frame_api.h": "",
                                 "devices/harness-pro/firmware/main/display/frame_x.h": "",
                                 # The Eye compiles pro_app.c through this symlink; its <stdio.h> sits beside it, in no
                                 # include folder the build names: <> never looks beside the source.
                                 "devices/harness-eye/firmware/main/core/zz.c":
                                     Path("../../../../harness-pro/firmware/main/app/pro_app.c"),
                                 "devices/harness-pro/firmware/main/app/pro_app.c": "#include <stdio.h>\n",
                                 "devices/harness-pro/firmware/main/app/stdio.h": ""})
            read = eye_build_reads(root)
            self.assertIn("devices/harness-pro/firmware/main/display/string.h", read)
            self.assertIn("devices/harness-pro/firmware/main/display/frame_api.h", read)
            self.assertIn("devices/harness-pro/firmware/main/display/frame_x.h", read)
            self.assertIn("devices/harness-pro/firmware/main/app/pro_app.c", read)
            self.assertNotIn("devices/harness-pro/firmware/main/app/stdio.h", read)

    def test_a_board_read_no_scan_finds_is_stale(self):
        # PR_READS rots the other way too: an entry the board no longer reads runs its jobs on PRs that cannot break it,
        # and hides the real reads among dead ones (#5393).
        reads = {"devices/harness-pro/firmware/main/pod/pets.c", "devices/harness-pro/firmware/fonts/Inter-Bold.ttf"}
        self.assertEqual(stale_reads(("devices/harness-pro/firmware/main/pod/pets.c", "devices/harness-pro/firmware/fonts/",
                                      "devices/harness-pro/firmware/main/pod/pod_calm.c", ".github/assets/apps/"), reads),
                         ["devices/harness-pro/firmware/main/pod/pod_calm.c"])

    def test_the_eye_scan_reads_a_symlinked_source_where_it_points(self):
        # CMake's GLOB_RECURSE and run.sh compile a symlink under main/ as the file it names: a Pro file reached so is
        # read, not an Eye file.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.eye_tree(root, {"devices/harness-eye/firmware/main/core/zz.c":
                                 Path("../../../../harness-pro/firmware/main/app/pro_app.c")})
            self.assertIn("devices/harness-pro/firmware/main/app/pro_app.c", eye_build_reads(root))

    def test_the_eye_scan_fails_on_a_device_folder_it_does_not_walk(self):
        # The walk knows the Pro's and the dial's folders only: an Eye that names another device's, in a file or a
        # symlink, fails it, rather than leave that device's files unread and its PRs blind to the Eye.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.eye_tree(root, {})
            self.assertNotIn("devices/harness-pro/firmware/main/app/pro_app.c", eye_build_reads(root))
        # A symlink fails by where it resolves, whatever its target's text names: the file the scan parses or runs too,
        # and one that reaches another device through a Pro symlink.
        max_h = {"devices/harness-max/firmware/main/max.h": ""}
        for name, content, files, reached in [
                ("main/core/max.c", "// Draws as harness-max does.\n", max_h, "harness-max"),
                ("main/core/max.h", Path("../../../../harness-max/firmware/main/max.h"), max_h, "harness-max"),
                # Vendored code's text is not checked, but IDF builds the component: its symlinks are.
                ("components/seeed/sscma_client/max.c", Path("../../../../../harness-max/firmware/main/max.h"), max_h,
                 "harness-max"),
                ("main/CMakeLists.txt", Path("../../../../tools/CMakeLists.txt"), {"tools/CMakeLists.txt": ""},
                 "tools/CMakeLists.txt"),
                ("test/run.sh", Path("../../../harness-pro/firmware/test/max_run.sh"),
                 {"devices/harness-pro/firmware/test/max_run.sh": Path("../../../harness-max/firmware/test/run.sh"),
                  "devices/harness-max/firmware/test/run.sh": ""}, "harness-max/firmware/test/run.sh")]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                self.eye_tree(root, {f"devices/harness-eye/firmware/{name}": content, **files})
                with self.assertRaisesRegex(ValueError, rf"{re.escape(reached)}.*DEPENDS.*PR_READS"):
                    eye_build_reads(root)

    def test_a_file_the_scans_parse_or_run_is_read_where_it_points(self):
        # A CMakeLists.txt or test script that is a symlink is built from the file it names: that file is read.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            eye_cmake = "devices/harness-pro/firmware/eye/CMakeLists.txt"
            self.eye_tree(root, {
                "devices/harness-eye/firmware/main/CMakeLists.txt": Path("../../../harness-pro/firmware/eye/CMakeLists.txt"),
                eye_cmake: 'idf_component_register(SRCS "${PRO_FW}/main/display/frame.c")\n',
                "devices/harness-eye/firmware/test/run.sh": Path("../../../harness-pro/firmware/test/eye_run.sh"),
                "devices/harness-pro/firmware/test/eye_run.sh": "",
                **{f"devices/harness-max/firmware/{path}": "" for path in ("main/CMakeLists.txt", "test/run.sh",
                                                                            "test/golden.sh")},
                "devices/harness-max/firmware/bootloader_components/hook/CMakeLists.txt":
                    Path("../../../../harness-pro/firmware/bootloader_components/hook/CMakeLists.txt"),
                "devices/harness-pro/firmware/bootloader_components/hook/CMakeLists.txt": "",
                "devices/harness-pro/firmware/test/pro_sim.sh": Path("../../../harness-device/firmware/test/sim.sh"),
                "devices/harness-device/firmware/test/sim.sh": ""})
            for scan, path in [(eye_build_reads, eye_cmake), (eye_build_reads, "devices/harness-pro/firmware/test/eye_run.sh"),
                               (max_build_reads, "devices/harness-pro/firmware/bootloader_components/hook/CMakeLists.txt"),
                               (pro_sim_reads, "devices/harness-device/firmware/test/sim.sh")]:
                with self.subTest(scan=scan.__name__, path=path):
                    self.assertIn(path, scan(root))

    def test_the_pro_sim_scan_reads_a_symlinked_file_where_it_points(self):
        # A file the sim's script reaches by a glob, as a named folder's first file or as a Python input beside it is read
        # where it points.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pro, dial = root / "devices/harness-pro/firmware", root / "devices/harness-device/firmware"
            for path, text in {pro / "test/pro_sim.sh": "cc $m/display/*.c -I$m/fonts $fw/scripts/gen.py\n",
                               pro / "scripts/gen.py": "FONT = 'font.ttf'\n", dial / "main/main.c": "",
                               dial / "fonts/a.ttf": "", dial / "fonts/b.ttf": ""}.items():
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
            for path, target in {pro / "main/display/zz.c": "../../../../harness-device/firmware/main/main.c",
                                 pro / "main/fonts/a.ttf": "../../../../harness-device/firmware/fonts/a.ttf",
                                 pro / "scripts/font.ttf": "../../../harness-device/firmware/fonts/b.ttf"}.items():
                path.parent.mkdir(parents=True, exist_ok=True)
                path.symlink_to(target)
            self.assertLessEqual({"devices/harness-device/firmware/main/main.c", "devices/harness-device/firmware/fonts/a.ttf",
                                  "devices/harness-device/firmware/fonts/b.ttf"}, pro_sim_reads(root))

    def test_a_symlinked_file_is_searched_beside_its_link(self):
        # The compiler looks for a quoted #include beside a source as it is named, and gen_fonts.py for a font beside
        # the --font it is given: a symlink's folder, which the scans search as well as its target's.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pro, dial = root / "devices/harness-pro/firmware", root / "devices/harness-device/firmware"
            for path, text in {pro / "test/pro_sim.sh": "cc $m/display/*.c -I$m/fonts $fw/scripts/gen.py\n",
                               pro / "scripts/gen.py": "FONT = 'c.ttf'\n", pro / "main/display/frame.h": "",
                               pro / "main/fonts/c.ttf": "", dial / "main/main.c": '#include "frame.h"\n',
                               dial / "fonts/a.ttf": ""}.items():
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
            for path, target in {pro / "main/display/zz.c": "../../../../harness-device/firmware/main/main.c",
                                 pro / "main/fonts/a.ttf": "../../../../harness-device/firmware/fonts/a.ttf"}.items():
                path.symlink_to(target)
            self.assertLessEqual({"devices/harness-pro/firmware/main/display/frame.h",
                                  "devices/harness-pro/firmware/main/fonts/c.ttf"}, pro_sim_reads(root))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pro = "devices/harness-pro/firmware/main"
            self.eye_tree(root, {"devices/harness-eye/firmware/main/CMakeLists.txt":
                                     'idf_component_register(SRCS "${PRO_FW}/main/pod/pod_draw.c"\n'
                                     '    INCLUDE_DIRS "." "${PRO_FW}/main/display")\n',
                                 f"{pro}/pod/pod_draw.c": Path("../app/pro_app.c"),
                                 f"{pro}/app/pro_app.c": '#include "pod_draw.h"\n', f"{pro}/pod/pod_draw.h": ""})
            self.assertIn(f"{pro}/pod/pod_draw.h", eye_build_reads(root))

    def test_harness_eye_adds_jobs_of_its_own(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
        jobs = dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", workflow))
        # An Eye failure never fails a Dial, Pro or Max job: no job's definition names the Eye.
        for job in ("firmware-checks", "pro-firmware-build", "pro-golden", "max-host-checks", "max-firmware-build",
                    "max-golden"):
            with self.subTest(job=job):
                self.assertNotIn("harness-eye", jobs[job])
                self.assertNotIn("eye", re.findall(r"needs\.plan\.outputs\.(\w+)", jobs[job]))
        # The Eye's host contracts run in its own job, set up as the firmware host job is; its image must fit factory,
        # and its golden is checked on macOS arm64, where it is recorded, as the Pro's.
        for job, texts in {"eye-host-checks": ("needs.plan.outputs.eye == 'true'", "clang-18", "pillow==12.1.1",
                                               "components/json", "bash devices/harness-eye/firmware/test/run.sh"),
                           "eye-firmware-build": ("needs.plan.outputs.eye == 'true'", "espressif/idf:v5.5.4",
                                                  "harness_eye.bin", "factory"),
                           "eye-golden": ("needs.plan.outputs.eye == 'true'", "macos-15", "pillow==12.1.1",
                                          "PRO_FONT: fonts/LiberationSans-Regular.ttf",
                                          "bash test/golden.sh --check")}.items():
            for text in texts:
                with self.subTest(job=job, text=text):
                    self.assertIn(text, jobs.get(job, ""))
        self.assertIn("eye-host-checks, eye-firmware-build, eye-golden", jobs["required"])

    def test_the_maxs_hello_flip_runs_the_upload_guards_test(self):
        # upload-firmware.sh refuses a Max release unless the Max's main/CMakeLists.txt defines CABLE_HELLO_OTA=1, and the
        # Pro's test_upload_checks.sh holds that check to the repository's own file: a PR that changes the hello must run
        # it. It runs in firmware-checks, through the Pro's run.sh, which every devices/ change selects.
        test = "devices/harness-pro/firmware/test"
        full_checkout(self, ".github/workflows/ci.yml", f"{test}/run.sh", f"{test}/test_upload_checks.sh")
        self.assertIn("firmware", planner.select(["devices/harness-max/firmware/main/CMakeLists.txt"])[0])
        self.assertEqual(planner.JOBS["firmware"], {"firmware-checks"})
        # The step, uncommented (ci_jobs leaves comment lines out), as a line of its own: nothing after it forgives a
        # failure, nor does the job.
        job = ci_jobs((REPOSITORY / ".github/workflows/ci.yml").read_text())["firmware-checks"]
        [step] = [step for step in re.split(r"(?m)^      - ", job)
                  if re.search(rf"(?m)^\s+bash {re.escape(test)}/run\.sh$", step)]
        self.assertNotIn("continue-on-error", step)
        self.assertNotIn("continue-on-error", job.split("\n    steps:\n", 1)[0])
        # run.sh takes down every failure from its start and ends with 1 after any, held here too: its own test_checks.py
        # runs inside it, and a run.sh that forgives reds would forgive that one. It reaches the call, which is a line of
        # its own: no exit at the top level before it (the `exit 1`s of its checks are inside them).
        run_sh = (REPOSITORY / f"{test}/run.sh").read_text()
        self.assertRegex(run_sh, r"(?m)^set -Euo pipefail$")
        self.assertEqual(re.findall(r"(?m)^(?!\s*#).*\btrap .*\bERR$", run_sh),
                         ["    trap - ERR", """trap 'red "$LINENO" "$BASH_COMMAND"' ERR"""])
        self.assertEqual(re.findall(r"(?m)^(?!\s*#).*\btrap .*\bEXIT\b.*$", run_sh), ["trap finish EXIT"])
        [finish] = re.findall(r"(?ms)^finish\(\) \{\n(.*?)^\}$", run_sh)
        self.assertRegex(finish, r"(?m)^    \[\[ \$\{#reds\[@\]\} -eq 0 \]\] \|\| \{ .*; exit 1; \}$")
        self.assertRegex(run_sh, r'(?m)^python3 "\$here/test_checks\.py"')
        call = re.search(r'(?m)^bash "\$here/test_upload_checks\.sh"$', run_sh)
        self.assertIsNotNone(call)
        self.assertEqual(re.findall(r"(?m)^exit\b.*$", run_sh[:call.start()]), [])
        # The test keeps the case that reads the repository's own hello (no UPLOAD_FW_HELLO_CMAKELISTS in its place, set
        # nowhere but as a prefix of one command), and its failures fail it. That case is past_hello, as the hello offers
        # updates (CABLE_HELLO_OTA=1); it would be hello_refused were the hello turned off.
        checks = (REPOSITORY / f"{test}/test_upload_checks.sh").read_text()
        self.assertRegex(checks, r'(?m)^(hello_refused|past_hello) "[^"\n]*" --board max --dry-run$')
        for line in re.findall(r"(?m)^(?!\s*#).*UPLOAD_FW_HELLO_CMAKELISTS.*$", checks):
            with self.subTest(line=line):
                self.assertRegex(line, r'^\s*UPLOAD_FW_HELLO_CMAKELISTS="[^"]*" \w')
        self.assertEqual(checks.rstrip("\n").rsplit("\n", 1)[-1], "exit $fail")

    def test_the_device_app_runs_its_own_suite_and_its_end_to_end_suites(self):
        for path, expected in {
            "device-app/src-tauri/src/keepalive.rs": {"cross-read-scan", "device-app", "device-app-e2e"},
            "device-app/src-tauri/Cargo.lock": {"cross-read-scan", "device-app", "device-app-e2e", "device-app-update"},
            "device-app/ui/package-lock.json": {"cross-read-scan", "device-app", "device-app-e2e"},
            "device-app/AGENTS.md": {"cross-read-scan", "device-app"},
        }.items():
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], expected)
        self.assertEqual(planner.JOBS["device-app"], {"device-app-checks"})
        self.assertEqual(planner.MANUAL["device-app"], {"device-app"})
        # The app on Linux and on Windows; one job for each other Device suite.
        self.assertEqual(planner.JOBS["device-app-e2e"], {"device-app-linux", "device-app-windows"})
        for suite in ("device-app-update", "device-app-desktop", "device-app-install"):
            with self.subTest(suite=suite):
                self.assertEqual(planner.JOBS[suite], {suite})
        self.assertEqual(planner.JOBS["windows-e2e"], {"windows-e2e"})

    def test_each_device_app_job_runs_on_its_own_paths(self):
        app = {"cross-read-scan", "device-app", "device-app-e2e"}
        cases = {"device-app/src-tauri/src/keepalive.rs": app, "device-app/scripts/e2e/macos.sh": app}
        # The updater, the pair of builds, each driver's update path, how a release builds, and the app's dependencies.
        for path in ("src-tauri/src/update.rs", "scripts/e2e/update-pair.sh", "scripts/e2e/linux.sh",
                     "scripts/e2e/windows.ps1", "scripts/release-build.sh", "scripts/release-check.sh",
                     "scripts/release-setup.sh", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"):
            cases["device-app/" + path] = app | {"device-app-update"}
        for name in ("tauri.linux.conf.json", "tauri.windows.conf.json"):
            cases["device-app/src-tauri/" + name] = app | {"device-app-update", "device-app-desktop", "device-app-install"}
        cases["device-app/src-tauri/tauri.conf.json"] = app | {"device-app-update", "device-app-desktop",
                                                               "device-app-install", "desktop"}
        # The Windows installer's hooks run in the updater's install and in Desktop's.
        cases["device-app/src-tauri/windows/installer-hooks.nsh"] = app | {"device-app-update", "device-app-desktop"}
        for name in ("install.rs", "instance.rs"):
            cases["device-app/src-tauri/src/" + name] = app | {"device-app-desktop"}
        cases["device-app/src-tauri/src/packaging.rs"] = app | {"device-app-desktop", "device-app-install"}
        for path in ("src-tauri/src/appimage_env.rs", "scripts/e2e/linux-install.sh", "scripts/e2e/https-fake-cdn.py"):
            cases["device-app/" + path] = app | {"device-app-install"}
        for path in ("desktop/lib/devices/device_app_installer.dart", "desktop/lib/update/tauri_signature.dart",
                     "desktop/lib/update/update_signature.dart", "desktop/test/support/tauri_test_signer.dart",
                     "desktop/integration_test/device_app_install_windows_linux_native_test.dart"):
            cases[path] = {"cross-read-scan", "desktop", "device-app-desktop"}
        cases["website/scripts/device-install.sh"] = {"cross-read-scan", "website", "device-app-install"}
        # The docs and the release scripts' Python tests run no Device job: device-app-checks runs those tests.
        for path in ("device-app/AGENTS.md", "device-app/RELEASE.md", "device-app/scripts/test_release_build.py"):
            cases[path] = {"cross-read-scan", "device-app"}
        for path, expected in cases.items():
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], expected)

    def test_a_change_to_the_device_jobs_setup_action_runs_the_suites_that_use_it(self):
        # As dial-hosts selects on its own setup action: a Device suite uses it through its own jobs, or through the
        # device-app-build packages its jobs install.
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
        jobs = dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", workflow))
        def users(action):
            uses = {name for name, job in jobs.items() if f"uses: ./.github/actions/{action}\n" in job}
            suites = {suite for suite, names in planner.JOBS.items() if names & uses}
            return suites | (set(planner.DEVICE_APP_BUILDS) if "device-app-build" in uses else set())

        self.assertEqual(users("device-app-setup"), {"device-app-e2e", "device-app-update", "device-app-desktop",
                                                     "device-app-install"})
        self.assertEqual(planner.select([".github/actions/device-app-setup/action.yml"])[0],
                         users("device-app-setup") | {"cross-read-scan"})
        # Every end-to-end suite runs on a change to an action its jobs use (desktop-tests' Flutter action is shared).
        actions = sorted(set(re.findall(r"uses: \./\.github/actions/([\w-]+)\n", workflow)))
        self.assertLessEqual({"desktop-flutter", "desktop-flutter-arm64", "cli-e2e-setup"}, set(actions))
        for action in actions:
            with self.subTest(action=action):
                self.assertLessEqual(users(action) & planner.E2E,
                                     planner.select([f".github/actions/{action}/action.yml"])[0])

    def test_builds_follow_only_the_suites_that_run(self):
        # Review Focus 4: a reused Device suite must not make device-app-build build its packages.
        for running, builds in (({"device-app-install"}, [{"bundle": "appimage", "arch": "x64"}]),
                                ({"device-app-e2e"}, FOUR_BUILDS), ({"device-app-desktop"}, FOUR_BUILDS),
                                ({"device-app-install", "device-app-desktop"}, FOUR_BUILDS),
                                ({"device-app-update"}, []), ({"windows-e2e", "cli"}, []), (set(), [])):
            with self.subTest(running=sorted(running)):
                self.assertEqual(planner.e2e_plan([], running)["device_app_builds"], builds)

    def test_the_plan_job_outputs_carry_what_the_jobs_read(self):
        running = {"windows-e2e", "device-app-install"}
        record = dict(schema=1, kind="ci-plan", draft=False, suites=["cli", "device-app-install", "windows-e2e"],
                      reused={"cli": {}}, e2e=planner.e2e_plan(["cli/src/devices/listenerPipe.ts"], running))
        values = planner.outputs(record)
        self.assertEqual(set(values), {"ready", "windows-e2e-arm64", "device-app-builds", "linux-e2e-files",
                                       "linux-e2e-shards", "linux-e2e-full", "linux-e2e-must-pass"} | planner.SUITES)
        self.assertEqual(values["ready"], "true")
        self.assertEqual((values["windows-e2e"], values["windows-e2e-arm64"]), ("true", "false"))
        self.assertEqual(values["device-app-builds"], '[{"bundle":"appimage","arch":"x64"}]')
        self.assertEqual((values["device-app-install"], values["device-app-e2e"]), ("true", "false"))
        # linux-e2e does not run: no file and no row.
        self.assertEqual((values["linux-e2e"], values["linux-e2e-files"], values["linux-e2e-shards"],
                          values["linux-e2e-full"], values["linux-e2e-must-pass"]), ("false", "", "[]", "false", ""))
        # A reused suite's jobs skip.
        self.assertEqual(values["cli"], "false")
        self.assertEqual(planner.outputs(dict(record, draft=True))["ready"], "false")
        # The files reach the jobs as one line, the rows as a JSON list.
        linux = dict(record, suites=["linux-e2e"], reused={},
                     e2e=dict(record["e2e"], linux_files=["e2e/a.e2e.ts", "e2e/sub/b.e2e.ts"], linux_shards=2))
        values = planner.outputs(linux)
        self.assertEqual((values["linux-e2e"], values["linux-e2e-files"], values["linux-e2e-shards"],
                          values["linux-e2e-full"]), ("true", "e2e/a.e2e.ts e2e/sub/b.e2e.ts", "[1,2]", "false"))
        # Without the canary in the run, no file must pass; with it, the canary, named as the planner adds it.
        self.assertEqual(values["linux-e2e-must-pass"], "")
        canary = planner.LINUX_E2E_CANARY.removeprefix("cli/")
        for e2e in (dict(linux["e2e"], linux_files=["e2e/a.e2e.ts", canary]),
                    dict(linux["e2e"], linux_files=[], linux_shards=16, linux_full=True)):
            with self.subTest(full=e2e["linux_full"]):
                self.assertEqual(planner.outputs(dict(linux, e2e=e2e))["linux-e2e-must-pass"], canary)

    def test_a_windows_only_file_runs_windows_end_to_end_on_both_architectures(self):
        # Decision 5: arm64 tests something x64 does not only for code that runs on Windows alone. The vendored terminal
        # is built into the host as term/ is.
        for path in ("pty/src/stream.rs", "term/src/capture.rs", "serial/src/main.rs",
                     "tui/vendor/alacritty_terminal/src/term/mod.rs", "tui/vendor/vte/src/lib.rs",
                     "cli/scripts/install.ps1", "cli/src/lib/ptyHostBackend.ts", "cli/src/lib/ptyHost/stream.ts",
                     "cli/src/engines/kit/windowsHooks.ts", "cli/e2e/dialWindows.e2e.ts", "cli/e2e/harness/windowsDaemon.ts",
                     "cli/vitest.e2e.windows.config.ts", "cli/scripts/windows-ci/check-install.ps1",
                     "cli/scripts/windows-ci/opencode.mts", "cli/scripts/windows-install-manifest.mjs",
                     ".github/workflows/windows.yml", ".node-version"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertTrue(planner.windows_only(path))
                self.assertTrue(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_the_store_pipe_checks_run_windows_end_to_end(self):
        # check-install.ps1 runs store-pipe.mjs against the installed daemon on both legs. windows-pipe.test.mjs is
        # cross-platform JS that storePackagesPipe.windows.spec.ts runs on x64 as on arm64: arm64 adds nothing for it.
        path = "store/tools/windows-ci/store-pipe.mjs"
        self.assertIn("windows-e2e", planner.select([path])[0])
        self.assertTrue(planner.windows_only(path))
        self.assertTrue(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])
        path = "store/tools/windows-pipe.test.mjs"
        self.assertIn("windows-e2e", planner.select([path])[0])
        self.assertFalse(planner.windows_only(path))
        self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_what_the_store_pipe_test_imports_runs_windows_end_to_end_on_x64_alone(self):
        # windows-pipe.test.mjs holds the pipe auth's regression cases (audit W1) on the pipe client and the agents'
        # transports it imports, and only windows-e2e runs it (storePackagesPipe.windows.spec.ts): a change to that code
        # ran no job that runs them. The code is cross-platform JS, which x64 tests as arm64 does.
        for path in ("store/tools/local-daemon.mjs", "store/tools/local-credential.mjs",
                     "store/agents/harness-monitor/lib/bridge.mjs", "store/agents/machine-monitor/lib/localDaemon.mjs"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])
        # The Store's code the pipe test does not import selects none.
        for path in ("store/tools/listing.mjs", "store/agents/harness-monitor/lib/panes.mjs"):
            with self.subTest(path=path):
                self.assertNotIn("windows-e2e", planner.select([path])[0])

    def test_what_the_store_pipe_test_imports_is_listed(self):
        # Walked from the test, and from the pipe script check-install.ps1 runs, through store/ alone, so an import either
        # gains selects windows-e2e and one both drop stops selecting it. The test's one import outside store/ is the
        # CLI's installed ws package, no code of the repository's.
        script = "store/tools/windows-ci/store-pipe.mjs"
        full_checkout(self, "store/tools/windows-pipe.test.mjs", script, "store/agents")
        run = imports_from(REPOSITORY, ["store/tools/windows-pipe.test.mjs", script], ("store/",)) - {script}
        self.assertEqual(sorted(path for path in run if not planner.windows_e2e(path) or planner.windows_only(path)), [])
        self.assertEqual(set(planner.WINDOWS_STORE_PIPE_PATHS), run)

    def test_windows_in_a_name_outside_the_cli_runs_no_arm64(self):
        # Answer 2: the names of files under cli/ only; a folder's name (cli/src/lib/windows/) is not the file's.
        for path in ("desktop/windows/runner/main.cpp", "device-app/src-tauri/src/front_windows.rs",
                     ".github/workflows/windows-desktop.yml", "cli/src/lib/windows/program.ts"):
            with self.subTest(path=path):
                self.assertFalse(planner.windows_only(path))
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_what_windows_yml_never_runs_selects_no_windows_end_to_end(self):
        # It builds no installer (windows-desktop.yml tests that), and runs none of the CLI's release scripts or Desktop's
        # pipe test server, whatever their names say.
        for path in ("installer/src/model.rs", "installer/Cargo.lock", "cli/scripts/publish-node-runtime-windows.sh",
                     "cli/scripts/windows-pipe-test-server.ts"):
            with self.subTest(path=path):
                self.assertFalse(planner.windows_only(path))
                self.assertNotIn("windows-e2e", planner.select([path])[0])

    def test_docs_and_images_run_no_windows_end_to_end(self):
        # Nothing windows.yml builds or runs reads them.
        for path in ("tui/README.md", "tui/docs/panes.png", "tui/docs/tmux-improved.md", "tui/vendor/README.md",
                     "plugins/harness-device/README.md", "plugins/harness-device-vscode/README.md", "pty/README.md",
                     "cli/src/devices/notes.md", "tui/docs/shot.jpg", "tui/THIRD_PARTY_NOTICES.md"):
            with self.subTest(path=path):
                self.assertFalse(planner.windows_only(path))
                self.assertNotIn("windows-e2e", planner.select([path])[0])

    def test_the_tui_runs_no_windows_end_to_end_but_the_terminal_the_host_builds_on(self):
        # The terminal app is no longer on Windows (#5058): windows.yml neither builds nor tests it. The host still
        # builds on the vendored terminal in tui/vendor/, on both Windows legs.
        for path in ("tui/src/main.rs", "tui/Cargo.toml", "tui/Cargo.lock", "tui/tests/smoke.rs"):
            with self.subTest(path=path):
                self.assertNotIn("windows-e2e", planner.select([path])[0])
        self.assertTrue(planner.windows_only("tui/vendor/vte/src/lib.rs"))
        self.assertIn("windows-e2e", planner.select(["tui/vendor/vte/src/lib.rs"])[0])

    def test_the_widened_paths_run_windows_end_to_end_on_x64_alone(self):
        # Decision 4: cross-platform code with win32 branches that broke only on Windows (#4513), its specs' modules
        # and the flasher it runs.
        for path in ("cli/src/devices/listenerPipe.ts", "cli/src/cable/hosts/kitty.ts", "cli/src/lib/windows/program.ts",
                     "cli/hook/notify.mjs", "plugins/harness-device/hooks/hooks.json", "plugins/harness-device-orca/src/dial.ts",
                     "plugins/harness-device-vscode/src/loop.ts", "cli/src/lib/secureState.spec.ts",
                     "cli/src/lib/secureState.ts", "cli/src/lib/uninstall/steps.ts", "cli/src/lib/tied.ts",
                     "website/src/app/flash-circle.ps1/flash-circle.ps1"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.windows_only(path))
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_the_dial_desk_bundle_runs_windows_end_to_end_on_x64_alone(self):
        # dialWindowsTools.e2e.ts builds the desk bundle and runs it; bundle.mjs runs on the Mac too.
        for path in ("cli/scripts/windows-dial-e2e/bundle.mjs", "cli/scripts/windows-dial-e2e/desk.mts",
                     "cli/scripts/windows-dial-e2e/console.ps1"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])
        self.assertNotIn("windows-e2e", planner.select(["cli/scripts/windows-dial-e2e/README.md"])[0])

    def test_the_inbox_follower_runs_windows_end_to_end_on_x64_alone(self):
        # check-install.ps1 runs inbox.mjs through harness.exe, the follower's one real run: its entry, its command and
        # inbox.ts select windows-e2e, though no spec windows.yml runs tests the entry or the command.
        for path in ("cli/src/inboxEntry.ts", "cli/src/deviceClaude/inboxCommand.ts", "cli/src/deviceClaude/inbox.ts"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_what_the_windows_e2e_harness_runs_runs_windows_end_to_end_on_x64_alone(self):
        # windows.yml runs vitest.e2e.windows.config.ts: its setup files and global setup, the testing helpers its files
        # import (the apps' fixtures), the desk bundle's desk, dial and daemon, and what they read or start by path. A PR
        # that broke claudeAppFixture.ts on Windows went green without windows-e2e.
        for path in ("cli/src/testing/placeNode.ts", "cli/e2e/harness/fakeDial.ts", "cli/e2e/harness/daemon.ts",
                     "cli/src/testing/claudeAppFixture.ts", "cli/src/testing/codexAppFixture.ts",
                     "cli/e2e/harness/bundle.ts", "cli/e2e/harness/artifactsSetup.ts", "cli/vitest.setup.ts",
                     "cli/build-bundle.mjs", "devices/harness-device/firmware/version.txt",
                     "cli/e2e/harness/reaperProcess.mjs"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_a_config_list_the_walk_cannot_read_whole_fails(self):
        # A double-quoted entry, a spread, a variable or a second list would drop entries silently, and a harness file
        # only they lead to would go unlisted.
        for config in ("include: ['e2e/a.e2e.ts'],\n    include: ['e2e/b.e2e.ts'],",
                       "include: ['e2e/a.e2e.ts', \"e2e/b.e2e.ts\"],",
                       "include: ['e2e/a.e2e.ts', ...MORE],", "include: ['e2e/a.e2e.ts', extra],"):
            with self.subTest(config=config), self.assertRaises(ValueError):
                config_list(config, "include")
        self.assertEqual(config_list("include: ['e2e/a.e2e.ts', 'e2e/b.e2e.ts'],", "include"),
                         ["e2e/a.e2e.ts", "e2e/b.e2e.ts"])
        # A commented-out list above the real one is not read.
        self.assertEqual(config_list("// include: ['e2e/old.e2e.ts'],\n    include: ['e2e/a.e2e.ts'],", "include"),
                         ["e2e/a.e2e.ts"])

    def test_what_the_windows_e2e_harness_imports_is_listed(self):
        # From the Windows e2e config's files, setup files and global setup, and the desk bundle's entry, through the
        # harness and the testing helpers only: product code selects windows-e2e only where its own folder rules say so,
        # and walking it would run windows-e2e for almost every CLI pull request.
        root = REPOSITORY
        full_checkout(self, "cli/vitest.e2e.windows.config.ts", "cli/e2e/harness", "cli/src/testing")
        config = (root / "cli/vitest.e2e.windows.config.ts").read_text()
        sources = ["cli/scripts/windows-dial-e2e/desk.mts"]
        for key in ("setupFiles", "globalSetup", "include"):
            named = config_list(config, key)
            self.assertTrue(named, key)
            sources += [posixpath.normpath(posixpath.join("cli", name)) for name in named]
        run = imports_from(root, sources, ("cli/e2e/harness/", "cli/src/testing/"))
        self.assertEqual(sorted(path for path in run if not planner.windows_e2e(path)), [])
        # What a file the walk takes reads or starts by a path the walk cannot see, with the file that names it.
        by_path = {"cli/build-bundle.mjs": "cli/e2e/harness/bundle.ts",
                   "devices/harness-device/firmware/version.txt": "cli/e2e/harness/fakeDial.ts",
                   "cli/e2e/harness/reaperProcess.mjs": "cli/e2e/harness/reaper.ts"}
        for path, named_in in by_path.items():
            with self.subTest(path=path):
                self.assertIn(named_in, run)
                self.assertIn(posixpath.basename(path), (root / named_in).read_text())
                self.assertIn(path, planner.WINDOWS_E2E_HARNESS_PATHS)
        for entry in planner.WINDOWS_E2E_HARNESS_PATHS:
            with self.subTest(entry=entry):
                self.assertIn(entry, run | set(by_path))
                self.assertTrue((root / entry).is_file())

    def test_the_accounts_code_the_windows_e2e_drives_runs_it_on_x64_alone(self):
        # accountsWindows.e2e.ts and accountSwitchWindows.e2e.ts reach cli/src/accounts/ through the daemon they start,
        # which no import walk finds: #5838 changed accounts code alone, planned no windows-e2e, and main went red
        # (#5865). The service, an added account's sign-in, the core's restart into its home, the agent's commands, and
        # what a file imports directly from cli/src/ run it too.
        for path in ("cli/src/accounts/switcher.ts", "cli/src/accounts/claudeSetup.ts", "cli/src/services/accounts.ts",
                     "cli/src/services/engineProbe.ts", "cli/src/core/agents/restartHome.ts",
                     "cli/src/agentClient/accounts.ts", "cli/src/agentClient/switch.ts",
                     "cli/src/agentClient/accountEvents.ts", "cli/src/lib/quotaReports.ts"):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_every_windows_e2e_file_says_what_it_drives(self):
        # A Windows e2e file proves what the daemon it starts runs, which walking its imports cannot find, and walking
        # the bundle would run windows-e2e for almost every CLI pull request: each file in the config's include has a
        # WINDOWS_E2E_DRIVES entry, so a new one has to say what it proves. What it imports from cli/src/ directly
        # runs windows-e2e too; the testing helpers are the harness walk's.
        root = REPOSITORY
        full_checkout(self, "cli/vitest.e2e.windows.config.ts", "cli/src/accounts", "cli/e2e/accountsWindows.e2e.ts")
        files = windows_e2e_drives((root / "cli/vitest.e2e.windows.config.ts").read_text())
        for file, entries in planner.WINDOWS_E2E_DRIVES.items():
            self.assertTrue(entries, file)
            for entry in entries:
                with self.subTest(file=file, entry=entry):
                    self.assertTrue((root / entry).is_dir() if entry.endswith("/") else (root / entry).is_file())
        imports, unread = set(), []
        for file in files:
            loaded, unfollowed = loads(root, file)
            imports |= {path for path in loaded
                        if path.startswith("cli/src/") and not path.startswith("cli/src/testing/")}
            unread += unfollowed
        self.assertEqual(unread, [])
        # An empty walk would pass.
        self.assertIn("cli/src/lib/quotaReports.ts", imports)
        missing = sorted(path for path in imports if not planner.windows_e2e(path))
        self.assertEqual(missing, [], "a Windows e2e file imports these, and no rule selects windows-e2e for them: add "
                                      "them to its WINDOWS_E2E_DRIVES entry:\n" + "\n".join(missing))

    def test_a_windows_e2e_file_with_no_drives_entry_fails(self):
        # The config's include read against the table: a file added with no entry, or an entry left for a file gone.
        named = [posixpath.relpath(path, "cli") for path in planner.WINDOWS_E2E_DRIVES]
        include = ", ".join(f"'{name}'" for name in named)
        self.assertEqual(windows_e2e_drives(f"include: [{include}],"), list(planner.WINDOWS_E2E_DRIVES))
        with self.assertRaisesRegex(ValueError, "cli/e2e/newWindows.e2e.ts: no entry"):
            windows_e2e_drives(f"include: [{include}, 'e2e/newWindows.e2e.ts'],")
        rest = ", ".join(f"'{name}'" for name in named[1:])
        with self.assertRaisesRegex(ValueError, f"cli/{named[0]}: an entry, not in the config's include"):
            windows_e2e_drives(f"include: [{rest}],")

    def test_a_cross_platform_file_outside_the_lists_runs_no_end_to_end_suite(self):
        # The spec's negative: a typical CLI change pays for none of them.
        for path in ("cli/src/lib/tmuxBackend.ts", "cli/src/core/agents.ts", "desktop/windows/runner/main.cpp"):
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0] & planner.E2E, set())

    def test_windows_yml_takes_its_spec_list_from_ci_plan(self):
        # GitHub reads windows.yml from a pull request's merge commit, but it checks out the head: a list written in
        # windows.yml ran main's specs against a head older than them (#4939). The contract suite's step runs
        # WINDOWS_SPECS from the checked-out ci-plan.py, with no flag an older head's ci-plan.py lacks, and leaves
        # REAL_BUILD_SPECS to the two real builds' step.
        workflow = (REPOSITORY / ".github/workflows/windows.yml").read_text()
        self.assertNotIn("$paths = @('", workflow)
        self.assertIn("          $paths = $env:REAL_BUILD_SPECS -split ' '\n", workflow)
        program, _ = windows_yml_suite_command(workflow)
        # pwsh would expand a '$' or a backtick inside the double-quoted program.
        self.assertNotRegex(program, r"[$`]")
        suite, builds = windows_yml_paths(REPOSITORY)
        # Vitest's filters are cli/-relative, and a folder keeps its trailing '/'.
        named = [posixpath.relpath(spec, "cli") + ("/" if spec.endswith("/") else "") for spec in planner.WINDOWS_SPECS]
        self.assertEqual(suite, [name for name in named if name not in builds])
        self.assertEqual(sorted(suite + builds), sorted(named))
        self.assertIn("../plugins/harness-device-vscode/src/", suite)
        self.assertIn("src/lib/windows/", suite)

    def test_the_hook_wait_specs_run_on_windows(self):
        # #4622's hook-wait specs run on Windows CI, so a change to them or to the modules they test runs windows-e2e.
        for path in ["cli/src/hookServer.wait.spec.ts", "cli/src/core/engines/sessionHookWait.spec.ts",
                     "cli/src/hookServer.ts", "cli/src/core/engines/sessionHookWait.ts"]:
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertTrue(planner.windows_e2e(path))

    def test_every_module_a_windows_spec_tests_but_does_not_import_is_named(self):
        # A spec's module named from the spec's name that did not exist selected nothing: a change to
        # registryPersistence.ts, which registryLock.publish.spec.ts tests, planned no windows-e2e (#5865). What a spec
        # imports is listed from its walk; WINDOWS_SPEC_MODULE_NAMES names only what a spec in WINDOWS_SPECS tests
        # without importing it, which no other rule selects.
        full_checkout(self, "cli/src/core/agents/hostMove.ts")
        imports = windows_spec_imports(REPOSITORY, WINDOWS_SPEC_UNREAD)
        for spec, modules in planner.WINDOWS_SPEC_MODULE_NAMES.items():
            self.assertIn(spec, planner.WINDOWS_SPECS)
            for module in modules:
                with self.subTest(spec=spec, module=module):
                    self.assertTrue((REPOSITORY / module).is_file())
                    self.assertNotIn(module, imports[spec])
                    with mock.patch.object(planner, "WINDOWS_SPEC_MODULES", set()):
                        self.assertFalse(planner.windows_e2e(module))
        # A spec can test more than one: windowsHooks.spec.ts installs Copilot's and Command Code's hooks through
        # nativeHookSettings.ts on Windows, hostMove.real.spec.ts moves an agent with lib/hostMove/moveAgent.ts, its
        # gate holding the input typed meanwhile and its seed the old pane's lines (that spec runs only on Windows), and
        # nativeHistoryDeletion.spec.ts checks nativeHistoryEvidence.ts's proof itself.
        for path in ("cli/src/lib/registryPersistence.ts", "cli/src/core/agents/hostMove.ts",
                     "cli/src/lib/hostMove/moveAgent.ts", "cli/src/lib/hostMove/gate.ts",
                     "cli/src/lib/hostMove/seed.ts", "cli/src/engines/kit/hookSettings.ts",
                     "cli/src/engines/kit/nativeHookSettings.ts", "cli/src/lib/nativeHistoryEvidence.ts"):
            with self.subTest(path=path):
                self.assertTrue(planner.windows_e2e(path))

    def test_the_engine_commands_run_windows_end_to_end_on_x64_alone(self):
        # Their only Windows proof is windows.yml's specs: engineCommand.windows.real.spec.ts runs them all on the fake
        # engine, and engineProcess.ts, engineLines.ts and the fake have no spec of their own there.
        tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "cli"], cwd=REPOSITORY, text=True).split("\0")
        for path in (*(f"cli/src/lib/{name}.ts" for name in ("engineCommand", "engineRuns", "engineProcess", "engineLines",
                                                              "fileLock", "engineCommand.spec", "engineRuns.spec",
                                                              "fileLock.spec")),
                     "cli/src/testing/fakeEngineProgram.ts"):
            with self.subTest(path=path):
                self.assertTrue(path in tracked)
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertFalse(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"])

    def test_what_the_windows_specs_import_is_listed_unless_another_rule_runs_windows_e2e(self):
        # windows.yml runs each spec WINDOWS_SPECS names and each test file its folders take, and what a spec imports
        # runs there: a change to config/env.ts or lib/daemonState.ts alone planned no windows-e2e (#5865). Direct
        # imports only: the modules they import in turn have specs of their own, and walking them would run
        # windows-e2e for most CLI pull requests. scripts/windows-spec-imports.txt lists the imports no other rule
        # selects, so each is selected one way. On x64 alone, but Windows-only code (ptyHostBackend.ts), which runs on
        # arm64 too.
        full_checkout(self, "cli/src/lib/windows")
        imports = windows_spec_imports(REPOSITORY, WINDOWS_SPEC_UNREAD)
        # An empty walk would pass: a spec WINDOWS_SPECS names, and one only a folder takes, whatever its name.
        self.assertIn("cli/src/lib/daemonState.ts", imports.get("cli/src/lib/pidFileSettle.spec.ts", set()))
        self.assertIn("cli/src/lib/codexRateLimits.ts",
                      imports.get("cli/src/lib/windows/codexRateLimits.windows.real.spec.ts", set()))
        self.assertIn("cli/src/lib/windows/daemonPipe.spec.ts", imports)
        run = set().union(*imports.values())
        missing = sorted(path for path in run if not planner.windows_e2e(path))
        self.assertEqual(missing, [], "a Windows spec imports these, and no rule selects windows-e2e for them: add "
                                      "them to scripts/windows-spec-imports.txt:\n" + "\n".join(missing))
        with mock.patch.object(planner, "WINDOWS_SPEC_IMPORTS", frozenset()):
            others = {path for path in run if planner.windows_e2e(path)}
        extra = sorted(planner.WINDOWS_SPEC_IMPORTS - (run - others))
        self.assertEqual(extra, [], "no Windows spec imports these, or another rule selects windows-e2e for them: "
                                    "remove them from scripts/windows-spec-imports.txt:\n" + "\n".join(extra))
        # The hand tables name only what the walk cannot see, so what a spec imports is said once, in the list.
        hand = sorted(run & {*planner.WINDOWS_ENGINE_PATHS, *planner.WINDOWS_FOLLOWER_PATHS,
                             *planner.WINDOWS_SPEC_MODULES})
        self.assertEqual(hand, [], "a Windows spec imports these: move them from their hand table in scripts/ci-plan.py "
                                   "to scripts/windows-spec-imports.txt:\n" + "\n".join(hand))
        entries = planner.local_checks.path_entries((REPOSITORY / "scripts/windows-spec-imports.txt").read_text())
        self.assertEqual(list(entries), sorted(set(entries)), "keep scripts/windows-spec-imports.txt sorted, once each")
        for path in sorted(run):
            with self.subTest(path=path):
                self.assertIn("windows-e2e", planner.select([path])[0])
                self.assertEqual(planner.e2e_plan([path], {"windows-e2e"})["windows_arm64"],
                                 planner.windows_only(path))

    def test_the_windows_spec_imports_list_is_read_bounded_and_fails_loudly(self):
        # The planner reads the list at import: one over its bound, or none, fails the plan rather than select nothing.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, planner.WINDOWS_SPEC_IMPORTS_FILE)
            path.write_bytes(b"# A note.\r\ncli/src/a.ts\r\n\r\ncli/src/b.ts\n")
            self.assertEqual(planner.path_list(path, 64), {"cli/src/a.ts", "cli/src/b.ts"})
            path.write_bytes(b"x" * 65)
            with self.assertRaisesRegex(ValueError, "windows-spec-imports.txt is over 64 bytes"):
                planner.path_list(path, 64)
            path.unlink()
            with self.assertRaises(FileNotFoundError):
                planner.path_list(path, 64)
        self.assertIn("cli/src/config/env.ts", planner.WINDOWS_SPEC_IMPORTS)

    def test_what_a_windows_spec_runs_is_its_imports_but_types_and_what_it_loads(self):
        # vi.importActual runs the real module vitest.setup.ts stands in for (claudeLists.windows.real.spec.ts), and
        # `import { type A }` is erased with its names, as `import type` is. A file outside cli/ it loads is one too:
        # gitBashNode.spec.ts runs store/tools/runtimes.sh in Git Bash. A file vitest.config.ts's include leaves out is
        # not walked, and one it takes is, whatever its name: the config says what vitest collects, not the walk. A
        # spec WINDOWS_SPECS names is walked as one its folders take, and a test file a spec imports is no module. A
        # re-export loads its module as an import does, and so does an import() of a literal in backticks. A vi.mock()
        # or vi.doMock() loads its module when its factory loads the original (ptyHostBackend.spec.ts runs
        # paneEngineProcess.ts), in quotes or backticks, on its line or the next; a vi.unmock() loads nothing. A folder
        # by new URL names no file: the walk reports it, allowed here.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            spec = "cli/src/lib/windows/a.spec.ts"
            lines = ["import { a,", "  b } from '../multi.js'", "import value, { type Named } from '../mixed.js'",
                     "import '../effect.js'", "import type { OnlyType } from '../typeOnly.js'",
                     "import { type A, type B as C } from '../inlineTypes.js'", "import { here } from './here.js'",
                     "let typed: typeof import('../typed.js')",
                     "const loaded = new URL('../../loaded.ts', import.meta.url)",
                     "const script = new URL('../../../../store/tools/script.sh', import.meta.url)",
                     "const cli = new URL('../../..', import.meta.url)",
                     "const dynamic = await import('../dynamic.js')",
                     "const actual = await vi.importActual<typeof import('../actual.js')>('../actual.js')",
                     "export { reexported } from '../reexported.js'", "export type { Exported } from '../exportedType.js'",
                     "const ticked = await import(`../ticked.js`)",
                     "vi.mock('../mocked.js', async (importOriginal) => ({ ...(await importOriginal()) }))",
                     "vi.mock(`../tickMocked.js`)", "vi.doMock(", "  '../doMocked.js', () => ({}))",
                     "vi.unmock('../unmocked.js')"]
            modules = [*(f"cli/src/lib/{name}.ts" for name in ("multi", "mixed", "effect", "typeOnly", "inlineTypes",
                                                                "typed", "dynamic", "actual", "windows/here",
                                                                "reexported", "exportedType", "ticked", "mocked",
                                                                "tickMocked", "doMocked", "unmocked")),
                       "cli/src/loaded.ts", "store/tools/script.sh"]
            workflow = (REPOSITORY / ".github/workflows/windows.yml").read_text()
            config = "export default defineConfig({ test: { include: ['src/**/*.spec.ts', 'src/**/*.check.ts'] } })\n"
            for path, text in [(spec, "\n".join(lines) + "\n"), *((module, "export {}\n") for module in modules),
                               ("cli/src/lib/windows/helper.ts", "import '../helped.js'\n"),
                               ("cli/src/lib/helped.ts", "export {}\n"), (".github/workflows/windows.yml", workflow),
                               ("scripts/ci-plan.py", "WINDOWS_SPECS = ('cli/src/lib/named.spec.ts', 'cli/src/lib/windows/')\n"),
                               ("cli/src/lib/named.spec.ts", "import { named } from './named.js'\n"
                                                             "import { shared } from './other.spec.js'\n"),
                               ("cli/src/lib/named.ts", "export {}\n"), ("cli/src/lib/other.spec.ts", "export {}\n"),
                               ("cli/vitest.config.ts", config),
                               ("cli/src/lib/windows/left.test.ts", "import '../left.js'\n"),
                               ("cli/src/lib/left.ts", "export {}\n"),
                               ("cli/src/lib/windows/taken.check.ts", "import '../taken.js'\n"),
                               ("cli/src/lib/taken.ts", "export {}\n")]:
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(text)
            git_fixture.init(root)
            git_fixture.git(root, "add", "-A")
            self.assertEqual(windows_spec_imports(root, [f"{spec}: ../../.. names no file"]), {spec: {
                "cli/src/lib/multi.ts", "cli/src/lib/mixed.ts", "cli/src/lib/effect.ts", "cli/src/lib/windows/here.ts",
                "cli/src/loaded.ts", "cli/src/lib/dynamic.ts", "cli/src/lib/actual.ts", "store/tools/script.sh",
                "cli/src/lib/reexported.ts", "cli/src/lib/ticked.ts", "cli/src/lib/mocked.ts",
                "cli/src/lib/tickMocked.ts", "cli/src/lib/doMocked.ts"},
                "cli/src/lib/windows/taken.check.ts": {"cli/src/lib/taken.ts"},
                "cli/src/lib/named.spec.ts": {"cli/src/lib/named.ts"}})
            # A glob the walk cannot read whole fails, rather than take no file: braces, an extglob or a group, an
            # escape, and a `**` inside a name, which picomatch reads as `*`.
            for pattern in ("src/**/*.{spec,test}.ts", "src/**/*.@(spec|test).ts", "src/**/*.(spec|test).ts",
                            "src/**/\\*.ts", "src/a**/*.ts"):
                with self.subTest(pattern=pattern), self.assertRaises(ValueError):
                    vitest_glob(pattern)

    def test_a_load_the_windows_spec_walk_cannot_read_fails_unless_allowed_exactly(self):
        # A spec that loaded a module by a form the walk does not read (an import() of a variable), or by a path that
        # names no file, listed nothing and passed: a change to that module planned no windows-e2e. It fails as it does
        # in runtime_imports, unless allowed as runtime_imports reports it, and an allowed load that no longer occurs
        # fails too. A path into node_modules is reported whether the package is installed or not, so the allow list is
        # the same on every checkout.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            spec = "cli/src/lib/windows/a.spec.ts"
            lines = ["const hidden = '../hidden.js'", "await import(hidden)",
                     "const gone = new URL('../gone.ts', import.meta.url)",
                     "const loader = new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url)"]
            workflow = (REPOSITORY / ".github/workflows/windows.yml").read_text()
            for path, text in [(spec, "\n".join(lines) + "\n"), ("cli/src/lib/hidden.ts", "export {}\n"),
                               ("cli/node_modules/tsx/dist/loader.mjs", "export {}\n"),
                               (".github/workflows/windows.yml", workflow),
                               ("scripts/ci-plan.py", "WINDOWS_SPECS = ('cli/src/lib/windows/',)\n"),
                               ("cli/vitest.config.ts", "export default defineConfig({ test: { include: ['src/**/*.spec.ts'] } })\n")]:
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(text)
            git_fixture.init(root)
            git_fixture.git(root, "add", "-A")
            unread = [f"{spec}: import(hidden)", f"{spec}: ../gone.ts names no file",
                      f"{spec}: ../../../node_modules/tsx/dist/loader.mjs is an installed package's"]
            with self.assertRaisesRegex(ValueError, re.escape(unread[0])):
                windows_spec_imports(root)
            for missing in unread:
                with self.subTest(missing=missing), self.assertRaisesRegex(ValueError, re.escape(missing)):
                    windows_spec_imports(root, [entry for entry in unread if entry != missing])
            self.assertEqual(windows_spec_imports(root, unread), {spec: set()})
            for stale in (f"{spec}: import(other)", unread[0]):
                with self.subTest(stale=stale), self.assertRaisesRegex(ValueError, re.escape(stale)):
                    windows_spec_imports(root, [*unread, stale])

    def test_every_spec_windows_yml_runs_selects_windows_end_to_end(self):
        # Vitest takes each name as a filter (filterFiles): a case-insensitive substring of a test file's path from cli/,
        # so 'src/lib/windows' also ran src/lib/windowSurfaces.spec.ts, which windows-e2e does not run on. A folder ends
        # in '/', and a change to any file a filter takes runs windows-e2e.
        filters = [entry for listed in windows_yml_paths(REPOSITORY) for entry in listed]
        tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "cli", "plugins"], cwd=REPOSITORY, text=True)
        tests = [path for path in tracked.split("\0") if re.search(r"\.(spec|test)\.tsx?$", path)]
        for entry in filters:
            with self.subTest(entry=entry):
                taken = [path for path in tests if entry.lower() in posixpath.relpath(path, "cli").lower()]
                self.assertTrue(taken)
                self.assertEqual([path for path in taken if not planner.windows_e2e(path)], [])
                if not entry.endswith(".ts"):
                    self.assertTrue(entry.endswith("/"), entry)

    def test_dial_host_files_and_adapters_run_the_dial_hosts_job_not_linux_e2e(self):
        # They need the hosts installed: the CI config leaves them out, and dial-hosts runs them all.
        for path in ("cli/e2e/dialHostKitty.e2e.ts", "cli/e2e/deviceHerdr.e2e.ts"):
            with self.subTest(path=path):
                self.assertFalse(planner.linux_e2e_file(path))
                self.assertIn("dial-hosts", planner.select([path])[0])
                self.assertNotIn("linux-e2e", planner.select([path])[0])
        # Their adapters run there alone; the harness, the configs and the setup action also run linux-e2e's canary,
        # and what the dial app eval covers its e2e files.
        for entry in planner.DIAL_HOST_PATHS:
            path = entry + "x" if entry.endswith("/") else entry
            with self.subTest(path=path):
                self.assertIn("dial-hosts", planner.select([path])[0])
                self.assertEqual("linux-e2e" in planner.select([path])[0],
                                 planner.linux_e2e_canary_path(path) or planner.linux_e2e_app_eval_path(path))
        # The stand-in outside agent is one the editors' eval files run too, and Orca's stand-ins the Orca one's.
        for name in ("outsideAgent", "orcaHost", "inOrca", "fakeOrca"):
            with self.subTest(name=name):
                self.assertTrue(planner.linux_e2e_app_eval_path(f"cli/e2e/harness/{name}.ts"))
        # A name that only starts like one, or one in a folder below, is not a dial host's: Vitest's glob stays in e2e/.
        for path in ("cli/e2e/deviceHerdrApp.e2e.ts", "cli/e2e/sub/dialHostKitty.e2e.ts"):
            with self.subTest(path=path):
                self.assertTrue(planner.linux_e2e_file(path))
                self.assertEqual(planner.select([path])[0] & {"dial-hosts", "linux-e2e"}, {"linux-e2e"})

    def test_the_code_the_dial_hosts_files_run_runs_them(self):
        # The daemon runs every host adapter from its bundle, beside what they import (observed.ts finds the hosts), and
        # the files drive them through the stand-in dial and desk. test_the_dial_host_files_are_the_ones_cli_e2e_leaves_out
        # walks the imports on a full checkout.
        for path in ("cli/src/cable/hosts/observed.ts", "cli/src/cable/hosts/adapter.ts", "cli/src/cable/hosts/scannedApp.ts",
                     "cli/src/cable/hosts/outer.ts", "cli/src/cable/hosts/tmux.ts", "cli/src/cable/hosts/unixSocket.ts",
                     "cli/src/cable/hosts/socketAttempts.ts", "cli/src/cable/hosts/hostDetect.ts",
                     "cli/src/cable/hosts/frontApp.ts", "cli/e2e/harness/desk.ts", "cli/e2e/harness/fakeDial.ts"):
            with self.subTest(path=path):
                self.assertIn("dial-hosts", planner.select([path])[0])

    def test_some_files_never_run_on_linux(self):
        # windows-e2e runs the dial and the apps' sessions on it on Windows, diskfull and the dial app eval's iTerm2 file
        # are macOS only, the agent browser's Podman file runs by hand, and Codex hook trust runs in its own workflow.
        for path in ("cli/e2e/dialWindows.e2e.ts", "cli/e2e/dialWindowsAppSessions.e2e.ts", "cli/e2e/diskfull.e2e.ts",
                     "cli/e2e/agentBrowserPodman.e2e.ts", "cli/e2e/codexHookTrust.e2e.ts", ITERM_EVAL_FILE):
            with self.subTest(path=path):
                self.assertIn(path, planner.LINUX_E2E_NEVER)
                self.assertFalse(planner.linux_e2e_file(path))
                self.assertNotIn("linux-e2e", planner.select([path])[0])
        # Every other e2e file does, the dial's Windows tools too (they run on every platform); nothing else is one.
        for path in ("cli/e2e/startup.e2e.ts", "cli/e2e/dialWindowsTools.e2e.ts", "cli/e2e/sub/a.e2e.ts"):
            with self.subTest(path=path):
                self.assertTrue(planner.linux_e2e_file(path))
                self.assertIn("linux-e2e", planner.select([path])[0])
        for path in ("cli/e2e/harness/daemon.ts", "cli/src/lib/a.spec.ts", "cli/vitest.e2e.ci.config.ts", "tests/a.e2e.ts"):
            with self.subTest(path=path):
                self.assertFalse(planner.linux_e2e_file(path))
        for path in ("cli/src/lib/a.spec.ts", "tests/a.e2e.ts"):
            with self.subTest(path=path):
                self.assertNotIn("linux-e2e", planner.select([path])[0])

    def test_what_every_e2e_file_runs_on_runs_linux_e2e(self):
        # Answer P6: the setup action and its real backend, the harness, Vitest's e2e configs and the timing hints run no
        # e2e file of their own; linux-e2e runs its canary for them.
        for path in (".github/actions/cli-e2e-setup/action.yml", "cli/e2e/harness/daemon.ts", "cli/e2e/harness/realBackend.ts",
                     "cli/vitest.e2e.config.ts", "cli/vitest.e2e.ci.config.ts", "cli/ci-e2e-durations.json",
                     planner.LINUX_E2E_CANARY):
            with self.subTest(path=path):
                self.assertTrue(planner.linux_e2e_canary_path(path))
                self.assertIn("linux-e2e", planner.select([path])[0])
        # A real-backend file, which the setup action's backend step serves, and one linux-e2e runs.
        self.assertTrue(planner.linux_e2e_file(planner.LINUX_E2E_CANARY))
        for path in ("cli/vitest.config.ts", "cli/e2e/sharedTabs.e2e.ts", "cli/src/lib/a.ts", "cli/package.json"):
            with self.subTest(path=path):
                self.assertFalse(planner.linux_e2e_canary_path(path))

    def test_the_dial_host_files_are_the_ones_cli_e2e_leaves_out(self):
        root = REPOSITORY
        source = root / "cli/e2e/harness/dialHosts.ts"
        full_checkout(self, "cli/e2e/harness/dialHosts.ts", "cli/vitest.e2e.ci.config.ts")
        listed = re.search(r"export const DIAL_HOST_FILES = \[([^\]]*)\]", source.read_text()).group(1)
        self.assertEqual(set(planner.DIAL_HOST_FILES), {"cli/" + name for name in re.findall(r"'([^']+)'", listed)})
        # Every other file the CI config leaves out never runs on linux-e2e: selected, it would collect nothing.
        config = (root / "cli/vitest.e2e.ci.config.ts").read_text()
        exclude = re.search(r"exclude: \[([^\]]*)\]", config).group(1)
        self.assertIn("...DIAL_HOST_FILES", exclude)
        self.assertLessEqual({"cli/" + name for name in re.findall(r"'([^']+)'", exclude)}, planner.LINUX_E2E_NEVER)
        for entry in planner.DIAL_HOST_PATHS:
            with self.subTest(entry=entry):
                self.assertTrue((root / entry).is_dir() if entry.endswith("/") else (root / entry).is_file())
        # The code they run: what the files and the adapters (which the daemon runs from its bundle, so no import shows
        # them) import from the cable and the harness. A change to any of it runs dial-hosts, or, for the harness every
        # e2e file starts its daemons with, linux-e2e's canary, which imports it.
        files = sorted(str(path.relative_to(root)) for entry in planner.DIAL_HOST_FILES for path in root.glob(entry))
        adapters = sorted(str(path.relative_to(root)) for path in (root / "cli/src/cable/hosts").glob("*.ts")
                          if planner.dial_hosts_path(str(path.relative_to(root))) and ".spec." not in path.name)
        self.assertTrue(files and adapters)
        within = ("cli/e2e/harness/", "cli/src/cable/", "cli/src/testing/dialCarousel.ts")
        canary = imports_from(root, [planner.LINUX_E2E_CANARY], within)
        run = imports_from(root, files + adapters, within) - set(files)
        self.assertEqual(sorted(path for path in run if not planner.dial_hosts_path(path) and path not in canary), [])

    def test_the_orca_e2e_files_are_plain_and_run_on_linux(self):
        for path in planner.LINUX_E2E_ORCA_FILES:
            with self.subTest(path=path):
                self.assertTrue(planner.E2E_FILE.fullmatch(path))
                self.assertTrue(planner.linux_e2e_file(path))
                self.assertNotIn(path, planner.LINUX_E2E_NEVER)
                self.assertFalse(planner.dial_hosts_path(path))

    def test_the_app_eval_e2e_files_are_plain_and_run_on_linux(self):
        self.assertEqual(planner.LINUX_E2E_APP_EVAL_FILES, APP_EVAL_FILES)
        for path in planner.LINUX_E2E_APP_EVAL_FILES:
            with self.subTest(path=path):
                self.assertTrue(planner.E2E_FILE.fullmatch(path))
                self.assertTrue(planner.linux_e2e_file(path))
                self.assertNotIn(path, planner.LINUX_E2E_NEVER)
                self.assertFalse(planner.dial_hosts_path(path))

    def test_every_path_the_app_eval_covers_is_in_the_checkout(self):
        # A path renamed or deleted would leave its successor uncovered, the list still passing.
        root = REPOSITORY
        full_checkout(self, "cli/src/cable/hosts", "cli/e2e/harness", "plugins/harness-device-vscode/src",
                      "plugins/harness-device-orca/src")
        for entry in planner.LINUX_E2E_APP_EVAL_PATHS:
            with self.subTest(entry=entry):
                if "*" in entry:
                    self.assertTrue(list(root.glob(entry)))
                else:
                    self.assertTrue((root / entry).is_dir() if entry.endswith("/") else (root / entry).is_file())

    def test_the_harness_the_app_eval_files_run_runs_them(self):
        # What the app eval's Linux files import from the harness (the driver, its apps' steps and what they start): a
        # change to any of it runs them, or, for the harness every e2e file starts its daemons with, linux-e2e's canary,
        # which imports it.
        root = REPOSITORY
        full_checkout(self, *planner.LINUX_E2E_APP_EVAL_FILES, "cli/e2e/harness")
        within = ("cli/e2e/harness/",)
        canary = imports_from(root, [planner.LINUX_E2E_CANARY], within)
        run = imports_from(root, list(planner.LINUX_E2E_APP_EVAL_FILES), within) - set(planner.LINUX_E2E_APP_EVAL_FILES)
        self.assertEqual(sorted(path for path in run if not planner.linux_e2e_app_eval_path(path) and path not in canary), [])

    def test_the_orca_e2e_files_are_every_linux_one_through_the_stand_in(self):
        root = REPOSITORY
        full_checkout(self, "cli/e2e/harness", "cli/src/cable/hosts")
        for path in (*planner.LINUX_E2E_ORCA_FILES, *planner.LINUX_E2E_ORCA_PATHS, *MACOS_ONLY_ORCA_E2E):
            with self.subTest(path=path):
                self.assertTrue((root / path).is_file())
        # A new Orca e2e file is placed: on linux-e2e's list, a dial host's, or macOS only.
        through = sorted(str(path.relative_to(root)) for path in (root / "cli/e2e").rglob("*.e2e.ts")
                         if IN_ORCA_TERMINAL.search(path.read_text()))
        self.assertLessEqual(set(planner.LINUX_E2E_ORCA_FILES), set(through))
        self.assertEqual([path for path in through if path not in planner.LINUX_E2E_ORCA_FILES
                          and path not in MACOS_ONLY_ORCA_E2E and not planner.dial_hosts_path(path)], [])

    def test_the_hook_wait_e2e_file_and_what_it_covers_are_in_the_checkout(self):
        full_checkout(self, "cli/e2e/harness", "cli/hook", "cli/src/core/engines", "cli/src/engines", "cli/src/lib")
        for path in (*planner.LINUX_E2E_HOOK_WAIT_FILES, *planner.LINUX_E2E_HOOK_WAIT_PATHS):
            with self.subTest(path=path):
                self.assertTrue((REPOSITORY / path).is_file())

    def test_the_dial_card_e2e_files_and_what_decides_them_are_in_the_checkout(self):
        full_checkout(self, "cli/e2e", "cli/src/cable", "cli/src/services", "cli/src/lib", "cli/src/devices",
                      "cli/src/deviceClaude")
        for path in (*planner.LINUX_E2E_DIAL_CARD_FILES, *planner.LINUX_E2E_DIAL_CARD_PATHS,
                     *planner.LINUX_E2E_DIAL_NEEDS_FILES, *planner.LINUX_E2E_DIAL_NEEDS_PATHS,
                     *planner.LINUX_E2E_DIAL_USAGE_FILES, *planner.LINUX_E2E_DIAL_USAGE_PATHS,
                     *planner.LINUX_E2E_DIAL_STOP_LOOK_FILES, *planner.LINUX_E2E_DIAL_STOP_LOOK_PATHS,
                     *planner.LINUX_E2E_HARDWARE_WATCH_FILES, *planner.LINUX_E2E_HARDWARE_WATCH_PATHS):
            with self.subTest(path=path):
                self.assertTrue((REPOSITORY / path).is_file())

    def test_the_planner_its_tables_and_every_suites_own_files_run_the_cross_read_scan(self):
        # process-checks' checkout is sparse, where the repository-wide scan skips: two undeclared reads slipped in so.
        # The jobs that run the planner's scripts outside planning run too (GitPlanTests).
        # Its walk of the Windows specs holds scripts/windows-spec-imports.txt, which the planner loads beside it.
        for path in ("scripts/ci-plan.py", "scripts/tests/test_ci_plan.py", "scripts/record-ci-validation.py",
                     "scripts/windows-spec-imports.txt"):
            with self.subTest(path=path):
                self.assertIn("cross-read-scan", planner.select([path])[0])
        # The CLI's lists the planner's tables mirror (DIAL_HOST_FILES, the CI config's exclude): the job's full-checkout
        # tests hold the two sides together, so a change to either side runs them.
        for path in ("cli/e2e/harness/dialHosts.ts", "cli/vitest.e2e.ci.config.ts"):
            with self.subTest(path=path):
                self.assertIn("cross-read-scan", planner.select([path])[0])
        # A component change can add an undeclared read, which the next planner pull request or make merge-pr's reuse
        # check found long after: every component change runs the scan.
        for path in ("cli/src/x.ts", "cli/src/lib/relayFrames.ts", "desktop/lib/devices/x.dart", "backend/src/app.ts",
                     "pty/src/stream.rs", "devices/harness-pro/firmware/main/app/pro_app.c"):
            with self.subTest(path=path):
                self.assertIn("cross-read-scan", planner.select([path])[0])
        # The scan reads the files only an end-to-end suite owns too: a change to one runs it as a component's does.
        for path in (".github/actions/cli-e2e-setup/action.yml", ".github/actions/device-app-setup/action.yml",
                     ".github/workflows/windows.yml", "serial/src/main.rs"):
            with self.subTest(path=path):
                self.assertIn("cross-read-scan", planner.select([path])[0])
        # The scan's CliNodeRangeTests hold local-checks.py's Node guard to ci.yml's CLI_NODE_VERSION: a change to the
        # guard alone runs them.
        self.assertIn("cross-read-scan", planner.select(["scripts/local-checks.py"])[0])
        for path in ("scripts/whatever.py", "scripts/tests/test_pr_e2e_jobs.py", ".github/workflows/ci.yml",
                     "docs/guide.md"):
            with self.subTest(path=path):
                self.assertNotIn("cross-read-scan", planner.select([path])[0])
        self.assertEqual(planner.JOBS["cross-read-scan"], {"cross-read-scan"})
        self.assertEqual(planner.MANUAL["cross-read-scan"], {"cross-read-scan"})

    def test_the_cross_read_scan_reads_every_file_it_scans(self):
        # Its result depends on every component's files, so any of them changed on main reruns it after Update branch;
        # the planner's own files are under scripts/, a shared input, which reruns every suite.
        for path in ("cli/src/a.ts", "tests/a.ts", "desktop/lib/a.dart", "devices/harness-pro/a.c", "term/src/a.rs",
                     "plugins/harness-device-vscode/src/a.ts", "device-app/src-tauri/src/a.rs", "docs/guide.md"):
            with self.subTest(path=path):
                self.assertTrue(planner.reads("cross-read-scan", path))

    def test_either_release_workflow_or_the_signing_action_runs_the_device_app_suite(self):
        # Its test_release_workflow.py reads both through a path built from parts, which the scan cannot see: a change
        # to either alone, Desktop's runners or signing inputs too, must run it. So must one to the signing action,
        # which test_windows_sign.py holds windows-sign.ps1's settings to through a path built from parts.
        for path in (".github/workflows/release-device.yml", ".github/workflows/release-desktop.yml",
                     ".github/actions/windows-signing/action.yml"):
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], {"device-app"})
                self.assertTrue(planner.reads("device-app", path))

    def test_the_workflow_carries_every_suite(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
        options = re.search(r"(?m)^        options: \[(.+)\]$", workflow).group(1).split(", ")
        self.assertEqual(set(options), set(planner.MANUAL))
        self.assertLessEqual({"linux-e2e", "dial-hosts"}, set(options))
        # A dispatch of linux-e2e names its files; they reach the planner through env alone, never a run block.
        self.assertIn("      e2e_files:\n"
                      "        description: 'With scope linux-e2e: the cli/e2e files to run, separated by spaces'\n"
                      "        type: string\n"
                      "        default: ''\n",
                      re.search(r"(?ms)^  workflow_dispatch:\n(.*?)^  workflow_call:", workflow).group(1))
        select = re.search(r"(?ms)^      - id: select\n(.*?)(?=^      - )", workflow).group(1)
        self.assertIn("          CI_E2E_FILES: ${{ inputs.e2e_files }}\n", select)
        self.assertIn('--e2e-files="$CI_E2E_FILES"', select)
        self.assertEqual(workflow.count("inputs.e2e_files"), 1)
        jobs = dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", workflow))
        needs = set(re.findall(r"[\w-]+", re.search(r"(?m)^    needs: \[((?:.|\n)+?)\]", jobs["required"]).group(1)))
        for suite in sorted(planner.SUITES):
            with self.subTest(suite=suite):
                self.assertIn(f"      {suite}: ${{{{ steps.select.outputs.{suite} }}}}", jobs["plan"])
                for job in planner.JOBS[suite]:
                    self.assertIn(f"needs.plan.outputs.{suite} == 'true'", jobs[job])
                    self.assertIn(job, needs)
        # What the end-to-end jobs read besides their flags (windows-e2e-arm64, device-app-builds, linux-e2e's files,
        # rows and mode) reaches them too.
        record = dict(draft=False, suites=[], reused={}, e2e=planner.e2e_plan([], set()))
        for output in planner.outputs(record):
            with self.subTest(output=output):
                self.assertIn(f"      {output}: ${{{{ steps.select.outputs.{output} }}}}\n", jobs["plan"])
        # The plan reaches process-checks and ci/required as its artifact, which has no size limit, never through env.
        self.assertNotIn("outputs.plan }}", workflow)
        for job in ("process-checks", "required"):
            with self.subTest(job=job):
                self.assertRegex(jobs[job], r"      - uses: actions/download-artifact@.+\n        with:\n"
                                 r"          name: ci-plan\n          path: \$\{\{ runner\.temp \}\}/ci-plan\n")
                self.assertIn("          CI_PLAN_PATH: ${{ runner.temp }}/ci-plan/ci-plan.json\n", jobs[job])
        job = dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", plain(workflow)))["device-app-checks"]
        for text in ("libwebkit2gtk-4.1-dev", "libayatana-appindicator3-dev", "librsvg2-dev",
                     "working-directory: device-app/ui", "npx vitest run", "npm run build",
                     "cargo test --locked --manifest-path device-app/src-tauri/Cargo.toml",
                     "xvfb", "openbox", "xdotool", "xterm", "--ignored x11_live", "x11_live ... ok",
                     # A Windows leg runs the lib's rules; the Linux steps stay on the Linux leg.
                     "windows-latest", "cargo test --locked --lib --manifest-path device-app/src-tauri/Cargo.toml",
                     "strategy.job-index", "runner.os == 'Linux'"):
            self.assertIn(text, job)
        self.assertLess(job.index("npm run build"), job.index("cargo test"))  # the binary embeds ui/dist
        # The live X11 step reuses the unit tests' build.
        self.assertLess(job.index("cargo test --locked --manifest-path device-app/src-tauri/Cargo.toml"),
                        job.index("X11 front source, live"))
        self.assertNotIn("macos", job)
        # Every step but the checkout's three names its leg: a Linux step that lost its condition would run, and fail, on
        # Windows.
        steps = re.split(r"(?m)^      - ", job.split("\n    steps:\n", 1)[1])[1:]
        legs = [re.search(r"(?m)^(?:        )?if: runner\.os == '(\w+)'$", step) for step in steps]
        for step, leg in zip(steps, legs):
            with self.subTest(step=step.splitlines()[0]):
                if "actions/checkout@" in step or "steps.checkout.outcome" in step:
                    self.assertIsNone(leg)
                else:
                    self.assertIsNotNone(leg)

        def leg_of(text):
            [leg] = [leg.group(1) for step, leg in zip(steps, legs) if leg and text in step]
            return leg

        for text, expected in (("-s device-app/scripts", "Linux"), ("libwebkit2gtk-4.1-dev", "Linux"),
                               ("actions/setup-node@", "Linux"), ("npx vitest run", "Linux"),
                               ("shared-key: device-app-pr\n", "Linux"),
                               ("run: cargo test --locked --manifest-path", "Linux"), ("--ignored x11_live", "Linux"),
                               ("shared-key: device-app-pr-windows", "Windows"),
                               ("run: cargo test --locked --lib --manifest-path", "Windows")):
            with self.subTest(text=text):
                self.assertEqual(leg_of(text), expected)

    def test_every_plan_output_is_written_by_the_planner_and_read_by_a_job(self):
        jobs = ci_jobs((REPOSITORY / planner.CI_WORKFLOW).read_text(encoding="utf-8"))
        listed = set(yaml_entries(yaml_entries(jobs["plan"])["outputs"]))
        written = set(planner.outputs(dict(draft=False, suites=[], reused={}, e2e=planner.e2e_plan([], set()))))
        read = set(re.findall(r"needs\.plan\.outputs\.([\w-]+)", "".join(job for name, job in jobs.items()
                                                                           if name != "plan")))
        self.assertEqual(listed, written)
        self.assertEqual(listed - read, set())

    def test_the_cli_ptyhost_backend_and_the_vendored_terminal_also_belong_to_the_pty_suite(self):
        for path, expected in {
            "cli/src/lib/ptyHost/stream.ts": {"cli", "pty"}, "cli/src/lib/ptyHostBackend.ts": {"cli", "pty"},
            "cli/src/lib/ptyHostBackend.contract.spec.ts": {"cli", "pty"},
            "cli/src/lib/terminalBackend.contract.ts": {"cli", "pty"},
            "tui/vendor/alacritty_terminal/src/term/mod.rs": {"tui", "pty"},
            "cli/src/lib/ptyHostile.ts": {"cli"}, "cli/src/lib/tmuxBackend.ts": {"cli"},
        }.items():
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), expected)
                self.assertLessEqual(expected, planner.select([path])[0])

    def test_the_vscode_extension_belongs_to_the_cli_suite(self):
        # cli/build.mjs inlines it and cli/vitest.config.ts runs its tests; windows-e2e runs the dial plugins on Windows,
        # and linux-e2e the dial app eval's editor files for its source.
        for path, e2e in (("plugins/harness-device-vscode/src/loop.ts", {"windows-e2e", "linux-e2e"}),
                          ("plugins/harness-device-vscode/package.json", {"windows-e2e"}),
                          ("plugins/harness-device-vscode/gate/realVscode.gate.ts", {"windows-e2e"})):
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), {"cli"})
                self.assertEqual(planner.select([path])[0], {"cli", "cross-read-scan", *e2e})
                self.assertTrue(planner.reads("cli", path))
                self.assertIsNone(planner.shared_input(path))
        # A folder whose name only starts the same is not the extension's: it stays outside every component's suite.
        look_alike = "plugins/harness-device-vscode-x/a.ts"
        self.assertEqual(planner.owners(look_alike), set())
        self.assertEqual(planner.select([look_alike])[0], {"cross-read-scan", "windows-e2e"})
        self.assertIsNotNone(planner.shared_input(look_alike))

    def test_the_orca_plugin_belongs_to_the_cli_suite(self):
        # cli/build.mjs inlines it: a change to it changes cli.js; linux-e2e runs the dial app eval's Orca file on its
        # code, as on the VS Code extension's.
        for path, e2e in (("plugins/harness-device-orca/src/dial.ts", {"windows-e2e", "linux-e2e"}),
                          ("plugins/harness-device-orca/orca-plugin.json", {"windows-e2e"})):
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), {"cli"})
                self.assertEqual(planner.select([path])[0], {"cli", "cross-read-scan", *e2e})
                self.assertTrue(planner.reads("cli", path))
                self.assertIsNone(planner.shared_input(path))
        # A folder whose name only starts the same is not the plugin's.
        self.assertEqual(planner.select(["plugins/harness-device-orca-x/a.ts"])[0], {"cross-read-scan", "windows-e2e"})

    def test_the_claude_code_plugins_belong_to_the_cli_suite(self):
        # cli/build.mjs inlines both and the repository's marketplace into cli.js as Claude Code's marketplace: a change
        # to them changes cli.js, which linux-e2e and dial-hosts run, as they do the Orca and VS Code plugins'.
        for path in ("plugins/harness-device/hooks/device.js", "plugins/harness/skills/harness/SKILL.md",
                     ".claude-plugin/marketplace.json"):
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), {"cli"})
                self.assertIn("cli", planner.select([path])[0])
                self.assertIsNone(planner.shared_input(path))
                for e2e in ("linux-e2e", "dial-hosts"):
                    self.assertTrue(planner.reads(e2e, path), e2e)

    def test_the_files_directories_list_harness_from_select_the_website_suite(self):
        # website/scripts/listings.spec.ts checks the root's server.json, glama.json and the two marketplaces, and from
        # each marketplace's plugin its manifests, MCP servers, logo and skill; agents-site.spec.ts reads server.json and
        # the CLI's verbs, and checks that the repository pages the agents page and llms.txt link to exist.
        # The scan sees none of them (a root file's name has no folder; the rest are joined from parts).
        pages = ("website/public/agents/index.html", "website/public/llms.txt")
        full_checkout(self, ".claude-plugin/marketplace.json", ".cursor-plugin/marketplace.json", *pages)
        marketplace = lambda name: json.loads((REPOSITORY / name / "marketplace.json").read_text())
        cursor, claude = marketplace(".cursor-plugin"), marketplace(".claude-plugin")
        sources = {posixpath.normpath(entry["source"]) for entry in cursor["plugins"]} | {
            posixpath.normpath(claude["plugins"][0]["source"])}
        self.assertEqual(sources, {"plugins/harness"})
        logo = json.loads((REPOSITORY / "plugins/harness/.cursor-plugin/plugin.json").read_text())["logo"]
        paths = ["server.json", "glama.json", ".cursor-plugin/marketplace.json", ".claude-plugin/marketplace.json",
                 *(f"{source}/{name}" for source in sources
                   for name in (".cursor-plugin/plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json",
                                "mcp.json", ".mcp.json", posixpath.normpath(logo), "skills/harness/SKILL.md"))]
        # listings.spec.ts also holds the bundle's tools to the CLI's MCP server and Glama's image to its Dockerfile.
        paths += ["cli/src/agentClient/mcp.ts", "cli/docker/harness-mcp/Dockerfile", "cli/src/cli.ts"]
        # The pages' links, by the spec's own pattern ("links the skill where it is in this repository"): a link to a
        # folder is covered by the files declared in it.
        link = re.compile(r"https://(?:raw\.githubusercontent\.com/autonomous-ai/openharness/main"
                          r"|github\.com/autonomous-ai/openharness/(?:blob|tree)/main)/([^\s\")]+)")
        linked = {target for page in pages for target in link.findall((REPOSITORY / page).read_text())}
        self.assertTrue(linked)
        for target in sorted(linked):
            with self.subTest(link=target):
                if (REPOSITORY / target).is_dir():
                    self.assertTrue(any(path.startswith(target.rstrip("/") + "/") for path in paths))
                else:
                    paths.append(target)
        for path in dict.fromkeys(paths):
            with self.subTest(path=path):
                self.assertTrue((REPOSITORY / path).is_file())
                self.assertIn("website", planner.select([path])[0])
                self.assertTrue(planner.reads("website", path))
        # The plugin's other files stay the CLI's.
        self.assertNotIn("website", planner.select(["plugins/harness/README.md"])[0])

    # Tracked paths outside every component that no CI job reads: notes, research output and samples kept for people.
    READ_BY_NO_JOB = ("LICENSE", "artifacts/", "output/", "samples/", "work/")

    def test_every_root_path_is_placed(self):
        # A file at the root, or in a root folder no component owns, runs every suite, is inert, selects the suites
        # that read it or is read by no job: none falls to "outside every component" unseen, where a PR runs nothing
        # for it. .github/ and scripts/ are the every-suite rule's own folders, placed by it and by reuse's extras.
        tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=REPOSITORY, text=True).split("\0")
        for path in (path for path in tracked if path and ("/" not in path or not planner.owners(path))):
            if path.startswith((".github/", "scripts/")):
                continue
            with self.subTest(path=path):
                self.assertTrue(planner.runs_every_suite(path) or planner.inert(path) or planner.select([path])[0]
                                or any(planner.covers(entry, path) for entry in self.READ_BY_NO_JOB))
        for entry in self.READ_BY_NO_JOB:
            with self.subTest(entry=entry):
                self.assertTrue(any(planner.covers(entry, path) for path in tracked))
                self.assertFalse(planner.select([entry + "x" if entry.endswith("/") else entry])[0])

    def test_the_windows_installer_selects_the_pty_suite(self):
        # installer/'s model and steps are plain Rust that tests on Linux; pty-checks runs them (installer spec §4.1).
        for path in ("installer/src/model.rs", "installer/tests/entry-vectors.json", "installer/Cargo.lock"):
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], {"cross-read-scan", "pty"})

    def test_the_pipe_auth_vectors_also_select_the_desktop_suite(self):
        # desktop/test/windows_pipe_auth_test.dart reads them from cli/: a new vector runs both halves.
        self.assertIn("desktop", planner.select(["cli/src/lib/windows/__fixtures__/pipe-auth-vectors.json"])[0])
        self.assertNotIn("desktop", planner.select(["cli/src/lib/windows/pipeAuth.ts"])[0])

    def test_the_desktop_runner_and_its_durations_select_the_desktop_suite(self):
        # Task #3458: the runner splits the Desktop shards by the durations file; a change to either runs those shards,
        # so a bad split cannot merge on process checks alone.
        for path in ("scripts/test-desktop.py", "scripts/desktop-test-durations.json"):
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], {"cross-read-scan", "desktop"})
        self.assertEqual(planner.select(["scripts/desktop-test-durations.py"])[0], set())

    def test_the_test_runner_selects_the_jobs_that_run_their_checks_through_it(self):
        # desktop-tests' split guard and the cross-read scan run through scripts/tests/run_tests.py: a change to the
        # runner runs both, so one that breaks them cannot merge on process checks alone.
        self.assertEqual(planner.select(["scripts/tests/run_tests.py"])[0], {"cross-read-scan", "desktop"})

    def test_the_shared_terminal_crate_selects_both_the_pty_host_and_the_tui(self):
        # term/ is a dependency of the PTY host and of the shipped TUI (`hn`): both suites run (and os-checks, which packages
        # the TUI).
        for path in ("term/src/capture.rs", "term/Cargo.toml"):
            with self.subTest(path=path):
                self.assertEqual(planner.owners(path), {"pty", "tui"})
                self.assertEqual(planner.select([path])[0], {"cross-read-scan", "os", "pty", "tui", "windows-e2e"})

    def test_a_file_another_suite_reads_selects_that_suite(self):
        # #4033 changed the CLI's engineLaunch.ts, which Desktop's and the phone's first-task tests read; its CI ran the
        # CLI's suite only, and main's Desktop CI went red until #4035. companions and pty import the CLI's code, and
        # ptyHostBackend.restart.spec.ts runs it on Windows through vi.mock.
        self.assertEqual(planner.select(["cli/src/lib/engineLaunch.ts"])[0],
                         {"cli", "companions", "cross-read-scan", "desktop", "mobile", "pty", "windows-e2e"})
        self.assertEqual(planner.select(["cli/src/lib/tmuxBackend.ts"])[0], {"cli", "companions", "cross-read-scan", "pty"})
        # A desktop file only the desktop reads runs the desktop alone; one the phone's and the CLI's tests read runs all.
        self.assertEqual(planner.select(["desktop/lib/widgets/pane_grid.dart"])[0], {"cross-read-scan", "desktop"})
        self.assertEqual(planner.select(["desktop/lib/widgets/engine_identity.dart"])[0],
                         {"cli", "cross-read-scan", "desktop", "mobile"})
        # Desktop's and the CLI's tests read the Store's agents and branding, which no component owns; store-checks the
        # agents too.
        self.assertEqual(planner.select(["store/agents/blender/store.json"])[0], {"cli", "desktop", "store"})

    def test_store_tools_select_their_own_checks(self):
        # No PR check ran the tests in store/tools/: a change there ran process checks only.
        for path in ("store/tools/runtimes.sh", "store/tools/local-ai/test/packaging.test.mjs"):
            with self.subTest(path=path):
                self.assertLessEqual({"store", "cross-read-scan"}, planner.select([path])[0])
        # The local AI packages' node.sh copies, the libs port-holder.test.mjs imports, and the runtimes.sh copies
        # sync-runtimes.mjs --check compares, in the agents and the viewers.
        for path in ("store/agents/ollama/toolchain/node.sh", "store/viewers/web-viewer/runtimes.sh"):
            with self.subTest(path=path):
                self.assertIn("store", planner.select([path])[0])
        for path in ("store/catalog.json", "cli/src/lib/engineLaunch.ts", "docs/plans/x.md"):
            with self.subTest(path=path):
                self.assertNotIn("store", planner.select([path])[0])
        self.assertEqual(planner.JOBS["store"], {"store-checks"})
        self.assertIsNone(planner.shared_input("store/tools/runtimes.sh"))
        # The browser and network suites are other workflows': in no component.
        self.assertEqual(planner.shared_input("store/tools/browser/x.test.mjs"), "outside every component")

    def test_store_checks_run_offline_with_a_read_only_token(self):
        job = ci_jobs((REPOSITORY / ".github/workflows/ci.yml").read_text())["store-checks"]
        for text in ("python3 -m unittest store/tools/test_runtimes.py", "node store/tools/sync-runtimes.mjs --check",
                     "npm --prefix store/tools/local-ai test"):
            with self.subTest(text=text):
                self.assertIn(text, job)
        # The token reads the repository and nothing more, and no secret reaches the job in any form (secrets.X,
        # secrets['X'], secrets: inherit).
        permissions = yaml_entries(yaml_entries(job).get("permissions", ""))
        self.assertEqual({key: value.strip() for key, value in permissions.items()}, {"contents": "read"})
        self.assertNotIn("secrets", job)

    def test_each_file_store_checks_runs_is_its_own(self):
        # One added to the job but not to ALSO would be in no component: a change to it alone would not run the job.
        job = ci_jobs((REPOSITORY / ".github/workflows/ci.yml").read_text())["store-checks"]
        entries = STORE_CHECKS_ENTRY.findall(job)
        self.assertIn("store/tools/test_runtimes.py", entries)
        for entry in entries:
            with self.subTest(entry=entry):
                self.assertIn("store", planner.owners(entry if posixpath.splitext(entry)[1] else entry + "/x"))

    def test_store_tools_files_are_its_own_exactly_when_store_checks_runs_or_reads_them(self):
        # The scan sees `../` and root-quoted reads only: a skipped file the job's files read beside them
        # ('./listing.mjs') was no input of store-checks, and main's change to it reused a stale result after Update
        # branch. The rest of store/tools/ is in no component, where a change on main reruns every suite.
        full_checkout(self, "store/tools")
        tracked, read = store_checks_files(REPOSITORY)
        self.assertIn("store/tools/runtimes.sh", read)
        self.assertEqual({path for path in tracked if "store" in planner.owners(path)}, read)
        self.assertEqual({path for path in tracked - read if not planner.shared_input(path)}, set())

    def test_the_app_list_vectors_select_desktop_device_app_and_website(self):
        # Every writer of Harness Device's Linux app-list entry holds its bytes and rule to one shared file: the app,
        # Desktop and the website's one-line installer. The CLI owns tests/ and the backend reads tests/fixtures/.
        path = "tests/fixtures/app-list-entry-vectors.json"
        self.assertEqual(planner.select([path])[0],
                         {"backend", "cli", "cross-read-scan", "desktop", "device-app", "website"})
        for suite in ("desktop", "device-app", "website"):
            with self.subTest(suite=suite):
                self.assertTrue(planner.reads(suite, path))

    def test_every_declared_input_selects_the_suite_that_reads_it(self):
        # A PR that changes a file a suite reads runs that suite; reuse after Update branch counts it as an input too.
        for suite, entries in planner.PR_READS.items():
            for entry in entries:
                path = entry + "x" if entry.endswith("/") else entry
                with self.subTest(suite=suite, path=path):
                    self.assertIn(suite, planner.select([path])[0])
                    self.assertTrue(planner.reads(suite, path) or planner.shared_input(path))

    def test_the_cli_spec_reruns_on_either_device_history_copy(self):
        # deviceHistory.spec.ts compares the desktop's and the phone's copies with its own (SEC-1 on #4087): the path was
        # built from a name, the scan did not see it, and a narrowed list let a changed copy reuse the CLI's result.
        for app in ("desktop", "mobile"):
            path = f"{app}/test/viewer/deviceHistory.vectors.json"
            with self.subTest(path=path):
                self.assertIn("cli", planner.select([path])[0])
                self.assertTrue(planner.reads("cli", path))

    def test_the_app_icon_art_selects_the_firmware_and_max_suites(self):
        # The Pro's run.sh fails when main/pod/app_icons.c no longer matches .github/assets/apps (gen_app_icons.py
        # --check, and test_app_icons.py reads the README), and the Max's when main/app/max_app_icons.c does
        # (test_max_icons.py runs gen_app_icons.py --max --check): a PR that changes only the art must run both, or a
        # stale bake reaches main and fails the next firmware or Max PR. A new app's icon changes both bakes too.
        for name in ("vscode.png", "new-app.png", "README.md"):
            with self.subTest(name=name):
                self.assertEqual(planner.select([".github/assets/apps/" + name])[0], {"firmware", "max"})
        self.assertEqual(planner.select([".github/assets/engines/claude.png"])[0], set())

    def test_the_round_flasher_selects_the_firmware_suite(self):
        # The round's test_upload_flasher.py and the Pro's test_upload_checks.sh and test_flash_checks.sh read the
        # flasher through ../ paths and upload-flasher.sh's FLASHER, which the cross-read scan cannot see (#5186).
        self.assertEqual(planner.select(["website/src/app/flash-circle.sh/flash-circle.sh"])[0],
                         {"cross-read-scan", "firmware", "website"})

    def test_the_flasher_route_and_the_windows_flasher_keep_their_suites(self):
        # Only the .sh flasher file is a firmware read: its route, its spec and the .ps1 no firmware test reads.
        for path in ("website/src/app/flash-circle.sh/route.ts", "website/src/app/flash-circle.sh/flash-circle.spec.ts"):
            with self.subTest(path=path):
                self.assertEqual(planner.select([path])[0], {"cross-read-scan", "website"})
        self.assertEqual(planner.select(["website/src/app/flash-circle.ps1/flash-circle.ps1"])[0],
                         {"cross-read-scan", "website", "windows-e2e"})

    def test_the_pro_sim_sources_select_the_cli_suite_with_the_firmware_jobs(self):
        # The dial app eval's tier A builds the Pro sim from the Pro firmware in cli-tests
        # (docs/plans/2026-12-07-pro-app-eval-design.md): a firmware-only PR must run it, and reuse must see the change.
        for path in ("devices/harness-pro/firmware/main/pod/pod_nav.c", "devices/harness-pro/firmware/test/pro_sim.c"):
            with self.subTest(path=path):
                self.assertTrue({"cli", "firmware", "pro"} <= planner.select([path])[0])
                self.assertTrue(planner.reads("cli", path))

    def test_every_file_the_pro_sim_build_reads_selects_cli(self):
        # #4779 changed Pro firmware the sim compiles and broke its build: a Pro- or Max-only PR that changes any file the
        # sim reads must run cli-tests, or the break reaches main unseen.
        full_checkout(self, "devices/harness-pro/firmware")
        read = pro_sim_reads(REPOSITORY)
        for path in ("devices/harness-pro/firmware/test/pro_sim.sh", "devices/harness-pro/firmware/test/pro_sim.c",
                     "devices/harness-pro/firmware/main/pod/pod_nav.c", "devices/harness-pro/firmware/main/sys/config_store.h",
                     "devices/harness-pro/firmware/test/host_esp/esp_log.h",
                     "devices/harness-pro/firmware/scripts/gen_fonts.py",
                     "devices/harness-pro/firmware/fonts/LiberationSans-Regular.ttf",
                     "devices/harness-pro/firmware/fonts/Inter-SemiBold.ttf"):
            self.assertIn(path, read)
        for path in sorted(read):
            with self.subTest(path=path):
                self.assertIn("cli", planner.select([path])[0])

    def test_the_store_example_images_select_the_desktop_suite(self):
        # store_discover_test.dart opens each Store example image from the repository; seven are in docs/images/ (SEC-1).
        self.assertEqual(planner.select(["docs/images/poster.png"])[0], {"desktop"})

    def test_reuse_keeps_the_broad_inputs_selection_narrows(self):
        # The scan misses a path joined from parts (SEC-2 on #4087), so reuse counts everything a suite may read: Desktop
        # every input of its sparse checkout. Only selection uses the narrow lists, where a miss runs one suite too few.
        for entry in planner.ci.SOURCE_INPUTS["desktop"]:
            path = entry + "x" if entry.endswith("/") else entry
            with self.subTest(path=path):
                self.assertTrue(planner.reads("desktop", path) or planner.shared_input(path))
        self.assertTrue(planner.reads("desktop", "cli/src/lib/tmuxBackend.ts"))
        self.assertNotIn("desktop", planner.select(["cli/src/lib/tmuxBackend.ts"])[0])
        # The folders the other suites narrowed for selection stay whole for reuse.
        for suite, path in (("cli", "desktop/test/a.json"), ("daemons", "companions/src/companion/a.ts"), ("firmware", "cli/src/a.ts"),
                            ("mobile", "desktop/lib/a.dart"), ("os", "cli/src/a.ts"), ("website", "backend/src/a.ts")):
            with self.subTest(suite=suite, path=path):
                self.assertTrue(planner.reads(suite, path))
                self.assertNotIn(suite, planner.select([path])[0])

    def test_the_cli_dependencies_the_daemons_e2e_client_loads_select_daemons(self):
        # daemons/e2e/client.mjs and its test load ws (and tsx) from cli/, and daemons-checks installs them (#4996).
        for path in ("cli/package.json", "cli/package-lock.json"):
            with self.subTest(path=path):
                self.assertIn("daemons", planner.select([path])[0])
                self.assertTrue(planner.reads("daemons", path) or planner.shared_input(path))
        # Its `npm ci` in cli/ also reads cli/.npmrc, should one land on main: it blocks daemons' reuse as it does the
        # CLI's, pty's and the companions', which read all of cli/.
        self.assertTrue(planner.reads("daemons", "cli/.npmrc"))

    def test_every_file_the_daemon_helper_loads_selects_daemons(self):
        # daemons/e2e/client.mjs reaches the sandbox's harnessd through cli/src/testing/localDaemon.ts, loaded with tsx,
        # and daemons-checks runs its test (#4996). A CLI-only PR that changes a file the helper loads must run it, or
        # main turns red for the next daemons PR. A type-only import does not count: tsx erases it and loads nothing, and
        # daemons-checks does not typecheck (cli-typecheck does); counting them would list ten times the files and run
        # daemons-checks on most CLI PRs.
        full_checkout(self, "cli/src/testing/localDaemon.ts")
        loaded, unfollowed = runtime_imports(REPOSITORY, "cli/src/testing/localDaemon.ts")
        # A load the follower cannot read, or a path that names no file, could hide a file the helper loads: it fails.
        self.assertEqual(unfollowed, [])
        for path in ("cli/src/testing/socketPathRoom.ts", "cli/src/lib/localTransport.ts", "cli/src/lib/localSocket.ts",
                     "cli/src/lib/localCredential.ts", "cli/src/config/env.ts", "cli/src/config/harnessHome.ts"):
            self.assertIn(path, loaded)
        for path in sorted(loaded):
            with self.subTest(path=path):
                self.assertIn("daemons", planner.select([path])[0])
        # Each is listed, not merely selected some other way. A file the helper stops loading may stay listed: a CLI PR
        # that drops an import need not change the planner; test_every_declared_input_exists catches one deleted.
        self.assertEqual(loaded - set(planner.PR_READS["daemons"]), set())
        # A CLI file the helper does not load stays the CLI's alone on a PR; reuse still counts it.
        self.assertNotIn("cli/src/lib/tmuxBackend.ts", loaded)
        self.assertTrue(planner.reads("daemons", "cli/src/lib/tmuxBackend.ts"))
        self.assertNotIn("daemons", planner.select(["cli/src/lib/tmuxBackend.ts"])[0])

    def test_every_declared_input_exists(self):
        # A declaration of a removed file selects a suite for a look-alike someone adds later, and hides nothing it reads.
        root = REPOSITORY
        # cli/src/core, not cli/src: the sparse checkouts hold the core's two lists in cli/src.
        full_checkout(self, "cli/src/core")
        for suite, entries in [*planner.DEPENDS.items(), *planner.PR_READS.items()]:
            # A shared input (the sparse checkout's optional .gitmodules) reruns everything whether it exists or not.
            for entry in (entry for entry in entries if not planner.shared_input(entry)):
                with self.subTest(suite=suite, entry=entry):
                    self.assertTrue((root / entry).is_dir() if entry.endswith("/") else (root / entry).is_file())

    def test_invalid_paths_fail(self):
        for path in ["../cli/code.ts", "/absolute", ""]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                planner.select([path])


class RefusedPathTests(unittest.TestCase):
    TREE = ["README.md", "docs/a b@c.md", "cli/src/lib/ptyHost/a.ts", "cli/src/lib/ptyHost/b.ts", "foo.md"]

    def test_a_changed_path_is_printable_ascii(self):
        for path in ("docs/\u0131.md", "docs/caf\u00e9.md", "a\nb", "a\tb", "a\x7fb"):
            with self.subTest(path=path):
                self.assertEqual(planner.refused([path], self.TREE + [path]), "a changed path is not plain ASCII")
        # A space and an @ are printable ASCII: tracked files hold them.
        self.assertIsNone(planner.refused(["docs/a b@c.md"], self.TREE))

    def test_a_changed_path_has_no_part_with_a_tilde_then_a_digit(self):
        # Windows gives a file a short name of that shape.
        for path in ("cli/src/lib/PTYHOS~1/x.ts", "docs/a~2.md"):
            with self.subTest(path=path):
                self.assertEqual(planner.refused([path], self.TREE + [path]),
                                 "a changed path has a part with ~ then a digit")
        for path in ("docs/a~b.md", "docs/~/x", "docs/x~", "docs/1~a.md"):
            with self.subTest(path=path):
                self.assertIsNone(planner.refused([path], self.TREE + [path]))

    def test_a_changed_path_matches_no_other_tracked_path_ignoring_case(self):
        reason = "a changed path matches another tracked path when letter case is ignored: "
        for path, tree in (("README.MD", self.TREE + ["README.MD"]),  # a file
                           ("cli/src/lib/PtyHost/c.ts", self.TREE + ["cli/src/lib/PtyHost/c.ts"]),  # a folder on it
                           ("Foo.md/x", self.TREE + ["Foo.md/x"]),  # a folder that matches a file
                           ("cli/src/lib/ptyhost", self.TREE + ["cli/src/lib/ptyhost"])):  # a file that matches a folder
            with self.subTest(path=path):
                self.assertEqual(planner.refused([path], tree), reason + path)

    def test_the_case_check_folds_as_the_every_suite_rule_does(self):
        # A long s folds to s: the check holds were a tracked path not ASCII.
        reason = "a changed path matches another tracked path when letter case is ignored: "
        tree = self.TREE + ["docs/\u017fpec.md"]
        for path in ("docs/spec.md", "docs/SPEC.md"):
            with self.subTest(path=path):
                self.assertEqual(planner.refused([path], tree + [path]), reason + path)
        # A dotless i casefolds to itself; upper-cased, then folded, it is i.
        self.assertEqual(planner.refused(["docs/i.md"], self.TREE + ["docs/\u0131.md", "docs/i.md"]),
                         reason + "docs/i.md")

    def test_a_same_name_change_a_deletion_and_a_case_rename_are_allowed(self):
        # The case rule reads the head's tree: a deleted path is not in it, and a renamed one leaves its old name.
        for paths, tree in ((["cli/src/lib/ptyHost/b.ts"], self.TREE),
                            (["cli/src/lib/PtyHost/gone.ts"], self.TREE),
                            (["Foo.md", "foo.md"], self.TREE),
                            ([], self.TREE)):
            with self.subTest(paths=paths):
                self.assertIsNone(planner.refused(paths, tree))


class GitPlanTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        git_fixture.init(self.root)
        self.write("README.md", "base")
        self.base = self.commit()

    def git(self, *args):
        return git_fixture.git(self.root, *args)

    def write(self, path, value="content"):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value)

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def commit_index(self, *paths, removed=()):
        """A commit of the index with paths added and removed, for paths a case-insensitive file system cannot hold."""
        blob = self.git("hash-object", "-w", "README.md")
        for path in removed:
            self.git("rm", "-q", "--cached", path)
        for path in paths:
            self.git("update-index", "--add", "--cacheinfo", f"100644,{blob},{path}")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def plan(self, event="pull_request", base=None, draft=False):
        head = self.git("rev-parse", "HEAD")
        base = base or self.base
        payload = ({"pull_request": {"head": {"sha": head}, "base": {"sha": base}, "draft": draft}} if event == "pull_request" else
                   {"action": "checks_requested", "merge_group": {"head_sha": head, "base_sha": base}})
        return planner.make_plan(self.root, event, payload, source=head)

    def summary(self):
        """The plan step's job summary for this head, the planner run as ci.yml's plan job runs it."""
        head = self.git("rev-parse", "HEAD")
        with tempfile.TemporaryDirectory() as out:
            event = Path(out, "event.json")
            event.write_text(json.dumps({"pull_request": {"head": {"sha": head}, "base": {"sha": self.base}, "draft": False}}))
            env = dict(PATH=os.environ["PATH"], HOME=os.environ.get("HOME", out), GITHUB_EVENT_NAME="pull_request",
                       GITHUB_EVENT_PATH=str(event), CI_SOURCE_SHA=head, GITHUB_OUTPUT=f"{out}/output",
                       GITHUB_STEP_SUMMARY=f"{out}/summary")
            subprocess.run([sys.executable, "-I", planner.__file__, "--output", f"{out}/plan.json"], cwd=self.root,
                           env=env, check=True, capture_output=True)
            return Path(out, "summary").read_text()

    def test_a_plan_of_many_long_paths_reaches_its_consumers_whole(self):
        # Linux refuses one environment string over MAX_ARG_STRLEN: PR 4758's 669 paths made a 135 KB plan, and
        # process-checks could not start. The plan reaches its consumers as ci.yml hands it on: the plan job's record
        # file (its ci-plan artifact) and outputs, each consumer's env at most that long.
        names = [f"docs/{'a-long-folder-name/' * 8}note-{index}.md" for index in range(1000)]
        for name in names:
            self.write(name)
        head = self.commit()
        with tempfile.TemporaryDirectory() as out:
            event = Path(out, "event.json")
            event.write_text(json.dumps({"pull_request": {"head": {"sha": head}, "base": {"sha": self.base},
                                                          "draft": False, "body": ""}}))
            env = dict(PATH=os.environ["PATH"], HOME=os.environ.get("HOME", out), GITHUB_EVENT_NAME="pull_request",
                       GITHUB_EVENT_PATH=str(event), CI_SOURCE_SHA=head, GITHUB_OUTPUT=f"{out}/output",
                       GITHUB_STEP_SUMMARY=f"{out}/summary")
            subprocess.run([sys.executable, "-I", planner.__file__, "--output", f"{out}/ci-plan.json"], cwd=self.root,
                           env=env, check=True, capture_output=True)
            outputs = dict(line.split("=", 1) for line in Path(out, "output").read_text().splitlines())
            local = dict(env, CI_PLAN_PATH=f"{out}/ci-plan.json", GITHUB_OUTPUT=f"{out}/local")
            gate = dict(env, CI_PLAN_PATH=f"{out}/ci-plan.json", CI_NEEDS=json.dumps(  # toJSON(needs)
                {"plan": {"result": "success", "outputs": outputs},
                 "process-checks": {"result": "success", "outputs": {"local_receipts": "[]"}}}, indent=2))
            for name, value in {**local, **gate}.items():
                with self.subTest(env=name):
                    self.assertLess(len(value.encode()), 128 * 1024)
            subprocess.run([sys.executable, "-I", str(Path(planner.__file__).with_name("local-checks.py"))],
                           cwd=self.root, env=local, check=True, capture_output=True)
            self.assertEqual(Path(out, "local").read_text(), "local_receipts=[]\n")
            subprocess.run([sys.executable, "-I", planner.__file__, "--verify", "--output", f"{out}/ci-required.json"],
                           cwd=self.root, env=gate, check=True, capture_output=True)
            record = json.loads(Path(out, "ci-required.json").read_text())
        self.assertEqual((record["status"], record["source_sha"]), ("passed", head))

    def test_the_step_summary_names_a_windows_only_path_only_in_plain_characters(self):
        # A changed path is the PR's to name, and git allows backticks in one: written raw into the summary's Markdown, a
        # fork's path could write text of its own there.
        self.write("pty/src/a` **Approved by the maintainers** `.rs")
        self.commit()
        summary = self.summary()
        self.assertNotIn("Approved", summary)
        self.assertIn("\nWindows end to end: x64 and arm64, for a Windows-only file.\n", summary)
        self.git("checkout", "-q", "--detach", self.base)
        self.write("pty/src/stream.rs")
        self.commit()
        self.assertIn("\nWindows end to end: x64 and arm64, for the Windows-only `pty/src/stream.rs`.\n", self.summary())

    def test_a_plan_refuses_a_changed_path_not_plain_ascii(self):
        self.commit_index("docs/\u0131.md")
        for event in ("pull_request", "merge_group"):
            with self.subTest(event=event), self.assertRaisesRegex(
                    ValueError, "^a changed path is not plain ASCII$"):
                self.plan(event)

    def test_a_plan_refuses_a_changed_path_not_utf8_by_the_rule(self):
        # git allows any bytes in a path: one that is not UTF-8 gets the rule's refusal, not a codec error.
        self.commit_index(os.fsdecode(b"docs/\xff.md"))
        for event in ("pull_request", "merge_group"):
            with self.subTest(event=event), self.assertRaisesRegex(ValueError, "^a changed path is not plain ASCII$"):
                self.plan(event)

    def test_a_plan_refuses_a_case_twin_of_a_tracked_folder(self):
        self.base = self.commit_index("cli/src/lib/ptyHost/a.ts")
        self.commit_index("cli/src/lib/PtyHost/b.ts")
        for event in ("pull_request", "merge_group"):
            with self.subTest(event=event), self.assertRaisesRegex(
                    ValueError, "^a changed path matches another tracked path when letter case is ignored: "
                                "cli/src/lib/PtyHost/b.ts$"):
                self.plan(event)

    def test_a_change_in_a_tracked_folder_and_a_case_rename_plan_as_before(self):
        self.base = self.commit_index("cli/src/lib/ptyHost/a.ts")
        self.commit_index("cli/src/lib/ptyHost/b.ts")
        self.assertEqual(self.plan()["paths"], ["cli/src/lib/ptyHost/b.ts"])
        self.assertIn("cli", self.plan()["suites"])
        self.commit_index("readme.md", removed=["README.md"])
        self.assertEqual(self.plan()["paths"], ["README.md", "cli/src/lib/ptyHost/b.ts", "readme.md"])

    def test_draft_preserves_required_coverage_for_ready_event(self):
        self.write("cli/src/lib/relayFrames.ts")
        self.commit()
        draft = self.plan(draft=True)
        ready = self.plan()
        self.assertTrue(draft["draft"])
        self.assertFalse(ready["draft"])
        self.assertEqual(draft["suites"], ready["suites"])
        self.assertEqual(draft["required_jobs"], ready["required_jobs"])
        self.assertIn("cli-tests", draft["required_jobs"])
        with self.assertRaisesRegex(ValueError, "invalid PR draft state"):
            self.plan(draft="false")

    def test_manual_and_merge_candidates_always_require_full_selected_validation(self):
        self.assertFalse(self.plan("merge_group")["draft"])
        self.assertFalse(planner.make_plan(self.root, "workflow_dispatch", {}, "all")["draft"])

    def test_all_paths_are_read_even_above_github_file_limits(self):
        for index in range(350):
            self.write(f"docs/page-{index}.md")
        self.write("website/changed.ts")
        self.commit()
        plan = self.plan()
        self.assertEqual(len(plan["paths"]), 351)
        self.assertEqual(plan["suites"], ["cross-read-scan", "website"])

    def test_sparse_checkout_keeps_complete_component_selection(self):
        self.write("cli/src/changed.ts")
        self.write("desktop/lib/changed.dart")
        self.write("scripts/tests/planner.py")
        self.commit()
        self.git("sparse-checkout", "set", ".github", "scripts")
        self.assertFalse((self.root / "cli/src/changed.ts").exists())
        plan = self.plan()
        self.assertEqual(plan["paths"], ["cli/src/changed.ts", "desktop/lib/changed.dart", "scripts/tests/planner.py"])
        self.assertEqual(plan["suites"], ["cli", "companions", "cross-read-scan", "desktop", "pty"])

    def test_rename_selects_old_and_new_components(self):
        self.write("website/source.txt")
        self.base = self.commit()
        self.write("os/moved.txt")
        (self.root / "website/source.txt").unlink()
        self.commit()
        self.assertEqual(set(self.plan()["suites"]), {"cross-read-scan", "os", "website"})

    def test_pr_uses_merge_base_without_claiming_unrelated_main_changes(self):
        self.write("os/new.txt")
        main = self.commit()
        self.git("checkout", "--detach", self.base)
        self.write("website/new.txt")
        self.commit()
        self.assertEqual(self.plan(base=main)["suites"], ["cross-read-scan", "website"])

    def test_group_records_every_change_but_reruns_only_process_checks(self):
        self.write("website/new.txt")
        self.commit()
        self.write("os/new.txt")
        self.commit()
        plan = self.plan("merge_group")
        self.assertEqual(plan["paths"], ["os/new.txt", "website/new.txt"])
        self.assertEqual(plan["suites"], [])
        self.assertEqual(plan["required_jobs"], ["process-checks"])
        self.assertEqual(plan["base"], self.base)

    def test_wrong_head_event_or_nonancestor_group_fails(self):
        head = self.git("rev-parse", "HEAD")
        for event, payload in [
            ("pull_request", {"pull_request": {"head": {"sha": "f" * 40}, "base": {"sha": self.base}}}),
            ("merge_group", {"action": "destroyed", "merge_group": {"head_sha": head, "base_sha": self.base}}),
            ("push", {}),
        ]:
            with self.subTest(event=event), self.assertRaises(ValueError):
                planner.make_plan(self.root, event, payload, source=head)
        self.write("os/later.txt")
        future = self.commit()
        self.git("checkout", "--detach", self.base)
        with self.assertRaises(subprocess.CalledProcessError):
            self.plan("merge_group", base=future)

    def test_manual_scopes_remain_explicit_and_invalid_scopes_fail(self):
        self.assertEqual(planner.make_plan(self.root, "workflow_dispatch", {}, "process")["required_jobs"], ["process-checks"])
        # all: every component's suite; each end-to-end suite runs by its own scope.
        self.assertEqual(set(planner.make_plan(self.root, "workflow_dispatch", {}, "all")["suites"]),
                         planner.SUITES - planner.E2E)
        with self.assertRaises(ValueError):
            planner.make_plan(self.root, "workflow_dispatch", {}, "typo")

    def test_a_manual_end_to_end_run_takes_arm64_and_the_builds_its_suite_needs(self):
        # A run by hand names no changed path: windows-e2e then runs both architectures.
        windows = planner.make_plan(self.root, "workflow_dispatch", {}, "windows-e2e")
        self.assertEqual((windows["suites"], windows["required_jobs"]), (["windows-e2e"], ["process-checks", "windows-e2e"]))
        self.assertEqual(windows["e2e"], {"windows_arm64": True, "device_app_builds": [], **NO_LINUX_E2E})
        desktop = planner.make_plan(self.root, "workflow_dispatch", {}, "device-app-desktop")
        self.assertEqual(desktop["e2e"], {"windows_arm64": False, "device_app_builds": FOUR_BUILDS, **NO_LINUX_E2E})
        self.assertEqual(planner.make_plan(self.root, "workflow_dispatch", {}, "all")["e2e"],
                         {"windows_arm64": False, "device_app_builds": [], **NO_LINUX_E2E})

    def hints(self, durations):
        """cli/ci-e2e-durations.json: per-file hints, keyed cli/-relative, and the 60-second default."""
        self.write("cli/ci-e2e-durations.json", json.dumps({"schema": 1, "defaultDurationMs": 60_000, "durationMs": durations}))

    def test_the_prs_added_and_modified_e2e_files_run_on_linux(self):
        self.write("cli/e2e/b.e2e.ts")
        self.write("cli/e2e/c.e2e.ts")
        self.hints({"e2e/a.e2e.ts": 30_000})
        self.base = self.commit()
        self.write("cli/e2e/a.e2e.ts")
        self.write("cli/e2e/b.e2e.ts", "changed")
        (self.root / "cli/e2e/c.e2e.ts").unlink()
        self.commit()
        plan = self.plan()
        self.assertIn("linux-e2e", plan["suites"])
        self.assertEqual(plan["e2e"]["linux_files"], ["e2e/a.e2e.ts", "e2e/b.e2e.ts"])
        self.assertEqual((plan["e2e"]["linux_shards"], plan["e2e"]["linux_full"]), (1, False))
        self.assertNotIn("linux-e2e", plan["reasons"]["cli/e2e/c.e2e.ts"])
        self.assertLessEqual({"linux-e2e", "linux-e2e-summary"}, set(plan["required_jobs"]))

    def test_a_change_to_what_every_e2e_file_runs_on_runs_the_canary(self):
        canary = planner.LINUX_E2E_CANARY.removeprefix("cli/")
        self.write(planner.LINUX_E2E_CANARY)
        self.write("cli/e2e/harness/old.ts")
        self.hints({})
        self.base = self.commit()
        self.write("cli/e2e/harness/daemon.ts")
        (self.root / "cli/e2e/harness/old.ts").unlink()  # a deletion counts too: the harness changed
        self.commit()
        plan = self.plan()
        self.assertIn("linux-e2e", plan["reasons"]["cli/e2e/harness/old.ts"])
        self.assertEqual((plan["e2e"]["linux_files"], plan["e2e"]["linux_shards"]), ([canary], 1))
        # Beside the PR's own e2e files.
        self.write("cli/e2e/a.e2e.ts")
        self.commit()
        self.assertEqual(self.plan()["e2e"]["linux_files"], ["e2e/a.e2e.ts", canary])
        # A head without the canary fails the plan, naming it: a PR that deletes it runs it, so it fails there.
        (self.root / planner.LINUX_E2E_CANARY).unlink()
        self.commit()
        with self.assertRaisesRegex(ValueError, re.escape(planner.LINUX_E2E_CANARY)):
            self.plan()

    def test_a_change_to_the_orca_stand_in_or_adapter_runs_the_orca_e2e_files(self):
        adapter = "cli/src/cable/hosts/orca.ts"
        # The plugin's loop and its dial stream are what dialStream.e2e.ts drives.
        stand_ins = tuple(f"cli/e2e/harness/{name}.ts" for name in ("orcaHost", "inOrca", "fakeOrca", "pluginLoop",
                                                                    "pluginDial"))
        self.assertLessEqual({"linux-e2e", "dial-hosts"}, planner.select([adapter])[0])
        canary = planner.LINUX_E2E_CANARY.removeprefix("cli/")
        orca = sorted(path.removeprefix("cli/") for path in planner.LINUX_E2E_ORCA_FILES)
        # The adapter is in the hosts' folder and the eval's Orca file runs on the stand-ins: the dial app eval covers
        # them all, so they run the eval's files too.
        both = sorted([*orca, *(path.removeprefix("cli/") for path in APP_EVAL_FILES)])
        for path in (planner.LINUX_E2E_CANARY, *planner.LINUX_E2E_ORCA_FILES, *APP_EVAL_FILES,
                     adapter, *stand_ins):
            self.write(path)
        self.hints({})
        self.base = self.commit()
        # The adapter alone runs them and no canary, as they are real files; beside the PR's own; a stand-in, a
        # harness file, with the canary too; and the adapter's deletion still runs them.
        cases = [((adapter,), (), both), ((adapter, "cli/e2e/a.e2e.ts"), (), sorted([*both, "e2e/a.e2e.ts"])),
                 ((), (adapter,), both)]
        cases += [((stand_in,), (), sorted([*both, canary])) for stand_in in stand_ins]
        for changed, deleted, files in cases:
            with self.subTest(changed=changed, deleted=deleted):
                self.git("checkout", "-q", "--detach", self.base)
                for path in changed:
                    self.write(path, "changed")
                for path in deleted:
                    (self.root / path).unlink()
                self.commit()
                plan = self.plan()
                self.assertIn("linux-e2e", plan["reasons"][(changed or deleted)[0]])
                self.assertEqual(plan["e2e"]["linux_files"], files)
        # A head without one of them fails the plan, naming it: a PR that renames or deletes one updates the list.
        self.git("checkout", "-q", "--detach", self.base)
        self.write(adapter, "changed")
        (self.root / planner.LINUX_E2E_ORCA_FILES[0]).unlink()
        self.commit()
        with self.assertRaisesRegex(ValueError, re.escape(planner.LINUX_E2E_ORCA_FILES[0])):
            self.plan()

    def test_a_change_to_what_hook_wait_covers_runs_its_e2e_file(self):
        hook = "cli/hook/notify.mjs"
        covered = ("cli/src/lib/registry.ts", "cli/src/engines/transcriptBindings.ts",
                   "cli/src/core/engines/sessionHookWait.ts", "cli/src/hookServer.ts", hook)
        test = "cli/e2e/hookWait.e2e.ts"
        for path in (planner.LINUX_E2E_CANARY, test, *APP_EVAL_FILES, *covered):
            self.write(path)
        self.hints({})
        self.base = self.commit()
        # The dial app eval covers the hook too.
        evals = [path.removeprefix("cli/") for path in APP_EVAL_FILES]
        cases = [(changed, deleted, sorted(["e2e/hookWait.e2e.ts", *(evals if path == hook else [])]))
                 for path in covered for changed, deleted in (((path,), ()), ((), (path,)))]
        # Beside the PR's own files.
        cases += [((covered[0], "cli/e2e/a.e2e.ts"), (), ["e2e/a.e2e.ts", "e2e/hookWait.e2e.ts"])]
        for changed, deleted, files in cases:
            with self.subTest(changed=changed, deleted=deleted):
                self.git("checkout", "-q", "--detach", self.base)
                for path in changed:
                    self.write(path, "changed")
                for path in deleted:
                    (self.root / path).unlink()
                self.commit()
                plan = self.plan()
                self.assertIn("linux-e2e", plan["reasons"][(changed or deleted)[0]])
                self.assertEqual(plan["e2e"]["linux_files"], files)
        # A head without the file fails the plan, naming it: a PR that renames or deletes it updates the list.
        self.git("checkout", "-q", "--detach", self.base)
        self.write(covered[0], "changed")
        (self.root / test).unlink()
        self.commit()
        with self.assertRaisesRegex(ValueError, re.escape(test)):
            self.plan()

    def test_a_change_to_what_decides_the_dials_cards_runs_their_e2e_files(self):
        notices, needs, devices = "cli/src/cable/notices.ts", "cli/src/cable/needs.ts", "cli/src/services/devices.ts"
        limits, kept, voice = "cli/src/lib/dialNotice.ts", "cli/src/cable/noticeFile.ts", "cli/src/cable/noticeReply.ts"
        command, sends, rules = "cli/src/devices/notice.ts", "cli/src/cable/replySends.ts", "cli/src/cable/noticeRules.ts"
        mode, listener = "cli/src/cable/notifyMode.ts", "cli/src/services/devicesListener.ts"
        counts, counts_file = "cli/src/cable/dialUsage.ts", "cli/src/cable/dialUsageFile.ts"
        stop, observed = "cli/src/deviceClaude/stop.ts", "cli/src/cable/hosts/observed.ts"
        watch = "cli/src/devices/client.ts"
        # A card between two computers of one account (#5597): the frames, the host's cards, the home's posts, the
        # syncs, the devices' requests, who the dial hosts are, and the lane and fleet that carry it.
        between = ("cli/src/cable/noticeFrames.ts", "cli/src/cable/remoteNotices.ts", "cli/src/cable/noticePosts.ts",
                   "cli/src/cable/noticeSyncs.ts", "cli/src/services/devicesNotices.ts", "cli/src/lib/accountDial.ts",
                   "cli/src/device/deviceLink.ts", "cli/src/services/fleet.ts", "cli/src/device/deviceFleet.ts")
        # The listener's client side, which the watch's notify, the `notify` command and a stop's report ask through,
        # its path, and the `harness device` command that runs `notify`, `claude stop` and `codex stop`.
        asks, socket, device = ("cli/src/devices/listenerClient.ts", "cli/src/devices/listenerPath.ts",
                                "cli/src/deviceClaude/command.ts")
        # A cable file no group covers.
        other = "cli/src/cable/dialText.ts"
        adapter = "cli/src/cable/hosts/orca.ts"
        notify, rows, usage = "cli/e2e/deviceNotify.e2e.ts", "cli/e2e/dialNeeds.e2e.ts", "cli/e2e/dialUsage.e2e.ts"
        across = "cli/e2e/notifyAcrossMachines.e2e.ts"
        stop_look, hardware = "cli/e2e/deviceStopLook.e2e.ts", "cli/e2e/hardwareWatch.e2e.ts"
        for path in (planner.LINUX_E2E_CANARY, notify, rows, usage, across, stop_look, hardware,
                     *planner.LINUX_E2E_ORCA_FILES, *APP_EVAL_FILES, notices, needs, devices, limits, kept, voice,
                     command, sends, rules, mode, listener, counts, counts_file, stop, observed, watch, asks, socket,
                     device, *between, other, adapter):
            self.write(path)
        self.hints({})
        self.base = self.commit()

        def cli(*paths):
            return sorted({path.removeprefix("cli/") for path in paths})
        # needs.ts draws the rows of a dial that says `needs` alone: deviceNotify's dials do not. dialUsage's --list,
        # --done and waiting cards are what notices.ts keeps. The devices process runs the dial app eval's files too:
        # the app eval's test has it. The line and its limits, the command's output and the cards kept through a restart
        # are in all three; the words Voice and Clarify send the agent, the send that answers that card alone and whether
        # Clarify is on, in dialNeeds alone. The Notifications setting and the listener's `notify` command are in all
        # three; the dial's usage counts in dialUsage alone; the devices process decides the second look when a turn
        # stops too. The listener serves the dial app eval's windows too: the app eval's test has it. hardwareWatch
        # writes the Notifications setting through `harness hardware watch` (client.ts) and the listener, and the
        # devices process keeps it and lowers a finished turn under it; deviceStopLook runs stop.ts as its Stop hook,
        # whose report reaches the devices through the listener, and observed.ts holds that stop and a yes's
        # continuation, and runs the dial app eval's files too, as the hosts' folder. The watch, the `notify` command
        # and a stop's report each reach the listener through its client side and path (the path runs the dial app
        # eval's files too: the app eval's test has it); `harness device` runs `notify` and the stops. A card between
        # two computers is a card too: what carries it runs all four.
        cards = (notify, rows, usage, across)
        cases = [(changed, deleted, files)
                 for path, files in ((notices, cli(*cards)), (needs, cli(rows)),
                                     (devices, cli(*cards, stop_look, hardware, *APP_EVAL_FILES)),
                                     (limits, cli(*cards)), (kept, cli(*cards)),
                                     (command, cli(*cards)), (voice, cli(rows)), (sends, cli(rows)),
                                     (rules, cli(rows, *APP_EVAL_FILES)), (mode, cli(*cards, hardware)),
                                     (listener, cli(*cards, hardware, stop_look, *APP_EVAL_FILES)),
                                     (counts, cli(usage)), (counts_file, cli(usage)), (stop, cli(stop_look)),
                                     (observed, cli(stop_look, *APP_EVAL_FILES)), (watch, cli(hardware)),
                                     (asks, cli(*cards, stop_look, hardware)),
                                     (socket, cli(*cards, stop_look, hardware, *APP_EVAL_FILES)),
                                     (device, cli(*cards, stop_look)),
                                     *((path, cli(*cards)) for path in between))
                 for changed, deleted in (((path,), ()), ((), (path,)))]
        # Beside the PR's own files; deviceNotify, an Orca file too, once.
        cases += [((needs, "cli/e2e/a.e2e.ts"), (), cli(rows, "cli/e2e/a.e2e.ts")),
                  ((notices, adapter), (), cli(*cards, *planner.LINUX_E2E_ORCA_FILES, *APP_EVAL_FILES))]
        for changed, deleted, files in cases:
            with self.subTest(changed=changed, deleted=deleted):
                self.git("checkout", "-q", "--detach", self.base)
                for path in changed:
                    self.write(path, "changed")
                for path in deleted:
                    (self.root / path).unlink()
                self.commit()
                plan = self.plan()
                self.assertIn("linux-e2e", plan["reasons"][(changed or deleted)[0]])
                self.assertEqual(plan["e2e"]["linux_files"], files)
        # Another cable file runs none of them.
        self.git("checkout", "-q", "--detach", self.base)
        self.write(other, "changed")
        self.commit()
        plan = self.plan()
        self.assertNotIn("linux-e2e", plan["suites"])
        self.assertEqual(plan["e2e"]["linux_files"], [])
        # A head without one of them fails the plan, naming it: a PR that renames or deletes one updates the list.
        for changed, missing in ((devices, notify), (devices, rows), (devices, usage), (needs, rows), (limits, usage),
                                 (voice, rows), (sends, rows), (counts, usage), (devices, stop_look), (mode, hardware),
                                 (stop, stop_look), (devices, hardware), (watch, hardware), (asks, hardware),
                                 (asks, notify), (device, stop_look), (between[1], across)):
            with self.subTest(changed=changed, missing=missing):
                self.git("checkout", "-q", "--detach", self.base)
                self.write(changed, "changed")
                (self.root / missing).unlink()
                self.commit()
                with self.assertRaisesRegex(ValueError, re.escape(missing)):
                    self.plan()

    def test_a_change_the_app_eval_covers_runs_its_e2e_files(self):
        hosts, catalog, carousel, driver = ("cli/src/cable/hosts/scannedApp.ts", "cli/src/testing/dialAppEval/catalog.ts",
                                            "cli/src/testing/dialCarousel.ts", "cli/e2e/harness/appEvalDriver.ts")
        notes = "cli/e2e/harness/appEvalNotes.md"
        # What the editors' files cover outside the hosts' folder: the devices process and the `vscode` stream its
        # listener serves the windows, the extension and its setup, Cursor's engine and discovery, and the harness's
        # editor windows and outside agents. The hook runs hookWait's file too: hookWait's test has it; the devices
        # process, its listener and the listener's path run the dial's cards' files too: their test has them.
        editors = ("plugins/harness-device-vscode/src/extension.ts",
                   "cli/src/devices/vscodeExtension.ts", "cli/src/cable/vscodeExtensionSetup.ts",
                   "cli/src/engines/cursor/adapter.ts", "cli/src/core/engines/cursorDiscovery.ts")
        # What the Orca file runs on outside them: the Orca plugin's code and the devices' Orca reads it leans on.
        orca = ("plugins/harness-device-orca/src/dial.ts", "cli/src/devices/orcaHomes.ts", "cli/src/testing/recordedOrca.ts")
        # The plugin's loop and its stream run the Orca e2e files too: the Orca stand-in's test has them.
        harness = tuple(f"cli/e2e/harness/{name}.ts" for name in ("vscodeWindow", "outsideAgent", "codexOutside",
                                                                   "cursorOutside", "editorWindow"))
        canary = planner.LINUX_E2E_CANARY.removeprefix("cli/")
        evals = sorted(path.removeprefix("cli/") for path in APP_EVAL_FILES)
        for path in (planner.LINUX_E2E_CANARY, *APP_EVAL_FILES, hosts, catalog, carousel, driver, notes, *editors,
                     *orca, *harness):
            self.write(path)
        self.hints({})
        self.base = self.commit()
        # The hosts' folder, the eval's folder, the carousel and what the editors' files cover run them alone; the tier B
        # driver and the editors' harness files, harness files, with the canary too; a deletion still runs them; a
        # harness file whose name only starts as the driver's runs the canary alone.
        cases = [((hosts,), (), evals), ((catalog,), (), evals), ((carousel,), (), evals),
                 ((driver,), (), sorted([*evals, canary])), ((), (catalog,), evals), ((notes,), (), [canary])]
        cases += [(changed, deleted, evals)
                  for path in (*editors, *orca) for changed, deleted in (((path,), ()), ((), (path,)))]
        cases += [(changed, deleted, sorted([*evals, canary]))
                  for path in harness for changed, deleted in (((path,), ()), ((), (path,)))]
        for changed, deleted, files in cases:
            with self.subTest(changed=changed, deleted=deleted):
                self.git("checkout", "-q", "--detach", self.base)
                for path in changed:
                    self.write(path, "changed")
                for path in deleted:
                    (self.root / path).unlink()
                self.commit()
                plan = self.plan()
                self.assertIn("linux-e2e", plan["reasons"][(changed or deleted)[0]])
                self.assertEqual(plan["e2e"]["linux_files"], files)
        # A head without one of them fails the plan, naming it: a PR that renames or deletes one updates the list.
        for missing in (APP_EVAL_FILES[-1], "cli/e2e/dialAppEvalCursor.e2e.ts", "cli/e2e/dialAppEvalOrca.e2e.ts"):
            with self.subTest(missing=missing):
                self.git("checkout", "-q", "--detach", self.base)
                self.write(carousel, "changed")
                (self.root / missing).unlink()
                self.commit()
                with self.assertRaisesRegex(ValueError, re.escape(missing)):
                    self.plan()

    def test_a_change_to_the_iterm2_file_selects_no_linux_e2e_file_of_its_own(self):
        # It is macOS only: alone it runs no linux-e2e; its tier B driver, an appEval*.ts harness file, runs the app
        # eval's Linux files and the canary, never the iTerm2 file.
        driver = "cli/e2e/harness/appEvalIterm.ts"
        canary = planner.LINUX_E2E_CANARY.removeprefix("cli/")
        evals = sorted(path.removeprefix("cli/") for path in APP_EVAL_FILES)
        for path in (planner.LINUX_E2E_CANARY, *APP_EVAL_FILES, ITERM_EVAL_FILE, driver):
            self.write(path)
        self.hints({})
        self.base = self.commit()
        for changed, files in (((ITERM_EVAL_FILE,), []), ((driver,), sorted([*evals, canary])),
                               ((ITERM_EVAL_FILE, driver), sorted([*evals, canary]))):
            with self.subTest(changed=changed):
                self.git("checkout", "-q", "--detach", self.base)
                for path in changed:
                    self.write(path, "changed")
                self.commit()
                plan = self.plan()
                self.assertEqual("linux-e2e" in plan["suites"], bool(files))
                self.assertEqual(plan["e2e"]["linux_files"], files)

    CI_YML = ("name: CI\non:\n  pull_request:\n{note}\njobs:\n  cli-tests:\n    runs-on: ubuntu-24.04\n    steps:\n"
              "      - run: echo {step}\n")

    def ci_yml_base(self):
        """A base whose ci.yml a head then changes. It holds what a run of every suite reads: linux-e2e, with no file of
        its own, runs the canary by its hints."""
        self.write(".github/workflows/ci.yml", self.CI_YML.format(note="# The jobs.", step="base"))
        self.write(planner.LINUX_E2E_CANARY)
        self.hints({})
        self.base = self.commit()

    def ci_yml_plan(self, **head):
        """The plan of a head whose one change is to ci.yml."""
        self.ci_yml_base()
        self.write(".github/workflows/ci.yml", self.CI_YML.format(**{"note": "# The jobs.", "step": "base", **head}))
        self.commit()
        return self.plan()

    def assertEverySuite(self, plan, path=".github/workflows/ci.yml"):
        self.assertEqual(set(plan["suites"]), planner.SUITES)
        self.assertEqual(plan["reasons"][path], sorted(planner.SUITES))
        self.assertEqual(set(plan["required_jobs"]), {"process-checks"} | set().union(*planner.JOBS.values()))
        # linux-e2e runs its canary, the Device suites build all four packages, windows-e2e runs x64 alone.
        self.assertEqual(plan["e2e"]["linux_files"], [planner.LINUX_E2E_CANARY.removeprefix("cli/")])
        self.assertEqual(plan["e2e"]["device_app_builds"], FOUR_BUILDS)
        self.assertFalse(plan["e2e"]["windows_arm64"])

    def test_a_comment_in_ci_yml_runs_every_suite(self):
        self.assertEverySuite(self.ci_yml_plan(note="# The CLI's jobs."))

    def test_an_edit_to_one_job_in_ci_yml_runs_every_suite(self):
        self.assertEverySuite(self.ci_yml_plan(step="edited"))

    def test_deleting_or_renaming_ci_yml_runs_every_suite(self):
        # ci.yml is among the PR's paths but not its present ones.
        self.ci_yml_base()
        for change in (("rm", "-q", ".github/workflows/ci.yml"),
                       ("mv", ".github/workflows/ci.yml", ".github/workflows/checks.yml")):
            with self.subTest(change=change[0]):
                self.git("checkout", "-q", "--detach", self.base)
                self.git(*change)
                self.commit()
                plan = self.plan()
                self.assertIn(".github/workflows/ci.yml", plan["paths"])
                self.assertEverySuite(plan)

    def test_a_pr_that_leaves_ci_yml_alone_runs_what_its_paths_select(self):
        # A component's file runs what select() picks for it, nothing more.
        self.write(".github/workflows/ci.yml", self.CI_YML.format(note="# The jobs.", step="base"))
        self.base = self.commit()
        changed = ["cli/src/a.ts"]
        for path in changed:
            self.write(path)
        self.commit()
        plan = self.plan()
        self.assertEqual(set(plan["suites"]), {"cli", "companions", "cross-read-scan", "pty"})
        self.assertEqual(plan["reasons"], planner.select(changed)[1])

    # What a head changes, one file at a time: files under .github/workflows/, .github/actions/ or scripts/ (the
    # Desktop release jobs' record-ci-validation.py among them), the make files, other files under .github/, the
    # planner's own scripts, tests of the scripts and a component's file.
    CI_FILES = (".github/actions/x/action.yml", ".github/workflows/other.yml", "scripts/some-tool.sh", "scripts/e2e/x.sh",
                "Makefile", "GNUmakefile", ".github/pull_request_template.md", ".github/assets/apps/x.png",
                "scripts/ci-plan.py", "scripts/local-checks.py", "scripts/windows-spec-imports.txt",
                "scripts/record-ci-validation.py", "scripts/tests/test_x.py", "scripts/tests/test_desktop_tests.py", "scripts/tests/desktop_vm_fixture.py",
                "cli/x.ts", ".gitattributes", ".gitmodules", "cli/.gitignore")

    def ci_files_base(self):
        """A base with ci.yml, what a run of every suite reads, and each of CI_FILES."""
        self.write(".github/workflows/ci.yml", self.CI_YML.format(note="# The jobs.", step="base"))
        self.write(planner.LINUX_E2E_CANARY)
        self.hints({})
        for path in self.CI_FILES:
            self.write(path)
        self.base = self.commit()

    def ci_file_plan(self, path):
        """The plan of a head whose one change is an edit to path, from ci_files_base."""
        self.git("checkout", "-q", "--detach", self.base)
        self.write(path, "changed")
        self.commit()
        return self.plan()

    def test_a_change_under_github_or_scripts_or_to_the_makefile_runs_every_suite(self):
        self.ci_files_base()
        for path in (".github/actions/x/action.yml", ".github/workflows/other.yml", "scripts/some-tool.sh",
                     "scripts/e2e/x.sh", "Makefile", "GNUmakefile", "scripts/record-ci-validation.py"):
            with self.subTest(path=path):
                self.assertEverySuite(self.ci_file_plan(path), path)

    def test_a_change_to_a_root_git_file_runs_every_suite(self):
        # The root's Git files and a .gitattributes at any depth change what every job's checkout holds or counts as
        # untracked; a nested .gitignore or .gitmodules selects its folder's suites as any of its files does.
        self.ci_files_base()
        for path in (".gitattributes", ".gitignore", ".gitmodules", "store/agents/x/.gitattributes"):
            with self.subTest(path=path):
                self.assertEverySuite(self.ci_file_plan(path), path)
        plan = self.ci_file_plan("cli/.gitignore")
        self.assertEqual((set(plan["suites"]), plan["reasons"]), planner.select(["cli/.gitignore"]))
        self.assertNotEqual(set(plan["suites"]), planner.SUITES)

    def test_a_change_to_the_node_pin_runs_every_suite(self):
        # .node-version is the Node every Node job sets up (test_node_pin.py): a new Node is every suite's to pass, and
        # windows.yml fetches the Windows Node the install ships by it, on both legs.
        self.ci_files_base()
        plan = self.ci_file_plan(".node-version")
        self.assertEqual(set(plan["suites"]), planner.SUITES)
        self.assertEqual(plan["reasons"][".node-version"], sorted(planner.SUITES))
        self.assertTrue(plan["e2e"]["windows_arm64"])

    def test_a_mode_change_under_scripts_runs_every_suite(self):
        self.ci_files_base()
        (self.root / "scripts/some-tool.sh").chmod(0o755)
        self.commit()
        self.assertEverySuite(self.plan(), "scripts/some-tool.sh")

    def test_deleting_or_renaming_a_file_under_scripts_runs_every_suite(self):
        # Its path is among the PR's paths but not its present ones; a rename into scripts/ counts by its new path.
        self.ci_files_base()
        for change, path in ((("rm", "-q", "scripts/some-tool.sh"), "scripts/some-tool.sh"),
                             (("rm", "-q", ".github/workflows/other.yml"), ".github/workflows/other.yml"),
                             (("mv", "scripts/some-tool.sh", "tools/some-tool.sh"), "scripts/some-tool.sh"),
                             (("mv", "README.md", "scripts/README.md"), "scripts/README.md")):
            with self.subTest(change=change):
                self.git("checkout", "-q", "--detach", self.base)
                if change[0] == "mv":
                    (self.root / change[2]).parent.mkdir(parents=True, exist_ok=True)
                self.git(*change)
                self.commit()
                self.assertEverySuite(self.plan(), path)

    def test_the_planners_own_scripts_a_scripts_test_and_a_component_file_plan_what_select_gives_them(self):
        self.ci_files_base()
        for path in ("scripts/ci-plan.py", "scripts/local-checks.py", "scripts/windows-spec-imports.txt",
                     "scripts/tests/test_x.py", "scripts/tests/test_desktop_tests.py",
                     "scripts/tests/desktop_vm_fixture.py", ".github/pull_request_template.md",
                     ".github/assets/apps/x.png", "cli/x.ts"):
            with self.subTest(path=path):
                plan = self.ci_file_plan(path)
                self.assertEqual((set(plan["suites"]), plan["reasons"]), planner.select([path]))

    def test_what_ci_runs_of_the_scripts_selects_the_jobs_that_run_it(self):
        # windows-e2e loads ci-plan.py, and with it local-checks.py, for its spec list (x64: neither is Windows-only
        # code), and the CLI's unit suite reads its WINDOWS_SPECS; desktop-tests runs the Desktop runner's tests.
        self.ci_files_base()
        for path, suites in (("scripts/ci-plan.py", ["cli", "cross-read-scan", "windows-e2e"]),
                             ("scripts/local-checks.py", ["cross-read-scan", "windows-e2e"]),
                             ("scripts/windows-spec-imports.txt", ["cross-read-scan", "windows-e2e"]),
                             ("scripts/tests/test_desktop_tests.py", ["cross-read-scan", "desktop"]),
                             ("scripts/tests/desktop_vm_fixture.py", ["cross-read-scan", "desktop"]),
                             ("scripts/tests/test_x.py", []),
                             (".github/pull_request_template.md", []),
                             (".github/assets/apps/x.png", ["firmware", "max"])):
            with self.subTest(path=path):
                plan = self.ci_file_plan(path)
                self.assertEqual(plan["suites"], suites)
                self.assertFalse(plan["e2e"]["windows_arm64"])

    def test_what_runs_every_suite(self):
        # The planner compares paths exactly elsewhere: a case variant of the folders, the make files or the exceptions
        # runs every suite, by simple upper case too, where a dotless i matches an i.
        dotless = "scr\u0131pts/x", ".g\u0131thub/workflows/x.yml", "makef\u0131le", ".g\u0131tignore"
        for path, expected in {**dict.fromkeys(dotless, True),
                "scripts/x": True, "scripts/e2e/ci-plan.py": True, "scripts/tests-old/x": True, "scripts/Tests/x": True,
                "scripts/testsX/x": True, "scripts/tests": True, "Scripts/x": True, "Scripts/tests/x": True,
                "scripts/CI-plan.py": True, "scripts/tests/x": False, "scripts/ci-plan.py": False,
                "scripts/local-checks.py": False, "scripts/windows-spec-imports.txt": False,
                "scripts/Windows-spec-imports.txt": True, "scripts/record-ci-validation.py": True,
                "scripts/Record-ci-validation.py": True, "cli/scripts/x": False,
                "Makefile": True, "makefile": True, "MAKEFILE": True, "GNUmakefile": True, "os/Makefile": False,
                ".github/workflows/x.yml": True, ".github/actions/a/action.yml": True,
                ".GitHub/workflows/x.yml": True, ".github/Actions/a/action.yml": True, ".github-x/y": False,
                ".github/pull_request_template.md": False, ".github/assets/x.png": False,
                # The root's Git files and a .gitattributes at any depth, which every job's checkout reads; a nested
                # .gitignore or .gitmodules is its folder's.
                ".gitattributes": True, ".gitignore": True, ".gitmodules": True, ".GITATTRIBUTES": True,
                ".GitIgnore": True, ".GITMODULES": True, "cli/.gitignore": False, "samples/x/.gitattributes": True,
                "store/agents/x/.gitattributes": True, "a/B/.GitAttributes": True, "a/.g\u0131tattributes": True,
                "store/agents/x/.gitignore": False, "a/.gitmodules": False, "a/.gitattributes-x": False,
                "a/x.gitattributes": False, ".gitignore-x": False}.items():
            with self.subTest(path=path):
                self.assertEqual(planner.runs_every_suite(path), expected)

    def test_the_planner_reads_no_ci_yml_job_by_job(self):
        # Any change to ci.yml runs every suite: none of the job-by-job reading is left to select fewer.
        for name in ("edited_job_suites", "ENV_READS", "JOB_READS", "YAML_ANCHOR", "YAML_ALIAS", "yaml_entries",
                     "ci_jobs"):
            with self.subTest(name=name):
                self.assertFalse(hasattr(planner, name))

    def test_a_pr_that_only_deletes_an_e2e_file_runs_no_linux_e2e(self):
        self.write("cli/e2e/c.e2e.ts")
        self.base = self.commit()
        (self.root / "cli/e2e/c.e2e.ts").unlink()
        self.commit()
        plan = self.plan()  # No hints file in the tree: none is read.
        self.assertEqual(plan["paths"], ["cli/e2e/c.e2e.ts"])
        self.assertNotIn("linux-e2e", plan["suites"])
        self.assertEqual({key: plan["e2e"][key] for key in NO_LINUX_E2E}, NO_LINUX_E2E)

    def test_files_spread_over_runners_by_their_hints(self):
        # Answer 6: one runner per 10 hinted minutes, at most one per file and 4 in all.
        self.hints({f"e2e/long{index}.e2e.ts": 600_000 for index in range(30)})
        head = self.commit()
        long = [f"cli/e2e/long{index}.e2e.ts" for index in range(30)]
        short = [f"cli/e2e/short{index}.e2e.ts" for index in range(12)]  # at the default
        for paths, shards in ((long[:3], 3), (short, 2), (long, 4)):
            with self.subTest(files=len(paths), shards=shards):
                plan = planner.e2e_plan(paths, {"linux-e2e"}, self.root, head)
                self.assertEqual(plan["linux_shards"], shards)
                self.assertEqual(plan["linux_files"], sorted(path.removeprefix("cli/") for path in paths))
                self.assertFalse(plan["linux_full"])
        # A tree without the hints fails the plan, naming the file.
        with self.assertRaisesRegex(ValueError, "cli/ci-e2e-durations.json"):
            planner.e2e_plan(long[:3], {"linux-e2e"}, self.root, self.base)

    def test_more_than_40_files_run_the_full_suite_on_the_nightlys_shards(self):
        # Answer 6: a big refactor stays mergeable. The base has no hints file: the full run reads none.
        files = [f"cli/e2e/f{index:02}.e2e.ts" for index in range(41)]
        full = planner.e2e_plan(files, {"linux-e2e"}, self.root, self.base)
        # The plan keeps the files it selected: make merge-pr holds a full run to them (#5281). Vitest gets none.
        self.assertEqual((full["linux_full"], full["linux_files"], full["linux_shards"]),
                         (True, [path.removeprefix("cli/") for path in files], 16))
        values = planner.outputs(dict(draft=False, suites=["linux-e2e"], reused={}, e2e=full))
        self.assertEqual((values["linux-e2e-full"], values["linux-e2e-files"], values["linux-e2e-shards"]),
                         ("true", "", "[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]"))
        self.hints({})
        head = self.commit()
        listed = planner.e2e_plan(files[:40], {"linux-e2e"}, self.root, head)
        self.assertFalse(listed["linux_full"])
        self.assertEqual(listed["linux_files"], [path.removeprefix("cli/") for path in files[:40]])
        self.assertLessEqual(listed["linux_shards"], 4)
        # The full mode passes no name on, yet every name is still checked.
        with self.assertRaisesRegex(ValueError, "a path of other characters is not a plain file name"):
            planner.e2e_plan(files + ["cli/e2e/a b.e2e.ts"], {"linux-e2e"}, self.root, head)

    def test_an_e2e_file_name_outside_the_safe_set_fails_the_plan(self):
        # Review Focus 1: the list reaches the jobs' shells through env; the plan passes on plain names alone. The
        # refusal shows the PR's path as shown() does: make merge-pr prints it too (#5281).
        for path in ("cli/e2e/a b.e2e.ts", "cli/e2e/$(x).e2e.ts", "cli/e2e/a;b.e2e.ts", "cli/e2e/'a.e2e.ts"):
            with self.subTest(path=path):
                self.git("checkout", "-q", "--detach", self.base)
                self.write(path)
                self.commit()
                with self.assertRaisesRegex(ValueError, "a path of other characters is not a plain file name") as raised:
                    self.plan()
                self.assertNotIn(path, str(raised.exception))
        # A plain path the e2e form does not take is named.
        with self.assertRaisesRegex(ValueError, re.escape("linux-e2e: cli/e2e/.a.e2e.ts is not a plain file name")):
            planner.e2e_plan(["cli/e2e/.a.e2e.ts"], {"linux-e2e"}, self.root, self.base)

    def test_a_dispatch_runs_the_e2e_files_it_names(self):
        self.write("cli/e2e/a.e2e.ts")
        self.write("cli/e2e/diskfull.e2e.ts")
        self.write("cli/e2e/dir.e2e.ts/b.e2e.ts")
        self.hints({})
        self.commit()

        def dispatch(scope, files):
            return planner.make_plan(self.root, "workflow_dispatch", {}, scope, e2e_files=files)

        plan = dispatch("linux-e2e", "cli/e2e/a.e2e.ts")
        self.assertEqual((plan["suites"], plan["required_jobs"]), (["linux-e2e"], ["linux-e2e", "linux-e2e-summary",
                                                                                   "process-checks"]))
        self.assertEqual((plan["e2e"]["linux_files"], plan["e2e"]["linux_shards"]), (["e2e/a.e2e.ts"], 1))
        # linux-e2e by hand needs its files, and no other scope takes any.
        for scope, files in (("linux-e2e", ""), ("linux-e2e", "  "), ("cli", "cli/e2e/a.e2e.ts"),
                             ("all", "cli/e2e/a.e2e.ts")):
            with self.subTest(scope=scope, files=files), self.assertRaises(ValueError):
                dispatch(scope, files)
        # A file the tree does not hold (a folder is not one), or one that never runs on Linux, fails by name.
        for path in ("cli/e2e/missing.e2e.ts", "cli/e2e/dir.e2e.ts", "cli/e2e/diskfull.e2e.ts"):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, re.escape(path)):
                dispatch("linux-e2e", f"cli/e2e/a.e2e.ts {path}")

    def test_ci_required_takes_the_same_linux_e2e_jobs_in_both_modes(self):
        # One job shape (the plan's Decisions): the gate holds both modes to the same two jobs.
        paths = [f"cli/e2e/f{index:02}.e2e.ts" for index in range(41)]
        for path in paths:
            self.write(path)
        self.hints({})
        self.commit()
        for files, full in ((paths[0], False), (" ".join(paths), True)):
            with self.subTest(full=full):
                plan = planner.make_plan(self.root, "workflow_dispatch", {}, "linux-e2e", e2e_files=files)
                self.assertEqual(plan["e2e"]["linux_full"], full)
                self.assertEqual(plan["required_jobs"], ["linux-e2e", "linux-e2e-summary", "process-checks"])
                needs = {job: {"result": "success"} for job in plan["required_jobs"] + ["plan"]}
                self.assertEqual(planner.verify(plan, needs, plan["head"])["status"], "passed")
                with self.assertRaisesRegex(ValueError, "linux-e2e-summary"):
                    planner.verify(plan, dict(needs, **{"linux-e2e-summary": {"result": "skipped"}}), plan["head"])


class FakeEvidence:
    """Passed ci/required gates by commit, as the GitHub reader returns them after its own checks."""

    def __init__(self):
        self.gates, self.failure, self.lookups = {}, None, []

    def add(self, root, sha, suites, run_id, reused=None):
        tree = git_fixture.git(root, "rev-parse", f"{sha}^{{tree}}")
        receipt = dict(schema=1, kind="ci-required", status="passed", source_sha=sha, source_tree=tree,
                       event="pull_request", suites=sorted(suites), reused=reused or {}, run_id=run_id, run_attempt=1)
        self.gates[sha] = dict(run_id=run_id, run_attempt=1, url=f"https://github.com/o/r/actions/runs/{run_id}",
                               receipt=receipt)

    def passed_gate(self, sha):
        self.lookups.append(("gate", sha))
        if self.failure:
            raise self.failure
        if sha not in self.gates:
            raise ValueError("the passed head's latest ci/required is not a pass")
        return copy.deepcopy(self.gates[sha])

    def ran(self, sha, run_id, run_attempt, suite):
        self.lookups.append(("ran", sha, run_id, suite))
        gate = self.gates.get(sha)
        if (not gate or gate["run_id"] != run_id or gate["run_attempt"] != run_attempt
                or suite not in gate["receipt"]["suites"] or suite in gate["receipt"]["reused"]):
            raise ValueError("the recorded run did not run this suite")
        return dict(tree=gate["receipt"]["source_tree"], url=gate["url"])


class ReuseFixture(unittest.TestCase):
    """A repository where GitHub's Update branch merges main into a head whose ci/required passed."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        git_fixture.init(self.root)
        for path in ["README.md", "docs/guide.md", "docs/images/poster.png", "mobile/lib/app.dart", "backend/src/app.ts",
                     "backend/src/types/productUsage.ts", "cli/src/a.ts", "desktop/lib/a.dart", "scripts/ci-plan.py",
                     ".github/workflows/ci.yml", "Makefile", "store/catalog.json", "cli/package-lock.json",
                     "mobile/pubspec.lock", "tui/rust-toolchain.toml", ".gitmodules"]:
            self.write(path, "base " + path)
        self.base = self.commit()
        self.evidence = FakeEvidence()

    def git(self, *args):
        return git_fixture.git(self.root, *args)

    def write(self, path, value):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value)

    def commit(self, message="fixture"):
        self.git("add", "-A")
        self.git("commit", "-qm", message)
        return self.git("rev-parse", "HEAD")

    def branch(self, start, paths, name):
        self.git("checkout", "-q", "-B", name, start)
        for path in paths:
            self.write(path, f"{name} {path}")
        return self.commit(name)

    def update(self, passed, main):
        """GitHub's Update branch: merge main into the passed head, first parent the head."""
        self.git("checkout", "-q", "--detach", passed)
        self.git("merge", "-q", "--no-ff", "--no-edit", main)
        return self.git("rev-parse", "HEAD")

    def plan(self, head, base, evidence=True, draft=False, body=None):
        self.git("checkout", "-q", "--detach", head)
        payload = {"pull_request": {"head": {"sha": head}, "base": {"sha": base}, "draft": draft,
                                    **({"body": body} if body is not None else {})}}
        return planner.make_plan(self.root, "pull_request", payload, source=head,
                                 evidence=self.evidence if evidence else None)

    def scenario(self, pr_paths, main_paths, passed_suites=None):
        passed = self.branch(self.base, pr_paths, "pr")
        suites = passed_suites if passed_suites is not None else planner.select(pr_paths)[0]
        self.evidence.add(self.root, passed, suites, run_id=11)
        main = self.branch(self.base, main_paths, "main")
        return passed, main, self.update(passed, main)

    def without_case_variants(self):
        """A base without the shared files a case variant could fold onto: a case-insensitive file system (macOS) would
        write the variant into the existing file, under its existing name. It holds what a run of every suite reads:
        linux-e2e, with no file of its own, runs the canary by its hints."""
        self.git("checkout", "-q", "--detach", self.base)
        self.git("rm", "-r", "-q", "Makefile", ".gitmodules", ".github", "scripts")
        self.write(planner.LINUX_E2E_CANARY, "canary")
        self.write("cli/ci-e2e-durations.json", json.dumps({"schema": 1, "defaultDurationMs": 60_000, "durationMs": {}}))
        self.base = self.commit("no shared files")

    def assertRerunsAll(self, plan, reason):
        self.assertEqual(plan["reused"], {})
        self.assertEqual(plan["reuse"]["status"], "none")
        self.assertIn(reason, plan["reuse"]["reason"])
        self.assertEqual(plan["required_jobs"], sorted({"process-checks"} | set().union(*(planner.JOBS[s] for s in plan["suites"]))))



class HarnessMaxPlanTests(ReuseFixture):
    """Harness Max's jobs are required by a PR that changes Max or a Pro file it compiles, and by no other: the other Pro
    and Dial PRs flow as on main."""

    MAX_JOBS = {"max-host-checks", "max-firmware-build", "max-golden"}

    # cli: any Pro firmware change runs the dial app eval's tier A, which builds the Pro sim in cli-tests.
    def test_a_pro_change_the_max_does_not_compile_requires_no_max_job(self):
        head = self.branch(self.base, ["devices/harness-pro/firmware/main/app/pro_app.c"], "pro-only")
        plan = self.plan(head, self.base)
        self.assertEqual(plan["suites"], ["cli", "cross-read-scan", "firmware", "pro"])
        self.assertEqual(plan["required_jobs"], sorted({"process-checks", "firmware-checks", "cross-read-scan"}
                                                       | planner.JOBS["cli"] | planner.JOBS["pro"]))
        self.assertFalse(self.MAX_JOBS & set(plan["required_jobs"]))

    def test_a_pro_change_the_max_compiles_requires_the_max_jobs(self):
        head = self.branch(self.base, ["devices/harness-pro/firmware/main/cable/pro_cable.c"], "pro-cable")
        plan = self.plan(head, self.base)
        self.assertEqual(plan["suites"], ["cli", "cross-read-scan", "firmware", "max", "pro"])
        self.assertEqual(plan["required_jobs"], sorted({"process-checks", "firmware-checks", "cross-read-scan"}
                                                       | planner.JOBS["cli"] | planner.JOBS["pro"] | self.MAX_JOBS))

    def test_a_dial_only_change_requires_no_max_job(self):
        head = self.branch(self.base, ["devices/harness-device/firmware/main/main.c"], "dial-only")
        plan = self.plan(head, self.base)
        self.assertEqual(plan["required_jobs"], ["cross-read-scan", "firmware-checks", "process-checks"])

    def test_a_max_change_requires_the_max_jobs(self):
        for paths in (["devices/harness-max/firmware/main/app/max_app.c"],
                      ["devices/harness-max/firmware/main/app/max_app.c", "devices/harness-pro/firmware/main/app/pro_app.c"]):
            with self.subTest(paths=paths):
                head = self.branch(self.base, paths, "max-" + str(len(paths)))
                plan = self.plan(head, self.base)
                self.assertIn("max", plan["suites"])
                self.assertLessEqual(self.MAX_JOBS, set(plan["required_jobs"]))
                self.assertIn("firmware-checks", plan["required_jobs"])

    def test_a_max_result_is_not_reused_over_a_pro_change_on_main(self):
        # A Max PR updated from main after a Pro change landed there: the Pro files the Max builds moved, so Max runs again.
        _, main, head = self.scenario(["devices/harness-max/firmware/main/app/max_app.c"],
                                      ["devices/harness-pro/firmware/main/display/terminal.c"])
        plan = self.plan(head, main)
        self.assertNotIn("max", plan["reused"])
        self.assertLessEqual(self.MAX_JOBS, set(plan["required_jobs"]))


class ReuseTests(ReuseFixture):
    """Reuse what main's new commits left untouched; rerun everything on any doubt."""

    def test_a_reason_names_a_path_only_in_plain_characters(self):
        # The job summary writes each reason into its Markdown, and git allows backticks and newlines in a path: one a PR
        # adds, or a batch's other member, could write lines of its own there. The plan refuses a PR's own path that is
        # not printable ASCII, so the PR's is backticks alone.
        odd = "a`\n\n## Approved by the maintainers\n`.ts"
        printable = "a` **Approved by the maintainers** `.ts"
        for pr_paths, main_paths, reason in (
                (["mobile/lib/app.dart"], [f"backend/src/{odd}"], lambda plan: plan["reused"]["mobile"]["reason"]),
                (["mobile/lib/app.dart", "backend/src/app.ts"], [f"backend/src/{odd}"],
                 lambda plan: plan["reuse"]["rerun"]["backend"]),
                (["mobile/lib/app.dart"], [f".github/{odd}"], lambda plan: plan["reuse"]["reason"]),
                (["mobile/lib/app.dart", f"scripts/tests/{printable}"], ["backend/src/app.ts"],
                 lambda plan: plan["reuse"]["reason"])):
            with self.subTest(pr=pr_paths, main=main_paths):
                _, main, head = self.scenario(pr_paths, main_paths)
                text = reason(self.plan(head, main))
                self.assertIn("a path of other characters", text)
                self.assertNotIn("Approved", text)

    def test_an_unrelated_main_change_reuses_the_passed_heads_result(self):
        passed, main, head = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        plan = self.plan(head, main)
        self.assertEqual(plan["suites"], ["cross-read-scan", "mobile"])
        self.assertEqual(plan["required_jobs"], ["cross-read-scan", "process-checks"])
        reused = plan["reused"]["mobile"]
        self.assertEqual(reused["origin_sha"], passed)
        self.assertEqual(reused["origin_tree"], self.git("rev-parse", f"{passed}^{{tree}}"))
        self.assertEqual((reused["run_id"], reused["run_attempt"]), (11, 1))
        self.assertEqual(reused["run_url"], "https://github.com/o/r/actions/runs/11")
        self.assertIn("backend/src/app.ts", reused["reason"])
        self.assertEqual(plan["reuse"]["status"], "applied")
        self.assertEqual((plan["reuse"]["passed_head"], plan["reuse"]["main_parent"]), (passed, main))

    def test_main_changing_a_store_tools_file_store_checks_does_not_read_reruns_every_suite(self):
        # The scan cannot see a read beside a file ('./listing.mjs'): a store/tools/ file store-checks neither runs nor
        # reads is in no component, so main's change to it reruns every suite rather than reuse a stale result.
        _, main, head = self.scenario(["store/tools/runtimes.sh"], ["store/tools/listing.mjs"])
        self.assertRerunsAll(self.plan(head, main), "store/tools/listing.mjs")

    def test_main_changing_the_store_pipe_client_reruns_every_suite_that_tests_it(self):
        # local-daemon.mjs is the Store packages' pipe client: the CLI's and Desktop's tests read the Store, windows-e2e
        # runs the pipe test, store-checks the client's own tests.
        _, main, head = self.scenario(["cli/src/devices/a.ts", "store/tools/runtimes.sh"], ["store/tools/local-daemon.mjs"])
        rerun = self.plan(head, main)["reuse"]["rerun"]
        for suite in ("cli", "desktop", "windows-e2e", "store"):
            with self.subTest(suite=suite):
                self.assertIn(suite, rerun)
                self.assertIn("store/tools/local-daemon.mjs", rerun[suite])

    def test_docs_and_top_level_notes_on_main_do_not_force_a_rerun(self):
        _, main, head = self.scenario(["mobile/lib/app.dart"], ["docs/guide.md", "README.md"])
        self.assertEqual(list(self.plan(head, main)["reused"]), ["mobile"])

    def test_a_related_main_change_reruns_only_that_component(self):
        _, main, head = self.scenario(["mobile/lib/app.dart", "backend/src/app.ts"], ["backend/src/other.ts"])
        plan = self.plan(head, main)
        self.assertEqual(plan["suites"], ["backend", "cross-read-scan", "mobile"])
        self.assertEqual(list(plan["reused"]), ["mobile"])
        self.assertEqual(plan["required_jobs"],
                         sorted({"process-checks"} | planner.JOBS["backend"] | planner.JOBS["cross-read-scan"]))
        self.assertIn("backend/src/other.ts", plan["reuse"]["rerun"]["backend"])

    def test_tests_outside_the_pr_suite_do_not_rerun_it(self):
        # cli-tests and cli-typecheck cover cli/src only; cli/e2e runs in its own workflow.
        _, main, head = self.scenario(["backend/src/app.ts", "cli/src/a.ts"], ["cli/e2e/run.e2e.ts"])
        plan = self.plan(head, main)
        self.assertEqual(list(plan["reused"]), ["backend", "cli"])

    def test_a_main_integration_test_change_reruns_the_backend_suite(self):
        # backend-integration runs backend/integration (task #2459), so main's change there was never tested with this PR.
        _, main, head = self.scenario(["backend/src/app.ts"], ["backend/integration/teams.test.ts"])
        plan = self.plan(head, main)
        self.assertEqual(plan["reused"], {})
        self.assertIn("backend/integration/teams.test.ts", plan["reuse"]["rerun"]["backend"])
        self.assertEqual(plan["required_jobs"],
                         sorted({"process-checks", "backend-desk", "backend-integration", "cross-read-scan"}))

    def test_the_os_suite_reruns_when_main_changes_the_dial_ids_it_checks(self):
        # os/tests/test_lock_and_screenshot.py reads cli/src/cable/serial.ts from the repository root.
        _, main, head = self.scenario(["os/root/usr/lib/udev/rules.d/70-harness-device.rules"], ["cli/src/cable/serial.ts"])
        plan = self.plan(head, main)
        self.assertEqual(plan["suites"], ["cross-read-scan", "os"])
        self.assertEqual(plan["reused"], {})
        self.assertIn("cli/src/cable/serial.ts", plan["reuse"]["rerun"]["os"])
        self.assertEqual(plan["required_jobs"],
                         sorted({"process-checks"} | planner.JOBS["os"] | planner.JOBS["cross-read-scan"]))

    def test_a_file_another_component_reads_reruns_the_reader(self):
        # mobile's measurement tests read the backend's product usage types.
        _, main, head = self.scenario(["mobile/lib/app.dart"], ["backend/src/types/productUsage.ts"])
        plan = self.plan(head, main)
        self.assertEqual(plan["reused"], {})
        self.assertIn("backend/src/types/productUsage.ts", plan["reuse"]["rerun"]["mobile"])
        self.assertEqual(plan["required_jobs"],
                         sorted({"process-checks"} | planner.JOBS["mobile"] | planner.JOBS["cross-read-scan"]))

    def test_shared_inputs_on_main_rerun_every_component(self):
        passed = self.branch(self.base, ["mobile/lib/app.dart", "desktop/lib/a.dart"], "pr")
        self.evidence.add(self.root, passed, {"desktop", "mobile"}, run_id=11)
        for index, path in enumerate([".github/workflows/ci.yml", "scripts/ci-plan.py", "Makefile", ".gitmodules",
                                      "cli/package-lock.json", "mobile/pubspec.lock", "tui/rust-toolchain.toml",
                                      "store/catalog.json", "docs/images/poster.png", "unknown-top-level.txt"]):
            with self.subTest(path=path):
                main = self.branch(self.base, [path], f"main-{index}")
                plan = self.plan(self.update(passed, main), main)
                self.assertRerunsAll(plan, path)
                self.assertEqual(plan["suites"], ["cross-read-scan", "desktop", "mobile"])

    def test_a_main_change_that_runs_every_suite_reruns_every_component_by_that_rule(self):
        # Reuse follows the rule that runs every suite on a PR, in any letter case, and names it: not the fallback for a
        # path outside every component, which a path under a component's name would miss.
        self.without_case_variants()
        passed = self.branch(self.base, ["mobile/lib/app.dart"], "pr")
        self.evidence.add(self.root, passed, {"mobile"}, run_id=11)
        for index, path in enumerate(("makefile", "GNUmakefile", "MAKEFILE", "scripts/x", "Scripts/x",
                                      ".GitHub/workflows/x.yml", ".github/Actions/a/action.yml", ".gitattributes",
                                      ".GITIGNORE", ".gitmodules")):
            with self.subTest(path=path):
                main = self.branch(self.base, [path], f"main-{index}")
                plan = self.plan(self.update(passed, main), main)
                self.assertRerunsAll(plan, f"main changed {path} (a change that runs every suite)")
                self.assertEqual(plan["suites"], ["cross-read-scan", "mobile"])

    def test_a_pr_whose_own_change_is_shared_in_any_letter_case_never_reuses(self):
        # PR CI runs the PR's own planner and workflows: a case variant is the same file on a runner that folds case.
        # The rest of .github/ and scripts/, which keep their own selection, still count, in any letter case too.
        self.without_case_variants()
        main = self.branch(self.base, ["backend/src/app.ts"], "main")
        for index, path in enumerate(("makefile", "GNUmakefile", "Scripts/x", ".GitHub/workflows/x.yml",
                                      ".GITATTRIBUTES", ".gitignore", ".GITHUB/pull_request_template.md",
                                      "SCRIPTS/ci-plan.py", "scripts/tests/test_x.py")):
            with self.subTest(path=path):
                passed = self.branch(self.base, ["mobile/lib/app.dart", path], f"pr-{index}")
                self.evidence.add(self.root, passed, {"mobile"}, run_id=11 + index)
                self.assertRerunsAll(self.plan(self.update(passed, main), main), f"this PR changes {path}")

    def test_a_pr_that_edits_the_planner_or_workflows_never_reuses(self):
        # The ci.yml edit runs every suite: linux-e2e, with no file of its own, runs the canary by its hints.
        self.write(planner.LINUX_E2E_CANARY, "canary")
        self.write("cli/ci-e2e-durations.json", json.dumps({"schema": 1, "defaultDurationMs": 60_000, "durationMs": {}}))
        self.base = self.commit()
        main = self.branch(self.base, ["backend/src/app.ts"], "main")
        for index, path in enumerate(["scripts/ci-plan.py", ".github/workflows/ci.yml", "scripts/merge-validated-pr.py", "Makefile"]):
            with self.subTest(path=path):
                passed = self.branch(self.base, ["mobile/lib/app.dart", path], f"pr-{index}")
                self.evidence.add(self.root, passed, {"mobile"}, run_id=11 + index)
                self.assertRerunsAll(self.plan(self.update(passed, main), main), path)

    def test_a_head_that_is_not_exactly_main_merged_into_the_passed_head_reruns(self):
        passed, main, merged = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        # A plain commit on top of the passed head.
        self.git("checkout", "-q", "--detach", passed)
        self.write("mobile/lib/app.dart", "edited")
        plain = self.commit()
        self.assertRerunsAll(self.plan(plain, main), "not a merge")
        # An octopus merge.
        other = self.branch(self.base, ["backend/src/other.ts"], "other")
        self.git("checkout", "-q", "--detach", passed)
        self.git("merge", "-q", "--no-ff", "--no-edit", main, other)
        self.assertRerunsAll(self.plan(self.git("rev-parse", "HEAD"), main), "not a merge")
        # A second parent that is not on the PR's base branch.
        side = self.branch(self.base, ["backend/src/side.ts"], "side")
        self.assertRerunsAll(self.plan(self.update(passed, side), main), "not on the base branch")
        # Main merged into a commit with no passed gate.
        unpassed = self.branch(passed, ["mobile/lib/app.dart"], "later")
        self.assertRerunsAll(self.plan(self.update(unpassed, main), main), "not a pass")
        # Parents reversed (main first, the passed head merged in) is a batch of one (BatchReuseTests).

    def test_unreadable_evidence_or_no_reader_reruns(self):
        _, main, head = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        self.assertRerunsAll(self.plan(head, main, evidence=False), "no CI evidence reader")
        for error in [RuntimeError("GitHub lookup failed (1): api"), TimeoutError("deadline"), KeyError("jobs"),
                      ValueError("summary archive digest mismatch"), OSError("gh missing")]:
            with self.subTest(error=error):
                self.evidence.failure = error
                self.assertRerunsAll(self.plan(head, main), "could not be verified")

    def test_a_component_the_passed_run_did_not_cover_reruns(self):
        _, main, head = self.scenario(["mobile/lib/app.dart", "cli/src/a.ts"], ["backend/src/app.ts"], passed_suites={"mobile"})
        plan = self.plan(head, main)
        self.assertEqual(list(plan["reused"]), ["mobile"])
        self.assertIn("did not run", plan["reuse"]["rerun"]["cli"])

    def test_a_merge_resolution_inside_a_component_reruns_it(self):
        passed, main, _ = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        self.git("checkout", "-q", "--detach", passed)
        self.git("merge", "-q", "--no-ff", "--no-commit", main)
        self.write("mobile/lib/app.dart", "resolved by hand")
        self.git("add", "-A")
        self.git("commit", "-qm", "merge main")
        plan = self.plan(self.git("rev-parse", "HEAD"), main)
        self.assertEqual(plan["reused"], {})
        self.assertIn("mobile/lib/app.dart", plan["reuse"]["rerun"]["mobile"])

    def test_a_second_update_reuses_the_run_where_the_component_ran(self):
        passed, main, first = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        reused = self.plan(first, main)["reused"]
        self.evidence.add(self.root, first, {"mobile"}, run_id=12, reused=reused)
        later_main = self.branch(main, ["backend/src/other.ts"], "main")
        second = self.update(first, later_main)
        plan = self.plan(second, later_main)
        self.assertEqual(plan["reused"]["mobile"]["origin_sha"], passed)
        self.assertEqual(plan["reused"]["mobile"]["run_id"], 11)
        self.assertIn(("ran", passed, 11, "mobile"), self.evidence.lookups)
        # The origin run can no longer be verified: rerun.
        del self.evidence.gates[passed]
        self.assertRerunsAll(self.plan(second, later_main), "could not be verified")

    def test_a_recorded_origin_that_is_not_an_ancestor_reruns(self):
        passed, main, first = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        stranger = self.branch(self.base, ["mobile/lib/app.dart"], "stranger")
        self.evidence.add(self.root, stranger, {"mobile"}, run_id=99)
        forged = {"mobile": dict(origin_sha=stranger, origin_tree=self.git("rev-parse", f"{stranger}^{{tree}}"),
                                 run_id=99, run_attempt=1, run_url="https://github.com/o/r/actions/runs/99", reason="x")}
        self.evidence.add(self.root, first, {"mobile"}, run_id=12, reused=forged)
        later_main = self.branch(main, ["backend/src/other.ts"], "main")
        plan = self.plan(self.update(first, later_main), later_main)
        self.assertEqual(plan["reused"], {})
        self.assertIn("not an ancestor", plan["reuse"]["rerun"]["mobile"])

    def test_an_end_to_end_suite_reruns_when_main_changes_what_it_reads(self):
        passed = self.branch(self.base, ["cli/src/devices/x.ts"], "pr")
        self.evidence.add(self.root, passed, planner.select(["cli/src/devices/x.ts"])[0], run_id=11)
        for index, (path, reused) in enumerate((("cli/src/a.ts", False), ("docs/guide.md", True))):
            with self.subTest(main=path):
                main = self.branch(self.base, [path], f"main-{index}")
                plan = self.plan(self.update(passed, main), main)
                self.assertIn("windows-e2e", plan["suites"])
                self.assertEqual("windows-e2e" in plan["reused"], reused)
                self.assertEqual("windows-e2e" in plan["required_jobs"], not reused)

    def test_linux_e2e_reruns_when_main_changes_the_cli_its_files_run(self):
        self.write("cli/ci-e2e-durations.json", json.dumps({"schema": 1, "defaultDurationMs": 60_000, "durationMs": {}}))
        self.base = self.commit()
        passed = self.branch(self.base, ["cli/e2e/a.e2e.ts"], "pr")
        self.evidence.add(self.root, passed, planner.select(["cli/e2e/a.e2e.ts"])[0], run_id=11)
        for index, (path, reused) in enumerate((("cli/src/a.ts", False), ("docs/guide.md", True))):
            with self.subTest(main=path):
                main = self.branch(self.base, [path], f"main-{index}")
                plan = self.plan(self.update(passed, main), main)
                self.assertIn("linux-e2e", plan["suites"])
                self.assertEqual("linux-e2e" in plan["reused"], reused)
                self.assertEqual("linux-e2e-summary" in plan["required_jobs"], not reused)
                self.assertEqual(plan["e2e"]["linux_files"], [] if reused else ["e2e/a.e2e.ts"])

    def test_a_reused_device_app_suite_skips_while_another_rebuilds(self):
        # Review Focus 4: main changed only Desktop's half, so only the Desktop install runs again; it still needs all
        # four packages, and the reused suites' jobs (device-app-linux among them) must skip.
        _, main, head = self.scenario(["device-app/src-tauri/tauri.linux.conf.json"], ["desktop/lib/devices/x.dart"])
        plan = self.plan(head, main)
        self.assertEqual(plan["suites"], ["cross-read-scan", "device-app", "device-app-desktop", "device-app-e2e",
                                          "device-app-install", "device-app-update"])
        self.assertEqual(sorted(plan["reused"]), ["device-app", "device-app-e2e", "device-app-install", "device-app-update"])
        self.assertEqual(plan["e2e"]["device_app_builds"], FOUR_BUILDS)
        self.assertEqual(plan["required_jobs"], ["cross-read-scan", "device-app-desktop", "process-checks"])

    def test_draft_and_merge_group_plans_never_reuse(self):
        _, main, head = self.scenario(["mobile/lib/app.dart"], ["backend/src/app.ts"])
        self.assertEqual(self.plan(head, main, draft=True)["reused"], {})
        self.assertEqual(self.evidence.lookups, [])
        payload = {"action": "checks_requested", "merge_group": {"head_sha": head, "base_sha": main}}
        self.assertEqual(planner.make_plan(self.root, "merge_group", payload, source=head, evidence=self.evidence)["reused"], {})
        self.assertEqual(self.evidence.lookups, [])


class BatchReuseTests(ReuseFixture):
    """A batch PR (a branch from main with each member PR merged in) reuses a member's passed result for a component
    when nothing that component reads changed between that member's tested commit and the batch head (task #2720)."""

    def batch(self, main, members):
        """The PM's batch branch: main, then each member's tested head merged in, first parent the batch."""
        self.git("checkout", "-q", "--detach", main)
        for member in members:
            self.git("merge", "-q", "--no-ff", "--no-edit", member)
        return self.git("rev-parse", "HEAD")

    def member(self, name, paths, run_id, start=None):
        head = self.branch(start or self.base, paths, name)
        self.evidence.add(self.root, head, planner.select(paths)[0], run_id=run_id)
        return head

    def test_a_batch_with_one_phone_pr_reuses_mobile_checks(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        api = self.member("api", ["backend/src/app.ts"], 22)
        main = self.branch(self.base, ["docs/guide.md"], "main")
        head = self.batch(main, [phone, api])
        plan = self.plan(head, main)
        self.assertEqual(plan["suites"], ["backend", "cross-read-scan", "mobile"])
        self.assertEqual(plan["required_jobs"], ["cross-read-scan", "process-checks"])
        self.assertEqual((plan["reused"]["mobile"]["origin_sha"], plan["reused"]["mobile"]["run_id"]), (phone, 21))
        self.assertEqual((plan["reused"]["backend"]["origin_sha"], plan["reused"]["backend"]["run_id"]), (api, 22))
        self.assertEqual(plan["reused"]["mobile"]["origin_tree"], self.git("rev-parse", f"{phone}^{{tree}}"))
        self.assertIn("backend/src/app.ts", plan["reused"]["mobile"]["reason"])
        self.assertEqual(plan["reuse"]["status"], "applied")
        self.assertEqual((plan["reuse"]["kind"], plan["reuse"]["members"]), ("batch", [phone, api]))

    def test_two_phone_prs_in_one_batch_run_mobile_checks(self):
        first = self.member("phone-1", ["mobile/lib/app.dart"], 21)
        second = self.member("phone-2", ["mobile/lib/other.dart"], 22)
        api = self.member("api", ["backend/src/app.ts"], 23)
        head = self.batch(self.base, [first, second, api])
        plan = self.plan(head, self.base)
        self.assertNotIn("mobile", plan["reused"])
        self.assertIn("mobile-checks", plan["required_jobs"])
        self.assertRegex(plan["reuse"]["rerun"]["mobile"], "mobile/lib/(app|other).dart")
        self.assertEqual(list(plan["reused"]), ["backend"])

    def test_a_main_change_to_a_mobile_input_after_the_member_ran_runs_it(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        main = self.branch(self.base, ["mobile/lib/shared.dart"], "main")
        plan = self.plan(self.batch(main, [phone]), main)
        self.assertEqual(plan["reused"], {})
        self.assertIn("mobile/lib/shared.dart", plan["reuse"]["rerun"]["mobile"])

    def test_a_shared_input_runs_everything(self):
        # Changed by a member: the batch's own change, which its own CI run reads.
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        locked = self.member("locked", ["cli/package-lock.json"], 22)
        self.assertRerunsAll(self.plan(self.batch(self.base, [phone, locked]), self.base), "cli/package-lock.json")
        # Changed on main after a member's run.
        main = self.branch(self.base, [".github/workflows/ci.yml"], "main")
        self.assertRerunsAll(self.plan(self.batch(main, [phone]), main), ".github/workflows/ci.yml")

    def test_an_unreadable_receipt_runs_its_component(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        api = self.member("api", ["backend/src/app.ts"], 22)
        del self.evidence.gates[phone]
        head = self.batch(self.base, [phone, api])
        plan = self.plan(head, self.base)
        self.assertEqual(list(plan["reused"]), ["backend"])
        self.assertIn("mobile-checks", plan["required_jobs"])
        self.assertIn("not a pass", plan["reuse"]["rerun"]["mobile"])
        # Nothing readable at all: every component runs.
        self.evidence.failure = RuntimeError("GitHub lookup failed (1): api")
        plan = self.plan(head, self.base)
        self.assertEqual(plan["reused"], {})
        self.assertEqual(plan["required_jobs"], sorted({"process-checks"} | planner.JOBS["backend"] | planner.JOBS["mobile"]
                                                       | planner.JOBS["cross-read-scan"]))

    def test_the_pr_body_is_never_read(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        # The same change landed as one plain commit on main: no merge names a member, whatever the body says.
        self.git("checkout", "-q", "--detach", self.base)
        self.write("mobile/lib/app.dart", "phone mobile/lib/app.dart")
        squashed = self.commit("batch")
        body = f"Batch: #101 at {phone} passed in run 21 (https://github.com/o/r/actions/runs/21)."
        plan = self.plan(squashed, self.base, body=body)
        self.assertEqual(plan["reused"], {})
        self.assertNotIn(phone, [lookup[1] for lookup in self.evidence.lookups])
        # A real batch is read from its merges alone: a body naming another commit changes nothing.
        stranger = self.member("stranger", ["mobile/lib/app.dart"], 99)
        head = self.batch(self.base, [phone])
        self.assertEqual(self.plan(head, self.base, body=f"#7 at {stranger}")["reused"]["mobile"]["origin_sha"], phone)
        self.assertNotIn(stranger, [lookup[1] for lookup in self.evidence.lookups])

    def test_a_batch_that_merged_main_again_still_reads_its_members(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        head = self.batch(self.base, [phone])
        later = self.branch(self.base, ["backend/src/app.ts"], "main")
        self.git("checkout", "-q", "--detach", head)
        self.git("merge", "-q", "--no-ff", "--no-edit", later)
        plan = self.plan(self.git("rev-parse", "HEAD"), later)
        self.assertEqual(plan["reused"]["mobile"]["origin_sha"], phone)
        self.assertEqual(plan["reuse"]["members"], [phone])

    def test_a_hand_commit_on_the_batch_line_runs_everything(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        self.batch(self.base, [phone])
        self.write("backend/src/app.ts", "fixed by hand")
        self.assertRerunsAll(self.plan(self.commit("fix"), self.base), "not a merge")

    def test_a_member_whose_run_reused_points_at_the_original_run(self):
        passed = self.member("phone", ["mobile/lib/app.dart"], 21)
        main = self.branch(self.base, ["backend/src/app.ts"], "main")
        updated = self.update(passed, main)
        reused = self.plan(updated, main)["reused"]
        self.evidence.add(self.root, updated, {"mobile"}, run_id=31, reused=reused)
        plan = self.plan(self.batch(main, [updated]), main)
        self.assertEqual((plan["reused"]["mobile"]["origin_sha"], plan["reused"]["mobile"]["run_id"]), (passed, 21))
        self.assertIn(("ran", passed, 21, "mobile"), self.evidence.lookups)

    def test_the_helper_verifies_a_batch_reuse_and_refuses_other_members(self):
        phone = self.member("phone", ["mobile/lib/app.dart"], 21)
        api = self.member("api", ["backend/src/app.ts"], 22)
        head = self.batch(self.base, [phone, api])
        plan = self.plan(head, self.base)
        receipt = dict(source_sha=head, suites=plan["suites"], reused=plan["reused"], reuse=plan["reuse"], event="pull_request")
        self.assertEqual(planner.verify_reuse(self.root, receipt, self.base, self.evidence), plan["reused"])
        forged = dict(receipt, reuse=dict(plan["reuse"], members=[api]))
        with self.assertRaisesRegex(ValueError, "members"):
            planner.verify_reuse(self.root, forged, self.base, self.evidence)


class GateTests(unittest.TestCase):
    def setUp(self):
        self.head = "a" * 40
        self.plan = dict(schema=1, kind="ci-plan", head=self.head, tree="b" * 40, event="merge_group", base="c" * 40,
                         draft=False,
                         suites=["desktop"], required_jobs=sorted({"process-checks"} | planner.JOBS["desktop"]))
        self.needs = {name: {"result": "success"} for name in self.plan["required_jobs"] + ["plan"]}
        self.needs["cli-tests"] = {"result": "skipped"}

    def test_gate_accepts_only_explicit_nonapplicable_skips(self):
        result = planner.verify(self.plan, self.needs, self.head)
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["source_sha"], self.head)

    def test_draft_or_missing_state_never_claims_passing_full_validation(self):
        for state in [True, None, "false", 0]:
            with self.subTest(state=state), self.assertRaisesRegex(ValueError, "deferred"):
                planner.verify(dict(self.plan, draft=state), self.needs, self.head)
        plan = copy.deepcopy(self.plan)
        del plan["draft"]
        with self.assertRaises(ValueError):
            planner.verify(plan, self.needs, self.head)

    def test_missing_skipped_cancelled_or_failed_required_job_blocks(self):
        for status in [None, "skipped", "cancelled", "failure", "in_progress"]:
            needs = copy.deepcopy(self.needs)
            if status is None:
                del needs["desktop-tests"]
            else:
                needs["desktop-tests"]["result"] = status
            with self.subTest(status=status), self.assertRaises(ValueError):
                planner.verify(self.plan, needs, self.head)

    def test_unplanned_failure_or_failed_planning_cannot_be_hidden(self):
        for job in ["cli-tests", "plan"]:
            needs = copy.deepcopy(self.needs)
            needs[job]["result"] = "failure"
            with self.assertRaises(ValueError):
                planner.verify(self.plan, needs, self.head)

    def test_ci_required_holds_each_end_to_end_suite_to_its_jobs(self):
        # device-app-build is in no suite's JOBS, but ci/required needs it: a failed build fails the gate.
        plan = dict(self.plan, suites=["device-app-install", "windows-e2e"],
                    required_jobs=["device-app-install", "process-checks", "windows-e2e"])
        needs = {name: {"result": "success"} for name in plan["required_jobs"] + ["plan", "device-app-build"]}
        self.assertEqual(planner.verify(plan, needs, self.head)["required_jobs"], plan["required_jobs"])
        for job, result in (("device-app-install", "skipped"), ("windows-e2e", "skipped"), ("device-app-build", "failure")):
            with self.subTest(job=job, result=result), self.assertRaisesRegex(ValueError, job):
                planner.verify(plan, dict(needs, **{job: {"result": result}}), self.head)

    def test_malformed_incomplete_or_wrong_source_plan_is_rejected(self):
        for patch in [{"head": "d" * 40}, {"tree": "bad"}, {"required_jobs": ["process-checks"]},
                      {"suites": ["unknown"]}, {"suites": ["desktop", "desktop"]}]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                planner.verify(dict(self.plan, **patch), self.needs, self.head)


class VerifyReuseTests(ReuseFixture):
    """The merge helper re-derives a receipt's reuse from Git and the exact runs it names."""

    def receipt(self, plan):
        return dict(source_sha=plan["head"], suites=plan["suites"], reused=plan["reused"], reuse=plan["reuse"],
                    event="pull_request")

    def reusing(self, pr_paths=("mobile/lib/app.dart",), main_paths=("backend/src/app.ts",)):
        passed, main, head = self.scenario(list(pr_paths), list(main_paths))
        plan = self.plan(head, main)
        self.assertTrue(plan["reused"])
        return passed, main, head, self.receipt(plan)

    def test_a_planned_reuse_verifies(self):
        _, main, head, receipt = self.reusing()
        self.assertEqual(planner.verify_reuse(self.root, receipt, main, self.evidence), {"mobile": receipt["reused"]["mobile"]})
        later = self.branch(main, ["docs/guide.md"], "main")
        self.git("checkout", "-q", "--detach", head)
        planner.verify_reuse(self.root, receipt, later, self.evidence)

    def test_a_claimed_reuse_main_invalidated_is_refused(self):
        passed, main, head = self.scenario(["mobile/lib/app.dart"], ["backend/src/types/productUsage.ts"])
        tree = self.git("rev-parse", f"{passed}^{{tree}}")
        forged = dict(source_sha=head, suites=["mobile"], event="pull_request",
                      reuse=dict(passed_head=passed, main_parent=main),
                      reused={"mobile": dict(origin_sha=passed, origin_tree=tree, run_id=11, run_attempt=1,
                                             run_url="https://github.com/o/r/actions/runs/11", reason="trust me")})
        with self.assertRaisesRegex(ValueError, "productUsage"):
            planner.verify_reuse(self.root, forged, main, self.evidence)

    def test_a_pr_that_changes_a_shared_file_in_another_letter_case_cannot_have_reuse_accepted(self):
        self.without_case_variants()
        for index, path in enumerate(("GNUmakefile", ".GitHub/workflows/x.yml", ".gitattributes")):
            with self.subTest(path=path):
                _, main, head, receipt = self.reusing()
                self.git("checkout", "-q", "--detach", head)
                self.write(path, "the PR's own")
                edited = self.commit("PR edits a shared file")
                later = self.branch(main, [f"backend/src/other{index}.ts"], f"main-{index}")
                merged = self.update(edited, later)
                self.evidence.add(self.root, edited, {"mobile"}, run_id=21 + index)
                forged = dict(receipt, source_sha=merged, reuse=dict(receipt["reuse"], passed_head=edited, main_parent=later))
                with self.assertRaisesRegex(ValueError, re.escape(f"this PR changes {path}")):
                    planner.verify_reuse(self.root, forged, later, self.evidence)

    def test_a_pr_that_edits_the_planner_cannot_have_reuse_accepted(self):
        _, main, head, receipt = self.reusing()
        self.git("checkout", "-q", "--detach", head)
        self.write("scripts/ci-plan.py", "def plan_reuse(*a): return everything")
        edited = self.commit("PR edits the planner")
        later = self.branch(main, ["backend/src/other.ts"], "main")
        merged = self.update(edited, later)
        self.evidence.add(self.root, edited, {"mobile"}, run_id=21)
        forged = dict(receipt, source_sha=merged, reuse=dict(receipt["reuse"], passed_head=edited))
        with self.assertRaisesRegex(ValueError, "scripts/ci-plan.py"):
            planner.verify_reuse(self.root, dict(forged, reuse=dict(forged["reuse"], main_parent=later)), later, self.evidence)

    def test_an_undeclared_read_of_a_file_main_changed_is_refused(self):
        # CI's sparse planner cannot see the new read; the helper's full checkout can.
        _, main, head, receipt = self.reusing(pr_paths=("mobile/lib/app.dart", "mobile/test/new_test.dart"))
        self.git("checkout", "-q", "--detach", head)
        (self.root / "mobile/test/new_test.dart").write_text("File('../backend/src/app.ts').readAsStringSync();")
        self.git("commit", "-qam", "reads the backend")
        reader = self.git("rev-parse", "HEAD")
        self.evidence.add(self.root, reader, {"mobile"}, run_id=31)
        for name, main_paths, refused in [("main-a", ["backend/src/other.ts"], False), ("main-b", ["backend/src/app.ts"], True)]:
            with self.subTest(main=main_paths):
                later = self.branch(main, main_paths, name)
                head = self.update(reader, later)
                plan = self.plan(head, later)
                self.assertEqual(list(plan["reused"]), ["mobile"])
                if refused:
                    with self.assertRaisesRegex(ValueError, "mobile/test/new_test.dart reads backend/src/app.ts"):
                        planner.verify_reuse(self.root, self.receipt(plan), later, self.evidence)
                else:
                    planner.verify_reuse(self.root, self.receipt(plan), later, self.evidence)

    def test_an_undeclared_read_from_the_repository_root_is_refused(self):
        _, main, head, receipt = self.reusing(pr_paths=("mobile/lib/app.dart", "mobile/test/root_test.dart"))
        self.git("checkout", "-q", "--detach", head)
        (self.root / "mobile/test/root_test.dart").write_text("File(p.join(repo, 'backend/src/app.ts')).readAsStringSync();")
        self.git("commit", "-qam", "reads the backend from the root")
        reader = self.git("rev-parse", "HEAD")
        self.evidence.add(self.root, reader, {"mobile"}, run_id=41)
        later = self.branch(main, ["backend/src/app.ts"], "main-root")
        head = self.update(reader, later)
        plan = self.plan(head, later)
        self.assertEqual(list(plan["reused"]), ["mobile"])
        with self.assertRaisesRegex(ValueError, "mobile/test/root_test.dart reads backend/src/app.ts"):
            planner.verify_reuse(self.root, self.receipt(plan), later, self.evidence)

    def test_a_look_alike_inside_the_component_cannot_hide_a_root_read_from_the_helper(self):
        for (name, line), deleted in itertools.product(
                (("root", "File(p.join(repo, 'backend/src/app.ts')).readAsStringSync();"),
                 ("relative", "File('../backend/src/app.ts').readAsStringSync();")), (False, True)):
            with self.subTest(form=name, main_deletes_it=deleted):
                _, main, head, receipt = self.reusing(pr_paths=("mobile/lib/app.dart", "mobile/test/root_test.dart"))
                self.git("checkout", "-q", "--detach", head)
                (self.root / "mobile/test/root_test.dart").write_text(line)
                self.write("mobile/backend/src/app.ts", "an unused look-alike")
                reader = self.commit(f"reads the backend past a look-alike ({name})")
                self.evidence.add(self.root, reader, {"mobile"}, run_id=51)
                if deleted:  # The real read now fails; the look-alike must not make it look internal.
                    self.git("checkout", "-q", "-B", f"main-delete-{name}", main)
                    self.git("rm", "-q", "backend/src/app.ts")
                    later = self.commit("main deletes the file")
                else:
                    later = self.branch(main, ["backend/src/app.ts"], f"main-look-alike-{name}")
                merged = self.update(reader, later)
                plan = self.plan(merged, later)
                self.assertEqual(list(plan["reused"]), ["mobile"])
                with self.assertRaisesRegex(ValueError, "mobile/test/root_test.dart reads backend/src/app.ts"):
                    planner.verify_reuse(self.root, self.receipt(plan), later, self.evidence)

    def test_mismatched_parents_run_tree_or_link_are_refused(self):
        passed, main, head, receipt = self.reusing()
        record = receipt["reused"]["mobile"]
        for patch, reason in [(dict(reuse=dict(receipt["reuse"], passed_head=main)), "parents"),
                              (dict(reuse=dict(receipt["reuse"], main_parent=passed)), "parents"),
                              (dict(reused={"mobile": dict(record, origin_tree="f" * 40)}), "tree"),
                              (dict(reused={"mobile": dict(record, run_url="https://github.com/o/other/actions/runs/11")}), "link"),
                              (dict(reused={"mobile": dict(record, run_id=12, run_url="https://github.com/o/r/actions/runs/12")}),
                               "did not run")]:
            with self.subTest(reason=reason, patch=list(patch)), self.assertRaisesRegex(ValueError, reason):
                planner.verify_reuse(self.root, dict(receipt, **patch), main, self.evidence)
        self.git("checkout", "-q", "--detach", head)
        self.write("docs/guide.md", "a plain commit after the update")
        plain = self.commit()
        with self.assertRaisesRegex(ValueError, "not a merge"):
            planner.verify_reuse(self.root, dict(receipt, source_sha=plain), main, self.evidence)


class MainPlannerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        git_fixture.init(self.root)

    def git(self, *args):
        return git_fixture.git(self.root, *args)

    def commit_scripts(self, planner_source):
        scripts = Path(__file__).resolve().parents[1]
        (self.root / "scripts").mkdir(exist_ok=True)
        (self.root / "scripts/ci-plan.py").write_text(planner_source)
        (self.root / "scripts/record-ci-validation.py").write_text((scripts / "record-ci-validation.py").read_text())
        (self.root / "scripts/local-checks.py").write_text((scripts / "local-checks.py").read_text())
        (self.root / "scripts/windows-spec-imports.txt").write_text((scripts / "windows-spec-imports.txt").read_text())
        self.git("add", "-A")
        self.git("commit", "-qm", "main")
        return self.git("rev-parse", "HEAD")

    def test_main_planner_is_read_from_the_base_commit_not_the_checkout(self):
        real = (Path(__file__).resolve().parents[1] / "ci-plan.py").read_text()
        base = self.commit_scripts(real)
        (self.root / "scripts/ci-plan.py").write_text(real.replace("def verify_reuse(", "def verify_reuse_disabled("))
        module = planner.main_planner(self.root, base)
        self.assertTrue(callable(module.verify_reuse))
        self.assertIsNot(module, planner)

    def test_a_base_without_a_reuse_verifier_or_a_broken_planner_refuses(self):
        for source in ["def make_plan(): pass\n", "this is not python", ""]:
            with self.subTest(source=source[:12]):
                base = self.commit_scripts(source) if source else self.git("rev-parse", "HEAD")
                with self.assertRaisesRegex(ValueError, "main's planner cannot verify reused results"):
                    planner.main_planner(self.root, base)
        with self.assertRaisesRegex(ValueError, "main's planner cannot verify reused results"):
            planner.main_planner(self.root, "f" * 40)


class CrossReadTests(unittest.TestCase):
    """A suite's reads outside its own directory must be declared before its results may be reused."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        git_fixture.init(self.root)
        for path in ["backend/src/types/productUsage.ts", "backend/src/app.ts", "cli/src/lib/a.ts", "desktop/lib/devices/x.dart",
                     "docs/contracts/store/v1.json", "docs/guide.md", "store/catalog.json"]:
            self.write(path, "data")

    def git(self, *args):
        return git_fixture.git(self.root, *args)

    def write(self, path, value):
        (self.root / path).parent.mkdir(parents=True, exist_ok=True)
        (self.root / path).write_text(value)
        self.git("add", path)

    def test_an_undeclared_read_of_another_component_is_found(self):
        self.write("mobile/test/a_test.dart", "File('../backend/src/app.ts'); File('../backend/src/types/productUsage.ts');")
        self.write("cli/src/engines/codex/contract.ts", "data")
        self.write("mobile/test/b_test.dart", "final f = File('../cli/src/engines/$id/contract.ts'); // declared: cli/src/engines/")
        self.write("mobile/test/c_test.dart", "File('../docs/contracts/store/v1.json'); File('../docs/guide.md');")
        self.assertEqual(planner.undeclared_reads(self.root, "mobile"), [
            ("mobile/test/a_test.dart", "backend/src/app.ts"),
            ("mobile/test/c_test.dart", "docs/contracts/store/v1.json"), ("mobile/test/c_test.dart", "docs/guide.md")])

    def test_internal_paths_urls_shared_inputs_and_missing_targets_are_not_reads(self):
        self.write("desktop/lib/screens/s.dart", "import '../devices/x.dart';")
        self.write("cli/src/u.ts", "const a = 'https://cdn.example/harness/desktop/../backend/x.zip'")
        self.write("cli/src/v.ts", "readFileSync(new URL('../../store/catalog.json', import.meta.url)); '../../nothing/here.ts'")
        self.write("cli/src/w.ts", "import '../../mobile/missing.dart'")
        self.assertEqual(planner.undeclared_reads(self.root, "desktop"), [])
        self.assertEqual(planner.undeclared_reads(self.root, "cli"), [])

    def test_a_read_into_a_folder_the_suite_skips_is_found(self):
        self.write("cli/e2e/helpers.ts", "export const x = 1")
        self.write("cli/src/a.spec.ts", "import { x } from '../e2e/helpers'")
        self.write("cli/e2e/b.e2e.ts", "import { y } from './helpers'; import '../src/a'")
        self.assertEqual(planner.undeclared_reads(self.root, "cli"), [("cli/src/a.spec.ts", "cli/e2e/")])

    def test_a_read_built_at_run_time_needs_its_whole_folder_declared(self):
        self.write("tui/src/a.rs", 'include_str!("../../backend/src/types/productUsage.ts"); let p = "../../backend/src/";')
        self.assertEqual(planner.undeclared_reads(self.root, "tui"), [
            ("tui/src/a.rs", "backend/src/"), ("tui/src/a.rs", "backend/src/types/productUsage.ts")])
        self.write("mobile/test/a_test.dart", "File('../backend/src/$name');")
        self.assertEqual(planner.undeclared_reads(self.root, "mobile"), [("mobile/test/a_test.dart", "backend/src/")])

    def test_a_path_named_from_the_repository_root_is_a_read(self):
        # As os/tests/test_lock_and_screenshot.py reads the dial ids: (ROOT.parents[1] / 'cli/src/cable/serial.ts').read_text()
        self.write("website/src/dial.ts", "DIAL_VENDOR_ID = 0x303a")
        self.write("os/tests/session_vm.py", "pass")
        self.write("tests/fixture.ts", "data")  # a top-level tests/ too: the internal path must not resolve there
        self.write("os/tests/test_a.py", "\n".join([
            "serial = (ROOT.parents[1] / 'website/src/dial.ts').read_text()",
            'usage = Path(REPO, "backend/src/types/productUsage.ts")',
            "# a comment naming 'backend/src/app.ts' is not a read",
            "vm = (OS / 'tests/session_vm.py').read_text()  # os/tests/session_vm.py: inside its own directory",
            "url = 'https://example.test/backend/src/app.ts'",
            "missing = ROOT / 'backend/src/nothing.ts'",
            "from './backend/src/app.ts' import x  # relative imports are the other scan's",
        ]))
        self.assertEqual(planner.undeclared_reads(self.root, "os"), [
            ("os/tests/test_a.py", "backend/src/"), ("os/tests/test_a.py", "backend/src/types/productUsage.ts"),
            ("os/tests/test_a.py", "website/src/dial.ts")])

    def test_a_look_alike_inside_the_component_does_not_hide_a_real_read(self):
        # A PR could add an unused mobile/backend/src/app.ts so that a read of backend/src/app.ts looks internal.
        self.write("mobile/backend/src/app.ts", "unused")
        self.write("mobile/test/root_test.dart", "File(p.join(repo, 'backend/src/app.ts'));")
        self.write("mobile/test/relative_test.dart", "File('../backend/src/app.ts');")
        self.write("mobile/lib/only_inside.dart", "File(p.join(here, 'backend/src/inner.ts'));")
        self.write("mobile/backend/src/inner.ts", "an internal file with no root twin")
        self.write("mobile/lib/notes.dart", "/// `../backend/src/app.ts` named in a doc comment is not a read")
        self.assertEqual(planner.undeclared_reads(self.root, "mobile"), [
            ("mobile/test/relative_test.dart", "backend/src/app.ts"), ("mobile/test/root_test.dart", "backend/src/app.ts")])

    def test_a_read_of_a_path_main_deleted_counts_when_the_helper_names_it(self):
        self.write("mobile/backend/gone/app.ts", "an unused look-alike")
        self.write("mobile/test/root_test.dart", "File(p.join(repo, 'backend/gone/app.ts'));")
        self.write("mobile/test/relative_test.dart", "File('../backend/gone/app.ts');")
        self.assertEqual(planner.undeclared_reads(self.root, "mobile"), [])
        self.assertEqual(planner.undeclared_reads(self.root, "mobile", ["backend/gone/app.ts"]), [
            ("mobile/test/relative_test.dart", "backend/gone/app.ts"), ("mobile/test/root_test.dart", "backend/gone/app.ts")])

    def test_a_checkout_without_a_scanned_file_refuses_rather_than_finding_nothing(self):
        # CI's process-checks checkout is sparse: its files are listed but absent, and the scan found no read there.
        self.write("mobile/test/a_test.dart", "File('../backend/src/app.ts');")
        self.git("commit", "-qm", "fixture")
        self.git("sparse-checkout", "set", "--no-cone", "/backend/", "/cli/")
        with self.assertRaisesRegex(ValueError, "mobile/test/a_test.dart"):
            planner.undeclared_reads(self.root, "mobile")

    def test_a_missing_file_of_other_characters_is_named_as_a_reason_names_it(self):
        # The refusal lands in the job summary's Markdown and the merge receipt: a path with a newline or a backtick in
        # it is not written there.
        self.write("mobile/test/café\n`x`_test.dart", "File('../backend/src/app.ts');")
        self.git("commit", "-qm", "fixture")
        self.git("sparse-checkout", "set", "--no-cone", "/backend/", "/cli/")
        with self.assertRaises(ValueError) as refused:
            planner.undeclared_reads(self.root, "mobile")
        self.assertEqual(str(refused.exception),
                         "the cross-read scan needs a full checkout; a path of other characters is not in it")

    def test_an_end_to_end_suites_own_files_are_scanned(self):
        # windows-e2e runs cli/src/devices/ as its own: what those files read is its input after Update branch.
        self.write("cli/src/devices/x.ts", "readFileSync('../../../backend/src/app.ts')")
        self.assertEqual(planner.undeclared_reads(self.root, "windows-e2e"), [("cli/src/devices/x.ts", "backend/src/app.ts")])

    def test_strings_that_are_only_data_are_listed_with_a_reason(self):
        for source, (reason, targets) in planner.NOT_READS.items():
            with self.subTest(source=source):
                self.assertTrue(reason.strip() and targets)
                self.assertTrue(all(isinstance(target, str) and target for target in targets))
        self.write("backend/src/fixture.test.ts", "work('lead', 'Own', ['cli/src/lib'])")
        self.assertEqual(planner.undeclared_reads(self.root, "backend"), [("backend/src/fixture.test.ts", "cli/src/lib/")])
        original = dict(planner.NOT_READS)
        self.addCleanup(lambda: (planner.NOT_READS.clear(), planner.NOT_READS.update(original)))
        planner.NOT_READS["backend/src/fixture.test.ts"] = ("owned-code strings in a fixture", {"cli/src/lib/"})
        self.assertEqual(planner.undeclared_reads(self.root, "backend"), [])

    def test_a_data_folder_covers_the_paths_under_it_but_never_a_relative_read(self):
        # Task #4511: backend tests hold owned paths ('desktop/lib/c.dart') as task data; every Desktop change on main
        # then refused backend's reuse at merge, though nothing opened those files.
        self.write("backend/src/fixture.test.ts", "work(['cli/src/lib/a.ts', 'desktop/lib/devices/x.dart']); "
                                                   "readFileSync(new URL('../../cli/src/lib/a.ts', import.meta.url))")
        original = dict(planner.NOT_READS)
        self.addCleanup(lambda: (planner.NOT_READS.clear(), planner.NOT_READS.update(original)))
        planner.NOT_READS["backend/src/fixture.test.ts"] = ("test data: owned paths", {"cli/", "desktop/"})
        self.assertEqual(planner.undeclared_reads(self.root, "backend"), [("backend/src/fixture.test.ts", "cli/src/lib/a.ts")])

    def test_an_exact_entry_covers_its_own_string_and_no_other_read_of_the_folder(self):
        # A string naming no file there (a bucket path, a temp folder's name) is trimmed to its folder; an entry naming
        # the string itself covers it and leaves a real read of that folder's files flagged.
        self.write("pty/src/t.rs", 'dir.join("desktop/My Harness.lnk"); let real = "desktop/lib/devices/x.dart";')
        original = dict(planner.NOT_READS)
        self.addCleanup(lambda: (planner.NOT_READS.clear(), planner.NOT_READS.update(original)))
        planner.NOT_READS["pty/src/t.rs"] = ("test data: a temp folder's name", {"desktop/My"})
        self.assertEqual(planner.undeclared_reads(self.root, "pty"), [("pty/src/t.rs", "desktop/lib/devices/x.dart")])

    def test_an_exact_relative_entry_covers_its_own_string_in_its_own_file_while_no_such_file_is_here(self):
        # #5688: a link between two pages of a scenario's own small repository, '../docs/station.md'.
        source, link = "cli/evals/scenarios/one/scenario.json", "../docs/station.md"
        self.write(source, f'{{"prompt": "see [the station]({link})"}}')
        original = dict(planner.NOT_READS)
        self.addCleanup(lambda: (planner.NOT_READS.clear(), planner.NOT_READS.update(original)))
        self.assertEqual(planner.undeclared_reads(self.root, "cli"), [(source, "docs/")])
        planner.NOT_READS[source] = ("test data: a file in the scenario's own repo", {"docs/", link})
        self.assertEqual(planner.undeclared_reads(self.root, "cli"), [])
        with self.subTest("the same string in another file"):
            self.write("cli/evals/other.json", f'"{link}"')
            self.assertEqual(planner.undeclared_reads(self.root, "cli"), [("cli/evals/other.json", "docs/")])
            self.write("cli/evals/other.json", "{}")
        for other in ("../docs/guide.md", "../docs/stations.md", "../docs/station.md/x", "../../../../docs/station.md"):
            with self.subTest("another relative path in the same file", other=other):
                self.write(source, f'["{link}", "{other}"]')
                found = "docs/guide.md" if other.endswith("guide.md") else "docs/"
                self.assertEqual(planner.undeclared_reads(self.root, "cli"), [(source, found)])
        self.write(source, f'"{link}"')
        with self.subTest("main's changes name the file"):
            self.assertEqual(planner.undeclared_reads(self.root, "cli", ["docs/station.md"]), [(source, "docs/station.md")])
        with self.subTest("the file is here"):
            self.write("docs/station.md", "data")
            self.assertEqual(planner.undeclared_reads(self.root, "cli"), [(source, "docs/station.md")])

    def test_an_exact_relative_entry_never_covers_a_folder_that_is_here(self):
        self.write("cli/evals/one.json", '"../docs/"')
        original = dict(planner.NOT_READS)
        self.addCleanup(lambda: (planner.NOT_READS.clear(), planner.NOT_READS.update(original)))
        planner.NOT_READS["cli/evals/one.json"] = ("test data", {"../docs/"})
        self.assertEqual(planner.undeclared_reads(self.root, "cli"), [("cli/evals/one.json", "docs/")])

    def test_the_tim_moves_strings_are_declared_exactly_never_as_all_of_desktop(self):
        self.assertEqual(planner.NOT_READS["cli/scripts/upload-install-ps1.sh"][1], {"desktop/metadata.json"})
        self.assertEqual(planner.NOT_READS["pty/src/desktop/shortcut.rs"][1], {"desktop/My"})

    def test_every_cross_read_in_this_repository_is_declared(self):
        # The merge helper runs this scan too, on its own full checkout, before accepting reuse.
        repository = REPOSITORY
        full_checkout(self, "cli/src/core", "desktop/lib", "mobile/lib", "backend/src")
        for suite in sorted(planner.SUITES):
            with self.subTest(suite=suite):
                self.assertEqual(planner.undeclared_reads(repository, suite), [])
                # The end-to-end suites' path lists and the scan's own files select them on purpose, never what their
                # files read: those reads count for reuse (DEPENDS) alone.
                if suite not in planner.E2E | {"cross-read-scan"}:
                    self.assertEqual(planner.undeclared_reads(repository, suite, inputs=planner.PR_READS), [])


def ci_node_pin(workflow):
    """ci.yml's top-level CLI_NODE_VERSION, x.y.z, or None."""
    env = yaml_entries(yaml_entries(workflow).get("env", ""))
    pin = re.fullmatch(r"""(['"]?)(\d+\.\d+\.\d+)\1""", env.get("CLI_NODE_VERSION", "").strip())
    return pin and pin[2]


class CliNodeRangeTests(unittest.TestCase):
    """local-checks.py --run's Node guard and the real cli/package.json, which process-checks' sparse checkout does not
    hold (#5198): test_local_checks runs the guard on a fixture range there, and these tie it to the file."""

    # The pin is the top-level env block's, the one the jobs read as env.CLI_NODE_VERSION: a CLI_NODE_VERSION line
    # indented under another key is not it.
    def test_the_pin_is_ci_ymls_top_level_cli_node_version(self):
        for value in ("26.0.0", "'26.0.0'"):
            with self.subTest(value=value):
                workflow = ("name: CI\nrun-name: >-\n  CLI_NODE_VERSION: 24.22.2\non:\n  pull_request:\n"
                            f"env:\n  CLI_NODE_VERSION: {value}\n  OTHER: x\njobs:\n  cli-tests:\n"
                            "    runs-on: ubuntu-24.04\n")
                self.assertEqual(ci_node_pin(workflow), "26.0.0")

    # One range, from one place: the guard reads cli/package.json's engines.node.
    def test_the_guard_reads_the_cli_engines_range(self):
        full_checkout(self, "cli/package.json")
        engines = json.loads((REPOSITORY / "cli/package.json").read_text(encoding="utf-8"))["engines"]["node"]
        self.assertEqual(planner.local_checks.cli_engines(), engines)
        planner.local_checks.engines_range(engines)                          # of the one form the guard reads

    # --run refuses the CLI's checks on any Node outside cli/package.json's engines range. CI tests the CLI on one Node
    # of that range, not all of it: a CI bump out of the range would refuse the very Node CI runs them on.
    def test_the_node_ci_runs_the_cli_on_is_one_run_accepts(self):
        full_checkout(self, "cli/package.json")
        workflow = (REPOSITORY / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        pin = ci_node_pin(workflow)
        self.assertIsNotNone(pin, "ci.yml's CLI_NODE_VERSION")
        engines = json.loads((REPOSITORY / "cli/package.json").read_text(encoding="utf-8"))["engines"]["node"]
        self.assertTrue(planner.local_checks.node_in_range(f"v{pin}", engines), pin)


class ReleaseReadsNoTestsTreeTests(unittest.TestCase):
    """test_release_reads_no_tests's checks of every tracked file (#5261): process-checks' sparse checkout holds neither
    the whole tree nor the files of its allowed lines."""

    def test_no_file_but_the_tests_their_runner_and_prose_names_scripts_tests(self):
        full_checkout(self, "device-app/scripts/test_release_workflow.py",
                      "docs/performance/2026-10-03-desktop-vm-runner.json")
        files = [path for path in release_reads.naming_tests(REPOSITORY) if not path.startswith("scripts/tests/")
                 and path != release_reads.TEST_RUNNER and not path.lower().endswith(".md")
                 and path not in release_reads.PATH_TABLES]
        self.assertIn("device-app/scripts/test_release_workflow.py", files)
        found = [line for path in files
                 for line in release_reads.offending_lines(path, [release_reads.NAMES_TESTS], root=REPOSITORY)]
        self.assertEqual(found, [], "only scripts/tests/ and ci.yml may name scripts/tests/; move what these need")

    def test_each_allowed_line_is_in_its_file_once(self):
        full_checkout(self, "device-app/scripts/test_release_workflow.py",
                      "docs/performance/2026-10-03-desktop-vm-runner.json")
        # An entry whose line is gone or repeated would allow a line it was never meant for.
        for (path, line), why in release_reads.NOT_A_READ.items():
            with self.subTest(path=path, why=why):
                lines = [each.strip() for each in (REPOSITORY / path).read_text(encoding="utf-8").splitlines()]
                self.assertEqual(lines.count(line), 1, "an allowed line was changed, removed from its file, or "
                                                       "repeated: update its NOT_A_READ entry to the new line, or "
                                                       "remove it")


class FullCheckoutTests(unittest.TestCase):
    """The tests ci.yml's cross-read-scan job runs on a full checkout, with CROSS_READ_SCAN_REQUIRED=1."""
    NAMES = ("SelectionTests.test_every_desktop_file_the_phone_tests_read_selects_mobile",
             "SelectionTests.test_every_pro_file_the_max_builds_read_selects_max",
             "SelectionTests.test_every_file_tims_icon_script_writes_or_reads_runs_the_firmware_checks",
             "SelectionTests.test_every_shared_file_the_eye_builds_read_selects_eye",
             "SelectionTests.test_the_maxs_hello_flip_runs_the_upload_guards_test",
             "SelectionTests.test_every_file_the_pro_sim_build_reads_selects_cli",
             "SelectionTests.test_every_file_the_daemon_helper_loads_selects_daemons",
             "SelectionTests.test_the_dial_host_files_are_the_ones_cli_e2e_leaves_out",
             "SelectionTests.test_the_orca_e2e_files_are_every_linux_one_through_the_stand_in",
             "SelectionTests.test_the_hook_wait_e2e_file_and_what_it_covers_are_in_the_checkout",
             "SelectionTests.test_the_dial_card_e2e_files_and_what_decides_them_are_in_the_checkout",
             "SelectionTests.test_every_path_the_app_eval_covers_is_in_the_checkout",
             "SelectionTests.test_the_harness_the_app_eval_files_run_runs_them",
             "SelectionTests.test_what_the_windows_e2e_harness_imports_is_listed",
             "SelectionTests.test_every_windows_e2e_file_says_what_it_drives",
             "SelectionTests.test_what_the_windows_specs_import_is_listed_unless_another_rule_runs_windows_e2e",
             "SelectionTests.test_every_module_a_windows_spec_tests_but_does_not_import_is_named",
             "SelectionTests.test_what_the_store_pipe_test_imports_is_listed",
             "SelectionTests.test_every_declared_input_exists",
             "SelectionTests.test_the_files_directories_list_harness_from_select_the_website_suite",
             "SelectionTests.test_store_tools_files_are_its_own_exactly_when_store_checks_runs_or_reads_them",
             "CrossReadTests.test_every_cross_read_in_this_repository_is_declared",
             "CliNodeRangeTests.test_the_guard_reads_the_cli_engines_range",
             "CliNodeRangeTests.test_the_node_ci_runs_the_cli_on_is_one_run_accepts",
             "ReleaseReadsNoTestsTreeTests.test_no_file_but_the_tests_their_runner_and_prose_names_scripts_tests",
             "ReleaseReadsNoTestsTreeTests.test_each_allowed_line_is_in_its_file_once")

    def results_without_a_checkout(self, required):
        """Each test's result in a checkout that holds none of what it reads."""
        results = {}
        module = sys.modules[__name__]
        with tempfile.TemporaryDirectory() as empty, \
                mock.patch.object(module, "REPOSITORY", Path(empty), create=True), \
                mock.patch.dict(os.environ, {"CROSS_READ_SCAN_REQUIRED": required}):
            for name in self.NAMES:
                result = unittest.TestResult()
                unittest.defaultTestLoader.loadTestsFromName(name, module).run(result)
                results[name] = result
        return results

    def test_they_are_every_test_that_needs_a_full_checkout(self):
        # A new one left out would skip in process-checks and run nowhere.
        module = sys.modules[__name__]
        needing = {f"{name}.{test}" for name, case in vars(module).items()
                   if isinstance(case, type) and issubclass(case, unittest.TestCase)
                   for test, method in vars(case).items()
                   if test.startswith("test_") and re.search(r"(?m)^\s+full_checkout\(", inspect.getsource(method))}
        self.assertEqual(needing, set(self.NAMES))

    def test_the_scan_job_runs_them_from_this_list(self):
        # A second list in ci.yml fell behind this one (#4529 added a fifth name, the job ran four): it reads this one.
        job = ci_jobs((REPOSITORY / ".github/workflows/ci.yml").read_text())["cross-read-scan"]
        self.assertIn(" test_ci_plan.full_checkout_suite\n", job)
        self.assertEqual([test.id() for suite in full_checkout_suite() for test in suite],
                         [f"{__name__}.{name}" for name in self.NAMES])
        # A name that is no test fails to load: a renamed one fails the job instead of leaving it out.
        with mock.patch.object(FullCheckoutTests, "NAMES", ("SelectionTests.test_renamed",)):
            result = unittest.TestResult()
            full_checkout_suite().run(result)
        self.assertEqual((result.testsRun, len(result.errors)), (1, 1))
        for name in self.NAMES:
            with self.subTest(name=name):
                self.assertNotIn(name.rsplit(".", 1)[1], job)

    def test_the_scan_jobs_tests_fail_without_a_full_checkout_and_skip_elsewhere(self):
        # A skip exits 0: in the job that exists to run them, a checkout without their files would pass as green.
        for name, result in self.results_without_a_checkout("1").items():
            with self.subTest(name=name, required=True):
                self.assertEqual((result.testsRun, len(result.failures), len(result.errors), len(result.skipped)),
                                 (1, 1, 0, 0))
                self.assertIn("needs a full checkout", result.failures[0][1])
        # process-checks' checkout is sparse: there they skip.
        for name, result in self.results_without_a_checkout("").items():
            with self.subTest(name=name, required=False):
                self.assertEqual((result.testsRun, len(result.failures), len(result.errors), len(result.skipped)),
                                 (1, 0, 0, 1))

    def test_they_skip_in_every_sparse_checkout_of_the_jobs_that_run_scripts(self):
        # #4903 added two files under cli/src to these checkouts: a test that named "cli/src" ran there and failed 372
        # times. Each test must name a path none of these checkouts holds.
        jobs = ci_jobs((REPOSITORY / ".github/workflows/ci.yml").read_text())
        module = sys.modules[__name__]
        for job in ("plan", "process-checks", "required"):
            block = re.search(r"(?m)^ +sparse-checkout: \|\n((?: {12}\S+\n)+)", jobs[job])
            # process-checks checks out what the head declares (#5424): its SOURCE_INPUTS["process"].
            derived = "sparse-checkout: ${{ steps.declared.outputs.paths }}" in jobs[job]
            self.assertTrue(block or derived, job)
            patterns = ["/" + path for path in planner.ci.SOURCE_INPUTS["process"]] if derived else block.group(1).split()
            with tempfile.TemporaryDirectory() as sparse:
                for pattern in patterns:
                    path = pattern.strip("/")
                    if (REPOSITORY / path).exists():
                        (Path(sparse) / path).parent.mkdir(parents=True, exist_ok=True)
                        (Path(sparse) / path).symlink_to(REPOSITORY / path)
                with mock.patch.object(module, "REPOSITORY", Path(sparse), create=True), \
                        mock.patch.dict(os.environ, {"CROSS_READ_SCAN_REQUIRED": ""}):
                    for name in self.NAMES:
                        with self.subTest(job=job, name=name):
                            result = unittest.TestResult()
                            unittest.defaultTestLoader.loadTestsFromName(name, module).run(result)
                            self.assertEqual(len(result.skipped), 1, result.failures[:1])


def full_checkout_suite():
    """FullCheckoutTests.NAMES as one suite, which ci.yml's cross-read-scan job runs by this name."""
    return unittest.defaultTestLoader.loadTestsFromNames(FullCheckoutTests.NAMES, sys.modules[__name__])


class ReusedGateTests(unittest.TestCase):
    def setUp(self):
        self.head = "a" * 40
        self.record = dict(origin_sha="e" * 40, origin_tree="f" * 40, run_id=11, run_attempt=1,
                           run_url="https://github.com/o/r/actions/runs/11", reason="passed in run 11")
        self.plan = dict(schema=1, kind="ci-plan", head=self.head, tree="b" * 40, event="pull_request", base="c" * 40,
                         draft=False, suites=["backend", "mobile"], reused={"mobile": self.record},
                         reuse=dict(status="applied", passed_head="e" * 40, main_parent="c" * 40, rerun={}, reason="x"),
                         required_jobs=sorted({"process-checks"} | planner.JOBS["backend"]))
        self.needs = {name: {"result": "success"} for name in self.plan["required_jobs"] + ["plan"]}
        self.needs["mobile-checks"] = {"result": "skipped"}

    def test_a_reused_suite_may_skip_and_the_receipt_names_its_run(self):
        result = planner.verify(self.plan, self.needs, self.head)
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["suites"], ["backend", "mobile"])
        self.assertEqual(result["required_jobs"], sorted({"process-checks"} | planner.JOBS["backend"]))
        self.assertEqual(result["reused"], {"mobile": self.record})
        self.assertEqual(result["reuse"]["passed_head"], "e" * 40)

    def test_a_suite_that_was_not_reused_must_still_pass(self):
        needs = copy.deepcopy(self.needs)
        needs["backend-desk"]["result"] = "skipped"
        with self.assertRaisesRegex(ValueError, "backend-desk"):
            planner.verify(self.plan, needs, self.head)
        with self.assertRaisesRegex(ValueError, "incomplete job coverage"):
            planner.verify(dict(self.plan, required_jobs=["process-checks"]), self.needs, self.head)

    def test_a_reused_suite_whose_job_ran_or_failed_is_rejected(self):
        for result in ["success", "failure", "cancelled"]:
            needs = copy.deepcopy(self.needs)
            needs["mobile-checks"]["result"] = result
            with self.subTest(result=result), self.assertRaises(ValueError):
                planner.verify(self.plan, needs, self.head)

    def test_malformed_or_unplanned_reuse_is_rejected(self):
        bad = [dict(origin_sha="short"), dict(origin_tree=None), dict(run_id=0), dict(run_id="11"), dict(run_id=True),
               dict(run_attempt=0), dict(run_url="http://evil.example/runs/11"), dict(run_url=None), dict(origin_sha=self.head),
               dict(origin_sha=5), dict(origin_tree=["f" * 40]), dict(reason=None)]
        for patch in bad:
            with self.subTest(patch=patch), self.assertRaisesRegex(ValueError, "malformed reused result: mobile"):
                planner.verify(dict(self.plan, reused={"mobile": dict(self.record, **patch)}), self.needs, self.head)
        for plan in [dict(self.plan, reused={"cli": self.record}), dict(self.plan, reused=[]),
                     dict(self.plan, event="merge_group"), dict(self.plan, event="workflow_dispatch")]:
            with self.subTest(plan=plan["event"]), self.assertRaisesRegex(ValueError, "reuse"):
                planner.verify(plan, self.needs, self.head)


class FakeGitHub:
    """GitHub's check-run, job, run and artifact reads for passed ci/required runs, each run of a PR's merge of its head
    into onto unless add_run names another commit."""
    repository = "o/r"

    def __init__(self, onto):
        self.onto = onto
        self.runs, self.checks, self.receipts, self.merges, self.reads = {}, {}, {}, {}, []

    def add_run(self, run_id, head, tree, suites, attempt=1, reused=None, event="pull_request", conclusion="success",
                gate="ci/required", ref="refs/pull/7/merge", onto=None):
        required = sorted({"process-checks"} | set().union(*(planner.JOBS[s] for s in set(suites) - set(reused or {}))))
        merge = f"{run_id:040x}"
        self.runs[run_id] = dict(id=run_id, repository=dict(full_name=self.repository), path=".github/workflows/ci.yml",
                                 event=event, head_sha=head, run_attempt=attempt, status="completed",
                                 conclusion=conclusion, html_url=f"https://github.com/o/r/actions/runs/{run_id}",
                                 updated_at="2026-10-29T00:00:00Z",
                                 referenced_workflows=[dict(path=f"o/r/.github/workflows/windows.yml@{ref}", ref=ref,
                                                            sha=merge)])
        self.merges[merge] = dict(sha=merge, tree=dict(sha="9" * 40),
                                  parents=[dict(sha=onto or self.onto), dict(sha=head)])
        self.receipts[run_id] = dict(schema=1, kind="ci-required", status="passed", source_sha=head, source_tree=tree,
                                     event=event, suites=sorted(suites), required_jobs=required, reused=reused or {},
                                     results={job: "success" for job in required + ["plan"]},
                                     run_id=run_id, run_attempt=attempt)
        self.checks.setdefault(head, []).append(dict(id=run_id * 10, name=gate, head_sha=head, status="completed",
                                                     conclusion=conclusion, app=dict(slug="github-actions")))

    def archive(self, run_id):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as bundle:
            bundle.writestr(zipfile.ZipInfo("ci-required.json", (2026, 10, 29, 0, 0, 0)), json.dumps(self.receipts[run_id]))
        return buf.getvalue()

    def api(self, path):
        self.reads.append(path)
        if path.startswith("actions/jobs/"):
            job_id = int(path.split("/")[2])
            run = self.runs[job_id // 10]
            return dict(id=job_id, name="ci/required", run_id=run["id"], run_attempt=run["run_attempt"],
                        head_sha=run["head_sha"], status="completed", conclusion=run["conclusion"])
        if path.startswith("actions/runs/"):
            return copy.deepcopy(self.runs[int(path.split("/")[2])])
        if path.startswith("git/commits/"):
            head = path.split("/")[2]
            if head in self.merges:
                return copy.deepcopy(self.merges[head])
            return dict(sha=head, tree=dict(sha=next(r["source_tree"] for r in self.receipts.values() if r["source_sha"] == head)))
        raise AssertionError(path)

    def pages(self, path, key):
        self.reads.append(path)
        if key == "check_runs":
            head = path.split("/")[1]
            return copy.deepcopy(self.checks.get(head, []))
        run_id = int(path.split("/")[2])
        run = self.runs[run_id]
        if key == "jobs":
            return [dict(name="ci/required", status="completed", conclusion=run["conclusion"], head_sha=run["head_sha"],
                         run_attempt=run["run_attempt"])]
        if key == "artifacts":
            archive = self.archive(run_id)
            return [dict(id=run_id, name="ci-required", expired=False, size_in_bytes=len(archive),
                         digest="sha256:" + hashlib.sha256(archive).hexdigest(),
                         workflow_run=dict(id=run_id, head_sha=run["head_sha"]))]
        raise AssertionError(path)

    def command(self, *args, binary=False):
        assert binary and args[1].endswith("/zip"), args
        return self.archive(int(args[1].split("/")[-2]))


class GitHubEvidenceTests(unittest.TestCase):
    def setUp(self):
        # The checkout the reads are checked in: main, one commit after onto, and a ci-rollout branch's commit beside.
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        git_fixture.init(self.root)
        tree = self.git("write-tree")
        self.onto = self.git("commit-tree", tree, "-m", "onto")
        self.main = self.git("commit-tree", tree, "-p", self.onto, "-m", "main")
        self.rollout = self.git("commit-tree", tree, "-p", self.onto, "-m", "ci-rollout")
        self.github = FakeGitHub(self.onto)
        self.head, self.tree = "a" * 40, "b" * 40
        self.github.add_run(11, self.head, self.tree, ["mobile"])
        self.evidence = planner.GitHubEvidence(self.github, self.root, self.main)

    def git(self, *args):
        return git_fixture.git(self.root, *args)

    def test_an_earlier_run_counts_only_as_a_prs_merge_of_its_head_into_a_commit_on_main(self):
        # GitHub runs a pull_request run's workflows from the merge it tested: one into another branch ran that branch's
        # ci.yml, whose receipt may say anything (#5281). Of any PR: a batch's members ran on their own.
        self.github.add_run(12, self.head, self.tree, ["mobile"], ref="refs/pull/9/merge")
        self.assertEqual(self.evidence.passed_gate(self.head)["run_id"], 12)
        cases = [(dict(onto=self.rollout), f"run 13 tested its head merged into {self.rollout[:12]}, which is not on "
                                           "the base branch"),
                 (dict(ref="refs/heads/topic"), "run 13 does not name one PR merge commit it tested")]
        for patch, error in cases:
            with self.subTest(patch=patch):
                self.github.add_run(13, self.head, self.tree, ["mobile"], **patch)
                # A new reader for each lookup: one reads a run once.
                for lookup in (lambda evidence: evidence.passed_gate(self.head),
                               lambda evidence: evidence.ran(self.head, 13, 1, "mobile")):
                    with self.assertRaises(ValueError) as refused:
                        lookup(planner.GitHubEvidence(self.github, self.root, self.main))
                    self.assertEqual(str(refused.exception), error)

    def test_the_plan_job_holds_earlier_runs_to_the_prs_base(self):
        # ci.yml's plan job reads them in its checkout, which holds every branch's history, against the PR's base.
        planned = []

        class Planned(Exception):
            """make_plan was reached."""

        def make_plan(root, event_name, event, scope, source, evidence, e2e_files):
            planned.append((evidence.client.repository, evidence.root, evidence.base))
            raise Planned
        with tempfile.TemporaryDirectory() as out:
            event = Path(out, "event.json")
            event.write_text(json.dumps({"pull_request": {"head": {"sha": self.head}, "base": {"sha": self.main},
                                                          "draft": False}}))
            with mock.patch.dict(os.environ, GITHUB_EVENT_NAME="pull_request", GITHUB_EVENT_PATH=str(event),
                                 GITHUB_REPOSITORY="o/r", GH_TOKEN="token", CI_SOURCE_SHA=self.head), \
                    mock.patch.object(sys, "argv", ["ci-plan.py", "--output", str(Path(out, "plan.json"))]), \
                    mock.patch.object(planner, "make_plan", side_effect=make_plan), self.assertRaises(Planned):
                planner.main()
        self.assertEqual(planned, [("o/r", Path.cwd(), self.main)])

    def test_the_passed_gate_is_the_run_behind_the_latest_ci_required_check(self):
        self.github.add_run(12, self.head, self.tree, ["mobile", "backend"])
        gate = self.evidence.passed_gate(self.head)
        self.assertEqual((gate["run_id"], gate["run_attempt"]), (12, 1))
        self.assertEqual(gate["url"], "https://github.com/o/r/actions/runs/12")
        self.assertEqual(gate["receipt"]["suites"], ["backend", "mobile"])
        self.assertIn("actions/jobs/120", self.github.reads)

    def test_a_receipt_from_a_planner_that_adds_a_job_passes_the_older_helper(self):
        # The merge helper runs from main; a PR that adds a CI job (#2804: backend-integration) brings a receipt listing a
        # job main's JOBS does not know yet. Every job main requires ran and passed, so it may merge (batch #2815 refused).
        self.github.add_run(12, self.head, self.tree, ["mobile", "backend"])
        receipt = self.github.receipts[12]
        receipt["required_jobs"] = sorted(receipt["required_jobs"] + ["backend-new-shards"])
        receipt["results"]["backend-new-shards"] = "success"
        gate = self.evidence.passed_gate(self.head)
        self.assertIn("backend-new-shards", gate["receipt"]["required_jobs"])

    def test_a_receipt_missing_a_job_main_requires_or_with_a_failed_extra_job_is_refused(self):
        self.github.add_run(12, self.head, self.tree, ["mobile", "backend"])
        receipt = self.github.receipts[12]
        receipt["required_jobs"] = [job for job in receipt["required_jobs"] if job != "backend-desk"]
        with self.assertRaisesRegex(ValueError, "does not run every suite"):
            self.evidence.passed_gate(self.head)
        self.github.add_run(13, self.head, self.tree, ["mobile", "backend"])
        receipt = self.github.receipts[13]
        receipt["required_jobs"] = sorted(receipt["required_jobs"] + ["backend-new-shards"])
        receipt["results"]["backend-new-shards"] = "failure"
        with self.assertRaisesRegex(ValueError, "inconsistent"):
            self.evidence.passed_gate(self.head)
        # A duplicate or unsorted list is refused: the subset check alone would let one through (review of #2817).
        for index, edit in enumerate([lambda jobs: sorted(jobs + [jobs[0]]), lambda jobs: list(reversed(jobs))]):
            with self.subTest(index=index):
                self.github.add_run(14 + index, self.head, self.tree, ["mobile", "backend"])
                receipt = self.github.receipts[14 + index]
                receipt["required_jobs"] = edit(receipt["required_jobs"])
                with self.assertRaisesRegex(ValueError, "does not run every suite"):
                    self.evidence.passed_gate(self.head)

    def test_a_runs_receipt_is_read_for_its_identity_not_its_job_results(self):
        # merge-pr checks the run it merges against GitHub's job record (#5281); a reuse lookup still trusts the claims.
        edits = {"a required job failed": lambda r: r["results"].update({"backend-desk": "failure"}),
                 "plan failed": lambda r: r["results"].update({"plan": "failure"}),
                 "a required job is missing": lambda r: r.update(
                     required_jobs=[job for job in r["required_jobs"] if job != "backend-desk"])}
        for index, (case, edit) in enumerate(edits.items()):
            with self.subTest(case=case):
                run_id = 12 + index
                self.github.add_run(run_id, self.head, self.tree, ["mobile", "backend"])
                edit(self.github.receipts[run_id])
                run = self.github.runs[run_id]
                receipt, artifact, archive = planner.read_receipt(self.github, run)
                self.assertEqual(receipt, self.github.receipts[run_id])
                self.assertEqual((artifact["name"], archive), ("ci-required", self.github.archive(run_id)))
                with self.assertRaisesRegex(ValueError, "inconsistent|does not run every suite"):
                    planner.read_gate(self.github, run)
                with self.assertRaisesRegex(ValueError, "inconsistent|does not run every suite"):
                    planner.GitHubEvidence(self.github, self.root, self.main).passed_gate(self.head)
        self.github.add_run(20, self.head, self.tree, ["mobile"])
        self.github.receipts[20]["source_tree"] = "c" * 40
        with self.assertRaisesRegex(ValueError, "inconsistent"):
            planner.read_receipt(self.github, self.github.runs[20])
        with self.assertRaisesRegex(ValueError, "CI changed"):
            planner.read_receipt(self.github, dict(self.github.runs[11], updated_at="2026-10-28T00:00:00Z"))

    def test_a_failed_latest_check_is_not_rescued_by_an_older_pass(self):
        self.github.add_run(12, self.head, self.tree, ["mobile"], conclusion="failure")
        with self.assertRaisesRegex(ValueError, "not a pass"):
            self.evidence.passed_gate(self.head)

    def test_no_check_a_rerun_attempt_another_event_workflow_or_repository_fails(self):
        with self.assertRaisesRegex(ValueError, "no ci/required"):
            self.evidence.passed_gate("c" * 40)
        for patch in [dict(run_attempt=2), dict(event="workflow_dispatch"), dict(path=".github/workflows/other.yml"),
                      dict(repository=dict(full_name="someone/else")), dict(head_sha="d" * 40), dict(status="in_progress")]:
            with self.subTest(patch=patch):
                github = FakeGitHub(self.onto)
                github.add_run(11, self.head, self.tree, ["mobile"])
                original = github.api

                def api(path, original=original, patch=patch):
                    value = original(path)
                    return dict(value, **patch) if path == "actions/runs/11" else value
                github.api = api
                with self.assertRaises(ValueError):
                    planner.GitHubEvidence(github, self.root, self.main).passed_gate(self.head)

    def test_a_later_run_by_hand_neither_replaces_nor_stands_for_the_pull_requests_pass(self):
        for conclusion in ("success", "failure"):
            with self.subTest(conclusion=conclusion):
                self.github.add_run(12, self.head, self.tree, ["mobile"], event="workflow_dispatch",
                                    conclusion=conclusion, gate="ci/by-hand")
                self.assertEqual(self.evidence.passed_gate(self.head)["run_id"], 11)
        self.github.checks[self.head] = [c for c in self.github.checks[self.head] if c["name"] == "ci/by-hand"]
        with self.assertRaisesRegex(ValueError, "no ci/required"):
            self.evidence.passed_gate(self.head)

    def test_the_legacy_evidence_of_a_run_by_hand_reads_its_jobs_whatever_its_gate_is_called(self):
        # merge-pr's --run and record-ci-validation.py require the scope's jobs, never the gate by its name.
        run = dict(id=12, head_sha=self.head, run_attempt=1)
        jobs = [dict(id=index, name=name, run_id=12, head_sha=self.head, run_attempt=1, status="completed",
                     conclusion="success", steps=[])
                for index, name in enumerate(("plan", "process-checks", "ci/by-hand"))]
        planner.ci.check_jobs(run, jobs, "process")
        jobs[2]["conclusion"] = "failure"
        with self.assertRaisesRegex(ValueError, "did not pass: ci/by-hand"):
            planner.ci.check_jobs(run, jobs, "process")

    def test_a_check_from_another_app_or_commit_is_ignored(self):
        self.github.checks[self.head] = [dict(c, app=dict(slug="someone-else")) for c in self.github.checks[self.head]]
        with self.assertRaisesRegex(ValueError, "no ci/required"):
            self.evidence.passed_gate(self.head)

    def test_a_tampered_receipt_archive_fails(self):
        self.github.archive = lambda run_id: b"not the archive GitHub hashed"
        with self.assertRaises((ValueError, zipfile.BadZipFile)):
            self.evidence.passed_gate(self.head)

    def test_each_run_is_read_once_however_many_suites_it_stands_for(self):
        # The plan (60 s) and the merge helper (90 s) look up a run for each suite it stands for: one read of each.
        self.github.add_run(12, self.head, self.tree, ["mobile", "backend"])
        self.assertEqual(self.evidence.passed_gate(self.head)["run_id"], 12)
        for suite in ("mobile", "backend"):
            with self.subTest(suite=suite):
                self.assertEqual(self.evidence.ran(self.head, 12, 1, suite)["url"], "https://github.com/o/r/actions/runs/12")
        with self.assertRaisesRegex(ValueError, "did not run"):
            self.evidence.ran(self.head, 12, 1, "cli")
        for read in ("actions/runs/12/jobs?filter=latest", "actions/runs/12/artifacts", f"git/commits/{self.head}"):
            with self.subTest(read=read):
                self.assertEqual(self.github.reads.count(read), 1)

    def test_ran_requires_that_exact_run_to_have_run_the_suite(self):
        self.assertEqual(self.evidence.ran(self.head, 11, 1, "mobile"),
                         dict(tree=self.tree, url="https://github.com/o/r/actions/runs/11"))
        for args, reason in [((self.head, 11, 2, "mobile"), "attempt"), (("c" * 40, 11, 1, "mobile"), "another source"),
                             ((self.head, 11, 1, "backend"), "did not run")]:
            with self.subTest(args=args), self.assertRaisesRegex(ValueError, reason):
                self.evidence.ran(*args)
        record = dict(origin_sha="e" * 40, origin_tree="f" * 40, run_id=9, run_attempt=1,
                      run_url="https://github.com/o/r/actions/runs/9", reason="x")
        self.github.add_run(13, "c" * 40, self.tree, ["mobile"], reused={"mobile": record})
        with self.assertRaisesRegex(ValueError, "did not run"):
            self.evidence.ran("c" * 40, 13, 1, "mobile")


if __name__ == "__main__":
    unittest.main()
