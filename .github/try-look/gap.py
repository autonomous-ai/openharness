# Times a message typed while something else comes up.
import ctypes as C, ctypes.wintypes as W, json, os, random, subprocess, sys, time, urllib.request
pid, exe, record, helpers, label, rounds, out = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], int(sys.argv[6]), sys.argv[7]
old, mid, new = [os.path.join(helpers, x, 'harness-pty.exe') for x in ('old', 'mid', 'new')]; helper = new
k = C.WinDLL('kernel32', use_last_error=True)
k.CreateFileW.restype = W.HANDLE; k.OpenProcess.restype = W.HANDLE
class COORD(C.Structure): _fields_ = [('X', W.SHORT), ('Y', W.SHORT)]
class RECT(C.Structure): _fields_ = [('L', W.SHORT), ('T', W.SHORT), ('R', W.SHORT), ('B', W.SHORT)]
class INFO(C.Structure): _fields_ = [('size', COORD), ('cur', COORD), ('attr', W.WORD), ('win', RECT), ('max', COORD)]
class KEY(C.Structure): _fields_ = [('down', W.BOOL), ('n', W.WORD), ('code', W.WORD), ('scan', W.WORD), ('ch', W.WCHAR), ('state', W.DWORD)]
class REC(C.Structure): _fields_ = [('type', W.WORD), ('key', KEY)]
def console(name): return W.HANDLE(k.CreateFileW(name, 0xC0000000, 3, None, 3, 0, None))
k.FreeConsole(); assert k.AttachConsole(pid), C.get_last_error()
def screen():
    h = console('CONOUT$'); i = INFO(); k.GetConsoleScreenBufferInfo(h, C.byref(i)); w = i.win.R - i.win.L + 1; rows = []
    for y in range(i.win.T, i.win.B + 1):
        b = C.create_unicode_buffer(w + 1); n = W.DWORD(); k.ReadConsoleOutputCharacterW(h, b, w, COORD(i.win.L, y), C.byref(n)); rows.append(b.value.rstrip())
    k.CloseHandle(h); return rows, i.cur.X - i.win.L
def press(code, ch, scan, times=1):
    h = console('CONIN$'); r = (REC * (2 * times))()
    for x in range(times):
        for d in (0, 1): r[2 * x + d] = REC(1, KEY(1 - d, 1, code, scan, ch, 0))
    n = W.DWORD(); k.WriteConsoleInputW(h, r, 2 * times, C.byref(n)); k.CloseHandle(h)
def typed(t):
    for c in t: press(0xE7, c, 0)
up = lambda rows: any('Would you like to run' in r for r in rows)
def box(rows):
    at = [i for i, r in enumerate(rows) if r == '>' or r.startswith('> ')]; return rows[at[-1]][2:].strip() if at else None
def rest(limit=60):
    end = time.time() + limit
    while time.time() < end:
        rows, x = screen(); t = '\n'.join(rows)
        if up(rows): press(0x1B, '\x1b', 1); time.sleep(1.2); continue
        b = box(rows)
        if 'esc to interrupt' in t: time.sleep(.2); continue
        if b and not b.startswith('Type @'): press(8, '\b', 14, len(b) + 80); time.sleep(.8); continue
        if x == 3: press(8, '\b', 14); time.sleep(.5); continue
        return True
    return False
def get(path): return json.loads(urllib.request.urlopen('http://127.0.0.1:8098' + path, timeout=30).read() or b'{}')
h = W.HANDLE(k.OpenProcess(0x1000, False, pid)); t = [W.FILETIME() for _ in range(4)]; k.GetProcessTimes(h, *[C.byref(x) for x in t]); start = (t[0].dwHighDateTime << 32) + t[0].dwLowDateTime
load = label != 'rest'
words = ' '.join([chr(121) * 5] * 14); random.seed(label); rows_out = []; began = time.time()
say = lambda s: rows_out.append(s)
def prompt(text):
    typed(text); end = time.time() + 20
    while time.time() < end and box(screen()[0]) != text: time.sleep(.05)
    time.sleep(.8); press(13, '\r', 28); time.sleep(1.5)
def still(limit=30):
    end = time.time() + limit
    while time.time() < end:
        if 'esc to interrupt' not in '\n'.join(screen()[0]) and time.time() - os.stat(record).st_mtime > 1.6: return True
        time.sleep(.1)
    return False
