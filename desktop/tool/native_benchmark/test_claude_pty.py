"""Claude Code on a synthetic session in a raw PTY, isolated in a new /private/tmp root.

Run from desktop/: python3 -m unittest discover -s tool/native_benchmark -p 'test_claude_pty.py' -v
The Claude Code test needs macOS and the installed `claude` on PATH. It never reads or writes ~/.claude: HOME and
CLAUDE_CONFIG_DIR point inside the root, the sandbox refuses every write outside it and every non-loopback connection,
the API key is fake and Enter is never pressed.
"""
import base64
import getpass
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid

import claude_pty
import claude_session

FIXTURE = Path(__file__).with_name('fixtures') / 'claude_keystroke_redraw.json'
UUID_PATTERN = re.compile(rb'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.IGNORECASE)


def new_root(name):
    return Path('/private/tmp') / f'harness-claude-pty-{name}-{uuid.uuid4().hex}'


def remove_root(root):
    # Only a root this test named, under the fixed prefix.
    assert str(root).startswith('/private/tmp/harness-claude-pty-') and root.parent == Path('/private/tmp')
    shutil.rmtree(root, ignore_errors=True)


class SyntheticSessionTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix='harness-claude-session-'))
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.cwd = Path('/private/tmp/harness-claude-pty-example/work')

    def session_file(self, config_dir, session_id):
        return config_dir / 'projects' / claude_session.session_slug(self.cwd) / f'{session_id}.jsonl'

    def test_a_seeded_session_is_deterministic_and_about_the_asked_length(self):
        first, second, other = (self.folder / name for name in ('a', 'b', 'c'))
        first_id = claude_session.write_session(first, self.cwd, lines=1500, seed=7, version='2.1.341')
        second_id = claude_session.write_session(second, self.cwd, lines=1500, seed=7, version='2.1.341')
        other_id = claude_session.write_session(other, self.cwd, lines=1500, seed=8, version='2.1.341')
        self.assertEqual(first_id, second_id)
        self.assertNotEqual(first_id, other_id)
        body = self.session_file(first, first_id).read_bytes()
        self.assertEqual(body, self.session_file(second, second_id).read_bytes())
        self.assertNotEqual(body, self.session_file(other, other_id).read_bytes())
        texts = [message_text(json.loads(line)) for line in body.decode().splitlines()]
        self.assertEqual(sum(text.count('\n') + 1 for text in texts), 1500)
        self.assertTrue(texts[-1].endswith('SEED END 7'))
        self.assertTrue(all(len(line) <= 48 for text in texts for line in text.split('\n')))

    def test_every_session_line_is_json_with_a_parent_chain(self):
        session_id = claude_session.write_session(self.folder, self.cwd, lines=300, seed=3, version='2.1.341')
        self.assertEqual(claude_session.session_slug(self.cwd), '-private-tmp-harness-claude-pty-example-work')
        rows = [json.loads(line) for line in self.session_file(self.folder, session_id).read_text().splitlines()]
        self.assertGreater(len(rows), 2)
        parent = None
        for number, row in enumerate(rows):
            self.assertEqual(row['parentUuid'], parent)
            self.assertEqual(row['sessionId'], session_id)
            self.assertEqual(row['cwd'], str(self.cwd))
            self.assertEqual(row['type'], 'user' if number % 2 == 0 else 'assistant')
            self.assertEqual(row['message']['role'], row['type'])
            parent = row['uuid']
        self.assertEqual(rows[-1]['type'], 'assistant')

    def test_the_preset_trusts_only_the_run_folder(self):
        claude_session.preset_config(self.folder, self.cwd, claude_session.DUMMY_API_KEY)
        config = json.loads((self.folder / '.claude.json').read_text())
        self.assertTrue(config['hasCompletedOnboarding'])
        self.assertEqual(list(config['projects']), [str(self.cwd)])
        self.assertTrue(config['projects'][str(self.cwd)]['hasTrustDialogAccepted'])
        self.assertEqual(config['customApiKeyResponses']['approved'], [claude_session.DUMMY_API_KEY[-20:]])
        self.assertTrue(claude_session.DUMMY_API_KEY.startswith('sk-ant-'))
        self.assertIn('dummy', claude_session.DUMMY_API_KEY)

    def test_the_environment_stays_inside_the_root(self):
        root = Path('/private/tmp/harness-claude-pty-example')
        env = claude_session.claude_env(root)
        self.assertEqual(env['HOME'], str(root / 'home'))
        self.assertEqual(env['CLAUDE_CONFIG_DIR'], str(root / 'home/.claude'))
        self.assertEqual(env['TMPDIR'], str(root / 't'))
        self.assertEqual(env['ANTHROPIC_API_KEY'], claude_session.DUMMY_API_KEY)
        self.assertEqual(env['DISABLE_AUTOUPDATER'], '1')
        self.assertEqual(env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'], '1')
        self.assertEqual(env['TERM'], 'xterm-256color')

    def test_key_stream_is_letters_and_spaces_starting_with_a_letter(self):
        stream = claude_session.key_stream(320, seed=5)
        self.assertEqual(len(stream), 320)
        self.assertRegex(stream, r'\A[a-z][a-z ]*\Z')
        self.assertNotIn('  ', stream)
        self.assertEqual(stream, claude_session.key_stream(320, seed=5))
        self.assertNotEqual(stream, claude_session.key_stream(320, seed=6))


@unittest.skipUnless(sys.platform == 'darwin', 'macOS sandbox')
class IsolationPolicyTests(unittest.TestCase):
    def setUp(self):
        self.root = new_root('policy')
        self.root.mkdir()
        self.addCleanup(remove_root, self.root)
        self.policy = self.root / 'isolation.sb'
        self.policy.write_text(claude_pty.isolation_policy(self.root))

    def sandboxed(self, *command):
        return subprocess.run(['/usr/bin/sandbox-exec', '-f', str(self.policy), *command],
                              capture_output=True, timeout=30)

    def test_the_policy_refuses_writes_outside_the_root_and_non_loopback_network(self):
        outside = Path('/private/tmp') / f'outside-{uuid.uuid4().hex}'
        self.addCleanup(lambda: outside.unlink(missing_ok=True))
        self.assertNotEqual(self.sandboxed('/usr/bin/touch', str(outside)).returncode, 0)
        self.assertFalse(outside.exists())
        self.assertEqual(self.sandboxed('/usr/bin/touch', str(self.root / 'inside')).returncode, 0)
        network = self.sandboxed('/usr/bin/curl', '--silent', '--max-time', '5', 'http://1.1.1.1:80/')
        self.assertNotEqual(network.returncode, 0)
        self.assertEqual(network.stdout, b'')

    def test_the_policy_keeps_the_real_claude_config_and_keychain_out_of_reach(self):
        home = claude_pty.real_home()
        policy = self.policy.read_text()
        self.assertIn(f'(deny file-read* file-write* (subpath {json.dumps(str(home / ".claude"))})', policy)
        self.assertIn(f'(literal {json.dumps(str(home / ".claude.json"))})', policy)
        self.assertIn('(deny process-exec (literal "/usr/bin/security"))', policy)
        self.assertNotEqual(self.sandboxed('/usr/bin/security', 'help').returncode, 0)


class RootTests(unittest.TestCase):
    def test_start_refuses_a_root_that_is_not_new_or_not_ours(self):
        for root in (Path('/private/tmp/harness-connected-x'), Path('/private/tmp/harness-claude-pty-a/b'),
                     Path('/tmp/harness-claude-pty-x')):
            with self.assertRaisesRegex(ValueError, 'harness-claude-pty'):
                claude_pty.ClaudePty.start(Path('/usr/bin/false'), root, cols=80, rows=24, session_lines=10, seed=1)
        root = new_root('existing')
        root.mkdir()
        self.addCleanup(remove_root, root)
        with self.assertRaisesRegex(ValueError, 'new'):
            claude_pty.ClaudePty.start(Path('/usr/bin/false'), root, cols=80, rows=24, session_lines=10, seed=1)


@unittest.skipUnless(sys.platform == 'darwin' and shutil.which('claude'), 'macOS with Claude Code on PATH')
class ClaudeCodeTests(unittest.TestCase):
    def test_claude_resumes_the_session_without_a_prompt_and_echoes_keys(self):
        root = new_root('resume')
        self.addCleanup(remove_root, root)
        session = claude_pty.ClaudePty.start(Path(shutil.which('claude')), root, cols=80, rows=24,
                                             session_lines=300, seed=11)
        self.addCleanup(session.close)
        session.wait_ready()
        keys = session.type_keys(claude_session.key_stream(5, seed=11))
        self.assertEqual(len(keys), 5)
        for key in keys:
            self.assertIsInstance(key['firstByteUs'], int)
            self.assertGreater(key['firstByteUs'], 0)
            self.assertGreaterEqual(key['redrawEndUs'], key['firstByteUs'])


class RecordedFixtureTests(unittest.TestCase):
    def test_recorded_fixture_has_no_paths_names_or_ids(self):
        raw = FIXTURE.read_bytes()
        self.assertLessEqual(len(raw), 256 * 1024)
        fixture = json.loads(raw)
        self.assertEqual(fixture['schema'], 1)
        self.assertRegex(fixture['claudeVersion'], r'^\d+\.\d+\.\d+$')
        self.assertEqual(len(fixture['keys']), 40)
        decoded = b''.join(base64.b64decode(chunk) for key in fixture['keys'] for chunk in key['chunks'])
        self.assertTrue(all(key['chunks'] for key in fixture['keys']))
        user = getpass.getuser().encode()
        for body in (raw, decoded):
            for needle in (b'/Users/', b'/private/tmp/', b'/home/', b'harness-claude-pty', b'@', user):
                self.assertNotIn(needle, body)
            self.assertIsNone(UUID_PATTERN.search(body))


def message_text(row):
    content = row['message']['content']
    return content if isinstance(content, str) else ''.join(part['text'] for part in content)


if __name__ == '__main__':
    unittest.main()
