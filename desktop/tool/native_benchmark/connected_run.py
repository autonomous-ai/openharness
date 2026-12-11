#!/usr/bin/env python3
"""Measure a disposable Release app + daemon + tmux with N terminals, --per-tab of them in each tab.

Requires a connected-resource build from prepare.py and a compiled/calibrated
process_forest_usage.swift. Never installs or controls the user's Harness app.
`--scenario interaction` runs the typing and scrolling scenario instead
(connected_interaction.py); the default is the resource phases.
"""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import time
from types import SimpleNamespace

from isolation import validate_benchmark_bundle
from summarize_results import nearest_rank


def console_session_state():
    """Read only lock metadata; never retain console account names or identifiers."""
    observed = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    try:
        probe = subprocess.run(['/usr/sbin/ioreg', '-n', 'Root', '-d', '1', '-a'],
                               capture_output=True, check=True, timeout=5)
        registry = plistlib.loads(probe.stdout)
        roots = [registry] if isinstance(registry, dict) else registry
        sessions = [session for root in roots if isinstance(root, dict)
                    for session in root.get('IOConsoleUsers', [])
                    if isinstance(session, dict) and session.get('kCGSSessionOnConsoleKey') is True]
        locked = [session.get('CGSSessionScreenIsLocked') for session in sessions]
        # This registry field is not a public API contract. Treat absence as
        # unknown, not unlocked; runtime framework visibility checks still apply.
        state = True if any(value is True for value in locked) else (
            False if locked and all(value is False for value in locked) else None)
        return {'source': 'ioreg IOConsoleUsers', 'observedAt': observed,
                'screenLocked': state, 'onConsoleSessions': len(sessions)}
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, plistlib.InvalidFileException) as error:
        return {'source': 'ioreg IOConsoleUsers', 'observedAt': observed,
                'screenLocked': None, 'unavailable': type(error).__name__}


def rpc(path, command, timeout=5):
    """One command, one reply. A drive replies when it is done, so it passes a timeout past its length."""
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(timeout)
        client.connect(str(path))
        client.sendall((json.dumps(command) + '\n').encode())
        data = b''
        while b'\n' not in data:
            part = client.recv(65536)
            if not part:
                raise RuntimeError('Fixture connection closed before its reply')
            data += part
            if len(data) > 1048576:
                raise RuntimeError('Unexpectedly large fixture reply')
        result = json.loads(data.split(b'\n', 1)[0])
        if result.get('success') is not True:
            raise RuntimeError(result)
        return result


def wait_for(path, process, seconds=45):
    deadline = time.monotonic() + seconds
    while not path.exists():
        if process.poll() is not None:
            raise RuntimeError(f'Owned process exited: {process.returncode}; waiting for {path.name}')
        if time.monotonic() > deadline:
            raise RuntimeError(f'Timed out waiting for {path.name}')
        time.sleep(0.1)


def read_json_when_written(path, process, seconds=45):
    """The JSON a process writes: the file can exist before its writer finished, so read until it parses."""
    deadline = time.monotonic() + seconds
    wait_for(path, process, seconds)
    while True:
        try:
            return json.loads(path.read_text())
        except json.JSONDecodeError:
            if process.poll() is not None:
                raise RuntimeError(f'Owned process exited: {process.returncode}; waiting for {path.name}')
            if time.monotonic() > deadline:
                raise RuntimeError(f'Timed out waiting for {path.name}') from None
            time.sleep(0.05)


def validate_visibility(snapshot, visibility, *, previous=None):
    """Reject native-only visibility evidence before accepting resource data."""
    native = snapshot['native']
    framework = snapshot.get('framework')
    if not isinstance(framework, dict):
        raise RuntimeError('Rebuild the connected fixture with framework lifecycle diagnostics')
    expected = {'foreground': 'resumed', 'background': 'hidden'}[visibility]
    if framework.get('lifecycle') != expected:
        raise RuntimeError(
            f'{visibility} phase requires Flutter {expected}; got {framework.get("lifecycle")!r}')
    if framework.get('framesEnabled') is not (visibility == 'foreground'):
        raise RuntimeError('Framework frame scheduling does not match phase visibility')
    if type(framework.get('drawnFrames')) is not int or framework['drawnFrames'] < 0:
        raise RuntimeError('Framework frame count is missing or invalid')
    if visibility == 'foreground' and not (native['key'] and native['active']):
        raise RuntimeError('Foreground phase lost focus')
    if visibility == 'background' and not native['hidden']:
        raise RuntimeError('Background phase is not hidden')
    if (visibility == 'background' and previous is not None
            and previous['framework']['drawnFrames'] != framework['drawnFrames']):
        raise RuntimeError('The hidden framework drew frames during sampling')


