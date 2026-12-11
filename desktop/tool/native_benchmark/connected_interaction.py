#!/usr/bin/env python3
"""Typing and scrolling in a busy tab (#5138): `connected_run.py --scenario interaction`.

The visible tab, in its layout, holds pane 1, the installed Claude Code on a synthetic session (or
the Claude-like replay), and deterministic workers, some idle at a prompt and some printing like an
agent mid-turn; hidden tabs hold more workers idle at a prompt (--tabs, --layout). The rig
types into pane 1 and scrolls over it, then reads the Desktop's `terminal` measure lines, the
daemon's TYPING_TRACE and its own joins. Everything runs in a new /private/tmp/harness-connected-NAME
root; run.json holds numbers only, never terminal text.
"""
import argparse
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import platform
import pwd
import re
import shlex
import shutil
import subprocess
import time

import claude_session
from claude_pty import SEED
from connected_run import owned_fixture, rpc, take_frames, wait_for
import interaction_results as results

HERE = Path(__file__).resolve().parent
REPLAY_FIXTURE = HERE / 'fixtures' / 'claude_keystroke_redraw.json'
LOCKED = 'Unlock the desktop before a native-drive run: a locked console draws no frames'
# Pane 1's output, piped by its own tmux server so the bytes Claude Code answers a scroll with are
# counted. Terminal text: removed when the run ends.
PANE1_OUTPUT = 'pane1-output.bin'
# Every other pane's output during a drive (PanePipes). Terminal text: removed once counted.
PANE_PIPES = 'pane-pipes'
QUIET_S = 2
SETTLE_LIMIT_S = 10
READY_S = 90  # Claude Code 2.1.341 draws nothing for ~18 s in the sandbox, then loads the session.
LOG_DEADLINE_S = 5
# The measure keeps a gesture open 250 ms after its last input, and so do the rig's windows.
SCROLL_TAIL_US = 250_000
# A wheel run is 40 notches in both drives (ConnectedInput.wheelSteps, flutterScrollSteps).
WHEEL_STEPS = 40
# xterm keeps at most this many lines, so a longer replayed session fills it.
SCROLLBACK_LINES = 10_000


def tab_sizes(text):
    try:
        sizes = [int(size) for size in text.split(',')]
    except ValueError:
        raise argparse.ArgumentTypeError('use pane counts separated by commas, e.g. 12,3,2') from None
    if not all(1 <= size <= 48 for size in sizes):
        raise argparse.ArgumentTypeError('a tab holds 1-48 panes')
    return sizes


def layout_id(text):
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9]*', text):
        raise argparse.ArgumentTypeError('use a layout id, e.g. mainAndGrid')
    return text


def worker_modes(tabs, printing):
    """Each worker's mode, pane 2 first: the visible tab's last `printing` panes print like an agent
    mid-turn; every other pane, in every tab, sits at a prompt."""
    visible = tabs[0]
    return ['agent' if visible - printing <= index < visible else 'prompt' for index in range(1, sum(tabs))]


