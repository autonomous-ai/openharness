import json,glob,sys,os,collections
T=sys.argv[1]; H=os.path.dirname(os.path.abspath(__file__)); msgs=collections.Counter()
for p in sorted(glob.glob(f'{H}/out/*{T}/results.jsonl')):
    r=p.split('/')[-2]
    for l in open(p):
        d=json.loads(l)
        if d.get('err'): print(r,d['case'],d['run'],'ERR',d['err'][:150]); continue
        m=d.get('message') or {}; A=d['after']; en=d.get('ended') or {}; an=d.get('answer') or {}; B=(m.get('reached') or {}).get('B')
        line=[r,d['engine'],d['case'],d['run'],an.get('state') or an.get('error') or an.get('code') or ('two' if 'first' in an else an),d.get('answerMs'),'left',d.get('oldChildrenAlive'),'home',A.get('home'),A.get('act'),json.dumps(A.get('acc') or '')[:150],'stop',en.get('ms'),en.get('starts'),'msg',m.get('inFile'),'B',B and B.get('ms'),'starts',[(s['ms'],s['home']) for s in d.get('started',[])],'goon',sum('GOON' in q['what'] for q in d.get('requests',[]))]
        if r.startswith(('ms','mx')): msgs[(d['engine'],d['case'],A.get('home'),A.get('act'),m.get('inFile'),json.dumps({k:v for k,v in (A.get('acc') or {}).items() if k not in('from','to')}))]+=1
        else: print(*line)
for k,v in sorted(msgs.items()): print(v,*k)
