#!/usr/bin/env python3
"""Results of the 9-pane interaction scenario: the Desktop's `terminal` measure lines, the daemon's
TYPING_TRACE, the joins only the rig can make (stage a, key to raster, scroll frames), pooling and
the baseline note's tables.

Frame records are `[buildUs, rasterUs, totalUs, frameNumber, rasterFinishWallUs]`. A pane change is
`(wallUs, frameNumberBefore)`: the change is drawn by the first frame numbered after it.

A run, as `pool` reads it, is the scenario's run.json: `label`, `variant`, `success` (`error` when
false), `displays`, and the outputs of this module: `terminalLines` (`parse_terminal_lines`),
`typingTrace` (`parse_typing_trace`), `nativeUs` (`native_stage`, absent in a flutter drive), `keyToRaster`
(`key_to_raster`), `scrollFrames` (`scroll_frames`), and per drive (`typing`, `scroll`) `corePerf`
(`core_phase`) and `forwardedBytes` (`forwarded_bytes`), absent in runs made before them.
"""
import bisect
import re

from summarize_results import nearest_rank

# The 120 Hz and 60 Hz frame budgets, as the Desktop's measure counts them.
BUDGET_8_US = 8333
BUDGET_16_US = 16667
# Below this share of typed keys reaching a raster, the console drew too little to measure.
MIN_RASTER_PERCENT = 95

_TERMINAL_LINE = re.compile(r'\bDEBUG terminal (typing|scroll) (\S.*)$')
_FIELD = re.compile(r'(\w+)=(\d+)')
_LANE = re.compile(r'\[typing\] lane .* waited (\d+)ms')
_FIRST_OUTPUT = re.compile(r'\[typing\] stream=\S+ seq=\d+ first output out \+(\d+)ms after it was written')
_STAGES = ('send', 'echo', 'write', 'raster', 'total')


def parse_terminal_lines(lines):
    """The measure's summary lines from an app log. A window with no samples has no stage fields."""
    parsed = {'typing': [], 'scroll': []}
    for line in lines:
        match = _TERMINAL_LINE.search(line.rstrip('\n'))
        if match:
            parsed[match[1]].append({name: int(value) for name, value in _FIELD.findall(match[2])})
    return parsed


def parse_typing_trace(lines):
    """Lane waits and first-output times, in ms, from the daemon log's `[typing]` lines."""
    trace = {'laneWaitMs': [], 'firstOutputMs': []}
    for line in lines:
        if match := _LANE.search(line):
            trace['laneWaitMs'].append(int(match[1]))
        elif match := _FIRST_OUTPUT.search(line):
            trace['firstOutputMs'].append(int(match[1]))
    return trace


def distribution(values):
    """Count, nearest-rank p50/p95/p99 and max; only a count when there is nothing to rank."""
    if not values:
        return {'count': 0}
    values = sorted(values)
    return {'count': len(values), **{f'p{p}': nearest_rank(values, p) for p in (50, 95, 99)},
            'max': values[-1]}


def native_stage(posted_wall_us, handled_wall_us):
    """Stage a, per key: the host's post to the framework's key-down, joined by order."""
    if len(posted_wall_us) != len(handled_wall_us):
        raise RuntimeError(f'posted and handled key counts differ: {len(posted_wall_us)} posted, '
                           f'{len(handled_wall_us)} handled')
    return [handled - posted for posted, handled in zip(posted_wall_us, handled_wall_us)]


def _by_number(frames):
    frames = sorted(frames, key=lambda record: record[3])
    return [record[3] for record in frames], frames


def key_to_raster(key_wall_us, pane_changes, frames):
    """Per key: the raster of the frame after the typed pane's first change after the key. With no timing
    for that frame the key is unmatched: a later frame is not its raster."""
    changes = sorted(pane_changes)
    change_walls = [wall for wall, _ in changes]
    numbers, frames = _by_number(frames)
    values, unmatched = [], 0
    for key in key_wall_us:
        change = bisect.bisect_right(change_walls, key)
        drawn = bisect.bisect_right(numbers, changes[change][1]) if change < len(changes) else len(frames)
        if drawn < len(frames) and numbers[drawn] == changes[change][1] + 1:
            values.append(frames[drawn][4] - key)
        else:
            unmatched += 1
    return {'values': values, 'unmatched': unmatched}


def check_typing(summary, typed):
    """Fails the run when fewer than 95% of typed keys reached a raster: a locked or sleeping console."""
    if len(summary['values']) * 100 < typed * MIN_RASTER_PERCENT:
        raise RuntimeError('too few keys reached a raster')


