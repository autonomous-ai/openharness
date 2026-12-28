"""Every workflow job that checks out only part of the repository (sparse-checkout) holds every repository file its
steps load: the scripts its run steps start, and what those source, import or start in turn. A file left out stops the
job at "No such file" (#5421: upload-desktop.sh sources cli/scripts/lib/gcs.sh and runs scripts/gcs_manifest.py, which
the macOS release jobs did not check out). The workflows and scripts are read as text, and none of them runs; the test
runs `git ls-files` for the tracked paths, and loads scripts/record-ci-validation.py for process-checks' checkout list.
Every file the walk reaches must be in the checkout it runs in, process-checks' sparse one included
(SOURCE_INPUTS["process"]).

A path is written "@/<repository path>" once it is resolved, so a load from a variable reads the same as one from a
literal path."""
import importlib.util
from pathlib import Path
import posixpath
import re
import subprocess
import unittest

from test_desktop_release_workflow import code, jobs

ROOT = Path(__file__).resolve().parents[2]
EXTENSION = r"\.(?:sh|py|mjs|cjs|js|ps1)(?!\w)"
# A script started by path: the interpreter, its options, then the path.
STARTED = re.compile(r"(?m)(?:^|[\s;&|(`])(?:bash|sh|zsh|source|\.|python3?|node|pwsh|-File)\s+"
                     rf"""(?:-[\w-]+(?:=\S*)?\s+)*["']?([\w.][\w./-]*{EXTENSION})""")
SCRIPT_DIR = r'\$\(dirname "(?:\$\{BASH_SOURCE\[0\]\}|\$BASH_SOURCE|\$0)"\)'
# Loads a script makes through a path it builds from a parameter, which no reading of its text resolves.
BUILT = {
    # module(name, filename): DESKTOP.parent / "scripts" / filename; build(..., desktop, ...): desktop / "scripts/...".
    "desktop/scripts/build-macos-variants.py": ("scripts/validate-change.py", "scripts/verify-desktop-release.py",
                                                "desktop/scripts/publish-macos-variant.sh",
                                                "desktop/scripts/upload-desktop.sh"),
}
# Loads on a branch only some jobs take, which a reading of the text cannot tell: (script, what it loads) -> those jobs.
BRANCHES = {
    # Only its full setup on Linux; sign-linux and check-windows run `minisign`, tauri-cli-windows `tauri-cli`.
    ("device-app/scripts/release-setup.sh", "scripts/apt-install.sh"): {"release-device.yml:build-linux"},
    # Only `publish` uploads the installer; the build jobs run `ref` and `sums`.
    ("device-app/scripts/device-manifest.py", "website/scripts/device-install.sh"): {"release-device.yml:publish"},
    # Only --wait, a person's own release; desktop-internal-build.yml's prepare runs --dry-run.
    ("desktop/scripts/release-desktop.sh", "scripts/watch-desktop-release.py"): set(),
}


