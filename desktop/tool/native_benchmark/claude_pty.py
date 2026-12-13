#!/usr/bin/env python3
"""Claude Code's own share of a keystroke: the installed `claude` in a raw PTY, with no terminal on top.

A new /private/tmp/harness-claude-pty-NAME root holds everything: HOME, CLAUDE_CONFIG_DIR, TMPDIR and a synthetic
session. Claude Code runs under sandbox-exec, which refuses writes outside the root, every non-loopback connection,
the person's own ~/.claude and the Keychain tool. The API key is fake and Enter is never sent.

  measure: key in to first byte out, and to the redraw's end (the last byte before 25 ms of quiet or the next key).
  record:  the bytes Claude Code writes for keys 21-60, for the rig's Claude-like replay pane.
"""
import argparse
import base64
import fcntl
import json
import os
from pathlib import Path
import pty
import pwd
import re
import select
import signal
import socket
import struct
import subprocess
import sys
import termios
import time

import claude_session
from interaction_results import distribution

PREFIX = 'harness-claude-pty-'
QUIET_NS = 25_000_000
LAST_KEY_CAP_NS = 2_000_000_000
WARMUP_KEYS = 20
MEASURED_KEYS = 300
# Keys a second. No frame here to lock to, so the raw PTY keeps its 30 (the rig types at 27).
KEY_RATE = 30
RECORDED_KEYS = 40
RECORD_GEOMETRY = (80, 24)
RECORD_SESSION_LINES = 300
SEED = 5138
# The installed daemon's loopback port (the CLI's default; the Desktop's AppConfig.localCliBaseUrl).
INSTALLED_DAEMON_PORT = 18473
ANSI = re.compile(rb'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f]')
# A screen the preset should have skipped, by the words it shows (whitespace removed, lowercase).
SCREENS = (
    ('onboarding', ('choosethetextstyle', 'selectloginmethod', "let'sgetstarted")),
    ('trust', ('doyoutrustthefiles', 'trustthisfolder', 'doyoutrustthisfolder')),
    ('API-key', ('detectedacustomapikey', 'usethisapikey')),
)


def real_home():
    """The person's own home from the user database, never from HOME, which a caller may have moved."""
    return Path(pwd.getpwuid(os.getuid()).pw_dir)


def isolation_policy(root, home=None, daemon_port=INSTALLED_DAEMON_PORT):
    """connected_stack.mjs's isolation.sb, whose panes may run Claude Code: writes inside the root, loopback only
    but never the installed daemon's port, and whatever HOME says, never the person's ~/.harness (the daemon's
    credentials and socket) or ~/.claude, nor /usr/bin/security, through which Claude Code reads a sign-in from the
    Keychain. `home` is the user database's; a test passes a stand-in home and port."""
    def private(name):
        # The sandbox matches a rule against the path a lookup resolves to: a symlink in the rule matches nothing.
        return json.dumps(str((Path(home or real_home()) / name).resolve()))
    root = json.dumps(str(root))
    return (
        '(version 1)\n(allow default)\n(deny file-write*)\n'
        f'(allow file-write* (subpath {root}) (literal "/dev/null") (regex #"^/dev/(ptmx|ttys[0-9]+|tty|fd/[0-9]+)$"))\n'
        '(deny network-outbound)\n'
        f'(allow network-outbound (remote ip "localhost:*") (remote unix-socket (subpath {root})))\n'
        f'(deny network-outbound (remote ip "localhost:{daemon_port}"))\n'
        '(allow process-exec (with no-sandbox) (literal "/bin/ps"))\n'
        f'(deny file-read* file-write* (subpath {private(".claude")}) (literal {private(".claude.json")}) '
        f'(subpath {private(".harness")}))\n'
        '(deny process-exec (literal "/usr/bin/security"))\n'
    )


def screen_text(data):
    return ANSI.sub(b'', data).decode('utf-8', 'replace')


