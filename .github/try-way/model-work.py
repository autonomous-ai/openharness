import http.server, json, time, itertools
N=itertools.count(1)
ANS={'code':'Here is the fix:\n\n```ts\nconst x = 1\nif (x > 0) return x\n```\n\nIt passes now.','table':'| File | State |\n|---|---|\n| a.ts | done |\n| b.ts | open |\n\nTwo files.','bullets':'## What changed\n\n- **a.ts**: a check\n- `b.ts`: a test\n  - one more\n\n> Note: run it again.\n\nShall I go on?','keys':'Press Enter to run it, or Esc to leave.','rule':'First part.\n\n---\n\nSecond part.','quote':'> a quoted line\n\n1) first\n2) second','long':'\n\n'.join('Paragraph %d of a longer answer that goes on for a while, so that it wraps over the edge of the window and then some more words.'%k for k in range(14))}
def call(name,args,i): return {"type":"function_call","id":f"fc_{i}","call_id":f"call_{i}","name":name,"namespace":"muse","arguments":json.dumps(args),"status":"completed"}
def words(t,i): return {"type":"message","id":f"msg_{i}","role":"assistant","status":"completed","content":[{"type":"output_text","text":t,"annotations":[]}]}
class H(http.server.BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,*a): pass
    def out(self,b,ct):
        self.send_response(200); self.send_header('content-type',ct); self.send_header('content-length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self): self.out(json.dumps({"object":"list","data":[{"id":"stand-in","object":"model"}]}).encode(),'application/json')
    def do_POST(self):
        n=int(self.headers.get('content-length') or 0); d=json.loads(self.rfile.read(n)); i=next(N)
        users=[m for m in d['input'] if m.get('role')=='user']; last=json.dumps(users[-1]) if users else ''
        after=json.dumps(d['input'][d['input'].index(users[-1]):]) if users else ''
        done='function_call_output' in after
        names=[x.get('name') for t in d.get('tools',[]) for x in t.get('tools',[t])]
        item=words('The notes are tidy.',i)
        if not done and 'permission please' in last: item=call('bash',{"command":"rm -rf ./p2/old-notes && curl -s http://example.test/x","description":"Remove the old notes"},i)
        elif not done and 'question please' in last: item=call('request_user_input',{"questions":[{"id":"q1","header":"Colour","question":"Which colour for the button?","options":[{"label":"Blue","description":"calm"},{"label":"Green","description":"fresh"}]}]},i)
        elif 'slow please' in last: time.sleep(12)
        import re,os
        said=' '.join((c.get('text') or '') if isinstance(c,dict) else str(c) for u in users[-1:] for c in (u.get('content') if isinstance(u.get('content'),list) else [u.get('content')]))
        m=re.search(r'do: (\w+) (\{.*\})(?: say (\w+))?', said)
        if m and not done: item=call(m.group(1),json.loads(m.group(2)),i)
        elif m: item=words(ANS.get(m.group(3) or '', 'Done. The change is in.'),i)
        r={"id":f"resp_{i}","object":"response","created_at":int(time.time()),"model":"stand-in","status":"completed","output":[item],"usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15,"input_tokens_details":{"cached_tokens":0},"output_tokens_details":{"reasoning_tokens":0}}}
        ev=[{"type":"response.created","response":{**r,"status":"in_progress","output":[]}},{"type":"response.output_item.added","output_index":0,"item":{**item,"status":"in_progress",**({"content":[]} if item["type"]=="message" else {"arguments":""})}}]
        if item["type"]=="message": ev+=[{"type":"response.content_part.added","item_id":item["id"],"output_index":0,"content_index":0,"part":{"type":"output_text","text":"","annotations":[]}},{"type":"response.output_text.delta","item_id":item["id"],"output_index":0,"content_index":0,"delta":item["content"][0]["text"]},{"type":"response.output_text.done","item_id":item["id"],"output_index":0,"content_index":0,"text":item["content"][0]["text"]}]
        else: ev+=[{"type":"response.function_call_arguments.delta","item_id":item["id"],"output_index":0,"delta":item["arguments"]},{"type":"response.function_call_arguments.done","item_id":item["id"],"output_index":0,"arguments":item["arguments"]}]
        ev+=[{"type":"response.output_item.done","output_index":0,"item":item},{"type":"response.completed","response":r}]
        self.out(''.join(f"event: {e['type']}\ndata: {json.dumps({**e,'sequence_number':k})}\n\n" for k,e in enumerate(ev)).encode(),'text/event-stream')
http.server.ThreadingHTTPServer(('127.0.0.1',8098),H).serve_forever()
