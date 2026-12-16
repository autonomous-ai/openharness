"""Tie a firmware publish to its build dry run (#5524): the publish sends only the bytes the dry run showed.

The one helper both release tools use: the round dial's scripts/upload-firmware.sh and the Pro's, which serves the Pro
and the Max. Builds are reproducible (CONFIG_APP_REPRODUCIBLE_BUILD), so a rebuild of one commit gives one image. A
build dry run records what it built; the publish rebuilds and sends its image only when that record is of the same
board, version and commit, made since HEAD last moved, and names the same sha256. No flag skips it.

    dry_run_record.py lock BOARD PID                 take BOARD's release lock for the tool's process PID
    dry_run_record.py unlock BOARD PID               give it back, only when PID holds it
    dry_run_record.py idf DIR                        refuse a build with any ESP-IDF but 5.5.4 at DIR
    dry_run_record.py clean                          refuse while git status shows a change
    dry_run_record.py built [FILE]                   the same after the build, FILE (one the tool changes for it) aside
    dry_run_record.py write BOARD PID X.Y.Z SHA256   record a build dry run, under PID's lock
    dry_run_record.py check BOARD X.Y.Z SHA256       refuse unless the publish's build matches the record

The record is per user and outside git: $XDG_STATE_HOME/harness/firmware-dryrun/BOARD.json (~/.local/state when
XDG_STATE_HOME is unset), {board, version, commit, sha256, at}, written to a temp file and renamed into place. The
lock is the folder BOARD.lock beside it, made with mkdir and holding the tool's pid. A dry run that builds and a
publish of one board take it first, before the clean tree check and the build, and hold it to their exit, so a record
is never written while another run of that board builds or publishes. The lock notes HEAD and the time it was taken,
and the record keeps those: a commit or checkout during the build makes a record the publish refuses. The tree is
checked clean again after the build: an edit made while it built, then restored, leaves no reflog entry, so only that
check keeps its image out of a record. A lock whose process is gone is taken over. The repository is the one this file
is in, the tools' own checkout.
"""
import datetime
import json
import os
import re
import subprocess
import sys
import tempfile
import time

BOARDS = ('circle', 'pro', 'max')
IDF = '5.5.4'
REPO = os.path.dirname(os.path.realpath(__file__))
AGAIN = 'Run a build dry run first (--dry-run, without --no-build), then publish.'


def refuse(why):
    sys.exit('refused: ' + why)