class ClaudePty:
    def __init__(self, pid, fd, root, session_id, seed, version):
        self.pid, self.fd, self.root, self.session_id, self.seed, self.version = \
            pid, fd, root, session_id, seed, version
        self._tail = b''
        self._closed = False

    @classmethod
    def start(cls, claude, root, *, cols, rows, session_lines, seed):
        root = Path(root)
        if (root.parent != Path('/private/tmp') or not root.name.startswith(PREFIX)
                or root.name == PREFIX):
            raise ValueError(f'The root must be a new /private/tmp/{PREFIX}NAME folder')
        if root.exists() or root.is_symlink():
            raise ValueError(f'{root} already exists; the root must be new')
        env = claude_session.claude_env(root)
        for name in ('HOME', 'CLAUDE_CONFIG_DIR'):
            if not Path(env[name]).is_relative_to(root) or Path(env[name]).is_relative_to(real_home()):
                raise RuntimeError(f'{name} must point inside the run root before Claude Code starts')
        root.mkdir(mode=0o700)
        config, work = Path(env['CLAUDE_CONFIG_DIR']), root / 'work'
        for folder in (config, Path(env['TMPDIR']), work):
            folder.mkdir(parents=True)
        policy = root / 'isolation.sb'
        policy.write_text(isolation_policy(root))
        command = ['/usr/bin/sandbox-exec', '-f', str(policy), str(claude)]
        answer = subprocess.run([*command, '--version'], env=env, cwd=work, capture_output=True, text=True,
                                timeout=60)
        version = re.match(r'(\d+\.\d+\.\d+)', answer.stdout.strip())
        if answer.returncode != 0 or not version:
            raise RuntimeError(f'Claude Code did not report its version (exit {answer.returncode})')
        version = version.group(1)
        session_id = claude_session.write_session(config, work, lines=session_lines, seed=seed, version=version)
        claude_session.preset_config(config, work, claude_session.DUMMY_API_KEY)
        pid, fd = pty.fork()
        if pid == 0:
            try:
                fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
                os.chdir(work)
                os.execve(command[0], [*command, '--resume', session_id], env)
            finally:
                os._exit(127)
        return cls(pid, fd, root, session_id, seed, version)

    def _read(self, deadline_ns):
        """(time, chunk, its screen text) or None at the deadline. Raises when Claude Code has exited or shows a
        screen the preset should have skipped."""
        timeout = max(0, deadline_ns - time.monotonic_ns()) / 1e9
        if not select.select([self.fd], [], [], timeout)[0]:
            return None
        try:
            chunk = os.read(self.fd, 65536)
        except OSError:
            chunk = b''
        if not chunk:
            raise RuntimeError(f'Claude Code exited before it was done{self._screen_hint()}')
        now = time.monotonic_ns()
        text = re.sub(r'\s', '', screen_text(self._tail + chunk)).lower()
        self._tail = (self._tail + chunk)[-512:]
        for name, words in SCREENS:
            if any(word in text for word in words):
                raise RuntimeError(f'Claude Code showed its {name} screen, which the preset should have skipped')
        return now, chunk, text

    def _screen_hint(self):
        text = ' '.join(screen_text(self._tail).split())[-300:]
        return f'; last screen text: {text!r}' if text else ''

    def wait_ready(self, timeout=60):
        """Ready = the session's last line (SEED END) drawn, then 1 s with no output.

        2.1.341 draws nothing for about 18 s: it retries its settings fetch, which the sandbox refuses, first."""
        deadline = time.monotonic_ns() + int(timeout * 1e9)
        marker, last = f'seedend{self.seed}', None
        while True:
            if last is not None and time.monotonic_ns() - last >= 1_000_000_000:
                return
            until = deadline if last is None else min(deadline, last + 1_000_000_000)
            if time.monotonic_ns() >= deadline:
                raise RuntimeError(f'Claude Code was not ready in {timeout} s{self._screen_hint()}')
            read = self._read(until)
            if read is None:
                continue
            if last is not None or marker in read[2]:
                last = read[0]

    def type_keys(self, text, rate=KEY_RATE, record=False):
        """One key every 1/rate s; per key its first byte and redraw end in microseconds from the send."""
        if not re.fullmatch(r'[a-z ]*', text):
            raise ValueError('Only lowercase letters and spaces are typed; never Enter')
        start, interval = time.monotonic_ns(), int(1e9 / rate)
        results, sent, chunks = [], None, []
        for index, key in enumerate(text):
            # A key's window runs to the next key's actual send. macOS wakes select late, and catching up on the
            # schedule must not cut a redraw short that would have fallen quiet: the next key waits for 25 ms of
            # quiet, by at most one more interval, so only a redraw still going then counts as truncated.
            scheduled = start + index * interval
            while sent is not None:
                quiet_at = (chunks[-1][0] if chunks else sent) + QUIET_NS
                due = min(max(scheduled, quiet_at), scheduled + interval)
                if time.monotonic_ns() >= due:
                    break
                read = self._read(due)
                if read is not None:
                    chunks.append(read[:2])
            os.write(self.fd, key.encode())
            now = time.monotonic_ns()
            if sent is not None:
                results.append(self._key_result(sent, now, chunks, record))
            sent, chunks = now, []
        if sent is None:
            return results
        cap = sent + LAST_KEY_CAP_NS
        while (now := time.monotonic_ns()) < cap and not (chunks and now >= chunks[-1][0] + QUIET_NS):
            read = self._read(min(cap, chunks[-1][0] + QUIET_NS) if chunks else cap)
            if read is not None:
                chunks.append(read[:2])
        results.append(self._key_result(sent, min(now, cap), chunks, record))
        return results

    @staticmethod
    def _key_result(sent, window_end, chunks, record):
        """window_end: the next key's send, or when the last key fell quiet or hit its cap."""
        if not chunks:
            result = {'firstByteUs': None, 'redrawEndUs': None, 'truncated': False}
        else:
            end, quiet = chunks[0][0], False
            for at, _ in chunks[1:]:
                if at - end > QUIET_NS:
                    quiet = True
                    break
                end = at
            truncated = not quiet and window_end - end < QUIET_NS
            result = {'firstByteUs': max(1, (chunks[0][0] - sent) // 1000), 'redrawEndUs': max(1, (end - sent) // 1000),
                      'truncated': truncated}
        if record:
            result['chunks'] = [chunk for _, chunk in chunks]
        return result

    def close(self):
        if self._closed:
            return
        self._closed = True
        try:
            os.kill(self.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        deadline = time.monotonic_ns() + 5_000_000_000
        try:
            # Output that never pauses must not hold the kill past the deadline.
            while time.monotonic_ns() < deadline and self._read(deadline) is not None:
                pass
            os.kill(self.pid, signal.SIGKILL)
        except (RuntimeError, ProcessLookupError):
            pass
        os.close(self.fd)
        os.waitpid(self.pid, 0)


def sanitizer(root, session_id):
    """Fixed placeholders for everything from this machine or this run, longest first."""
    pairs = [(str(root), 'RUN'), (str(root).replace('/private/tmp/', '/tmp/', 1), 'RUN'), (root.name, 'run'),
             (str(real_home()), '~'), (session_id, 'SESSION'), (pwd.getpwuid(os.getuid()).pw_name, 'user'),
             (socket.gethostname(), 'host'), (socket.gethostname().split('.')[0], 'host')]
    pairs = sorted(((old.encode(), new.encode()) for old, new in pairs if len(old) >= 3), key=lambda p: -len(p[0]))

    def clean(data):
        for old, new in pairs:
            data = data.replace(old, new)
        return data
    return clean


def recorded_chunks(chunks, clean):
    """A key's chunks as recorded, or one cleaned chunk when something had to be replaced across them."""
    joined = b''.join(chunks)
    cleaned = clean(joined)
    return [base64.b64encode(chunk).decode() for chunk in (chunks if cleaned == joined else [cleaned])]


def measure(args):
    session = ClaudePty.start(args.claude, args.root, cols=args.cols, rows=args.rows,
                              session_lines=args.session_lines, seed=SEED)
    try:
        session.wait_ready()
        keys = session.type_keys(claude_session.key_stream(WARMUP_KEYS + MEASURED_KEYS, SEED),
                                 rate=KEY_RATE)[WARMUP_KEYS:]
    finally:
        session.close()
    answered = [key for key in keys if key['firstByteUs'] is not None]
    return {
        'schema': 1, 'kind': 'claude_code_raw_pty', 'claudeVersion': session.version,
        'cols': args.cols, 'rows': args.rows, 'sessionLines': args.session_lines, 'keys': len(keys),
        'rate': KEY_RATE, 'unanswered': len(keys) - len(answered),
        'truncated': sum(key['truncated'] for key in answered),
        'firstByteUs': distribution([key['firstByteUs'] for key in answered]),
        'redrawEndUs': distribution([key['redrawEndUs'] for key in answered]),
    }


def record(args):
    cols, rows = RECORD_GEOMETRY
    session = ClaudePty.start(args.claude, args.root, cols=cols, rows=rows, session_lines=RECORD_SESSION_LINES,
                              seed=SEED)
    try:
        session.wait_ready()
        keys = session.type_keys(claude_session.key_stream(WARMUP_KEYS + RECORDED_KEYS, SEED), record=True)
    finally:
        session.close()
    keys = keys[WARMUP_KEYS:]
    if not all(key['chunks'] for key in keys):
        raise RuntimeError('A recorded key drew nothing; record again')
    clean = sanitizer(Path(args.root), session.session_id)
    return {'schema': 1, 'claudeVersion': session.version, 'cols': cols, 'rows': rows,
            'keys': [{'chunks': recorded_chunks(key['chunks'], clean)} for key in keys]}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('measure', 'record'):
        command = commands.add_parser(name)
        command.add_argument('--claude', type=Path, required=True)
        command.add_argument('--root', type=Path, required=True)
        command.add_argument('--out', type=Path, required=True)
    commands.choices['measure'].add_argument('--cols', type=int, required=True)
    commands.choices['measure'].add_argument('--rows', type=int, required=True)
    commands.choices['measure'].add_argument('--session-lines', type=int, required=True)
    args = parser.parse_args()
    result = measure(args) if args.command == 'measure' else record(args)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=1 if args.command == 'measure' else None) + '\n')


if __name__ == '__main__':
    sys.exit(main())