def cores(): return [subprocess.Popen([sys.executable, '-c', 'while True: pass']) for _ in range(os.cpu_count())]
def helped(which, id_, words=words):
    s = os.stat(record); written = s.st_mtime_ns // 100 + 116444736000000000
    p = subprocess.Popen([which, 'type', '--pid', str(pid), '--start', f'w:{start}', '--exe', exe, '--id', id_, '--record', record, '--length', str(s.st_size), '--written', f'w:{written}', '--within', '20000'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    p.stdin.write(words.encode()); p.stdin.close(); return p
def said(p): return p.stdout.read().decode().strip()
def save(): open(os.path.join(out, f'gap-{label}.txt'), 'w', encoding='utf-8').write('\n'.join(rows_out))
def picture(name):
    h = console('CONOUT$'); i = INFO(); k.GetConsoleScreenBufferInfo(h, C.byref(i)); c = (W.DWORD * 2)(); k.GetConsoleCursorInfo(h, C.byref(c)); k.CloseHandle(h)
    json.dump({'columns': i.win.R - i.win.L + 1, 'rows': screen()[0], 'cursor': {'row': i.cur.Y - i.win.T, 'column': i.cur.X - i.win.L, 'shown': bool(c[1])}}, open(os.path.join(out, f'screen-{name}.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
def agent(name, held):
    waits = get('/state')['waits']; prompt('do: subagent_spawn ' + json.dumps({'command_id': name, 'role': 'worker', 'objective': held + ' ' + name}))
    end = time.time() + 40
    while held == 'held please' and time.time() < end and get('/state')['waits'] == waits: time.sleep(.1)
    return still()
if label == 'rest' or label.startswith('speed'):
    took = {}; tally = {}; lengths = (84, 401) if load else (84,)
    for n in range(24):
        which = (old, mid, new)[n % 3]; many = lengths[n // 3 % len(lengths)]; words = ' '.join([chr(121) * 5] * 80)[:many]
        if time.time() - began > 1200: say('out of time'); break
        if n % 3 == 0: rest(); prompt(f'one more {n}')
        if not rest() or not still(): say('no rest'); break
        time.sleep(1.5); busy = cores() if load else []; time.sleep(1.5 if load else 0)
        a = time.time(); p = helped(which, f'{label}-{n}', words); shown = []
        while p.poll() is None and time.time() - a < 30: shown.append((time.time() - a, len((box(screen()[0]) or '').replace(' ', '')))); time.sleep(.02)
        r = said(p); ms = (time.time() - a) * 1000
        for b in busy: b.kill()
        first = next((t for t, c in shown if c), 0); most = max([c for t, c in shown] or [0]); last = next((t for t, c in shown if c == most), 0)
        name = os.path.basename(os.path.dirname(which)); key = f'{name} {many}'; tally.setdefault(key, []).append(r.split('{')[-1].strip('}'))
        say(f'round {n} {key} {ms:.0f} ms, {most} letters in {(last-first)*1000:.0f} ms, {r}')
        took.setdefault(key, []).append((ms, (last - first) * 1000 / max(1, most)))
    med = lambda v: sorted(v)[len(v) // 2]
    for key in sorted(took): print(f"{label} {key}: {med([a for a, b in took[key]]):.0f} ms, {med([b for a, b in took[key]]):.0f} ms a letter, {json.dumps({w: tally[key].count(w) for w in set(tally[key])})}")
    if label == 'rest':
        rest(); agent('one', 'held please'); picture('one-running')
        for n in range(5):
            outs = len(get('/state')['out']); a = time.time(); p = helped(new, f'beside-{n}'); r = said(p); say(f'beside {n} {(time.time() - a) * 1000:.0f} ms, {r}'); print(f'beside {n} {r}'); time.sleep(6)
            if n == 0: picture('one-running-after-ours')
        typed('a draft'); time.sleep(1); picture('one-running-draft'); press(8, '\b', 14, 7); time.sleep(.5)
        get('/go'); time.sleep(4); picture('one-asks'); press(0x1B, '\x1b', 1); time.sleep(4); picture('one-ended')
        rest(); prompt('one more again'); picture('after-the-next-prompt'); agent('two', 'held please'); agent('three', 'held please'); picture('two-running')
        get('/go'); time.sleep(4); press(0x1B, '\x1b', 1); time.sleep(3); picture('two-one-ended')
    save(); sys.exit(0)
def watch(p, a, outs, due=None):
    trace = []; end = time.time() + 30; seen = None
    while time.time() < end:
        rows, x = screen(); t = '\n'.join(rows); u = up(rows); w = (u, 'esc to interrupt' in t, None if u else len((box(rows) or '').replace(' ', '')))
        if not trace or trace[-1][1] != w: trace.append((round((time.time() - a) * 1000), w))
        if u and not seen: seen = time.time()
        if len(get('/state')['out']) > outs: break
        if seen and time.time() - seen > 4 and p.poll() is not None: break
        time.sleep(.01)
    return trace, seen
def told(n, what, p, trace, seen, outs, busy):
    r = said(p); p.wait(); open_ = up(screen()[0]); ran = len(get('/state')['out']) > outs
    for b in busy: b.kill()
    if open_: press(0x1B, '\x1b', 1); time.sleep(1)
    say(f'round {n} {what}, {r}, came {bool(seen)}, a {open_}, b {ran}'); say('   ' + ' '.join(f'{m}:{w[0]:d}{w[1]:d}{w[2]}' for m, w in trace[:90])); save()
def total():
    r = [x for x in rows_out if x.startswith('round')]; tally = {}
    for x in r: w = x.split('{')[1].split('}')[0]; tally[w] = tally.get(w, 0) + 1
    print(f"{label}: rounds {len(r)}, came {sum('came True' in x for x in r)}, b {sum('b True' in x for x in r)}, said {json.dumps(tally)}, stopped early {len(r) < rounds}")
if label.startswith('sub'):
    for n in range(rounds):
        if time.time() - began > 1300: say('out of time'); break
        if not rest(): say('no rest'); say('\n'.join(screen()[0])); break
        prompt(f'one more {n}'); rest(); still()
        if not agent(f'{label}x{n}', 'held please'): say('no agent'); say('\n'.join(screen()[0])); break
        busy = cores(); time.sleep(1.5); late = random.uniform(-.8, 3.2); outs = len(get('/state')['out'])
        if late < 0: get('/go'); time.sleep(-late)
        p = helped(new, f'{label}-{n}'); a = time.time()
        if late >= 0:
            while time.time() < a + late: time.sleep(.005)
            get('/go')
        trace, seen = watch(p, a, outs); told(n, f'late {late*1000:.0f} ms', p, trace, seen, outs, busy); time.sleep(1.5)
    save(); total(); sys.exit(0)
import calendar, re
def next_at():
    at = re.findall(r'Next (\d\d):(\d\d):(\d\d)', '\n'.join(screen()[0]))
    if not at: return None
    now = time.time(); g = time.gmtime(now); h, m, sec = map(int, at[-1]); t = calendar.timegm((g.tm_year, g.tm_mon, g.tm_mday, h, m, sec)); return t + (86400 if t < now - 43200 else 0)
def fired(): return len(re.findall('Scheduled task fired', '\n'.join(screen()[0])))
rest(); prompt('do: cron_create {"cron":"* * * * *","prompt":"wake please"}')
lags = []; end = time.time() + 130
while time.time() < end and not up(screen()[0]): time.sleep(.02)
due = next_at(); say(f'first came {up(screen()[0])}, next {due}')
if not up(screen()[0]) or not due: say(json.dumps(get('/state'))); say('\n'.join(screen()[0])); due = None
else: lags.append(time.time() - (due - 60)); time.sleep(.5); press(0x1B, '\x1b', 1); time.sleep(1.5)
for n in range(rounds if due else 0):
    if time.time() - began > 1500: say('out of time'); break
    if not rest(): say('no rest'); say('\n'.join(screen()[0])); break
    prompt(f'one more {n}')
    if not rest() or not still(): say('no rest after the prompt'); say('\n'.join(screen()[0])); break
    while due + sorted(lags)[len(lags) // 2] - 7 < time.time(): due += 60
    at = due + sorted(lags)[len(lags) // 2]; lead = random.uniform(-.2, 3.2) if load else random.uniform(-.1, 1.3)
    while time.time() < at - lead - 2.5: time.sleep(.02)
    busy = cores()
    while time.time() < at - lead: time.sleep(.002)
    outs = len(get('/state')['out']); before = fired(); p = helped(helper, f'{label}-{n}'); a = time.time()
    trace, seen = watch(p, a, outs); told(n, f'lead {lead*1000:.0f} ms', p, trace, seen, outs, busy); due += 60
save(); total()
