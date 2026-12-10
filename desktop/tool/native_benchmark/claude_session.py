"""A synthetic, seeded Claude Code session and the config that lets it resume with no screen in the way.

Everything here is written inside a run root; nothing reads or writes the person's own ~/.claude.
"""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import random
import re
import uuid

# Obviously fake: Claude Code only needs a key to skip sign-in, and no request leaves the sandbox.
DUMMY_API_KEY = 'sk-ant-api03-harness-benchmark-dummy-key-not-a-real-secret-0000000000AA'
SESSION_NAMESPACE = uuid.UUID('6f1d2b8e-5138-4c1a-9a51-000000005138')
WORDS = (
    'able', 'about', 'after', 'again', 'amber', 'apple', 'basic', 'beach', 'black', 'board', 'brave', 'bread',
    'brick', 'cable', 'calm', 'chair', 'chalk', 'clear', 'cloud', 'coast', 'color', 'count', 'cover', 'dance',
    'delta', 'depth', 'draft', 'dream', 'eager', 'early', 'earth', 'empty', 'field', 'final', 'flame', 'floor',
    'focus', 'frame', 'fresh', 'front', 'giant', 'glass', 'grain', 'green', 'habit', 'happy', 'heart', 'house',
    'image', 'index', 'input', 'jolly', 'judge', 'knife', 'label', 'large', 'layer', 'light', 'limit', 'lunar',
    'magic', 'maple', 'metal', 'minor', 'model', 'motor', 'noble', 'north', 'ocean', 'order', 'other', 'paint',
    'panel', 'paper', 'piano', 'pilot', 'plain', 'plant', 'point', 'quiet', 'radio', 'rapid', 'river', 'round',
    'scale', 'shape', 'shore', 'sight', 'small', 'solid', 'sound', 'space', 'stone', 'storm', 'table', 'theme',
    'tiger', 'total', 'tower', 'trace', 'union', 'upper', 'valid', 'value', 'video', 'water', 'wheel', 'white',
    'world', 'yield', 'young', 'zebra',
)
LINE_WIDTH = 48
START = datetime(2026, 1, 1, tzinfo=timezone.utc)


def session_slug(cwd):
    return re.sub(r'[^A-Za-z0-9]', '-', str(cwd))


def _line(rng):
    words = [rng.choice(WORDS)]
    while True:
        word = rng.choice(WORDS)
        if len(' '.join(words)) + 1 + len(word) > LINE_WIDTH or len(words) >= 8:
            return ' '.join(words)
        words.append(word)


def _texts(rng, lines, seed):
    """Alternating user and assistant texts whose lines total `lines`, the last an assistant's ending SEED END."""
    if lines < 2:
        raise ValueError('A session needs at least 2 lines')
    counts, left = [], lines
    while left >= 2:
        user = min(rng.randint(1, 2), left - 1)
        assistant = min(rng.randint(6, 40), left - user)
        counts += [user, assistant]
        left -= user + assistant
    counts[-1] += left
    texts = ['\n'.join(_line(rng) for _ in range(count)) for count in counts]
    texts[-1] = '\n'.join(texts[-1].split('\n')[:-1] + [f'SEED END {seed}'])
    return texts


def write_session(config_dir, cwd, *, lines, seed, version):
    rng = random.Random(seed)
    session_id = str(uuid.uuid5(SESSION_NAMESPACE, f'session-{seed}'))
    folder = Path(config_dir) / 'projects' / session_slug(cwd)
    folder.mkdir(parents=True, exist_ok=True)
    rows, parent = [], None
    for number, text in enumerate(_texts(rng, lines, seed)):
        row_id = str(uuid.UUID(int=rng.getrandbits(128), version=4))
        common = {
            'parentUuid': parent, 'isSidechain': False, 'userType': 'external', 'cwd': str(cwd),
            'sessionId': session_id, 'version': version, 'gitBranch': '',
        }
        if number % 2 == 0:
            row = {**common, 'type': 'user', 'message': {'role': 'user', 'content': text}}
        else:
            row = {**common, 'type': 'assistant', 'requestId': f'req_bench_{number:06d}', 'message': {
                'id': f'msg_bench_{number:06d}', 'type': 'message', 'role': 'assistant',
                'model': 'claude-opus-5-5', 'content': [{'type': 'text', 'text': text}],
                'stop_reason': 'end_turn', 'stop_sequence': None,
                'usage': {'input_tokens': 10, 'cache_creation_input_tokens': 0, 'cache_read_input_tokens': 0,
                          'output_tokens': 10},
            }}
        at = START + timedelta(seconds=number)
        row.update(uuid=row_id, timestamp=at.isoformat(timespec='milliseconds').replace('+00:00', 'Z'))
        rows.append(json.dumps(row, separators=(',', ':')))
        parent = row_id
    (folder / f'{session_id}.jsonl').write_text('\n'.join(rows) + '\n')
    return session_id


def preset_config(config_dir, cwd, api_key):
    """Onboarding done, only the run folder trusted, the dummy key approved: the screens a fresh config shows."""
    config = {
        'hasCompletedOnboarding': True,
        'customApiKeyResponses': {'approved': [api_key[-20:]], 'rejected': []},
        'projects': {str(cwd): {'hasTrustDialogAccepted': True, 'allowedTools': []}},
    }
    Path(config_dir).mkdir(parents=True, exist_ok=True)
    (Path(config_dir) / '.claude.json').write_text(json.dumps(config, indent=2) + '\n')


def claude_env(root):
    """The whole environment Claude Code runs with: nothing is inherited from the person's own."""
    root = Path(root)
    return {
        'HOME': str(root / 'home'),
        'CLAUDE_CONFIG_DIR': str(root / 'home/.claude'),
        'TMPDIR': str(root / 't'),
        'ANTHROPIC_API_KEY': DUMMY_API_KEY,
        'DISABLE_AUTOUPDATER': '1',
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1',
        'TERM': 'xterm-256color',
        'PATH': '/usr/bin:/bin:/usr/sbin:/sbin',
        'LANG': 'en_US.UTF-8',
    }


def key_stream(count, seed):
    """Lowercase letters and single spaces, first a letter: nothing Claude Code treats as a command."""
    rng = random.Random(seed)
    keys = []
    while len(keys) < count:
        space = keys and keys[-1] != ' ' and rng.random() < 0.18
        keys.append(' ' if space else rng.choice('abcdefghijklmnopqrstuvwxyz'))
    return ''.join(keys)
