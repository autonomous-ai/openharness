"""The sweep removes only the caches of closed PRs and gone branches, and never confuses them with reachable branch,
open PR or release caches."""
import contextlib
import copy
import importlib.util
import io
import json
from pathlib import Path
import re
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, unquote, urlsplit

spec = importlib.util.spec_from_file_location('cache_pruner', Path(__file__).resolve().parents[1] / 'prune-finished-caches.py')
pruner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pruner)

WORKFLOW = Path(__file__).resolve().parents[2] / '.github' / 'workflows' / 'cache-cleanup.yml'
MB = 1_000_000
OWN_PAGES = object()


def cache(identifier, ref, size=MB):
    return dict(id=identifier, ref=ref, size_in_bytes=size)


class FakeClient:
    """GitHub as the sweep reads it. prs and branches give each read's answer in turn (the last one repeats): a PR's
    state, a branch's existence, an exception to raise, or any other value as the raw answer."""
    repository = 'owner/repo'

    def __init__(self, caches, prs=None, branches=None):
        self.caches = caches
        self.prs = {number: list(answers) for number, answers in (prs or {}).items()}
        self.branches = {name: list(answers) for name, answers in (branches or {}).items()}
        self.calls = []
        self.missing = set()
        self.inventory = OWN_PAGES  # or the inventory's one answer: an exception to raise or the raw value

    @staticmethod
    def answer(answers):
        return answers.pop(0) if len(answers) > 1 else answers[0]

    def api(self, path='', method='GET'):
        self.calls.append((method, path))
        if not path:
            return dict(full_name=self.repository, default_branch='main')
        if method == 'DELETE':
            if int(path.rsplit('/', 1)[1]) in self.missing:
                raise pruner.NotFound('evicted')
            return None
        if path.startswith('pulls/'):
            answer = self.answer(self.prs[int(path.removeprefix('pulls/'))])
            if isinstance(answer, Exception):
                raise answer
            # A fork's PR answers the same as ours: its caches are scoped to this repository's refs/pull/N/merge.
            return dict(state=answer, head=dict(repo=dict(full_name='fork/repo'))) if answer in ('open', 'closed') else answer
        if path.startswith('git/ref/'):
            name = unquote(path.removeprefix('git/ref/heads/'))
            answer = self.answer(self.branches[name])
            if isinstance(answer, Exception):
                raise answer
            if answer is True:
                return dict(ref=f'refs/heads/{name}')
            if answer is False:
                raise pruner.NotFound('deleted branch')
            return answer
        if self.inventory is not OWN_PAGES:
            if isinstance(self.inventory, Exception):
                raise self.inventory
            return self.inventory
        query = parse_qs(urlsplit(path).query)
        if urlsplit(path).path != 'actions/caches' or query != dict(
                per_page=['100'], page=query['page'], sort=['created_at'], direction=['asc']):
            raise AssertionError('inventory request changed scope')
        page = int(query['page'][0])
        return dict(actions_caches=copy.deepcopy(self.caches[(page - 1) * 100:page * 100]))

    @property
    def deleted(self):
        return [int(path.rsplit('/', 1)[1]) for method, path in self.calls if method == 'DELETE']

    def reads(self, prefix):
        return [path for method, path in self.calls if method == 'GET' and path.startswith(prefix)]


class SweepRemovesFinishedWork(unittest.TestCase):
    def test_closed_prs_of_ours_and_of_a_fork_are_removed(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge'), cache(102, 'refs/pull/18/merge'),
                             cache(103, 'refs/pull/17/merge')],
                            prs={17: ['closed'], 18: ['closed']})
        result = pruner.sweep(client, apply=True)
        self.assertEqual(result['status'], 'passed')
        self.assertEqual(client.deleted, [101, 103, 102])
        self.assertEqual(result['removed']['closed_pr']['refs'], ['refs/pull/17/merge', 'refs/pull/18/merge'])

    def test_deleted_branch_is_removed(self):
        # A name git accepts can hold what a URL or gh's {owner} placeholder reads: each is quoted in the read's path.
        name = 'feature/{owner}&probe#1%+@x'
        client = FakeClient([cache(101, f'refs/heads/{name}')], branches={name: [False]})
        result = pruner.sweep(client, apply=True)
        self.assertEqual(result['status'], 'passed')
        self.assertEqual(client.reads('git/ref/'), ['git/ref/heads/feature/%7Bowner%7D%26probe%231%25%2B%40x'] * 2)
        self.assertEqual(client.deleted, [101])
        self.assertEqual(result['removed']['gone_branch']['refs'], [f'refs/heads/{name}'])