def evidence_inputs():
    spec = importlib.util.spec_from_file_location("ci_evidence", ROOT / "scripts/record-ci-validation.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.SOURCE_INPUTS


# A checkout whose list a step works out: process-checks checks out what the head's SOURCE_INPUTS["process"] declares.
DERIVED = {"ci.yml:process-checks": lambda: ["/" + path for path in evidence_inputs()["process"]]}


def repo(text):
    """The repository path an "@/..." names; None when it leaves the repository."""
    path = posixpath.normpath(text)
    return path[2:] if path.startswith("@/") else None


def expand(text, here, known):
    """Shell or PowerShell text with each path built from the script's folder or from a known variable resolved."""
    text = re.sub(r"(?<=[\w.])\\(?=[\w.])", "/", text)  # PowerShell's cli\scripts\x.ps1
    text = re.sub(r"\(Join-Path \$PSScriptRoot '([^']+)'\)", lambda match: f"{here}/{match[1]}", text)
    text = re.sub(rf'\$\(cd "{SCRIPT_DIR}([\w./-]*)" && pwd\)', lambda match: here + match[1], text)
    text = re.sub(SCRIPT_DIR, here, text)
    text = re.sub(r'\$\(dirname "\$\{?(\w+)\}?"\)',
                  lambda match: known[match[1]] + "/.." if match[1] in known else match[0], text)
    return re.sub(r"\$\{?(\w+)\}?", lambda match: known.get(match[1], match[0]), text)


def shell_loads(text, here, known, cwd=None):
    """What shell or PowerShell text loads: every resolved path to a script, and with cwd (a run step's), every script
    an interpreter starts by a relative path. A script's own relative paths are its caller's, so they are not read."""
    known, lines = dict(known), []
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        line = expand(line, here, known)
        assigned = re.match(r'\s*(?:local |export |readonly )?(\w+)="?(@/[\w./-]*)"?\s*(?:#.*)?$', line)
        if assigned:
            known[assigned[1]] = assigned[2]
        lines.append(line)
    text = "\n".join(lines)
    found = set(re.findall(rf"@/[\w./-]*{EXTENSION}", text))
    if cwd:
        found |= {f"{cwd}/{path}" for path in STARTED.findall(text)}
    return found


def python_loads(text, here):
    """The modules and scripts Python text names by a path from its own file, its siblings, or a constant set to one."""
    text = code(text)
    text = re.sub(r"Path\(__file__\)(?:\.resolve\(\))?\.parents\[(\d+)\]", lambda match: here + "/.." * int(match[1]),
                  text)
    text = re.sub(r"Path\(__file__\)(?:\.resolve\(\))?((?:\.parent)+)",
                  lambda match: here + "/.." * (match[1].count(".parent") - 1), text)
    text = re.sub(r"os\.path\.dirname\(os\.path\.(?:real|abs)path\(__file__\)\)", here, text)
    text = re.sub(r"""\.with_name\(['"]([\w.-]+)['"]\)""", lambda match: f" {here}/{match[1]} ", text)
    text = re.sub(r"""\bsibling\(['"]([\w-]+)['"]\)""", lambda match: f" {here}/{match[1]}.py ", text)
    for _ in range(2):  # a constant built from another
        while True:
            joined = re.sub(r"""(@/[\w./-]*)\s*/\s*['"]([\w./-]+)['"]""", r"\1/\2", text)
            joined = re.sub(r"(@/[\w./-]*)\.parent\b", r"\1/..", joined)
            joined = re.sub(r"""os\.path\.join\(\s*(@/[\w./-]*),\s*['"]([\w./-]+)['"]\s*\)""", r"\1/\2", joined)
            if joined == text:
                break
            text = joined
        for name, path in re.findall(r"(?m)^([A-Z][A-Z0-9_]*) = (@/[\w./-]*)\s*$", text):
            text = re.sub(rf"\b{name}\b", path, text)
    found = set(re.findall(rf"@/[\w./-]*{EXTENSION}", text))
    # A module beside the script, imported the plain way; `import a, b as c` loads each name.
    names = re.findall(r"(?m)^\s*from (\w+)", text)
    names += [part.split()[0] for listed in re.findall(r"(?m)^\s*import ([\w ,]+)", text)
              for part in listed.split(",") if part.strip()]
    return found | {f"{here}/{name}.py" for name in names}


def loads(path, text=None):
    """The repository paths a file loads, as it is written (not yet checked to be tracked)."""
    text = (ROOT / path).read_text(encoding="utf-8", errors="replace") if text is None else text
    here = "@/" + (posixpath.dirname(path) or ".")
    if path.endswith(".py"):
        found = python_loads(text, here)
    elif path.endswith((".mjs", ".cjs", ".js")):
        found = {f"{here}/{name}" for name in re.findall(
            r"""(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\(\s*)['"](\.{1,2}/[^'"]+)['"]""", text)}
    elif path.endswith((".sh", ".ps1")):
        found = shell_loads(text, here, {"PSScriptRoot": here})
    else:
        found = set()
    return {repo(found_path) for found_path in found} - {None} | set(BUILT.get(path, ()))


def value(block, key, indent):
    """A key's one-line value at indent in a YAML block, or its block's lines; None without the key."""
    match = re.search(rf"(?m)^ {{{indent}}}{re.escape(key)}:[ \t]*(.*)\n((?:(?: {{{indent + 1},}}.*)?\n)*)", block)
    if match is None:
        return None
    return match[2] if not match[1] or match[1].startswith(("|", ">")) else match[1].strip()


def steps(text, indent):
    """The steps under a steps: key at indent, each with its "- " made spaces: their keys are at indent + 4."""
    found = re.search(rf"(?m)^ {{{indent}}}steps:\n", text)
    if found is None:
        return []
    chunks = re.split(rf"(?m)^(?= {{{indent + 2}}}- )", text[found.end():])
    return [chunk.replace("- ", "  ", 1) for chunk in chunks if chunk.lstrip().startswith("- ")]


def variables(block):
    """The env entries a resolved path is set to."""
    return dict(re.findall(r"""(?m)^\s+(\w+):[ \t]*['"]?(@/[\w./-]*)['"]?\s*$""", block or ""))


def step_loads(text, indent, cwd, known):
    """What the run steps of a job or an action load, and the local actions they use with what those load."""
    found = set()
    for step in steps(text, indent):
        keys = indent + 4
        uses = value(step, "uses", keys) or ""
        if uses.startswith("./"):
            action = posixpath.normpath(uses[2:])
            found.add(f"@/{action}/action.yml")
            body = code((ROOT / action / "action.yml").read_text())
            found |= step_loads(body.replace("${{ github.action_path }}", f"@/{action}"), 2, "@/.", {})
        run = value(step, "run", keys)
        if run is None:
            continue
        folder = value(step, "working-directory", keys)
        here = cwd if folder is None else None if "${{" in folder else f"@/{folder}"
        env = {**known, "GITHUB_WORKSPACE": "@/.", **({"PWD": here} if here else {}),
               **variables(value(step, "env", keys))}
        found |= shell_loads(run, here or "@/.", env, here)
    return found


def job_loads(name, job):
    """Every tracked file the job ("workflow:job") loads through its steps, transitively: {path: what loads it}."""
    job = job.replace("${{ github.workspace }}", "@/.")
    header = job.split("\n    steps:\n", 1)[0]
    folder = re.search(r"(?m)^    defaults:\n      run:\n        working-directory: (.+)$", header)
    cwd = f"@/{folder[1].strip()}" if folder else "@/."
    started = step_loads(job, 4, cwd, variables(value(header, "env", 4)))
    found = {path: "the job" for path in {repo(path) for path in started} - {None} if path in TRACKED}
    pending = list(found)
    while pending:
        path = pending.pop()
        if not (ROOT / path).is_file():
            # process-checks runs this in its sparse checkout: a skipped file would leave its loads unchecked there.
            raise AssertionError(f"{name} loads {path} (through {found[path]}), which this checkout lacks: add it to "
                                 'SOURCE_INPUTS["process"] in scripts/record-ci-validation.py')
        for loaded in sorted(loads(path) & TRACKED - set(found)):
            if name not in BRANCHES.get((path, loaded), {name}):
                continue
            found[loaded] = path
            pending.append(loaded)
    return found


def checkout(workflow, name, job):
    """The patterns the job's own checkout (this repository, at the workspace's root) lists; None for the whole tree."""
    for step in steps(job, 4):
        if not (value(step, "uses", 8) or "").startswith("actions/checkout@"):
            continue
        options = value(step, "with", 8) or ""
        if value(options, "repository", 10) or value(options, "path", 10):
            continue
        listed = value(options, "sparse-checkout", 10)
        if listed is None:
            return None
        if "${{" in listed:
            return DERIVED[f"{workflow}:{name}"]()
        return [line.split(" #")[0].strip() for line in listed.splitlines() if line.strip()]
    return None


def covered(path, patterns):
    return any(path == pattern.strip("/") or path.startswith(pattern.strip("/") + "/") for pattern in patterns)


def sparse_jobs():
    """{"workflow:job": (its checkout's patterns, the job's text)} for every job that checks out part of the tree."""
    found = {}
    for workflow in sorted((ROOT / ".github/workflows").glob("*.y*ml")):
        for name, job in jobs(workflow.read_text()).items():
            patterns = checkout(workflow.name, name, job)
            if patterns is not None:
                found[f"{workflow.name}:{name}"] = (patterns, job)
    return found


# What git tracks, also where the checkout is sparse: a load is a repository file's whether or not this checkout has it.
TRACKED = frozenset(path for path in subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True,
                                                    check=True, timeout=60).stdout.decode().split("\0") if path)


