"""The planner tests' throwaway git repositories (#5427): made with git's own background jobs off, each git call bounded
and blind to the developer's global and system config.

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


def git(root, *args, input=None):
    """git in root, bounded, without the global or system config: its output, stripped."""
    env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    return subprocess.run(["git", *args], cwd=root, env=env, input=input, capture_output=True, text=True, check=True,
                          timeout=TIMEOUT).stdout.strip()


def init(root):
    """A new repository in root, on main."""
    git(root, "init", "-q", "-b", "main")
    quiet(root)


def quiet(root):
    """Turns the repository's background jobs off: a clone's before its first checkout or fetch."""
    with open(Path(root, ".git", "config"), "a", encoding="utf-8") as config:
        config.write(CONFIG)
