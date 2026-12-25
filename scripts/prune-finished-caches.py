#!/usr/bin/env python3
"""Sweep the repository's caches of finished work: closed PRs' (ours or a fork's) and deleted branches'.

Dry-run by default. The whole cache inventory is read once, then each ref's state; with --apply a ref's state is read
again just before its caches go, and only the IDs the inventory gave for that exact ref are deleted. The default
branch, tags, open PRs, existing branches and any other ref shape are kept. A ref whose state cannot be read is kept
and fails the run after the report; an inventory that cannot be read removes nothing.
"""
import argparse
import json
import os
import re
import subprocess
import time
from urllib.parse import quote, urlencode

# 2,000 caches; the repository held 28 on 2026-12-25. A larger inventory removes nothing and fails the run, named.
PAGES = 20
# Refs whose state one run reads, each up to twice, to keep a run near the client's budget; the rest wait for the
# next run.
REF_CAP = 50
KINDS = ('closed_pr', 'gone_branch')
ERRORS = (OSError, ValueError, RuntimeError, subprocess.SubprocessError)


class NotFound(RuntimeError):
    pass


class Client:
    def __init__(self, repository, budget=90):
        if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
            raise ValueError('repository must be owner/name')
        if any(part in {'.', '..'} for part in repository.split('/')):
            raise ValueError('invalid repository')
        self.repository = repository
        self.deadline = time.monotonic() + budget

    def api(self, path='', method='GET'):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('cache cleanup budget exhausted')
        endpoint = f'repos/{self.repository}' + (f'/{path}' if path else '')
        result = subprocess.run(['gh', 'api', '--method', method, endpoint],
                                capture_output=True, text=True, timeout=min(20, remaining))
        if result.returncode:
            if re.search(r'\(HTTP 404\)', result.stderr):
                raise NotFound(endpoint)
            raise RuntimeError(f'{method} {path or "repository"} failed')
        return json.loads(result.stdout) if result.stdout.strip() else None


def default_branch(client):
    repository = client.api()
    if not isinstance(repository, dict) or repository.get('full_name', '').lower() != client.repository.lower():
        raise ValueError('repository identity differs')
    default = repository.get('default_branch')
    if not isinstance(default, str) or not default:
        raise ValueError('repository default branch is unavailable')
    return default


def ref_kind(ref, default):
    """What a ref's caches are removed as once its work is finished; None keeps them without a read."""
    if re.fullmatch(r'refs/pull/[1-9][0-9]*/merge', ref):
        return 'closed_pr'
    if not ref.startswith('refs/heads/') or ref == f'refs/heads/{default}':
        return None
    # The name goes into an API path: only a name git itself accepts is read.
    result = subprocess.run(['git', 'check-ref-format', ref], capture_output=True, timeout=10)
    return None if result.returncode else 'gone_branch'


def finished(client, ref):
    match = re.fullmatch(r'refs/pull/([1-9][0-9]*)/merge', ref)
    if match:
        data = client.api(f'pulls/{match[1]}')
        if not isinstance(data, dict) or data.get('state') not in {'open', 'closed'}:
            raise ValueError('pull request state is unavailable')
        return data['state'] == 'closed'
    try:
        data = client.api('git/ref/' + quote(ref.removeprefix('refs/'), safe='/'))
    except NotFound:
        return True
    if not isinstance(data, dict) or data.get('ref') != ref:
        raise ValueError('branch identity differs')
    return False


def inventory(client):
    """Each cache's id and size by its ref, the refs in the order of their oldest cache."""
    refs, seen = {}, set()
    for page in range(1, PAGES + 1):
        # Oldest first: a new cache lands on the last page, so paging never meets one twice, and the refs read first
        # under the cap are the likeliest to be finished.
        query = urlencode(dict(per_page=100, page=page, sort='created_at', direction='asc'))
        data = client.api(f'actions/caches?{query}')
        caches = data.get('actions_caches') if isinstance(data, dict) else None
        if not isinstance(caches, list):
            raise ValueError('cache inventory is unavailable')
        for cache in caches:
            if not isinstance(cache, dict) or not isinstance(cache.get('ref'), str):
                raise ValueError('invalid cache ref')
            identifier, size = cache.get('id'), cache.get('size_in_bytes')
            if type(identifier) is not int or identifier <= 0 or identifier in seen:
                raise ValueError('invalid or duplicate cache identity')
            if type(size) is not int or size < 0:
                raise ValueError('invalid cache size')
            seen.add(identifier)
            refs.setdefault(cache['ref'], []).append(dict(id=identifier, size_in_bytes=size))
        if len(caches) < 100:
            return refs
    raise ValueError('cache inventory exceeded its page budget')


def plural(count, word):
    return f'{count} {word}' + ('' if count == 1 else 's')


def summary(counts, apply, kept, left):
    caches = sum(c['caches'] for c in counts.values())
    size = sum(c['bytes'] for c in counts.values())
    parts = [f'{"removed" if apply else "would remove"} {plural(caches, "cache")}, {size / 1e6:.1f} MB'
             if caches else 'nothing to remove']
    if kept:
        parts.append(f'{plural(kept, "ref")} kept on error')
    if left:
        parts.append(f'{plural(left, "ref")} left for the next run')
    return '; '.join(parts)


def sweep(client, apply=False):
    default = default_branch(client)
    caches = inventory(client)
    candidates = [(ref, kind) for ref in caches if (kind := ref_kind(ref, default))]
    selected = {kind: dict(refs=[], caches=0, bytes=0) for kind in KINDS}
    removed = {kind: dict(refs=[], caches=0, bytes=0) for kind in KINDS}
    kept, chosen = [], []
    for ref, kind in candidates[:REF_CAP]:
        try:
            if not finished(client, ref):
                continue
        except ERRORS as error:
            kept.append(dict(ref=ref, error=str(error)))
            continue
        chosen.append((ref, kind))
        selected[kind]['refs'].append(ref)
        selected[kind]['caches'] += len(caches[ref])
        selected[kind]['bytes'] += sum(c['size_in_bytes'] for c in caches[ref])
    for ref, kind in chosen if apply else ():
        try:
            # A PR can reopen or a branch be recreated since its first read.
            if not finished(client, ref):
                continue
            for cache in caches[ref]:
                try:
                    client.api(f'actions/caches/{cache["id"]}', method='DELETE')
                except NotFound:
                    continue  # Already evicted or deleted; never substitute another cache.
                removed[kind]['caches'] += 1
                removed[kind]['bytes'] += cache['size_in_bytes']
            removed[kind]['refs'].append(ref)
        except ERRORS as error:
            kept.append(dict(ref=ref, error=str(error)))
    left = max(0, len(candidates) - REF_CAP)
    return dict(repository=client.repository,
                status='failed' if kept else 'passed' if apply else 'ready',
                summary=summary(removed if apply else selected, apply, len(kept), left),
                selected=selected, removed=removed, kept_on_error=kept, refs_left=left)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', default=os.environ.get('GITHUB_REPOSITORY'))
    parser.add_argument('--sweep', action='store_true', required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.repo:
        parser.error('--repo or GITHUB_REPOSITORY is required')
    try:
        result = sweep(Client(args.repo), apply=args.apply)
    except ERRORS as error:
        parser.exit(1, f'cache cleanup failed: {error}\n')
    print(json.dumps(result, indent=2))
    if result['kept_on_error']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