class SparseCheckoutTests(unittest.TestCase):
    def test_every_sparse_checkout_holds_what_its_steps_load(self):
        missing = []
        for job, (patterns, text) in sparse_jobs().items():
            for path, via in sorted(job_loads(job, text).items()):
                if not covered(path, patterns):
                    missing.append(f"{job}: {path}, loaded by {via}, is not in its checkout")
        self.assertEqual(missing, [], "\n" + "\n".join(missing))

    def test_the_walk_reaches_what_the_macos_publish_loads(self):
        # The walk itself is checked: a pattern that stopped resolving would find nothing missing.
        listed = sparse_jobs()
        signing = {".github/actions/macos-signing/action.yml"}
        for job, beside in (("release-desktop.yml:sign-macos", signing), ("release-desktop.yml:upload-macos", set()),
                            ("desktop-internal-build.yml:build-macos", signing)):
            with self.subTest(job=job):
                self.assertLessEqual({"desktop/scripts/build-macos-variants.py", "desktop/scripts/upload-desktop.sh",
                                      "scripts/gcs_manifest.py", "scripts/gcs_put_once.py", "cli/scripts/lib/gcs.sh"} | beside,
                                     set(job_loads(job, listed[job][1])))

    def test_each_entry_of_the_tables_is_still_live(self):
        for path, loaded in BUILT.items():
            text = (ROOT / path).read_text()
            for name in loaded:
                with self.subTest(path=path, loaded=name):
                    self.assertIn(posixpath.basename(name), text)
        listed = sparse_jobs()
        for (path, loaded), taken in BRANCHES.items():
            with self.subTest(path=path, loaded=loaded):
                self.assertLessEqual(taken, set(listed))
                self.assertIn(loaded, loads(path))