def frame_summary(frames):
    """Nearest-rank p50/p95/p99 of [build, raster, total] microseconds, in milliseconds."""
    summary = {'count': len(frames)}
    if not frames:
        return summary
    for column, name in enumerate(['buildMs', 'rasterMs', 'totalMs']):
        values = sorted(frame[column] for frame in frames)
        summary[name] = {f'p{rank}': nearest_rank(values, rank) / 1000 for rank in [50, 95, 99]}
    return summary


def validate_frames(label, before, after):
    """Reject a visible app that drew nothing while its panes got output (an idle or locked Mac).

    Counts the framework's drawn frames, not the reported timings: Flutter reports
    those in batches up to ~1 s late, so a phase's timings may be of earlier frames.
    Idle phases may draw nothing: the cursor blinks only in a focused pane.
    """
    if (label == 'foreground-active'
            and after['framework']['drawnFrames'] - before['framework']['drawnFrames'] == 0):
        raise RuntimeError(f'{label} drew no frames while its visible panes got output')


def take_frames(snapshot):
    """Remove the fixture's frame list from a status reply; older fixtures have none."""
    frames = snapshot.pop('frames', None)
    if not isinstance(frames, list):
        raise RuntimeError('Rebuild the connected fixture with frame timings')
    return frames


def fixture_env(args):
    """What the app reads of the run's tabs: each tab's size and the visible tab's layout
    (the interaction scenario), or the panes per tab (the resource scenario)."""
    tabs = getattr(args, 'tabs', None)
    if tabs is None:
        return {'HARNESS_CONNECTED_PER_TAB': str(args.per_tab)}
    env = {'HARNESS_CONNECTED_TABS': ','.join(str(size) for size in tabs)}
    if args.layout:
        env['HARNESS_CONNECTED_LAYOUT'] = args.layout
    return env


def check_app_shape(app_ready, args):
    """The app built the run's tabs, and its visible tab shows the run's layout."""
    tabs = getattr(args, 'tabs', None)
    if tabs is None:
        if app_ready.get('perTab') != args.per_tab:
            raise RuntimeError('Rebuild the connected fixture with panes per tab')
        return
    if app_ready.get('tabs') != tabs:
        raise RuntimeError('Rebuild the connected fixture with tab sizes')
    if args.layout and app_ready.get('layout') != args.layout:
        raise RuntimeError(f'The visible tab shows {app_ready.get("layout")}, not the {args.layout} layout')