def folder():
    state = os.environ.get('XDG_STATE_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'state')
    return os.path.join(state, 'harness', 'firmware-dryrun')


def git(*args, need=True):
    r = subprocess.run(['git', '-C', REPO, *args], capture_output=True, text=True)
    if r.returncode and need:
        refuse(f"git {' '.join(args)} failed in {REPO}: {r.stderr.strip()}")
    return r.stdout if r.returncode == 0 else ''


def checkout_time():
    """When HEAD last moved here: its newest reflog entry (checkout, commit, reset, pull), in seconds.

    `%gd` with --date=unix is the entry's own time (HEAD@{1734567890}); `%ct` would be the commit's, which an old
    commit checked out today still carries. A checkout with no reflog (core.logAllRefUpdates off) falls back to the
    commit's time, the earliest HEAD could have been checked out.
    """
    entry = git('log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD', need=False).strip()
    m = re.fullmatch(r'HEAD@\{(\d+)\}', entry)
    return int(m[1]) if m else int(git('log', '-1', '--format=%ct', 'HEAD'))


def stamp(seconds):
    return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def lock_path(board):
    return os.path.join(folder(), board + '.lock')


def holder_of(path):
    """The pid in the lock folder PATH, None when it has none yet (a run is starting) or it cannot be read."""
    try:
        with open(os.path.join(path, 'pid')) as f:
            return int(f.read())
    except (OSError, ValueError):
        return None


def remove_lock(path):
    for name in ('start', 'pid'):
        try:
            os.remove(os.path.join(path, name))
        except FileNotFoundError:
            pass
    os.rmdir(path)


def lock(board, pid):
    """Takes BOARD's lock for PID, noting HEAD and the time: what a dry run's record keeps, taken before the build."""
    path = lock_path(board)
    # Read before the folder is made: a git that fails leaves no lock behind.
    start = {'commit': git('rev-parse', 'HEAD').strip(), 'at': int(time.time())}
    os.makedirs(folder(), mode=0o700, exist_ok=True)
    for _ in range(2):
        try:
            os.mkdir(path)
        except FileExistsError:
            holder = holder_of(path)
            if holder is None:
                refuse(f'another release of {board} is starting ({path}). If none is, remove that folder.')
            if alive(holder):
                refuse(f'another release of {board} is running (pid {holder}; lock {path}). '
                       'If no release is running, remove that folder.')
            # Its process is gone: moved aside in one step, so of two runs taking it over only one does.
            gone = f'{path}.gone.{pid}'
            try:
                os.rename(path, gone)
            except OSError:
                continue
            # What was moved must be the dead holder's: another run may have taken it over between the read and the
            # rename. Then it is theirs, and goes back.
            if holder_of(gone) != holder:
                try:
                    os.rename(gone, path)
                except OSError:
                    # A third run made the lock meanwhile: the taken-over one stays aside, named for a person to clear.
                    refuse(f'another release of {board} took its lock over meanwhile, and that lock could not be put '
                           f'back: it is at {gone}. If no release of {board} is running, remove {gone} and {path}.')
                refuse(f'another release of {board} is running (lock {path}).')
            try:
                remove_lock(gone)
            except OSError:
                pass
            continue
        with open(os.path.join(path, 'start'), 'w') as f:
            json.dump(start, f)
        with open(os.path.join(path, 'pid'), 'w') as f:
            f.write(str(pid))
        return
    refuse(f'cannot take the release lock {path}.')


def unlock(board, pid):
    path = lock_path(board)
    if holder_of(path) != pid:
        return
    try:
        remove_lock(path)
    except OSError:
        pass


def idf(path):
    """Refuses a build with any ESP-IDF but IDF at PATH: one commit builds one image only with one toolchain.

    The version is IDF's own tools/cmake/version.cmake, which a git checkout and a release archive of it both hold, read
    offline; `git describe` needs the tags, and version.txt is in the archives only.
    """
    if not os.path.isfile(os.path.join(path, 'export.sh')):
        refuse(f'no ESP-IDF {IDF} at {path}: {path}/export.sh is missing. Install it there (or set IDF_DIR), or pass '
               '--no-build.')
    cmake = os.path.join(path, 'tools', 'cmake', 'version.cmake')
    try:
        with open(cmake) as f:
            text = f.read()
    except OSError:
        text = ''
    parts = [re.search(rf'^\s*set\(IDF_VERSION_{part}\s+([0-9]+)\s*\)', text, re.M)
             for part in ('MAJOR', 'MINOR', 'PATCH')]
    if not all(parts):
        refuse(f'no ESP-IDF version in {cmake}. Install ESP-IDF {IDF} at {path} (or set IDF_DIR), or pass --no-build.')
    found = '.'.join(m[1] for m in parts)
    if found != IDF:
        refuse(f'the ESP-IDF at {path} is {found}, not {IDF}. One commit builds one image only with one toolchain: '
               f'install {IDF} there (or set IDF_DIR), or pass --no-build.')


def changes(spare=None):
    """git status's changes, as '<n> uncommitted change(s) (<the first five>)', or '' with none; SPARE's aside."""
    changed = git('status', '--porcelain').splitlines()
    if spare:
        # Porcelain paths are from the repository's top, whatever the folder git runs in.
        top = os.path.realpath(git('rev-parse', '--show-toplevel').strip())
        spare = os.path.relpath(os.path.realpath(spare), top)
        changed = [line for line in changed if line[3:] != spare]
    if not changed:
        return ''
    first = ', '.join(line[3:] for line in changed[:5])
    return f'{len(changed)} uncommitted change(s) ({first}{", ..." if len(changed) > 5 else ""})'


def clean():
    changed = changes()
    if changed:
        refuse(f'the tree has {changed}. Commit or stash them, then dry-run and publish.')


def built(spare=None):
    """The clean tree check again, after the build: a file edited while it built may be in the image, which then is no
    commit's build, and a restore after it leaves no reflog entry for the publish's check to see. SPARE is a file the
    tool itself changes for the build (the dial's version.txt)."""
    changed = changes(spare)
    if changed:
        refuse(f'the tree changed during the build: it has {changed}, which the image may hold; nothing is recorded '
               'or published. Commit or stash them, then dry-run and publish.')


def write(board, pid, version, sha256):
    """Records the build dry run PID made under its lock: the commit and time are the lock's, from before the build."""
    path = lock_path(board)
    try:
        if holder_of(path) != pid:
            raise OSError('held by another pid')
        with open(os.path.join(path, 'start')) as f:
            start = json.load(f)
        commit, at = start['commit'], start['at']
    except (OSError, ValueError, KeyError, TypeError):
        refuse(f'this run does not hold the release lock {path}; nothing is recorded.')
    record = {'board': board, 'version': version, 'commit': commit, 'sha256': sha256, 'at': at}
    os.makedirs(folder(), mode=0o700, exist_ok=True)
    path = os.path.join(folder(), board + '.json')
    fd, tmp = tempfile.mkstemp(prefix=board + '.', suffix='.tmp', dir=folder())
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(record, f)
            f.write('\n')
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise
    print(f'>> recorded this dry run for the publish: {board} {version} at {record["commit"][:12]}, '
          f'sha256={sha256} ({path})')


def check(board, version, sha256):
    path = os.path.join(folder(), board + '.json')
    try:
        with open(path) as f:
            record = json.load(f)
        if not isinstance(record, dict):
            raise ValueError('not an object')
        got = {k: record[k] for k in ('board', 'version', 'commit', 'sha256', 'at')}
        if not isinstance(got['at'], int):
            raise ValueError('at is not a number')
    except FileNotFoundError:
        refuse(f'no build dry run of {board} is recorded ({path}). {AGAIN}')
    except (OSError, ValueError, KeyError) as e:
        refuse(f'the dry run record {path} cannot be read ({type(e).__name__}: {e}). {AGAIN}')
    commit = git('rev-parse', 'HEAD').strip()
    if (got['board'], got['version'], got['commit']) != (board, version, commit):
        refuse(f"the recorded build dry run is {got['board']} {got['version']} at commit {str(got['commit'])[:12]}; "
               f'this publish is {board} {version} at commit {commit[:12]}. {AGAIN}')
    moved = checkout_time()
    if got['at'] < moved:
        refuse(f"the build dry run of {board} {version} was recorded at {stamp(got['at'])}, before HEAD last moved "
               f'({stamp(moved)}). {AGAIN}')
    if got['sha256'] != sha256:
        refuse(f"the build changed since the dry run: this build's sha256 is {sha256}, the dry run's was "
               f"{got['sha256']}. Dry-run again (--dry-run), then publish.")
    print(f'>> matches the build dry run recorded at {stamp(got["at"])}: sha256={sha256}')


def main(argv):
    usage = ('usage: dry_run_record.py lock|unlock BOARD PID | idf DIR | clean | built [FILE] '
             '| write BOARD PID X.Y.Z SHA256 | check BOARD X.Y.Z SHA256')
    command, rest = (argv[0], argv[1:]) if argv else ('', [])
    if command == 'idf' and len(rest) == 1:
        return idf(rest[0])
    if command == 'clean' and not rest:
        return clean()
    if command == 'built' and len(rest) <= 1:
        return built(*rest)
    if not rest or rest[0] not in BOARDS:
        sys.exit(usage)
    board, rest = rest[0], rest[1:]
    if command in ('lock', 'unlock') and len(rest) == 1 and rest[0].isdigit():
        return (lock if command == 'lock' else unlock)(board, int(rest[0]))
    # write takes the pid whose lock it records under; both end in the version and the image's sha256.
    pid = []
    if command == 'write' and len(rest) == 3 and rest[0].isdigit():
        pid, rest = [int(rest[0])], rest[1:]
    if (command == 'check' or pid) and len(rest) == 2 and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', rest[0]) \
            and re.fullmatch(r'[0-9a-f]{64}', rest[1]):
        return (write if pid else check)(board, *pid, *rest)
    sys.exit(usage)


if __name__ == '__main__':
    main(sys.argv[1:])
