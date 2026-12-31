import hashlib, json, os, subprocess, sys
# The tmux the installer brings, checked by its hash, on the job's own path.
place = sys.argv[1]; name = 'darwin-arm64' if os.uname().machine == 'arm64' else 'darwin-x64'
def entry(x):
    if isinstance(x, dict):
        if name in x: return x[name]
        for v in x.values():
            found = entry(v)
            if found: return found
e = entry(json.load(open(place + '/tmux.json')))
file = place + '/tmux.tar.gz'; subprocess.run(['curl', '-fsSL', '--retry', '2', '-o', file, e['url']], check=True)
assert hashlib.sha256(open(file, 'rb').read()).hexdigest() == e['sha256']
subprocess.run(['tar', '-xzf', file, '-C', place], check=True)
root = next(d for d in os.listdir(place) if os.path.exists(f'{place}/{d}/bin/tmux'))
subprocess.run([f'{place}/{root}/bin/tmux', '-V'], check=True)
open(os.environ['GITHUB_PATH'], 'a').write(f'{place}/{root}/bin\n')