class SweepKeepsReachableWork(unittest.TestCase):
    def test_open_pr_existing_branch_default_branch_tags_and_other_shapes_are_kept(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge'), cache(102, 'refs/heads/work'),
                             cache(103, 'refs/heads/main'), cache(104, 'refs/tags/v1.2.55_desktop'),
                             cache(105, 'refs/pull/17/head'), cache(106, 'refs/pull/0/merge'),
                             cache(107, 'refs/pull/017/merge'), cache(108, 'refs/heads/bad..name'),
                             cache(109, 'refs/heads/'), cache(110, 'refs/remotes/origin/work')],
                            prs={17: ['open']}, branches={'work': [True]})
        result = pruner.sweep(client, apply=True)
        self.assertEqual(client.deleted, [])
        # Only an open PR and an existing branch need a read; the rest are kept by their shape alone.
        self.assertEqual(client.reads('pulls/') + client.reads('git/ref/'), ['pulls/17', 'git/ref/heads/work'])
        self.assertEqual((result['status'], result['summary']), ('passed', 'nothing to remove'))

    def test_unreadable_state_keeps_that_ref_and_removes_the_rest(self):
        odd = [('pr', RuntimeError('GET pulls/17 failed')), ('pr', pruner.NotFound('pulls/17')),
               ('pr', TimeoutError('cache cleanup budget exhausted')), ('pr', 'merged'), ('pr', None),
               ('pr', dict(state='reopened')), ('branch', RuntimeError('GET git/ref failed')),
               ('branch', dict(ref='refs/heads/other')), ('branch', [dict(ref='refs/heads/work')])]
        for kind, answer in odd:
            with self.subTest(kind=kind, answer=answer):
                ref = 'refs/pull/17/merge' if kind == 'pr' else 'refs/heads/work'
                client = FakeClient([cache(101, ref), cache(102, 'refs/pull/18/merge')],
                                    prs={17: [answer], 18: ['closed']}, branches={'work': [answer]})
                result = pruner.sweep(client, apply=True)
                self.assertEqual(client.deleted, [102])
                self.assertEqual([entry['ref'] for entry in result['kept_on_error']], [ref])
                self.assertEqual(result['status'], 'failed')

    def test_unreadable_inventory_removes_nothing(self):
        ref = 'refs/pull/17/merge'
        invalid = [cache(101, ref), cache(True, ref), cache(0, ref), cache(102, ref, size=-1),
                   cache(102, ref, size='1'), cache(102, None), cache(102, 7), None]
        for row in invalid:
            with self.subTest(row=row):
                client = FakeClient([cache(101, ref), row], prs={17: ['closed']})
                with self.assertRaises(ValueError):
                    pruner.sweep(client, apply=True)
                self.assertEqual((client.deleted, client.reads('pulls/')), ([], []))
        for answer in [RuntimeError('GET actions/caches failed'), dict(actions_caches=None), [], None]:
            with self.subTest(answer=answer):
                client = FakeClient([cache(101, ref)], prs={17: ['closed']})
                client.inventory = answer
                with self.assertRaises((ValueError, RuntimeError)):
                    pruner.sweep(client, apply=True)
                self.assertEqual((client.deleted, client.reads('pulls/')), ([], []))

    def test_pr_reopened_or_branch_recreated_between_list_and_delete_is_kept(self):
        for ref, prs, branches in [('refs/pull/17/merge', {17: ['closed', 'open']}, {}),
                                   ('refs/heads/work', {}, {'work': [False, True]})]:
            with self.subTest(ref=ref):
                client = FakeClient([cache(101, ref)], prs=prs, branches=branches)
                result = pruner.sweep(client, apply=True)
                self.assertEqual(client.deleted, [])
                self.assertEqual(result['removed']['closed_pr']['caches'] + result['removed']['gone_branch']['caches'], 0)
                self.assertEqual(result['summary'], 'nothing to remove')

    def test_unreadable_state_at_the_read_before_delete_keeps_that_ref(self):
        for ref, prs, branches in [('refs/pull/17/merge', {17: ['closed', RuntimeError('GET pulls/17 failed')]}, {}),
                                   ('refs/heads/work', {}, {'work': [False, dict(ref='refs/heads/other')]})]:
            with self.subTest(ref=ref):
                client = FakeClient([cache(101, ref), cache(102, 'refs/pull/18/merge')],
                                    prs={**prs, 18: ['closed']}, branches=branches)
                result = pruner.sweep(client, apply=True)
                self.assertEqual(client.deleted, [102])
                self.assertEqual([entry['ref'] for entry in result['kept_on_error']], [ref])
                self.assertEqual(result['status'], 'failed')

    def test_cache_gone_before_its_delete_is_skipped(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge'), cache(102, 'refs/pull/17/merge', size=2 * MB)],
                            prs={17: ['closed']})
        client.missing.add(101)
        result = pruner.sweep(client, apply=True)
        self.assertEqual(result['status'], 'passed')
        self.assertEqual(client.deleted, [101, 102])
        self.assertEqual(result['removed']['closed_pr'], dict(refs=['refs/pull/17/merge'], caches=1, bytes=2 * MB))

    def test_dry_run_deletes_nothing(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge')], prs={17: ['closed']})
        result = pruner.sweep(client)
        self.assertEqual(client.deleted, [])
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['selected']['closed_pr'], dict(refs=['refs/pull/17/merge'], caches=1, bytes=MB))
        self.assertEqual(result['summary'], 'would remove 1 cache, 1.0 MB')


