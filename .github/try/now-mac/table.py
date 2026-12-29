#!/usr/bin/env python3

import json,os,statistics as S,sys
H=os.path.dirname(os.path.abspath(__file__))
RUNS=sys.argv[1:] or open(os.path.join(H,'RUNS')).read().split()
rows=[]
for r in RUNS:
  p=f"{H}/out/{r}/results.jsonl"
  if not os.path.exists(p): print("no results yet:",r); continue
  for l in open(p): d=json.loads(l); d["r"]=r; rows.append(d)
def ms(v):
  v=[x for x in v if x is not None]
  return f'{S.median(v)/1000:.1f} / {max(v)/1000:.1f}' if v else '-'
def goon(d): return next((r['ms'] for r in d.get('requests',[]) if r['acct']=='B'),None)
def rest(d):
  g=goon(d)
  if g is None: return None
  return next((r['ms'] for r in d['rows'] if r['ms']>=g and r.get('act')=='idle' and r['home']=='B'),None)
def n(f,D): return f'{sum(1 for d in D if f(d))}/{len(D)}'
def copies(d):
  mark='MSGMARK%s%s%d'%(d['engine'],d['case'],d['run']); n=0
  for l in open(f"{H}/out/{d['r']}/{d['case']}-{d['run']}.jsonl"):
    if mark not in l: continue
    e=json.loads(l); p=e.get('payload') or {}
    if d['engine']=='claude': n+=e.get('type')=='user' or (e.get('attachment') or {}).get('type')=='queued_command'
    else: n+=e['type']=='response_item' and p.get('role')=='user'
  return n
print('| engine | case | taken | start s (median / slowest) | first request on the new account s | goes on by itself | at rest after | next message answered there | ordinary switch back | prompt kept | old file whole | old engine, tools left |')
print('|'+'---|'*12)
keys=[]
for d in rows:
  k=(d['engine'],d['case'])
  if k not in keys: keys.append(k)
for k in sorted(keys):
  if k[1].startswith('msg') or k[1].startswith('copy') or k[1]=='permsg': continue
  D=[d for d in rows if (d['engine'],d['case'])==k]; ok=[d for d in D if not d.get('err')]
  t=lambda d:(d.get('started') or [{}])[0].get('home')=='B' and d['after']['home']=='B'
  print(f"| {k[0]} | {k[1]} | {n(t,ok)}{' ('+str(len(D)-len(ok))+' not run)' if len(D)>len(ok) else ''} | {ms([d['started'][0]['ms'] for d in ok if d['started']])} | {ms([goon(d) for d in ok])} | {n(lambda d:len(d['told'])==1,ok)} | {n(lambda d:rest(d) is not None,ok)} | {n(lambda d:d['goesOn'] and d['afterwardsAcct']=='B',ok)} | {n(lambda d:(d.get('back') or {}).get('home')=='A',ok)} | {n(lambda d:d.get('promptInFile',True),ok)} | {n(lambda d:d['filePrefixKept'] and not d['badLines'],ok)} | {sum(d['oldEngineAlive'] for d in ok)}, {sum(d['oldChildrenAlive'] for d in ok)} of {sum(d['oldChildren'] for d in ok)} |")
for d in rows:
  if d.get('err'): print('ERR',d['r'],d['engine'],d['case'],d['run'],d['err'][:200])
odd=[d for d in rows if not d.get('err') and isinstance(d.get('answer'),dict) and d['answer'].get('state')!='done' and not d['case'].startswith('copy') and d['case'] not in('two','clitext')]
for d in odd: print('ANSWER',d['r'],d['engine'],d['case'],d['run'],json.dumps(d['answer']))
M=[d for d in rows if d.get('message') and not d.get('err')]
if M:
  print('\n| engine | sent | at, s from the press | old account saw it | new account saw it first, s (as) | times in the conversation as a message | what the sender was told, then |\n'+'|'+'---|'*7)
  for d in sorted(M,key=lambda d:(d['engine'],d['case'],d['run'])):
    m=d['message']; r=m.get('reached') or {}
    a=m.get('answer'); a=a.get('delivered',a) if isinstance(a,dict) else a
    a=a[0] if isinstance(a,list) and a else a; a=' '.join(str(a[x]) for x in('state','via','code') if isinstance(a,dict) and a.get(x)) if isinstance(a,dict) else str(a)
    b=r.get('B'); k=copies(d); print(f"| {d['engine']} | {d['case']} {d['run']} | {(m['afterPress'] if m.get('afterPress') is not None else -(d.get('sentBefore') or 0))/1000:+.1f} | {r['A']['ms']/1000 if r.get('A') else 'no'} | {str(b['ms']/1000)+' ('+b['what']+')' if b else 'NEVER'} | {k} | {a}; {' > '.join(m.get('states',[]))} |")
C=[d for d in rows if d.get('copy') and not d.get('err')]
for d in C: print('COPY',d['engine'],d['case'],d['run'],json.dumps(d['answer'])[:200],'lost bytes',d['copy']['lostBytes'],'lines',d['copy']['lostLines'],'transcript',(d['copy'].get('rowTranscript') or '-')[-40:],'goes on',d['goesOn'],'prompt',d['promptInFile'],[r['ms'] for r in d['started']])