def scroll_frames(frames, windows, pane_changes_by_pane):
    """Frames that finished inside a scroll window: totals, frames over each budget, and for each pane
    the number of frames over 8.3 ms that drew a change of it."""
    inside = sorted((record for record in frames
                     if any(start <= record[4] <= end for start, end in windows)), key=lambda r: r[3])
    over8 = [r for r in inside if r[0] > BUDGET_8_US or r[1] > BUDGET_8_US]
    over16 = sum(1 for r in inside if r[0] > BUDGET_16_US or r[1] > BUDGET_16_US)
    slow_numbers = {record[3] for record in over8}
    slow_panes = {}
    for pane, changes in pane_changes_by_pane.items():
        # A change made after frame N-1 began is drawn by frame N.
        count = len(slow_numbers & {before + 1 for _, before in changes})
        if count:
            slow_panes[pane] = count
    values = [record[2] for record in inside]
    return {**distribution(values), 'over8': len(over8), 'over16': over16,
            'slowFramePanes': slow_panes, 'values': values}


def core_phase(reply):
    """The daemon core's own load over one drive, from its test probe's /end reply
    (cli/e2e/harness/corePerf.cjs): CPU (100% = one core), event-loop delay and utilization."""
    for field in ('durationSeconds', 'cpu', 'eventLoop', 'memory'):
        if field not in reply:
            raise RuntimeError(f'the daemon core probe answered without {field}')
    loop = reply['eventLoop']
    return {'seconds': reply['durationSeconds'], 'cpuPercent': reply['cpu']['percent'],
            'loopUtilization': loop['utilization'], 'loopDelaySamples': loop['delaySamples'],
            'loopMeanMs': loop['meanMs'], 'loopP50Ms': loop['p50Ms'], 'loopP95Ms': loop['p95Ms'],
            'loopP99Ms': loop['p99Ms'], 'loopMaxMs': loop['maxMs'], 'rssMaxBytes': reply['memory']['rssMax']}


def forwarded_bytes(sizes, visible, seconds):
    """The PTY output the daemon read over one drive: `sizes` is bytes by pane index (0 = pane 1);
    the first `visible` panes are the visible tab's."""
    total = sum(sizes.values())
    shown = sum(size for index, size in sizes.items() if index < visible)
    return {'seconds': seconds, 'panes': len(sizes), 'bytes': total, 'bytesPerSecond': total / seconds,
            'visibleBytes': shown, 'hiddenBytes': total - shown,
            'visibleBytesPerSecond': shown / seconds, 'hiddenBytesPerSecond': (total - shown) / seconds}


_DAEMON_PHASES = ('typing', 'scroll')
_CORE_FIELDS = ('cpuPercent', 'loopUtilization', 'loopP50Ms', 'loopP95Ms', 'loopP99Ms', 'loopMaxMs')
_BYTE_FIELDS = ('bytesPerSecond', 'visibleBytesPerSecond', 'hiddenBytesPerSecond')


def _daemon(done):
    """Per drive, each run's one number for each daemon field, pooled across runs."""
    pooled = {}
    for phase in _DAEMON_PHASES:
        core = [run['corePerf'][phase] for run in done if phase in run.get('corePerf', {})]
        sent = [run['forwardedBytes'][phase] for run in done if phase in run.get('forwardedBytes', {})]
        pooled[phase] = {
            **{field: distribution([entry[field] for entry in core if entry[field] is not None])
               for field in _CORE_FIELDS},
            **{field: distribution([entry[field] for entry in sent]) for field in _BYTE_FIELDS},
        }
    return pooled


def main_display_hz(run):
    """The refresh rate of the display the run's window opened on, from its `displays`; None unknown."""
    displays = run.get('displays')
    main = [display for display in displays if display.get('main')] if isinstance(displays, list) else []
    rate = re.search(r'@ ([\d.]+) ?Hz', main[0].get('resolution') or '') if len(main) == 1 else None
    return float(rate[1]) if rate else None


def pool(runs):
    """Every run, failed ones included, ordered by label; and per variant the observations of its
    successful runs pooled (never their percentiles). Runs on main displays of different rates are
    refused: the frame sets stage e and the scroll budgets."""
    ordered = sorted(runs, key=lambda run: run['label'])
    variants = {}
    for name in sorted({run['variant'] for run in ordered}):
        mine = [run for run in ordered if run['variant'] == name]
        done = [run for run in mine if run.get('success')]
        rates = {main_display_hz(run) for run in done}
        if len(rates) > 1:
            shown = ', '.join('unknown' if rate is None else f'{rate:g}' for rate in
                              sorted(rates, key=lambda rate: (rate is None, rate or 0)))
            raise ValueError(f'{name} pools runs on main displays at {shown} Hz: pool them apart')

        def joined(get):
            return [value for run in done for value in get(run)]

        slow = {}
        for run in done:
            for pane, count in run['scrollFrames']['slowFramePanes'].items():
                slow[pane] = slow.get(pane, 0) + count
        variants[name] = {
            'runs': len(mine),
            'failed': len(mine) - len(done),
            'nativeUs': distribution(joined(lambda run: run.get('nativeUs', []))),
            'keyToRasterUs': distribution(joined(lambda run: run['keyToRaster']['values'])),
            'unmatched': sum(run['keyToRaster']['unmatched'] for run in done),
            'laneWaitMs': distribution(joined(lambda run: run['typingTrace']['laneWaitMs'])),
            'firstOutputMs': distribution(joined(lambda run: run['typingTrace']['firstOutputMs'])),
            'scrollFrameUs': distribution(joined(lambda run: run['scrollFrames']['values'])),
            'over8': sum(run['scrollFrames']['over8'] for run in done),
            'over16': sum(run['scrollFrames']['over16'] for run in done),
            'slowFramePanes': dict(sorted(slow.items())),
            'daemon': _daemon(done),
        }
    return {'runs': ordered, 'variants': variants}


