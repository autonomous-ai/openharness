import json,os,sys
f=sys.argv[1] or os.path.expanduser('~/.claude.json')
j=json.load(open(f)) if os.path.exists(f) else {}
j.update(hasCompletedOnboarding=True,theme='dark',bypassPermissionsModeAccepted=True,customApiKeyResponses={'approved':['sk-ant-stand-in-0000000000000000000000000000'[-20:]],'rejected':[]})
j.setdefault('projects',{}).setdefault(sys.argv[2],{}).update(hasTrustDialogAccepted=True,hasCompletedProjectOnboarding=True)
json.dump(j,open(f,'w'))

g=os.path.join(os.path.dirname(f) if sys.argv[1] else os.path.expanduser('~/.claude'),'settings.json')
c=json.load(open(g)) if os.path.exists(g) else {}
c['skipDangerousModePermissionPrompt']=True
c.setdefault('permissions',{})['allow']=['Bash(sleep:*)','Monitor','Agent','CronCreate','Task','Workflow','ToolSearch']
json.dump(c,open(g,'w'))