class SweepIsBounded(unittest.TestCase):
    def test_inventory_is_read_once_in_bounded_pages(self):
        rows = [cache(i, 'refs/pull/17/merge', size=i) for i in range(1, 102)]
        client = FakeClient(rows, prs={17: ['closed']})
        result = pruner.sweep(client, apply=True)
        self.assertEqual(client.reads('actions/caches'), [
            'actions/caches?per_page=100&page=1&sort=created_at&direction=asc',
            'actions/caches?per_page=100&page=2&sort=created_at&direction=asc'])
        self.assertEqual(len(client.deleted), 101)
        self.assertEqual(result['removed']['closed_pr']['bytes'], sum(range(1, 102)))
        full = [cache(i, 'refs/pull/17/merge') for i in range(1, 100 * pruner.PAGES + 1)]
        client = FakeClient(full, prs={17: ['closed']})
        with self.assertRaises(ValueError):
            pruner.sweep(client, apply=True)
        self.assertEqual(len(client.reads('actions/caches')), pruner.PAGES)
        self.assertEqual(client.deleted, [])

    def test_refs_looked_at_per_run_are_capped_oldest_first(self):
        client = FakeClient([cache(101, 'refs/heads/main'), cache(102, 'refs/pull/17/merge'),
                             cache(103, 'refs/pull/18/merge'), cache(104, 'refs/pull/19/merge')],
                            prs={17: ['closed'], 18: ['closed'], 19: ['closed']})
        with patch.object(pruner, 'REF_CAP', 2):
            result = pruner.sweep(client, apply=True)
        self.assertEqual(client.deleted, [102, 103])
        self.assertNotIn('pulls/19', client.reads('pulls/'))
        self.assertEqual(result['refs_left'], 1)
        self.assertEqual(result['summary'], 'removed 2 caches, 2.0 MB; 1 ref left for the next run')


