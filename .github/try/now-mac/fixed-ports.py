import sys
def edit(p, a, b):
    s = open(p).read(); assert s.count(a) == 1, (p, s.count(a)); open(p, 'w').write(s.replace(a, b))
edit(sys.argv[1] + '/e2e/harness/daemon.ts', "async function freePort(): Promise<number> {\n", "async function freePort(): Promise<number> {\n  if (process.env.RIG) return 8124\n")
edit(sys.argv[1] + '/e2e/harness/fakeBackend.ts', "server.listen(0, '127.0.0.1', done)", "server.listen(process.env.RIG ? 8125 : 0, '127.0.0.1', done)")