def _ms(us):
    return f'{us / 1000:.1f}'


def _spread(dist, scale=_ms, keys=('p50', 'p95', 'max')):
    if not dist.get('count'):
        return '-'
    return ' / '.join(scale(dist[key]) for key in keys)


def _line_stage(line, stage):
    if f'{stage}_p50_us' not in line:
        return '-'
    return ' / '.join(_ms(line[f'{stage}_{key}_us']) for key in ('p50', 'p95', 'max'))


def _number(value, form):
    return '-' if value is None else format(value, form)


def _desktop(run, phase):
    """The Desktop's UI-thread side of a drive: stage e for typing, frame times for scrolling."""
    if phase == 'typing':
        return '; '.join('raster (e) ' + _line_stage(line, 'raster') for line in run['terminalLines']['typing']) or '-'
    return '; '.join('frame ' + _line_stage(line, 'frame') for line in run['terminalLines']['scroll']) or '-'


def _daemon_rows(pooled):
    out = ['| Run | Variant | Drive | Daemon CPU % | Loop delay p50 / p95 / p99 / max | Loop busy | '
           'PTY output kB/s (visible / hidden) | Desktop UI thread p50 / p95 / max |',
           '|---|---|---|---|---|---|---|---|']
    for run in pooled['runs']:
        if not run.get('success'):
            continue
        for phase in _DAEMON_PHASES:
            core = run.get('corePerf', {}).get(phase)
            sent = run.get('forwardedBytes', {}).get(phase)
            if core:
                cells = [_number(core['cpuPercent'], '.1f'),
                         ' / '.join(_number(core[f'loop{key}Ms'], '.1f') for key in ('P50', 'P95', 'P99', 'Max')),
                         _number(core['loopUtilization'], '.2f')]
            else:
                cells = ['-', '-', '-']
            cells.append(f"{sent['bytesPerSecond'] / 1000:.1f} ({sent['visibleBytesPerSecond'] / 1000:.1f} / "
                         f"{sent['hiddenBytesPerSecond'] / 1000:.1f})" if sent else '-')
            out.append(f"| {run['label']} | {run['variant']} | {phase} | {' | '.join(cells)} | {_desktop(run, phase)} |")
    return out


def markdown(pooled):
    """The note's tables, in ms: each run's measure lines, each variant's pooled observations, then each
    run's daemon core beside the Desktop's UI thread."""
    out = ['| Run | Variant | Keys | Unmatched | Send (b) | Echo (c) | Write (d) | Raster (e) | Total |',
           '|---|---|---|---|---|---|---|---|---|']
    for run in pooled['runs']:
        if not run.get('success'):
            out.append(f"| {run['label']} | {run['variant']} | failed: {run.get('error', 'unknown')} |")
            continue
        for line in run['terminalLines']['typing']:
            stages = ' | '.join(_line_stage(line, stage) for stage in _STAGES)
            out.append(f"| {run['label']} | {run['variant']} | {line['keys']} | {line['unmatched']} | {stages} |")
    out += ['', '| Variant | Runs | Failed | Native (a) | Key to raster | Unmatched | Lane wait | First output |',
            '|---|---|---|---|---|---|---|---|']
    for name, v in pooled['variants'].items():
        out.append(f"| {name} | {v['runs']} | {v['failed']} | {_spread(v['nativeUs'])} | "
                   f"{_spread(v['keyToRasterUs'])} | {v['unmatched']} | {_spread(v['laneWaitMs'], str)} | "
                   f"{_spread(v['firstOutputMs'], str)} |")
    out += ['', '| Variant | Frames | p50 / p95 / p99 / max | Over 8.3 ms | Over 16.7 ms | Slow-frame panes |',
            '|---|---|---|---|---|---|']
    for name, v in pooled['variants'].items():
        frames = v['scrollFrameUs']
        panes = ', '.join(f'{pane}: {count}' for pane, count in v['slowFramePanes'].items()) or '-'
        out.append(f"| {name} | {frames['count']} | {_spread(frames, keys=('p50', 'p95', 'p99', 'max'))} | "
                   f"{v['over8']} | {v['over16']} | {panes} |")
    out += [''] + _daemon_rows(pooled)
    return '\n'.join(out) + '\n'