class SweepReport(unittest.TestCase):
    def test_report_counts_caches_and_bytes_by_kind(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge', size=4 * MB), cache(102, 'refs/heads/done', size=2 * MB),
                             cache(103, 'refs/pull/17/merge', size=MB), cache(104, 'refs/pull/18/merge')],
                            prs={17: ['closed'], 18: [RuntimeError('GET pulls/18 failed')]},
                            branches={'done': [False]})
        result = pruner.sweep(client, apply=True)
        self.assertEqual(result['removed'], dict(
            closed_pr=dict(refs=['refs/pull/17/merge'], caches=2, bytes=5 * MB),
            gone_branch=dict(refs=['refs/heads/done'], caches=1, bytes=2 * MB)))
        self.assertEqual(result['selected'], result['removed'])
        self.assertEqual(result['kept_on_error'], [dict(ref='refs/pull/18/merge', error='GET pulls/18 failed')])
        self.assertEqual(result['summary'], 'removed 3 caches, 7.0 MB; 1 ref kept on error')

    def test_a_ref_kept_on_error_fails_the_run_after_the_report(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge'), cache(102, 'refs/pull/18/merge')],
                            prs={17: [RuntimeError('GET pulls/17 failed')], 18: ['closed']})
        out = io.StringIO()
        with patch.object(pruner, 'Client', lambda repository: client), \
                patch.object(sys, 'argv', ['prune', '--repo', 'owner/repo', '--apply']), \
                contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as stop:
            pruner.main()
        self.assertEqual(stop.exception.code, 1)
        self.assertEqual(json.loads(out.getvalue())['kept_on_error'][0]['ref'], 'refs/pull/17/merge')
        self.assertEqual(client.deleted, [102])

    def test_a_run_without_apply_previews_the_sweep(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge')], prs={17: ['closed']})
        out = io.StringIO()
        with patch.object(pruner, 'Client', lambda repository: client), \
                patch.object(sys, 'argv', ['prune', '--repo', 'owner/repo']), contextlib.redirect_stdout(out):
            pruner.main()
        self.assertEqual(json.loads(out.getvalue())['summary'], 'would remove 1 cache, 1.0 MB')
        self.assertEqual(client.deleted, [])

    def test_the_old_modes_are_gone(self):
        def offline(repository):
            raise AssertionError('reached GitHub')
        for argv in [['--pull-request', '17'], ['--deleted-branch', 'work']]:
            with self.subTest(argv=argv):
                with patch.object(pruner, 'Client', offline), \
                        patch.object(sys, 'argv', ['prune', '--repo', 'owner/repo', *argv]), \
                        contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as stop:
                    pruner.main()
                self.assertEqual(stop.exception.code, 2)


class ClientGuards(unittest.TestCase):
    def test_client_distinguishes_missing_from_auth_failure_and_bounds_calls(self):
        client = pruner.Client('owner/repo')
        for status, error in [('404', pruner.NotFound), ('403', RuntimeError)]:
            with patch.object(pruner.subprocess, 'run', return_value=SimpleNamespace(returncode=1, stdout='', stderr=f'gh: failed (HTTP {status})')) as run:
                with self.assertRaises(error):
                    client.api('git/ref/heads/work')
                self.assertLessEqual(run.call_args.kwargs['timeout'], 20)
        with patch.object(pruner.subprocess, 'run', side_effect=subprocess.TimeoutExpired(['gh'], 20)):
            with self.assertRaises(subprocess.TimeoutExpired):
                client.api()

    def test_wrong_repository_and_exhausted_budget_fail_closed(self):
        client = FakeClient([cache(101, 'refs/pull/17/merge')], prs={17: ['closed']})
        client.api = lambda *a, **k: dict(full_name='elsewhere/repo', default_branch='main')
        with self.assertRaises(ValueError):
            pruner.sweep(client, apply=True)
        with patch.object(pruner.subprocess, 'run') as run:
            with self.assertRaises(TimeoutError):
                pruner.Client('owner/repo', budget=0).api()
            run.assert_not_called()


class TheWorkflow(unittest.TestCase):
    """Who starts the sweep and what it runs, read from the workflow's text."""

    def setUp(self):
        self.text = WORKFLOW.read_text()

    def test_only_this_repository_starts_it_and_no_event_field_steers_it(self):
        # A ref's deletion here or the schedule, each on the default branch's head: no fork or PR starts a run.
        on = self.text.split('\non:\n', 1)[1].split('\n\n', 1)[0]
        self.assertEqual(re.findall(r'(?m)^  ([a-z_]+):', on), ['delete', 'schedule'])
        self.assertIn('\npermissions:\n  contents: read\n  actions: write\n  pull-requests: read\n\n', self.text)
        # The token is the one value a run is given: no event field reaches a shell, a checkout or a condition.
        self.assertEqual({value.strip() for value in re.findall(r'\$\{\{(.*?)\}\}', self.text, re.S)}, {'github.token'})
        # The checkout is the run's own commit, and it holds the script alone; other inputs, such as
        # persist-credentials, are free.
        checkout = self.text.split('- uses: actions/checkout@', 1)[1].split('\n      - ', 1)[0]
        inputs = dict(re.findall(r'(?m)^          ([\w-]+): (.*)$', checkout))
        self.assertFalse({'ref', 'repository'} & set(inputs))
        self.assertEqual((inputs.get('sparse-checkout'), inputs.get('sparse-checkout-cone-mode')),
                         ('/scripts/prune-finished-caches.py', 'false'))

    def test_every_run_sweeps_so_a_newer_waiting_run_drops_none(self):
        # GitHub keeps one waiting run per group and cancels an older waiting one: a run that skipped its sweep, a tag's
        # deletion, would drop the sweep of the branch deletion it replaced.
        self.assertIn('\nconcurrency:\n  group: cache-cleanup\n  cancel-in-progress: false\n', self.text)
        self.assertNotRegex(self.text, r'(?m)^\s+if:')


if __name__ == '__main__':
    unittest.main()
