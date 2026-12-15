"""The planner tests' throwaway git repositories (#5427): made with git's own background jobs off, each git call bounded
and blind to the developer's global and system config and to any repository or config their environment names.

git commit, merge and fetch start `git maintenance run --auto --detach`, which forks away from them; past 100 loose
objects it repacks, writing .git/objects and recreating .git/info after the call returned, and a TemporaryDirectory
cleanup that meets it fails with `.git` not empty. The repository's own config turns those jobs off for every git that
runs in it: the fixtures', the planner's and a check's the tests start."""
import os
from pathlib import Path
import subprocess

# A hung git fails its test rather than hold the suite.
TIMEOUT = 60
# git's background jobs off: automatic gc and maintenance, their detaching and the file system monitor's daemon; and
# the commits' author, which no global config gives.
CONFIG = ("[gc]\n\tauto = 0\n\tautoDetach = false\n[maintenance]\n\tauto = false\n[core]\n\tfsmonitor = false\n"
          "[user]\n\tname = Fixture\n\temail = fixture@example.test\n")
# The variables that point git at another repository (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY,
# GIT_COMMON_DIR and the rest): a builder's exported GIT_WORK_TREE would have a fixture's reset --hard or clean reach
# their checkout. Asked of git once, not listed here, so a name a newer git adds is dropped too.
REPOSITORY_VARIABLES = frozenset(subprocess.run(["git", "rev-parse", "--local-env-vars"], capture_output=True, text=True,
                                                check=True, timeout=TIMEOUT).stdout.split())


class GitFailed(subprocess.CalledProcessError):
    """A failed git call, with what git said: its exit status alone names no cause."""

    def __str__(self):
        return f"{super().__str__()} {self.stderr.strip()}"


def git(root, *args, stdin=None, env=None):
    """git in root, bounded, without the global or system config, any GIT_CONFIG_* config or a repository the
    environment names; env adds the call's own variables. Its output, less the trailing newline: `-z` output keeps its
    NULs and every path whole."""
    inherited = {name: value for name, value in os.environ.items()
                 if name not in REPOSITORY_VARIABLES and not name.startswith("GIT_CONFIG_")}
    done = subprocess.run(["git", *args], cwd=root, input=stdin, capture_output=True, text=True, timeout=TIMEOUT,
                          env={**inherited, **(env or {}), "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"})
    if done.returncode:
        raise GitFailed(done.returncode, done.args, done.stdout, done.stderr)
    return done.stdout.rstrip("\n")


def init(root):
    """A new repository in root, on main."""
    git(root, "init", "-q", "-b", "main")
    quiet(root)


def clone(source, target, *options):
    """A clone of source at target, its background jobs off before git runs in it again; a clone that should fetch
    nothing before that (a blobless one's checkout fetches) takes --no-checkout."""
    git(Path(target).parent, "clone", "-q", *options, str(source), str(target))
    quiet(target)


def quiet(root):
    """Turns the repository's background jobs off and gives its commits an author; a bare one's config is root's own."""
    folder = Path(root, ".git") if Path(root, ".git").is_dir() else Path(root)
    with open(folder / "config", "a", encoding="utf-8") as config:
        config.write(CONFIG)