def parse_interaction_args(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ['app', 'root', 'node', 'tmux', 'sampler']:
        parser.add_argument('--' + name, required=True, type=Path)
    parser.add_argument('--bundle', type=Path)
    parser.add_argument('--label', required=True)
    parser.add_argument('--claude', type=Path, help='The installed claude, by absolute path (--pane1 claude)')
    parser.add_argument('--tabs', type=tab_sizes, default=[9], metavar='12,3,2,...',
                        help='Each tab\'s panes, the visible tab (pane 1) first; 1-48 a tab, 48 in all')
    parser.add_argument('--layout', type=layout_id,
                        help="The visible tab's layout by its id (PanePreset), e.g. mainAndGrid; "
                             'absent: the shape the app picks')
    parser.add_argument('--pane1', choices=['claude', 'replay'], default='claude')
    parser.add_argument('--printing', type=int, choices=range(0, 48), default=4,
                        help='Panes of the visible tab printing like an agent mid-turn; the rest sit at a prompt')
    parser.add_argument('--session-lines', type=int, choices=range(2, 100_001), default=15_000, metavar='2-100000')
    parser.add_argument('--drive', choices=['native', 'flutter'], default='native')
    parser.add_argument('--keys', type=int, choices=range(1, 4001), default=300, metavar='1-4000')
    parser.add_argument('--warmups', type=int, choices=range(0, 101), default=20, metavar='0-100')
    # Keys a second. 30 is exactly 2 frames at 60 Hz: every key lands at one point of the frame.
    parser.add_argument('--rate', type=int, choices=range(1, 101), default=27, metavar='1-100')
    parser.add_argument('--flings', type=int, choices=range(0, 51), default=10, metavar='0-50')
    parser.add_argument('--wheel-runs', type=int, choices=range(0, 51), default=10, metavar='0-50')
    parser.add_argument('--baseline-without-measure', action='store_true',
                        help="The app is main's build, which has no terminal measure: expect no lines")
    args = parser.parse_args(argv)
    # The stack starts this many terminals (owned_fixture).
    args.terminals = sum(args.tabs)
    if args.terminals > 48:
        parser.error('--tabs holds at most 48 panes in all')
    if args.printing > args.tabs[0] - 1:
        parser.error('--printing counts panes beside pane 1 in the visible tab: at most its size minus 1')
    if args.flings + args.wheel_runs == 0:
        parser.error('Scroll at least once: --flings or --wheel-runs')
    if args.pane1 == 'claude' and (args.claude is None or not args.claude.is_absolute()):
        parser.error('--pane1 claude needs --claude /absolute/path/to/claude')
    return args


def variant_name(args):
    tabs = '+'.join(str(size) for size in args.tabs) + 'panes' + (f'-{args.layout}' if args.layout else '')
    name = f'{args.pane1}-{tabs}-{args.printing}printing-{args.session_lines}lines-{args.drive}-{args.rate}ps'
    return name + ('-measure-off' if args.baseline_without_measure else '')


def check_quiet(changes):
    """Pane 1 must be silent before typing: the first output after a key is taken as its echo."""
    if changes:
        raise RuntimeError(f'pane 1 printed in the {QUIET_S} s before typing ({len(changes)} changes), '
                           'so its echo cannot be told from its own output')


def check_drew(before, after, what):
    if after['framework']['drawnFrames'] - before['framework']['drawnFrames'] <= 0:
        raise RuntimeError(f'{what} drew no frames: unlock the console and keep the fixture in front')


def check_measure_lines(parsed, baseline_without_measure):
    if baseline_without_measure:
        if parsed['typing'] or parsed['scroll']:
            raise RuntimeError('measure lines in a run built without the measure: build the fixture from main')
        return
    if not sum(line['keys'] for line in parsed['typing']):
        raise RuntimeError('the measure wrote no typing line: is the fixture built from this branch?')
    if not sum(line['gestures'] for line in parsed['scroll']):
        raise RuntimeError('the measure wrote no scroll line: the scrolls never reached a terminal pane')


def check_scrolled(reply, redraw_bytes, what):
    """A scroll moves pane 1's scrollback, or, in the alternate screen, Claude Code answers its wheel
    reports with a redraw. Neither: the events never reached the terminal."""
    if not reply['offsetMoved'] and redraw_bytes == 0:
        raise RuntimeError(f"{what} reached neither pane 1's scrollback nor Claude Code")


def measure_lines(log_dir):
    """Every whole line of the app's day logs, oldest day first: the app may be writing the last one."""
    if not log_dir.is_dir():
        return []
    return [line for path in sorted(log_dir.glob('app-*.log')) for line in path.read_text().split('\n')[:-1]]


def app_cpu_percent(usage, pid):
    """The app process's own CPU over the sample, 100% = one core (the forest summary adds daemon,
    tmux and panes)."""
    def ticks(sample):
        rows = [row for row in sample['processes'] if row['pid'] == pid]
        if len(rows) != 1:
            raise RuntimeError('The app process is missing from its usage sample')
        return rows[0]['userTicks'] + rows[0]['systemTicks']
    first, last = usage['samples'][0], usage['samples'][-1]
    clock = usage['cpuClock']
    seconds = (ticks(last) - ticks(first)) * clock['timebaseNumer'] / clock['timebaseDenom'] / 1e9
    return seconds / (last['elapsedSeconds'] - first['elapsedSeconds']) * 100


def display_summary(report):
    """Each display's resolution, rate and place, from `system_profiler SPDisplaysDataType -json`; never its
    name (a Sidecar or AirPlay display's is its device's, which can be the person's), serial number or ids."""
    displays = []
    for gpu in report.get('SPDisplaysDataType', []):
        for display in gpu.get('spdisplays_ndrvs', []):
            entry = {'main': display.get('spdisplays_main') == 'spdisplays_yes',
                     'builtIn': display.get('spdisplays_connection_type') == 'spdisplays_internal',
                     'resolution': display.get('_spdisplays_resolution')}
            if '_spdisplays_pixels' in display:
                entry['pixels'] = display['_spdisplays_pixels']
            displays.append(entry)
    return displays


def content_free(result):
    """The result as run.json holds it: no pane tails, no run root, home folder or session text."""
    root = result.get('root')
    home = pwd.getpwuid(os.getuid()).pw_dir

    def clean(value):
        if isinstance(value, dict):
            return {key: clean(item) for key, item in value.items() if key != 'tail'}
        if isinstance(value, list):
            return [clean(item) for item in value]
        if isinstance(value, str):
            if root:
                value = value.replace(root, 'RUN')
            value = value.replace(home, '~')
            # The synthetic session's last line: terminal text that only a pane could have shown.
            return re.sub(r'SEED END \d+', '[terminal text]', value)
        return value
    return clean(result)


def core_probe(perf, op, label):
    """One command to the daemon core's test probe (cli/e2e/harness/corePerf.cjs): `start` a measured
    phase or `end` it, which answers with the phase's CPU and event loop."""
    if not perf:
        raise RuntimeError('the stack runs without the daemon core probe: start it with --core-perf=1')
    connection = http.client.HTTPConnection('127.0.0.1', perf['port'], timeout=10)
    try:
        connection.request('POST', '/' + op, body=json.dumps({'label': label}),
                           headers={'x-harness-perf-token': perf['token'], 'content-type': 'application/json'})
        response = connection.getresponse()
        body = response.read(65536)
    except OSError as error:
        raise RuntimeError(f'the daemon core probe failed at {op} {label}: {type(error).__name__}') from error
    finally:
        connection.close()
    if response.status != 200:
        raise RuntimeError(f'the daemon core probe refused {op} {label}: HTTP {response.status}')
    return json.loads(body)


def tmux_panes(listing, worker_pids):
    """{tmux pane id: pane index} of every pane but pane 1, from `list-panes -a -F '#{pane_id}
    #{pane_pid} #{pane_pipe}'`. A worker execs in its pane's shell, so its pid is the pane's; pane 1
    is the one pane already piped (its own prelude); other panes (the keeper's shell) are no pane."""
    rows = [line.split() for line in listing.splitlines() if line.strip()]
    if sum(1 for _, _, piped in rows if piped == '1') != 1:
        raise RuntimeError('pane 1 is not the one piped tmux pane')
    panes = {pane: worker_pids[int(pid)] for pane, pid, piped in rows if piped == '0' and int(pid) in worker_pids}
    for index in sorted(set(worker_pids.values()) - set(panes.values())):
        raise RuntimeError(f'no tmux pane runs the worker of pane {index + 1}')
    return panes


class PanePipes:
    """Every pane's output over one drive, as the daemon reads it: each pane but pane 1 piped by the
    run's tmux server (`pipe-pane -O`) into its own file, pane 1 counted on the file its prelude already
    pipes to (a pane holds one pipe). Terminal text: deleted as soon as it is counted."""

    def __init__(self, tmux, socket_path, folder, panes, pane1_output, visible):
        self.server = [str(tmux), '-S', str(socket_path)]
        self.folder, self.panes, self.pane1_output, self.visible = Path(folder), panes, Path(pane1_output), visible

    def _tmux(self, commands):
        # One client for every pane, so the panes start and stop together. Pane 1 alone: nothing to pipe.
        if not commands:
            return
        argv = [*self.server]
        for command in commands:
            argv += [*command, ';']
        subprocess.run(argv[:-1], capture_output=True, text=True, timeout=10, check=True)

    def start(self):
        self.folder.mkdir(mode=0o700)
        # The file takes its final name only once tmux closed the pipe and cat wrote the last bytes.
        self._tmux([['pipe-pane', '-O', '-t', pane, f'cat > {shlex.quote(str(self.folder / f"{index}.part"))} && '
                     f'mv {shlex.quote(str(self.folder / f"{index}.part"))} {shlex.quote(str(self.folder / f"{index}.bin"))}']
                    for pane, index in self.panes.items()])
        self.pane1_start = self.pane1_output.stat().st_size
        self.started = time.monotonic()

    def stop(self):
        """Closes the pipes and returns the drive's `forwarded_bytes`."""
        seconds = time.monotonic() - self.started
        pane1 = self.pane1_output.stat().st_size - self.pane1_start
        self._tmux([['pipe-pane', '-t', pane] for pane in self.panes])
        deadline = time.monotonic() + LOG_DEADLINE_S
        files = {index: self.folder / f'{index}.bin' for index in self.panes.values()}
        while not all(path.exists() for path in files.values()):
            if time.monotonic() > deadline:
                raise RuntimeError("a pane's output pipe did not finish after it was closed")
            time.sleep(0.05)
        sizes = {0: pane1, **{index: path.stat().st_size for index, path in files.items()}}
        shutil.rmtree(self.folder)
        return results.forwarded_bytes(sizes, self.visible, seconds)


def remove_terminal_text(root):
    """Pane 1's output and the pipes' folder, after a run, failed or not. Called once the stack's cleanup
    ended the run's tmux server, and every pipe with it; a pipe's `cat > N.part && mv` may still be
    finishing, so the folder is moved aside first: a late mv finds nothing to rename, and nothing
    lands in the folder being deleted."""
    (root / PANE1_OUTPUT).unlink(missing_ok=True)
    removed = root / (PANE_PIPES + '.removed')
    try:
        (root / PANE_PIPES).rename(removed)
    except FileNotFoundError:
        return
    shutil.rmtree(removed, ignore_errors=True)


def _pane1_prelude(root):
    pipe = 'exec cat >> ' + shlex.quote(str(root / PANE1_OUTPUT))
    return (f'cd {shlex.quote(str(root / "workspace"))} && '
            f'tmux pipe-pane -O -t "$TMUX_PANE" {shlex.quote(pipe)}')


def claude_command(root, claude, session_id):
    """Pane 1's input: count its output, then become Claude Code with claude_pty.py's whole environment
    and nothing of the person's. TMUX stays, as Claude Code has it under Harness: this run's own server."""
    env = ' '.join(shlex.quote(f'{key}={value}') for key, value in claude_session.claude_env(root).items())
    return (f'{_pane1_prelude(root)} && exec env -i {env} TMUX="$TMUX" TMUX_PANE="$TMUX_PANE" '
            f'{shlex.quote(str(claude))} --resume {shlex.quote(session_id)}\r')


def _replay_command(root, node, replay, fixture, session_lines):
    return (f'{_pane1_prelude(root)} && HARNESS_CONNECTED_ROOT={shlex.quote(str(root))} exec '
            f'{shlex.quote(str(node))} {shlex.quote(str(replay))} 0 {shlex.quote(str(fixture))} {session_lines}\r')


def _claude_version(root, claude, env):
    answer = subprocess.run(['/usr/bin/sandbox-exec', '-f', str(root / 'isolation.sb'), str(claude), '--version'],
                            env=env, cwd=root / 'workspace', capture_output=True, text=True, timeout=60)
    version = re.match(r'(\d+\.\d+\.\d+)', answer.stdout.strip())
    if answer.returncode != 0 or not version:
        raise RuntimeError(f'Claude Code did not report its version (exit {answer.returncode})')
    return version.group(1)


def _displays():
    try:
        answer = subprocess.run(['/usr/sbin/system_profiler', 'SPDisplaysDataType', '-json'],
                                capture_output=True, text=True, timeout=30, check=True)
        return display_summary(json.loads(answer.stdout))
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        return {'unavailable': type(error).__name__}


class _Scenario:
    def __init__(self, args, fixture, result):
        self.args, self.fixture, self.result = args, fixture, result
        self.root, self.control = fixture.root, fixture.control
        self.agents = [agent['id'] for agent in fixture.manifest['agents']]
        self.frames = []
        self.samplers = []

    def status(self, **extra):
        return rpc(self.control, {'operation': 'status', **extra})

    def take(self):
        taken = rpc(self.control, {'operation': 'take'})
        if taken['dropped']:
            raise RuntimeError(f'the fixture dropped {taken["dropped"]} watch entries: the drive outran its lists')
        return taken

    def take_frames(self):
        reply = self.status(frames=True)
        # Past its bound the fixture keeps the newest timings and counts the rest; an older one counts none.
        dropped = reply.get('framesDropped', 0)
        if dropped:
            raise RuntimeError(f'the fixture dropped {dropped} frame timings: the rig took them too late')
        self.frames += take_frames(reply)
        return reply

    def take_watch(self, watched):
        """Adds the watch's entries since the last take to `watched`."""
        taken = self.take()
        watched['keysHandledWallUs'] += taken['keysHandledWallUs']
        for pane, changes in taken['paneChanges'].items():
            watched['paneChanges'].setdefault(pane, []).extend(changes)

    def wait_drawn(self, watched, since_us, answered, what):
        """After a drive: takes the watch's entries into `watched`, and frame timings, until pane 1 answered
        the last input (a change after `since_us`, when `answered`) and a frame numbered past every change
        then taken came with its timing. Release builds deliver timings in batches up to 1 s late, and the
        measure counts a key once its frame's timing came."""
        deadline = time.monotonic() + LOG_DEADLINE_S
        last = None
        while True:
            self.take_watch(watched)
            self.take_frames()
            changes = watched['paneChanges']
            if last is None and (not answered or any(wall > since_us for wall, _ in changes.get('0', []))):
                befores = [before for entries in changes.values() for _, before in entries]
                if not befores:
                    return
                last = max(befores)
            if last is not None and any(record[3] > last for record in self.frames):
                return
            if time.monotonic() > deadline:
                raise RuntimeError(f'{what}: pane 1 did not answer the last input in {LOG_DEADLINE_S} s'
                                   if last is None else
                                   f'{what}: no frame timing came past the last pane change in {LOG_DEADLINE_S} s')
            time.sleep(0.05)

    def type(self, text):
        return rpc(self.control, {'operation': 'type', 'drive': self.args.drive, 'text': text,
                                  'rate': self.args.rate, 'agentId': self.agents[0]},
                   timeout=len(text) / self.args.rate + 30)['postedWallUs']

    def sampler(self, label, seconds):
        roots = ','.join(str(pid) for pid in [self.fixture.native.pid, self.fixture.manifest['daemonPid'],
                                               self.fixture.manifest['tmuxPid']])
        output = self.root / f'{label}-usage.json'
        process = subprocess.Popen([str(self.args.sampler.resolve()), roots, str(seconds), label, str(output)],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.samplers.append(process)
        return process, output, seconds

    def usage(self, started):
        process, output, seconds = started
        _, stderr = process.communicate(timeout=seconds + 20)
        if process.returncode != 0:
            raise RuntimeError(f'Sampler failed: {stderr.strip()}')
        usage = json.loads(output.read_text())
        return {'summary': usage['summary'], 'appCpuPercent': app_cpu_percent(usage, self.fixture.native.pid)}

    def start_panes(self):
        args, root, native = self.args, self.root, self.fixture.native
        node = args.node.resolve()
        worker = root / 'worker.mjs'
        shutil.copyfile(HERE / 'connected_worker.mjs', worker)
        for index in range(1, args.terminals):
            # New disposable panes only; normal terminal input starts each worker.
            command = (f'HARNESS_CONNECTED_ROOT={shlex.quote(str(root))} exec {shlex.quote(str(node))} '
                       f'{shlex.quote(str(worker))} {index}\r')
            rpc(self.control, {'operation': 'input', 'agentId': self.agents[index], 'text': command})
        if args.pane1 == 'claude':
            env = claude_session.claude_env(root)
            Path(env['TMPDIR']).mkdir(exist_ok=True)  # The stack's TMPDIR too.
            version = self.result['claudeVersion'] = _claude_version(root, args.claude, env)
            config = Path(env['CLAUDE_CONFIG_DIR'])
            session = claude_session.write_session(config, root / 'workspace', lines=args.session_lines,
                                                   seed=SEED, version=version)
            claude_session.preset_config(config, root / 'workspace', claude_session.DUMMY_API_KEY)
            command = claude_command(root, args.claude, session)
        else:
            replay, fixture = root / 'claude_replay_worker.mjs', root / REPLAY_FIXTURE.name
            shutil.copyfile(HERE / 'claude_replay_worker.mjs', replay)
            shutil.copyfile(REPLAY_FIXTURE, fixture)
            command = _replay_command(root, node, replay, fixture, args.session_lines)
        rpc(self.control, {'operation': 'input', 'agentId': self.agents[0], 'text': command})
        for index in range(0 if args.pane1 == 'replay' else 1, args.terminals):
            wait_for(root / f'worker-{index}.sock', native)
        self.wait_ready()
        # Never a mode for pane 1: the replay pane has none, and Claude Code is no worker.
        for index, mode in enumerate(worker_modes(args.tabs, args.printing), start=1):
            rpc(root / f'worker-{index}.sock', {'mode': mode})

    def wait_ready(self):
        """Every worker printed READY; pane 1 drew its session's last line (Claude Code), or holds its
        replayed session in the scrollback."""
        deadline = time.monotonic() + READY_S
        while True:
            panes = {pane['agentId']: pane for pane in self.status(includeText=True)['panes']}
            waiting = [index for index, agent in enumerate(self.agents) if not self.ready(index, panes.get(agent))]
            if not waiting:
                return
            if self.fixture.native.poll() is not None:
                raise RuntimeError(f'The app exited while panes started: {self.fixture.native.returncode}')
            if time.monotonic() > deadline:
                raise RuntimeError(f'Panes {", ".join(str(i + 1) for i in waiting)} were not ready in {READY_S} s')
            time.sleep(0.5)

    def ready(self, index, pane):
        tail = (pane or {}).get('tail', '')
        if index:
            return f'RESOURCE {index} READY' in tail
        if self.args.pane1 == 'claude':
            return f'SEED END {SEED}' in tail
        return 'RESOURCE 0 READY' in tail and (pane.get('rows') or 0) >= min(self.args.session_lines, SCROLLBACK_LINES)

    def measure_lines(self, seen, wait):
        """The measure's lines after the first `seen` of each kind, once `wait` holds. A measure-off
        baseline (`wait` None) writes none: its lines are those written by the deadline."""
        deadline = time.monotonic() + LOG_DEADLINE_S
        while True:
            parsed = results.parse_terminal_lines(measure_lines(self.root / 'home/.harness/logs'))
            new = {kind: parsed[kind][seen[kind]:] for kind in parsed}
            if wait and wait(new):
                return new
            if time.monotonic() > deadline:
                if wait:
                    raise RuntimeError(f'the measure lines did not come in {LOG_DEADLINE_S} s')
                return new
            time.sleep(0.2)

    def settle(self):
        """After the warmups, the window came back: Claude Code may redraw for focus. Wait for 1 s of
        silence on pane 1, then require QUIET_S more."""
        deadline = time.monotonic() + SETTLE_LIMIT_S
        self.take()
        while True:
            time.sleep(1)
            if not self.take()['paneChanges'].get('0'):
                break
            if time.monotonic() > deadline:
                raise RuntimeError(f'pane 1 kept printing {SETTLE_LIMIT_S} s after the warmup keys')
        time.sleep(QUIET_S)
        check_quiet(self.take()['paneChanges'].get('0', []))

    def pane_pipes(self):
        """Every pane of the run's tmux server, visible and hidden tabs, ready to be counted."""
        pids = {rpc(self.root / f'worker-{index}.sock', {})['pid']: index for index in range(1, self.args.terminals)}
        socket_path = self.root / 'tmux.sock'
        listing = subprocess.run([str(self.args.tmux.resolve()), '-S', str(socket_path), 'list-panes', '-a',
                                  '-F', '#{pane_id} #{pane_pid} #{pane_pipe}'],
                                 capture_output=True, text=True, timeout=10, check=True).stdout
        return PanePipes(self.args.tmux.resolve(), socket_path, self.root / PANE_PIPES, tmux_panes(listing, pids),
                         self.root / PANE1_OUTPUT, self.args.tabs[0])

    def drive(self, phase, run):
        """`run`, with the daemon core's probe and every pane's pipe around it alone."""
        perf = self.fixture.manifest.get('corePerf')
        self.pipes.start()
        core_probe(perf, 'start', phase)
        value = run()
        self.result.setdefault('corePerf', {})[phase] = results.core_phase(core_probe(perf, 'end', phase))
        self.result.setdefault('forwardedBytes', {})[phase] = self.pipes.stop()
        return value

    def pane1_tmux(self):
        """Pane 1's size and modes from its tmux server: the one pane whose output is piped."""
        answer = subprocess.run([str(self.args.tmux.resolve()), '-S', str(self.root / 'tmux.sock'), 'list-panes', '-a',
                                 '-F', '#{pane_pipe} #{pane_width} #{pane_height} #{alternate_on} #{mouse_any_flag}'],
                                capture_output=True, text=True, timeout=10, check=True)
        piped = [line.split()[1:] for line in answer.stdout.splitlines() if line.startswith('1 ')]
        if len(piped) != 1:
            raise RuntimeError('pane 1 is not the one piped tmux pane')
        cols, rows, alternate, mouse = (int(value) for value in piped[0])
        return {'cols': cols, 'rows': rows, 'alternateOn': alternate == 1, 'mouseAny': mouse == 1}

    def run(self):
        args, result, root = self.args, self.result, self.root
        self.start_panes()
        self.pipes = self.pane_pipes()
        # The visible tab's panes: the hidden tabs draw nothing to watch.
        rpc(self.control, {'operation': 'watch', 'agentIds': self.agents[:args.tabs[0]]})
        keys = claude_session.key_stream(args.warmups + args.keys, SEED)
        warmups, measured = keys[:args.warmups], keys[args.warmups:]
        log_seen = {'typing': 0, 'scroll': 0}
        if warmups:
            warm_posted = self.type(warmups)
            # Hidden, the measure writes the warmups' window, so the drive's lines hold the drive alone. A
            # key still waiting for its frame's timing would carry into the drive's: wait for it first.
            self.wait_drawn({'keysHandledWallUs': [], 'paneChanges': {}}, warm_posted[-1], answered=True,
                            what='warmups')
            rpc(self.control, {'operation': 'hide'})
            warm = self.measure_lines(log_seen, None if args.baseline_without_measure else
                                      lambda new: sum(line['keys'] for line in new['typing']))
            result['warmupTerminalLines'] = warm
            log_seen = {kind: len(lines) for kind, lines in warm.items()}
            rpc(self.control, {'operation': 'show'})
        self.settle()

        before = self.take_frames()
        self.frames.clear()
        daemon_log = root / 'daemon.log'
        trace_from = daemon_log.stat().st_size
        sampling = self.sampler('typing', max(5, math.ceil(args.keys / args.rate)))
        posted = self.drive('typing', lambda: self.type(measured))
        result['typingUsage'] = self.usage(sampling)
        typed = {'keysHandledWallUs': [], 'paneChanges': {}}
        self.wait_drawn(typed, posted[-1], answered=True, what='typing')
        after_typing = self.take_frames()
        check_drew(before, after_typing, 'typing')
        trace = daemon_log.read_bytes()[trace_from:].decode('utf-8', 'replace').splitlines()
        result['typingTrace'] = results.parse_typing_trace(trace)
        result['keyToRaster'] = results.key_to_raster(posted, typed['paneChanges'].get('0', []), self.frames)
        results.check_typing(result['keyToRaster'], len(measured))
        if args.drive == 'native':
            result['nativeUs'] = results.native_stage(posted, typed['keysHandledWallUs'])

        pipe = root / PANE1_OUTPUT
        plan = ([('trackpad', up) for _ in range(args.flings) for up in (True, False)]
                + [('wheel', up) for _ in range(args.wheel_runs) for up in (True, False)])
        scrolls, watched = [], {'keysHandledWallUs': [], 'paneChanges': {}}
        sampling = self.sampler('scrolling', min(1800, max(5, 2 * len(plan))))

        def scroll():
            for kind, up in plan:
                size = pipe.stat().st_size
                reply = rpc(self.control, {'operation': 'scroll', 'drive': args.drive, 'kind': kind, 'up': up,
                                           'agentId': self.agents[0]}, timeout=30)
                scrolls.append((kind, up, reply, size))
                # Taken after each scroll, so no list in the fixture outgrows its bound.
                self.take_watch(watched)
                self.take_frames()
        self.drive('scroll', scroll)
        result['scrollUsage'] = self.usage(sampling)
        # Claude Code answers a scroll after its last event, with redraw bytes counted up to now.
        last = scrolls[-1][2]
        self.wait_drawn(watched, last['windowWallUs'][-1], answered=not last['offsetMoved'], what='scrolling')
        changes = {str(int(pane) + 1): entries for pane, entries in watched['paneChanges'].items()}
        after_scroll = self.take_frames()
        check_drew(after_typing, after_scroll, 'scrolling')
        # A scroll's redraw bytes run to the next scroll's start: Claude Code answers after the last event.
        sizes = [size for *_, size in scrolls] + [pipe.stat().st_size]
        redraw = {'trackpad': [], 'wheel': []}
        counts = {'trackpad': 0, 'wheel': 0}
        for (kind, up, reply, _), start, end in zip(scrolls, sizes, sizes[1:]):
            counts[kind] += 1
            check_scrolled(reply, end - start, f'{kind} {"up" if up else "down"} {(counts[kind] + 1) // 2}')
            redraw[kind].append(end - start)
        result['scrollRedrawBytes'] = {
            **redraw, 'wheelSteps': WHEEL_STEPS,
            'perWheelStep': results.distribution([round(value / WHEEL_STEPS) for value in redraw['wheel']])}
        windows = [(reply['windowWallUs'][0], reply['windowWallUs'][-1] + SCROLL_TAIL_US) for *_, reply, _ in scrolls]
        result['scrollFrames'] = results.scroll_frames(self.frames, windows, changes)

        rpc(self.control, {'operation': 'hide'})
        lines = self.measure_lines(log_seen, None if args.baseline_without_measure else lambda new: (
            sum(line['keys'] for line in new['typing']) and sum(line['gestures'] for line in new['scroll'])))
        result['terminalLines'] = lines
        check_measure_lines(lines, args.baseline_without_measure)
        final = result['final'] = self.status()
        if any(pane['status'] != 'controlling' for pane in final['panes']):
            raise RuntimeError('A terminal disconnected during the drives')
        result['pane1'] = self.pane1_tmux()


def run_interaction(args):
    tooling = HERE
    result = {
        'schema': 1, 'scenario': 'interaction', 'success': False, 'label': args.label, 'variant': variant_name(args),
        'pane1': args.pane1, 'drive': args.drive, 'terminals': args.terminals, 'tabs': args.tabs,
        'layout': args.layout,
        'printing': args.printing, 'sessionLines': args.session_lines, 'keys': args.keys, 'warmups': args.warmups,
        'rate': args.rate, 'flings': args.flings, 'wheelRuns': args.wheel_runs,
        'baselineWithoutMeasure': args.baseline_without_measure,
        'toolingSha256': {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in [
            Path(__file__), tooling / 'connected_run.py', tooling / 'connected_stack.mjs',
            tooling / 'connected_worker.mjs', tooling / 'claude_replay_worker.mjs', tooling / 'claude_session.py',
            tooling / 'interaction_results.py', REPLAY_FIXTURE, args.sampler.resolve()]},
        'machine': platform.machine(), 'macos': platform.mac_ver()[0], 'loadBefore': os.getloadavg(),
    }
    root = None
    try:
        with owned_fixture(args, result, tooling, locked_error=LOCKED if args.drive == 'native' else None,
                           typing_trace=True, core_perf=True, finish=content_free) as fixture:
            root = fixture.root
            scenario = _Scenario(args, fixture, result)
            try:
                result['displays'] = _displays()
                scenario.run()
            finally:
                # Nothing here may raise over the drive's own error.
                for sampler in scenario.samplers:
                    if sampler.poll() is None:
                        sampler.terminate()
                        try:
                            sampler.communicate(timeout=5)
                        except subprocess.TimeoutExpired:
                            sampler.kill()
                            sampler.communicate()
                result['loadAfter'] = os.getloadavg()
    finally:
        if root:
            remove_terminal_text(root)
    if not result['success']:
        raise RuntimeError('Connected interaction run did not pass; see its run.json')
