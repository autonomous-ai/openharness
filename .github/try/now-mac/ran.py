import json,os,sys
d,cases,n=sys.argv[1],sys.argv[2].split(','),int(sys.argv[3]); f=d+'/results.jsonl'
got=[json.loads(l) for l in open(f)] if os.path.exists(f) else []
bad=[f"{c} {i}: {next((str(g.get('err')) for g in got if g['case']==c and g['run']==i),'no result')[:200]}" for c in cases for i in range(1,n+1)
     if not any(g['case']==c and g['run']==i and not g.get('err') and g.get('answer') for g in got)]
print('\n'.join('NOT RUN '+b for b in bad) or f'ran {len(cases)*n} of {len(cases)*n}'); sys.exit(1 if bad else 0)