class LoadsTests(unittest.TestCase):
    def test_a_shell_script_loads_through_its_folder_and_its_variables(self):
        text = ('APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # desktop/\n'
                'here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"\n'
                'app="$(dirname "$here")"\n'
                'PUT="$APP_DIR/../scripts/a.py"\n'
                'source "$APP_DIR/../cli/b.sh"\n'
                'bash "$(dirname "$app")/c.sh" x\n'
                'python3 -I "$PUT" y\n'
                '# python3 "$APP_DIR/commented.py"\n'
                'bash relative.sh\n')
        self.assertEqual(loads("desktop/scripts/x.sh", text), {"scripts/a.py", "cli/b.sh", "c.sh"})

    def test_python_follows_its_file_siblings_and_constants(self):
        text = ('import os, gcs_put_once, json as other\n'
                'ROOT = Path(__file__).resolve().parents[1]\n'
                'A = ROOT / "scripts/a.py"\n'
                'B = Path(__file__).with_name("b.py")\n'
                'C = sibling("c-d")\n'
                'D = Path(__file__).resolve().parents[1] / "web" / "e.sh"\n'
                'E = os.path.join(os.path.dirname(os.path.realpath(__file__)),\n    "f.py")\n')
        self.assertEqual(loads("scripts/x.py", text) & {"scripts/gcs_put_once.py", "scripts/a.py", "scripts/b.py",
                                                         "scripts/c-d.py", "web/e.sh", "scripts/f.py"},
                         {"scripts/gcs_put_once.py", "scripts/a.py", "scripts/b.py", "scripts/c-d.py", "web/e.sh",
                          "scripts/f.py"})

    def test_a_run_step_starts_scripts_from_its_folder(self):
        job = ("    defaults:\n      run:\n        working-directory: desktop\n    steps:\n"
               "      - run: bash ../scripts/a.sh\n"
               "      - working-directory: pty\n        run: |\n          python3 -I tool/b.py\n"
               "      - shell: pwsh\n        run: powershell.exe -File cli\\scripts\\c.ps1\n"
               "      - env:\n          WHERE: ${{ github.workspace }}/x\n        run: node \"$WHERE/d.mjs\"\n")
        header = job.split("\n    steps:\n", 1)[0]
        self.assertIn("working-directory: desktop", header)
        found = {repo(path) for path in step_loads(job.replace("${{ github.workspace }}", "@/."), 4, "@/desktop", {})}
        self.assertEqual(found, {"scripts/a.sh", "pty/tool/b.py", "desktop/cli/scripts/c.ps1", "x/d.mjs"})


if __name__ == "__main__":
    unittest.main()