@contextmanager
def owned_fixture(args, result, tooling, *, locked_error='Unlock the desktop before starting a native resource comparison',
                  typing_trace=False, core_perf=False, finish=lambda result: result):
    """The private stack and the Release app, both owned by this run, and their cleanup.

    Yields the root, the stack's manifest, the app's process and its control socket. Records
    the console's lock state in `result`; a locked console is refused with a receipt beside the
    root when `locked_error` names why. Writes `finish(result)` as the root's run.json."""
    root = args.root.resolve()
    if not root.name.startswith('harness-connected-') or root.parent != Path('/private/tmp') or root.exists():
        raise ValueError('Use a new /private/tmp/harness-connected-NAME directory')
    app = args.app.resolve()
    validate_benchmark_bundle(app)
    if not str(app).startswith('/private/tmp/harness-native-benchmark-'):
        raise ValueError('Only a disposable benchmark build is permitted')
    helper_args = [str(args.node.resolve()), str(tooling / 'connected_stack.mjs'),
                   f'--root={root}', f'--tmux={args.tmux.resolve()}', f'--terminals={args.terminals}']
    if args.bundle:
        helper_args.append(f'--bundle={args.bundle.resolve()}')
    if typing_trace:
        helper_args.append('--typing-trace=1')
    if core_perf:
        helper_args.append('--core-perf=1')
    native = None
    native_log = None
    result.update(root=str(root), app=str(app),
                  startedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
    result['consoleSession'] = console_session_state()
    if locked_error and result['consoleSession']['screenLocked'] is True:
        result['error'] = locked_error
        # Do not create the run directory: connected_stack owns its creation.
        # Preserve this rejection beside it, without replacing prior evidence.
        receipt = root.with_name(root.name + '.preflight.json')
        with receipt.open('x') as output:
            json.dump(finish(result), output, indent=2)
        raise RuntimeError(f'{result["error"]}; preflight: {receipt}')
    # The caller validates and hashes every required input before this starts an owned
    # process: a missing sampler must not leave an unattended daemon/tmux launcher behind.
    helper = subprocess.Popen(helper_args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True)
    try:
        manifest = read_json_when_written(root / 'stack.json', helper)
        result['daemonMetadata'] = {key: manifest[key] for key in
                                    ['bundleSha256', 'sourceRevision', 'sourceDiffSha256', 'boundary']}
        identity = app.parents[6] / 'build-identity.json'
        if identity.exists():
            result['buildIdentity'] = json.loads(identity.read_text())
        env = json.loads((root / 'environment.json').read_text())
        env['HARNESS_CONNECTED_ROOT'] = str(root)
        env.update(fixture_env(args))
        native_log = (root / 'app.log').open('x')
        native = subprocess.Popen(['/usr/bin/sandbox-exec', '-f', str(root / 'isolation.sb'),
                                   str(app / 'Contents/MacOS/Harness Benchmark')],
                                  env=env, cwd=root, stdin=subprocess.DEVNULL,
                                  stdout=native_log, stderr=subprocess.STDOUT)
        app_ready = read_json_when_written(root / 'app-ready.json', native)
        if app_ready['pid'] != native.pid or app_ready['testMode'] is not False:
            raise RuntimeError('Native fixture identity/test-mode mismatch')
        check_app_shape(app_ready, args)
        result['appMetadata'] = app_ready
        yield SimpleNamespace(root=root, manifest=manifest, native=native, control=root / 'app-control.sock')
        result['success'] = True
    except BaseException as error:
        result['error'] = repr(error)
        raise
    finally:
        if native and native.poll() is None:
            try:
                rpc(root / 'app-control.sock', {'operation': 'finish'})
                native.wait(timeout=5)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                if native.poll() is None:
                    native.terminate()
                    try: native.wait(timeout=5)
                    except subprocess.TimeoutExpired: native.kill(); native.wait(timeout=5)
        if native_log:
            native_log.close()
        helper.stdin.close()
        try: helper.wait(timeout=15)
        except subprocess.TimeoutExpired:
            helper.terminate(); helper.wait(timeout=15)
        result['helperExit'] = helper.returncode
        result['nativeExit'] = native.returncode if native else None
        result['helperStdout'] = helper.stdout.read()
        result['helperStderr'] = helper.stderr.read()
        cleanup = root / 'cleanup.json'
        result['cleanup'] = json.loads(cleanup.read_text()) if cleanup.exists() else None
        if (not result['cleanup'] or result['cleanup'].get('success') is not True
                or helper.returncode != 0 or (native and native.returncode != 0)):
            result['success'] = False
        if root.exists():
            with (root / 'run.json').open('x') as output:
                json.dump(finish(result), output, indent=2)
        print(json.dumps({'success': result['success'], 'error': result.get('error'),
                          'result': str(root / 'run.json'), 'cleanup': result['cleanup']}), flush=True)


def run(args):
    tooling = Path(__file__).resolve().parent
    sampler = None
    result = {'schema': 1, 'success': False, 'label': args.label,
              'terminals': args.terminals, 'perTab': args.per_tab, 'phases': [],
              'toolingSha256': {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                               for path in [Path(__file__), tooling / 'connected_stack.mjs',
                                            tooling / 'connected_worker.mjs', args.sampler.resolve()]}}
    with owned_fixture(args, result, tooling) as fixture:
        try:
            root, manifest, native, control = fixture.root, fixture.manifest, fixture.native, fixture.control
            worker = root / 'worker.mjs'
            shutil.copyfile(tooling / 'connected_worker.mjs', worker)
            for index, agent in enumerate(manifest['agents']):
                # New disposable panes only; normal terminal input starts each worker.
                command = f'HARNESS_CONNECTED_ROOT={shlex.quote(str(root))} exec {shlex.quote(str(args.node.resolve()))} {shlex.quote(str(worker))} {index}\r'
                rpc(control, {'operation': 'input', 'agentId': agent['id'], 'text': command})
            for index in range(args.terminals):
                wait_for(root / f'worker-{index}.sock', native)
            time.sleep(2)
            initial = rpc(control, {'operation': 'status', 'includeText': True})
            if len(initial['panes']) != args.terminals:
                raise RuntimeError('Wrong number of connected panes')
            for index, pane in enumerate(initial['panes']):
                if f'RESOURCE {index} READY' not in pane.get('tail', ''):
                    raise RuntimeError(f'Worker output did not reach pane {index}')
            result['initial'] = initial
            print(json.dumps({'ready': True, 'root': str(root), 'appPid': native.pid,
                              'daemonPid': manifest['daemonPid'], 'terminals': args.terminals}), flush=True)
            roots = ','.join(str(value) for value in [native.pid, manifest['daemonPid'], manifest['tmuxPid']])
            phases = [('background', 'idle-hidden'), ('background', 'active')]
            if not args.background_only:
                phases = [('foreground', 'idle-visible'), ('foreground', 'idle-hidden'),
                          ('foreground', 'active')] + phases
            result['backgroundOnly'] = args.background_only
            for visibility, mode in phases:
                label = f'{visibility}-{mode}'
                rpc(control, {'operation': 'show' if visibility == 'foreground' else 'hide'})
                for index in range(args.terminals):
                    rpc(root / f'worker-{index}.sock', {'mode': mode})
                time.sleep(args.settle)
                # Frames drawn while settling are discarded; the phase counts from here.
                before = rpc(control, {'operation': 'status', 'frames': True})
                take_frames(before)
                # Retain rejected observations too; a missing lifecycle transition
                # must not leave only a generic error after the private app exits.
                result['pendingPhase'] = {'label': label, 'before': before}
                validate_visibility(before, visibility)
                native_state = before['native']
                workers_before = [rpc(root / f'worker-{index}.sock', {}) for index in range(args.terminals)]
                output = root / (label + '.json')
                sampler = subprocess.Popen([str(args.sampler.resolve()), roots, str(args.seconds), label, str(output)],
                                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                stdout, stderr = sampler.communicate(timeout=args.seconds + 20)
                if sampler.returncode != 0:
                    raise RuntimeError(f'Sampler failed: {stderr}')
                workers_after = [rpc(root / f'worker-{index}.sock', {}) for index in range(args.terminals)]
                after = rpc(control, {'operation': 'status', 'includeText': True, 'frames': True})
                frames = frame_summary(take_frames(after))
                result['pendingPhase'].update(after=after, frames=frames)
                validate_visibility(after, visibility, previous=before)
                for field in ['key', 'active', 'hidden', 'focusLosses', 'width', 'height', 'scale']:
                    if native_state[field] != after['native'][field]:
                        raise RuntimeError(f'Native state changed during {label}: {field}')
                if any(pane['status'] != 'controlling' for pane in after['panes']):
                    raise RuntimeError('A terminal disconnected during sampling')
                for index, (start, end) in enumerate(zip(workers_before, workers_after)):
                    if start['pid'] != end['pid'] or start['mode'] != mode or end['mode'] != mode:
                        raise RuntimeError('Worker identity or workload changed')
                    if mode == 'active':
                        ticks = end['ticks'] - start['ticks']
                        skipped = end['skipped'] - start['skipped']
                        if ticks < args.seconds * 18 or skipped > ticks * 0.02:
                            raise RuntimeError('Workload missed its output-rate requirement')
                        pane = next(pane for pane in after['panes'] if pane['agentId'] == manifest['agents'][index]['id'])
                        if f'RESOURCE {index} FRAME ' not in pane.get('tail', ''):
                            raise RuntimeError('Active output failed to reach a retained terminal')
                validate_frames(label, before, after)
                resource = json.loads(output.read_text())
                phase = {'label': label, 'before': before, 'after': after,
                         'workersBefore': workers_before, 'workersAfter': workers_after,
                         'resources': output.name, 'summary': resource['summary'], 'frames': frames}
                result['phases'].append(phase)
                del result['pendingPhase']
                (root / 'run-progress.json').write_text(json.dumps(result, indent=2))
                print(json.dumps({'phase': label, **resource['summary'], 'frames': frames}), flush=True)
        finally:
            if sampler and sampler.poll() is None:
                sampler.terminate(); sampler.communicate(timeout=5)
    if not result['success']:
        raise RuntimeError('Connected fixture validation or cleanup did not pass')


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['app', 'root', 'node', 'tmux', 'sampler']:
        parser.add_argument('--' + name, required=True, type=Path)
    parser.add_argument('--bundle', type=Path)
    parser.add_argument('--label', required=True)
    parser.add_argument('--background-only', action='store_true',
                        help='Measure hidden-app idle/output without foreground phases')
    parser.add_argument('--terminals', type=int, choices=range(1, 49), default=10)
    parser.add_argument('--seconds', type=int, choices=range(5, 181), default=30)
    parser.add_argument('--per-tab', type=int, choices=range(1, 49), default=4,
                        help='Terminals in each tab; the first tab is the visible one')
    parser.add_argument('--settle', type=int, choices=range(1, 31), default=5)
    return parser.parse_args(argv)


def main(argv):
    scenario = argparse.ArgumentParser(add_help=False)
    scenario.add_argument('--scenario', choices=['resources', 'interaction'], default='resources')
    chosen, rest = scenario.parse_known_args(argv)
    if chosen.scenario == 'interaction':
        # Imported here: the scenario builds on this module.
        import connected_interaction
        connected_interaction.run_interaction(connected_interaction.parse_interaction_args(rest))
    else:
        run(parse_args(rest))


if __name__ == '__main__':
    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Connected fixture interrupted; cleaning up owned processes')
    signal.signal(signal.SIGTERM, interrupted)
    main(sys.argv[1:])
