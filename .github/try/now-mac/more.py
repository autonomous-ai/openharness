import json,glob
for p in sorted(glob.glob('out/*/results.jsonl')):
    for l in open(p):
        d=json.loads(l); print('MORE',p.split('/')[1],d['case'],d['run'],json.dumps((d.get('after') or {}).get('acc')),d.get('err','')[:200])
        print('  starts',[(s['ms'],s['home']) for s in d.get('started',[])],'order',json.dumps(d.get('order'))); print('  queue',json.dumps(d.get('queue')))
        print('  asked',[(q['ms'],q['acct'],q['what']) for q in d.get('requests',[])],'rows',[(r['ms'],r.get('act'),(r.get('acc') or {}).get('show')) for r in d.get('rows',[])])
        for x in d.get('daemon',[]):
            if 'accounts]' in x or 'restart]' in x or 'turn' in x: print('   ',x[11:190])
