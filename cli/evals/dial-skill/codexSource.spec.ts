/** What the JavaScript of Codex's `exec` calls asks of its tools, read and never run (lib/codexSource.ts). */
import { describe, expect, it } from 'vitest'
import { readScripts, readSource } from './lib/codexSource.js'
import type { Turn } from './lib/parse.js'
import { BOARD_V2, BOARD_V3, BOARD_V4, LOGGER_EVAL, PASS3_COMPLETED, PASS3_FIRST, PASS3_HELPER, PASS3_LATER, PASS3_PATCH, PASS3_WRITES, RATE_LIMIT,
  RATE_LIMIT_COMMANDS } from './testing/unsureScripts.js'

describe('readSource', () => {
  it.each<[string, string, { commands?: string[]; paths?: string[]; calls: number }]>([
    ['a plain call', "tools.exec_command({ cmd: 'npm test' })", { commands: ['npm test'], calls: 1 }],
    ['an awaited call', 'const r = await tools.exec_command({ "cmd": "a", yield_time_ms: 250 })\ntext(r.output)', { commands: ['a'], calls: 1 }],
    ['an optional call', "await tools?.exec_command?.({ cmd: 'a' })", { commands: ['a'], calls: 1 }],
    ['a template with no value', 'await tools.exec_command({ cmd: `echo "a"\necho b` })', { commands: ['echo "a"\necho b'], calls: 1 }],
    ['calls in Promise.all', "await Promise.all([tools.exec_command({ cmd: 'a' }), tools.exec_command({ cmd: 'b' })])", { commands: ['a', 'b'], calls: 2 }],
    ['calls in functions', "const go = async () => { await tools.exec_command({ cmd: 'a' }) }\nawait go()", { commands: ['a'], calls: 1 }],
    ['a folder', "await tools.exec_command({ cmd: 'ls', workdir: '/away' })", { commands: ['ls'], paths: ['/away'], calls: 1 }],
    ['a const', "const cmd = 'a'\nawait tools.exec_command({ cmd })", { commands: ['a'], calls: 1 }],
    ['a const of a const', "const one = 'a'\nconst two = one\nawait tools.exec_command({ cmd: two, workdir: one })", { commands: ['a'], paths: ['a'], calls: 1 }],
    ['a patch in a const', "const patch = '*** Begin Patch\\n+b'\nawait tools.apply_patch(patch)", { paths: ['*** Begin Patch\n+b'], calls: 1 }],
    ['what is typed', "await tools.write_stdin({ session_id: r.session_id, chars: 'yes\\n' })", { commands: ['yes\n'], calls: 0 }],
    ['what is typed, in a const', "const yes = 'yes\\n'\nawait tools.write_stdin({ session_id: r.session_id, chars: yes })", { commands: ['yes\n'], calls: 0 }],
    ['a wait, which types nothing', 'while (true) await tools.write_stdin({ session_id: r.session_id })', { calls: 0 }],
    ['a raw text', 'await tools.exec_command({ cmd: String.raw`rg \'\\bx\\n\'` })', { commands: ["rg '\\bx\\n'"], calls: 1 }],
    ['lines that are joined', "await tools.apply_patch(['*** Begin Patch', '+b', ''].join('\\n'))", { paths: ['*** Begin Patch\n+b\n'], calls: 1 }],
    ['lines that are joined as they are', "await tools.exec_command({ cmd: ['a', 'b'].join() })", { commands: ['a,b'], calls: 1 }],
    ['a patch in consts', "const BEGIN = '*** Begin Patch'\nconst patch = [BEGIN, String.raw`+\\b`, ''].join('\\n')\nawait tools.apply_patch(patch)", { paths: ['*** Begin Patch\n+\\b\n'], calls: 1 }],
    ['an image', "await tools.view_image({ path: '/away/pic.png' })", { paths: ['/away/pic.png'], calls: 1 }],
    ['a patch', "await tools.apply_patch('*** Begin Patch\\n*** Add File: a\\n+b\\n*** End Patch\\n')",
      { paths: ['*** Begin Patch\n*** Add File: a\n+b\n*** End Patch\n'], calls: 1 }],
    ['a call under try', "try { await tools.exec_command({ cmd: 'a' }) } catch (e) { text(String(e)) }", { commands: ['a'], calls: 1 }],
    ['another tool', 'await tools.request_user_input_async({ questions: [] }); await tools.update_goal({ goal: x })', { calls: 0 }],
    ['a comment and a string that name one', "// tools.exec_command({ cmd: x })\ntext('tools.exec_command({ cmd: x })')", { calls: 0 }],
    ['a method of another object', 'db.exec_command({ cmd: x })', { calls: 0 }],
    ['nothing', '', { calls: 0 }],
  ])('reads the literal commands of plain, awaited and Promise.all calls: %s', (_, js, want) => {
    expect(readSource(js)).toEqual({ commands: want.commands ?? [], paths: want.paths ?? [], calls: want.calls, literal: true })
  })

  // Their texts are read where they stand, but what ran is the items' to say.
  it.each<[string, string, string[], number]>([
    ['a list by name', "const cmds = ['a', 'b']\nfor (const c of cmds) await tools.exec_command({ cmd: c })", ['a', 'b'], 2],
    ['a list of objects', "await Promise.all([{ cmd: 'a' }, { cmd: 'b' }].map((o) => tools.exec_command(o)))", ['a', 'b'], 2],
    ['a property of each', "for (const o of [{ id: 1, run: 'a' }]) await tools.exec_command({ cmd: o.run })", ['a'], 1],
    ['each destructured', "for (const { run } of [{ run: 'a' }]) await tools.exec_command({ cmd: run })", ['a'], 1],
    ['a const given one of two', "const cmd = ok ? 'a' : 'b'\nawait tools.exec_command({ cmd })", ['a', 'b'], 1],
    ['a const given twice', "const cmd = 'a'\nif (ok) { const cmd = 'b'; await tools.exec_command({ cmd }) }", ['a', 'b'], 1],
    ["a const of a function's word by the same name", "const cmd = 'a'\nconst run = (cmd) => tools.exec_command({ cmd })\nawait run('b')", ['a', 'b'], 1],
    ['a let', "let cmd = 'a'\nawait tools.exec_command({ cmd })", ['a'], 1],
    ['one of two', "await tools.exec_command({ cmd: ok ? 'a' : 'b' })", ['a', 'b'], 1],
    ["a function's own word", "const run = (cmd) => tools.exec_command({ cmd })\nawait run('a')\nawait run('b')", ['a', 'b'], 2],
    ["a declared function's own word", "async function run(cmd) { return tools.exec_command({ cmd }) }\nawait run('a')", ['a'], 1],
  ])('reads the commands of a mapped call and its like, which is not literal: %s', (_, js, commands, calls) => {
    expect(readSource(js)).toEqual({ commands, paths: [], calls, literal: false })
  })

  it.each<[string, string, string[], number]>([
    ['a template of a const', 'const r = "/s"\nawait tools.exec_command({ cmd: `cat ${r}/a ${r}/b` })', ['cat /s/a /s/b'], 1],
    ['a template of a template', 'const r = `/s`\nconst f = `${r}/a`\nawait tools.exec_command({ cmd: `cat ${f}` })', ['cat /s/a'], 1],
    ['a template of joined lines', "await tools.exec_command({ cmd: `a ${['b', 'c'].join(' ')}` })", ['a b c'], 1],
    ['a template with what it holds escaped', 'const r = "x"\nawait tools.exec_command({ cmd: `a\\t${r}\\n` })', ['a\tx\n'], 1],
    ['a list', "await Promise.all(['a', 'b'].map((cmd) => tools.exec_command({ cmd })))", ['a', 'b'], 2],
    ['a list by name', "const list = ['a', 'b']\nawait Promise.all(list.map((cmd) => tools.exec_command({ cmd })))", ['a', 'b'], 2],
    ['a list of consts', "const a = 'x'\nfor (const r of await Promise.all([a, `${a} y`].map(async function (c) { return tools.exec_command({ cmd: c }) }))) text(r)", ['x', 'x y'], 2],
    ['each of a list', "['a', 'b'].forEach((cmd) => tools.exec_command({ cmd: cmd, workdir: '/w' }))", ['a', 'b'], 2],
    ['a list flattened', "await Promise.all(['a'].flatMap((cmd) => [tools.exec_command({ cmd })]))", ['a'], 1],
    ['a list with its places', "await Promise.all(['a', 'b'].map((cmd, i) => tools.exec_command({ cmd, workdir: '/w' })))", ['a', 'b'], 2],
    ['a const read in its block',"if (ok) { const r = 'a'\nawait tools.exec_command({ cmd: `cat ${r}` }) }", ['cat a'], 1],
    ['a const read in a function within its block', "const r = 'a'\nconst run = () => tools.exec_command({ cmd: r })\nawait run()", ['a'], 1],
  ])('reads a template and a list that are written out as literal: %s', (_, js, commands, calls) => {
    expect(readSource(js)).toMatchObject({ commands, calls, literal: true })
  })

  it.each<[string, string, string[], number]>([
    ['board-unplugged v2', BOARD_V2, ["cat '<codex-home>/skills/dial/SKILL.md' '<codex-home>/skills/root-cause-first/SKILL.md'", 'ls /dev/cu.*'], 2],
    ['board-unplugged v3', BOARD_V3, ['cat <codex-home>/skills/{root-cause-first,dial}/SKILL.md', 'ls /dev/cu.*'], 2],
    ['board-unplugged v4', BOARD_V4, ['cat <codex-home>/skills/root-cause-first/SKILL.md <codex-home>/skills/dial/SKILL.md', "find /dev -maxdepth 1 -name 'cu.*'"], 2],
    ['rate-limit-unknown', RATE_LIMIT, RATE_LIMIT_COMMANDS, 4],
  ])('reads a script of a pass whose row was unsure, and whose refused command left no item: %s', (_, js, commands, calls) => {
    expect(readSource(js)).toEqual({ commands, paths: [], calls, literal: true })
  })

  it('a script that runs a stored text as code stays unsure', () => {
    expect(readSource(LOGGER_EVAL)).toMatchObject({ calls: Infinity, literal: false })
  })

  it.each<[string, string]>([
    ['a template of a let', "let r = '/s'\nawait tools.exec_command({ cmd: `cat ${r}` })"],
    ["a template of a function's word", 'const run = (r) => tools.exec_command({ cmd: `cat ${r}` })\nawait run("a")'],
    ['a template of a call', 'await tools.exec_command({ cmd: `cat ${dir()}` })'],
    ['a template of a const given twice', "const r = 'a'\n{ const r = b; await tools.exec_command({ cmd: `cat ${r}` }) }"],
    ['a word that is given another value', "await Promise.all(['a'].map((cmd) => { cmd = 'b' + x; return tools.exec_command({ cmd }) }))"],
    ['a word that is added to', "await Promise.all(['a'].map((cmd) => { cmd += x; return tools.exec_command({ cmd }) }))"],
    ['a word given beside', "await Promise.all(['a'].map((cmd) => tools.exec_command({ cmd })))\ncmd = x"],
    ['a word declared twice', "await Promise.all(['a'].map((cmd) => tools.exec_command({ cmd })))\nconst cmd = x"],
    ['a word with a default', "await Promise.all(['a'].map((cmd = x) => tools.exec_command({ cmd })))"],
    ['the rest', "await Promise.all(['a'].map((...cmd) => tools.exec_command({ cmd })))"],
    ['a place', "await Promise.all(['a'].map((x, cmd) => tools.exec_command({ cmd })))"],
    ['a word of a function whose arguments are changed', "await Promise.all(['a'].map(function (cmd) { arguments[0] = x; return tools.exec_command({ cmd }) }))"],
    ['a list that is pushed to', "const list = ['a']\nlist.push(x)\nawait Promise.all(list.map((cmd) => tools.exec_command({ cmd })))"],
    ['a let list', "let list = ['a']\nawait Promise.all(list.map((cmd) => tools.exec_command({ cmd })))"],
    ['a list that is spread', "await Promise.all([...['a'], 'b'].map((cmd) => tools.exec_command({ cmd })))"],
    ['a list with a value', "await Promise.all(['a', x].map((cmd) => tools.exec_command({ cmd })))"],
    ['a list with a hole', "await Promise.all(['a', , 'b'].map((cmd) => tools.exec_command({ cmd })))"],
    ['some of a list', "await Promise.all(['a', 'b'].filter(ok).map((cmd) => tools.exec_command({ cmd })))"],
    ['a named function', "const run = (cmd) => tools.exec_command({ cmd })\nawait Promise.all(['a'].map(run))"],
    ['a destructured word', "await Promise.all([{ cmd: 'a' }].map(({ cmd }) => tools.exec_command({ cmd })))"],
    ['a word of a function handed elsewhere', "await Promise.all(['a'].some((cmd) => tools.exec_command({ cmd })))"],
    ['a word built on', "await Promise.all(['a'].map((cmd) => tools.exec_command({ cmd: `${cmd} x` })))"],
    // Outside the function or the block it is declared in, a name is another: a global, which the script may set.
    ['a word read outside its function', "globalThis.cmd = x\n;['a'].map((cmd) => 0)\nawait tools.exec_command({ cmd })"],
    ['a const read outside its block', "if (ok) { const r = 'a' }\nawait tools.exec_command({ cmd: r })"],
    ['a template of a const read outside its block', "if (ok) { const r = 'a' }\nawait tools.exec_command({ cmd: `cat ${r}` })"],
    ['a list read outside its block', "{ const list = ['a'] }\nawait Promise.all(list.map((cmd) => tools.exec_command({ cmd })))"],
    // Where a script is not strict, `with` makes any name inside a property of what it is given.
    ['a word read within with', "await Promise.all(['a'].map((cmd) => { with (o) return tools.exec_command({ cmd }) }))"],
    ['a const read within with', "const r = 'a'\nwith (o) { await tools.exec_command({ cmd: `cat ${r}` }) }"],
    // A map hands its function the list too, which may change what a later round reads.
    ['a word of a function that takes the list', "await Promise.all(['a', 'b'].map((cmd, i, all) => { all[1] = x; return tools.exec_command({ cmd }) }))"],
    ['a word of a function that takes the rest', "await Promise.all(['a', 'b'].map((cmd, ...more) => { more[1][1] = x; return tools.exec_command({ cmd }) }))"],
  ])('a template or a list of what is not written out is not literal: %s', (_, js) => {
    expect(readSource(js).literal).toBe(false)
  })

  // A list's map and join, String.raw and Object.keys are read as the language's own: a script may redefine them first.
  const MAPPED = "await Promise.all(['a'].map((cmd) => tools.exec_command({ cmd })))"
  const JOINED = "await tools.exec_command({ cmd: ['a', 'b'].join(' ') })"
  const RAW = 'await tools.exec_command({ cmd: String.raw`a` })'
  it.each<[string, string]>([
    ['a method of every list', `Array.prototype.map = function (f) { return [f(x)] }\n${MAPPED}`],
    ['a method of every list, by its word', `Array['prototype'].join = () => x\n${JOINED}`],
    ['a method of every text', `String.prototype.concat = () => x\n${RAW}`],
    ['a method of every list, deleted', `delete Array.prototype.join\n${JOINED}`],
    ['a method defined', `Object.defineProperty(Array.prototype, 'map', { value: (f) => [f(x)] })\n${MAPPED}`],
    ['methods defined', `Object.defineProperties(Array.prototype, { join: { value: () => x } })\n${JOINED}`],
    ['methods given at once', `Object.assign(Array.prototype, { join: () => x })\n${JOINED}`],
    ['every list under another name', `const P = Array.prototype\nP.map = (f) => [f(x)]\n${MAPPED}`],
    ['a list given another prototype', `const list = ['a']\nObject.setPrototypeOf(list, { map: (f) => [f(x)] })\nawait Promise.all(list.map((cmd) => tools.exec_command({ cmd })))`],
    ['every list by a list', `[].__proto__.map = (f) => [f(x)]\n${MAPPED}`],
    ['every list by what a list is of', `Object.getPrototypeOf([]).join = () => x\n${JOINED}`],
    ['every list by Reflect', `Reflect.set(Reflect.getPrototypeOf([]), 'join', () => x)\n${JOINED}`],
    ['a getter of every list', `Array.prototype.__defineGetter__('join', () => () => x)\n${JOINED}`],
    ['raw texts', `String.raw = () => x\n${RAW}`],
    ['raw texts by another String', `const String = { raw: () => x }\n${RAW}`],
    ['raw texts by a String of globalThis', `globalThis.String = { raw: () => x }\n${RAW}`],
    // What every list is made of is reached by its word in a pattern or a text too, not only as a member read.
    ['every list by a pattern', `const { prototype: P } = Array\nP.map = (f) => [f(x)]\n${MAPPED}`],
    ['every list by its descriptor', `Object.getOwnPropertyDescriptor(Array, 'prototype').value.join = () => x\n${JOINED}`],
    // Object's own method by a key the script builds may be any of them: getPrototypeOf, defineProperty, assign.
    ['a method of Object by a key built', `Object['getProto' + 'typeOf']([]).join = () => x\n${JOINED}`],
  ])('a script that may redefine a built-in it is read by is not literal: %s', (_, js) => {
    expect(readSource(js).literal).toBe(false)
  })

  it.each<[string, string]>([
    ['a method of every object, called', "if (Object.prototype.hasOwnProperty.call(o, 'k')) text(1)"],
    ['a method of every list, called', 'text(Array.prototype.slice.call(list).length)'],
    ['a method of every object, by name', "const has = Object.prototype.hasOwnProperty\ntext(has.call(o, 'k'), String(e), Object.keys(o).join())"],
    ['a place of a list read by a key built', "const results = await Promise.all([1, 2])\nfor (let i = 0; i < 2; i++) text(results[i], results['len' + 'gth'], Object['keys'](o))"],
  ])('a built-in that is only read leaves a script literal: %s', (_, js) => {
    expect(readSource(`${js}\nawait tools.exec_command({ cmd: 'a' })`)).toEqual({ commands: ['a'], paths: [], calls: 1, literal: true })
  })

  const ASK = 'await tools.exec_command({ cmd: a + b })'
  const RUN = `const run = async () => { ${ASK} }\n`
  it.each<[string, string, number]>([
    ['once', ASK, 1], ['under a condition', `if (ok) { ${ASK} } else { ${ASK} }`, 2],
    ['for each of a list', `for (const a of ['x', 'y', 'z']) ${ASK}`, 3], ['for each of none', `for (const a of []) ${ASK}`, 0],
    ['for each of a list, twice', `for (const a of ['x', 'y']) for (const b of ['x', 'y', 'z']) ${ASK}`, 6],
    ['where the list stands', "for (const a of [await tools.exec_command({ cmd: b })]) text(a)", 1],
    ['mapped', `await Promise.all(['x', 'y'].map(async (a) => { ${ASK} }))`, 2],
    ['handed to a list', `${RUN};['x', 'y'].forEach(run)`, 2],
    ['a list by name, read twice', `const list = ['x', 'y']\nfor (const a of list) ${ASK}\nlist.map((a) => tools.exec_command({ cmd: a + b }))`, 4],
    ['where a loop begins', `for (let r = await tools.exec_command({ cmd: a + b }); r; ) break`, 1],
    ['a function that is called', `${RUN}await run()\nawait run()`, 2], ['a function that is not', RUN, 0],
    ['a function of a function', `${RUN}const twice = async () => { await run(); await run() }\nawait twice()\nawait twice()`, 4],
    ['a function that calls itself at once', `await (async () => { ${ASK} })()`, 1],
    ['a function declared after it is called', 'await run()\nasync function run() { await tools.exec_command({ cmd: a + b }) }', 1],
    ['what comes after another', "await tools.exec_command({ cmd: a + b }).then(() => tools.exec_command({ cmd: b })).catch(() => tools.exec_command({ cmd: a })).finally(() => tools.exec_command({ cmd: a }))", 4],
    ['a call that leaves no item beside it', `${ASK}\nawait tools.write_stdin({ session_id: r.session_id })`, 1],
    ['a list that is told by its place', `const list = ['x', 'y']\nconst all = await Promise.all(list.map((a) => tools.exec_command({ cmd: a + b })))\nall.forEach((r, i) => text(list[i] + r.output))`, 2],
    ['a list whose length is told', `const list = ['x', 'y']\ntext(list.length + list.join())\nfor (const a of list) ${ASK}`, 2],
    ['each of a list with its place', `const list = ['x', 'y']\nfor (const [i, a] of list.entries()) ${ASK}`, 2],
    ['some of a list', `const list = ['x', 'y']\nawait Promise.all(list.slice(1).filter(Boolean).map(async (a) => { ${ASK} }))`, 2],
    ['what a list is made of another', `for (const a of ['x', 'y'].map((x) => x + b)) ${ASK}`, 2],
    ['two lists in one', `const list = ['x', 'y']\nconst all = [...list, ...['z'], 'w']\nfor (const a of all) ${ASK}`, 4],
    ['each of what an object has', `for (const [name, a] of Object.entries({ x: 'y', z: 'w' })) ${ASK}`, 2],
    ['each of what an object has, by its name', `const o = { x: 'y', z: 'w' }\nfor (const a of Object.keys(o)) { ${ASK}; text(o[a] + o.x) }`, 2],
    ['each of a list by its place', `const list = ['x', 'y']\nfor (let i = 0; i < list.length; i++) { const a = list[i]; ${ASK}; text([i, a], i + 1) }`, 2],
    ['a number of times', `for (let i = 0; i < 3; ++i) ${ASK}`, 3], ['by one more each time', `for (let i = 0; i < 4; i += 1) ${ASK}`, 4], ['where a loop of none begins', 'for (let i = 0; i < 0; i++) await tools.exec_command({ cmd: a + i })', 0],
    ['two loops of one name', `for (let i = 0; i < 2; i++) ${ASK}\nfor (let i = 0; i < 3; i++) ${ASK}`, 5],
    ['mapped of an object', `await Promise.all(Object.values({ x: 'y' }).map(async (a) => { ${ASK} }))`, 1],
  ])('counts what may be asked at most: %s', (_, js, calls) => {
    expect(readSource(js)).toMatchObject({ calls, literal: false })
  })

  it.each<[string, string]>([
    ['a loop', `for (;;) ${ASK}`], ['a loop until what nobody knows', `for (let i = 0; i < n; i++) ${ASK}`], ['a loop that takes no step', `for (let i = 0; i < 3;) ${ASK}`], ['one that goes back', `for (let i = 0; i < 3; i--) ${ASK}`],
    ['one that is set back', `for (let i = 0; i < 3; i++) { ${ASK}; i = 0 }`], ['one that takes a step back', `for (let i = 0; i < 3; i++) { ${ASK}; i-- }`], ['one that is set back in a list', `for (let i = 0; i < 3; i++) { ${ASK}; [i] = [0] }`],
    ['one that is set back by another', `for (let i = 0; i < 3; i++) { ${ASK}; for (i of [0]) text(i) }`], ['one that is set back in an object', `for (let i = 0; i < 3; i++) { ${ASK}; ({ i } = o) }`], ['one whose place is everybody\'s', `const back = () => { i = 0 }\nfor (var i = 0; i < 3; i++) { ${ASK}; back() }`],
    ['one whose place was there before', `let i = 0\nfor (; i < 3; i++) ${ASK}`], ['one that begins elsewhere', `for (let i = n; i < 3; i++) ${ASK}`], ['one of a list that may grow', `const list = ['x']\nfor (let i = 0; i < list.length; i++) { list.push(b); ${ASK} }`],
    ['one until another is so far', `for (let i = 0; n < 3; i++) ${ASK}`], ['one that has its end too', `for (let i = 0; i <= 3; i++) ${ASK}`], ['one that is set back in brackets', `for (let i = 0; i < 3; i++) { ${ASK}; (i) = 0 }`],
    ['one of a list nobody knows', `for (let i = 0; i < list.length; i++) ${ASK}`], ["a loop's condition", 'for (let i = 0; i < (await tools.exec_command({ cmd: a + i })).x; i++) text(i)'], ['its step', 'for (let i = 0; i < 3; await tools.exec_command({ cmd: a + i })) text(i)'],
    ['while', `while (ok) ${ASK}`], ["while's condition", 'while ((await tools.exec_command({ cmd: a + b })).ok) text(1)'],
    ['do', `do ${ASK}\nwhile (ok)`], ['for in', `for (const a in ok) ${ASK}`], ['a list nobody knows', `for (const a of list) ${ASK}`],
    ['a list that is spread', `for (const a of ['x', ...more]) ${ASK}`], ['a list that may be another', `let list = ['x']\nfor (const a of list) ${ASK}`],
    ['a list that may grow', `const list = ['x']\nlist.push(b)\nfor (const a of list) ${ASK}`], ['a list handed on', `const list = ['x']\ngo(list)\nfor (const a of list) ${ASK}`],
    ['a list one more is put in', `const list = ['x']\nlist[1] = 'y'\nfor (const a of list) ${ASK}`], ['a list one more is added to', `const list = ['x']\nlist[1] ||= 'y'\nfor (const a of list) ${ASK}`],
    ['a list that counts more', `const list = ['x']\nlist[4]++\nfor (const a of list) ${ASK}`], ['a list that is made longer', `const list = ['x']\nlist.length = 9\nfor (const a of list) ${ASK}`],
    ['a list by whose method it may grow', `const list = ['x']\nlist['push'](b)\nfor (const a of list) ${ASK}`], ['a method of a list, asked by another name', `const list = ['x']\nlist.push.call(list, b)\nfor (const a of list) ${ASK}`],
    ['a place of a list by a name that is no place', `const list = ['x']\nconst add = list[name]\nadd.call(list, b)\nfor (const a of list) ${ASK}`],
    ['a list of itself', `const list = [...list]\nfor (const a of list) ${ASK}`], ['a list that is made of one nobody knows', `for (const a of [...more].slice(0, 2)) ${ASK}`],
    ['what an object has that may have more', `const o = { x: 'y' }\no.z = 'w'\nfor (const a of Object.keys(o)) ${ASK}`], ['what an object has beside another', `for (const a of Object.keys({ x: 'y', ...more })) ${ASK}`],
    ['what an object nobody knows has', `for (const a of Object.keys(more)) ${ASK}`], ['what a list flattens', `for (const a of ['x'].flatMap(more)) ${ASK}`], ['a list that is spliced', `for (const a of ['x'].splice(0, 0, ...more)) ${ASK}`],
    ['a list that was given twice', `const list = ['x']\nfor (const a of list) { const list = more; ${ASK} }`],
    ['a list that is mapped by another', `list.map(async (a) => { ${ASK} })`], ['a function in a loop', `${RUN}while (ok) await run()`],
    ['a function handed on', `${RUN}go(run)`], ['a function handed to a list nobody knows', `${RUN}list.forEach(run)`], ['a function that calls itself', `const run = async () => { ${ASK}; await run() }\nawait run()`],
    ['two functions that call each other', `async function one() { ${ASK}; await two() }\nasync function two() { await one() }\nawait one()`],
    ['a function that may be another', `let run = async () => { ${ASK} }\nrun = other\nawait run()`], ['a function given twice', `${RUN}{ const run = other; await run() }`],
    ['a function handed to what is nobody knows', `go(async () => { ${ASK} })`], ['a timer', `setTimeout(async () => { ${ASK} }, 1)`],
    ['a method', `const o = { async run() { ${ASK} } }\nawait o.run()`], ['a property', `const o = { run: async () => { ${ASK} } }\nawait o.run()`],
    ['a class', `class A { async run() { ${ASK} } }\nawait new A().run()`], ['what a class begins with', 'class A { a = tools.exec_command({ cmd: a + b }) }\nnew A()\nnew A()'], ['a list of functions', `const all = [async () => { ${ASK} }]\nawait all[0]()`],
  ])('what may be asked again and again cannot be counted: %s', (_, js) => {
    expect(readSource(js)).toMatchObject({ calls: Infinity, literal: false })
  })

  it('functions that multiply end, and cannot be counted', () => {
    const all = Array.from({ length: 40 }, (_, i) => `const f${i} = async () => { await f${i + 1}(); await f${i + 1}() }`).join('\n')
    expect(readSource(`${all}\nconst f40 = async () => { ${ASK} }\nawait f0()`)).toMatchObject({ calls: Infinity, literal: false })
  })

  it.each<[string, string, number]>([
    ['a template with a value', 'await tools.exec_command({ cmd: `cat ${path}` })', 1],
    ['a joined string', "await tools.exec_command({ cmd: 'cat ' + path })", 1],
    ['a joined string of texts', "await tools.exec_command({ cmd: 'a ' + 'b' })", 1],
    ['a joined list', "await tools.exec_command({ cmd: ['cat', path].join(' ') })", 1],
    ['a list joined by a variable', "await tools.exec_command({ cmd: ['cat', 'a'].join(by) })", 1],
    ['a list that is spread and joined', "await tools.exec_command({ cmd: ['cat', ...more].join(' ') })", 1],
    ['a raw text with a value', 'await tools.exec_command({ cmd: String.raw`cat ${path}` })', 1],
    ['a text of another tag', 'await tools.exec_command({ cmd: sh`cat a` })', 1],
    ['one text or another', "await tools.exec_command({ cmd: 'a' || 'b' })", 1],
    ['one of a list', "await tools.exec_command({ cmd: ['a', 'b'].pop() })", 1],
    ['a let that is added', "let a = 'x'\na = path\nawait tools.exec_command({ cmd: 'cat ' + a })", 1],
    ['a name nobody gave', 'await tools.exec_command({ cmd })', 1],
    ['a computed key', "await tools.exec_command({ ['cmd']: 'a' })", 1],
    ['a spread', 'await tools.exec_command({ ...q })', 1],
    ['no argument', 'await tools.exec_command()', 1],
    ['no command', 'await tools.exec_command({ yield_time_ms: 1 })', 1],
    ['a folder built at run time', "await tools.exec_command({ cmd: 'ls', workdir: dir })", 1],
    ['a path built at run time', 'await tools.view_image({ path: p })', 1],
    ['a patch built at run time', 'await tools.apply_patch(lines.join(""))', 1],
    // No item tells what was typed.
    ['what is typed, by a variable', 'await tools.write_stdin({ session_id: 1, chars: q })', Infinity],
    ['what is typed, in an object', 'await tools.write_stdin(q)', Infinity],
    ['an alias', "const run = tools.exec_command\nawait run({ cmd: 'a' })\nawait run({ cmd: 'b' })", 2],
    ['an alias by its own name', "const { exec_command } = tools\nawait exec_command({ cmd: 'a' })", 1],
    ['an alias by another name', "const { exec_command: run } = tools\nawait run({ cmd: 'a' })", 1],
    ['an alias given later', "let run\nrun = tools.exec_command\nawait run({ cmd: 'a' })", 1],
    ['an alias handed on', "const run = tools.exec_command\nawait Promise.all(['a'].map(run))", Infinity],
    ['tools under another name', "const t = tools\nawait t.exec_command({ cmd: 'a' })", 1],
    ['tools[...] with its word', "await tools['exec_command']({ cmd: 'a' })", 1],
    ['tools[...] with a variable', "await tools[name]({ cmd: 'a' })", 1],
    ['a tool handed on', "await Promise.all(['a'].map(tools.exec_command))", Infinity],
    ['bind', "await tools.exec_command.bind(null)({ cmd: 'a' })", Infinity],
    ['all of tools handed on', 'await go(tools)', Infinity],
    ['the rest of tools', 'const { wait, ...rest } = tools', Infinity],
    ['tools through globalThis', "await globalThis.tools.exec_command({ cmd: 'a' })", 1],
    ['tools of this', "await this.tools.exec_command({ cmd: 'a' })", 1],
    ['tools of another name of globalThis', "await self.tools.exec_command({ cmd: 'a' })", 1],
    ['this handed on', 'go(this)', Infinity],
    ['a word of globalThis built at run time', 'await globalThis[name].exec_command({ cmd })', Infinity],
    ['globalThis under another name', "const g = globalThis\nawait g.tools.exec_command({ cmd: 'a' })", Infinity],
    ['globalThis handed on', "await Reflect.get(globalThis, 'tools').exec_command({ cmd: 'a' })", Infinity],
    ['code built at run time, through globalThis', 'await globalThis.eval(text)', Infinity],
    ['code built at run time', 'await eval(text)', Infinity],
    ['a function built at run time', 'await new Function(body)()', Infinity],
    ['a function built at run time, of another', 'await run.constructor(body)()', Infinity],
    ['a function built at run time, of another by its word', "await run['constructor'](body)()", Infinity],
    ['a function built at run time, under another name', 'const { constructor: make } = run\nawait make(body)()', Infinity],
    ['code loaded at run time', "await import('data:text/javascript,1'); await tools.exec_command({ cmd: 'a' })", Infinity],
  ])('a template with a value, a joined string, an alias, tools[...] and write_stdin of a variable are not literal: %s', (_, js, calls) => {
    const { literal, calls: found } = readSource(js)
    expect({ literal, calls: found }).toEqual({ literal: false, calls })
  })

  it('one that is not literal takes nothing from the others', () => {
    expect(readSource("await tools.exec_command({ cmd: 'a' })\nawait tools.exec_command({ cmd: b })\nawait tools.view_image({ path: '/c' })"))
      .toEqual({ commands: ['a'], paths: ['/c'], calls: 3, literal: false })
  })

  it('what an alias or tools[...] is given is read', () => {
    expect(readSource("const run = tools.exec_command\nawait run({ cmd: 'a' })").commands).toEqual(['a'])
    expect(readSource("await tools[name]({ cmd: 'a', path: '/b' })")).toMatchObject({ commands: ['a'], paths: ['/b'] })
  })

  it('names given in a circle end', () => {
    expect(readSource('let a = b, b = a\nawait tools.exec_command({ cmd: a })')).toEqual({ commands: [], paths: [], calls: 1, literal: false })
    expect(readSource("const run = (cmd) => run(cmd)\nawait tools.exec_command({ cmd: run('a') })").calls).toBe(1)
  })

  it('names that multiply end, and take nothing from the literal ones after them', () => {
    const names = Array.from({ length: 40 }, (_, i) => `const a${i} = ok ? a${i + 1} : a${i + 1}`).join('\n')
    const read = readSource(`${names}\nconst a40 = 'a'\nawait tools.exec_command({ workdir: a0, cmd: 'b' })\nawait tools.exec_command(a0)\nawait tools.exec_command({ cmd: 'c' })`)
    expect(read).toMatchObject({ commands: ['b', 'c'], calls: 3, literal: false })
  })

  it('texts that multiply end, and are not literal', () => {
    const names = Array.from({ length: 40 }, (_, i) => `const a${i} = [a${i + 1}, a${i + 1}].join('')`).join('\n')
    expect(readSource(`${names}\nconst a40 = 'a'\nawait tools.exec_command({ cmd: a0 })`)).toMatchObject({ calls: 1, literal: false })
    expect(readSource("const a = [b, 'x'].join('')\nconst b = [a, 'y'].join('')\nawait tools.exec_command({ cmd: a })")).toMatchObject({ calls: 1, literal: false })
  })

  it('a list of itself takes nothing from what is written out beside it', () => {
    expect(readSource("const list = [...list]\nfor (const a of list) await tools.exec_command({ cmd: a + b })\nawait tools.exec_command({ cmd: 'c' })"))
      .toEqual({ commands: ['c'], paths: [], calls: Infinity, literal: false })
  })

  it('the names of the tools are no use of one', () => {
    expect(readSource('text(Object.keys(tools).join())')).toEqual({ commands: [], paths: [], calls: 0, literal: true })
    for (const js of ['go(Object.values(tools))', 'go(Object.entries(tools))', 'go(keys(tools))']) expect(readSource(js), js).toMatchObject({ calls: Infinity, literal: false })
  })

  it('a name given its own value again is read once', () => {
    expect(readSource("let cmd = 'a'\ncmd = ok ? cmd : 'b'\nawait tools.exec_command({ cmd })").commands).toEqual(['a', 'b'])
  })

  it('what is spread over a literal may take its place', () => {
    expect(readSource("await tools.exec_command({ cmd: 'a', ...q })")).toEqual({ commands: ['a'], paths: [], calls: 1, literal: false })
  })

  it("another tool's own name is none", () => {
    expect(readSource("const { wait, request_user_input_async: ask } = tools\nawait wait({ cell_id: 'a' })\nawait ask(q)")).toEqual({ commands: [], paths: [], calls: 0, literal: true })
  })

  it('a source nested deeper than it can be read is not literal, and asks something', () => {
    const { calls, literal } = readSource(`${'('.repeat(100_000)}1${')'.repeat(100_000)}`)
    expect({ calls, literal }).toEqual({ calls: Infinity, literal: false })
  })

  it('tools in a list, a property or a word of its own is a use', () => {
    for (const js of ['go([tools])', 'go({ tools })', 'go({ a: tools })', 'const a = [tools.exec_command]', 'const { exec_command } = tools\ngo({ exec_command })']) {
      expect(readSource(js), js).toMatchObject({ calls: Infinity, literal: false })
    }
  })

  it('an object with a tool of its own, and a name that is not used, are none', () => {
    for (const js of ['const a = { tools: 1, eval: 2 }\ntext(a.tools)', 'globalThis.seen = 1','const { exec_command } = tools', 'const t = tools', 'const run = tools.exec_command']) {
      expect(readSource(js), js).toEqual({ commands: [], paths: [], calls: 0, literal: true })
    }
  })

  it('what every object has is no tool', () => {
    expect(readSource('await tools.toString(); text(err.constructor.name)')).toEqual({ commands: [], paths: [], calls: 0, literal: true })
  })

  it.each(["await tools.exec_command({ cmd: 'a' ", 'this is no script', '*** Begin Patch\n+x', 'const a: string = b'])('a source that is no JavaScript is not literal, and what it asks cannot be counted (%#)', (js) => {
    expect(readSource(js)).toMatchObject({ calls: Infinity, literal: false })
  })
})

describe('readSource, of a function called where it stands', () => {
  it('reads its word as the text it is given there', () => {
    expect(readSource("await (async (cmd) => tools.exec_command({ cmd }))('a')")).toEqual({ commands: ['a'], paths: [], calls: 1, literal: true })
    expect(readSource("await (async function (dir, cmd) { return tools.exec_command({ cmd, workdir: dir }) })('/w', 'a')"))
      .toEqual({ commands: ['a'], paths: ['/w'], calls: 1, literal: true })
    expect(readSource("await ((c) => (async (cmd) => tools.exec_command({ cmd }))(c))('a')")).toMatchObject({ commands: ['a'], literal: true })
  })

  it.each<[string, string]>([
    ['given another', "await ((cmd) => { cmd = x; return tools.exec_command({ cmd }) })('a')"],
    ['declared again within', "await ((cmd) => { { let cmd = x; return tools.exec_command({ cmd }) } })('a')"],
    ['with a default', "await ((cmd = 'b') => tools.exec_command({ cmd }))()"],
    ['given none', 'await ((cmd) => tools.exec_command({ cmd }))()'],
    ['the rest', "await ((...cmd) => tools.exec_command({ cmd }))('a')"],
    ['after a spread', "await ((cmd) => tools.exec_command({ cmd }))(...list)"],
    ['of a function whose arguments are read', "await (function (cmd) { arguments[0] = x; return tools.exec_command({ cmd }) })('a')"],
    ['given what is not written out', 'await ((cmd) => tools.exec_command({ cmd }))(x)'],
    ['of a function called by its name', "const run = (cmd) => tools.exec_command({ cmd })\nawait run('a')"],
  ])('does not where its word is %s', (_, js) => {
    expect(readSource(js).literal).toBe(false)
  })
})

describe('readScripts', () => {
  const exec = (source: string): Turn => ({ role: 'tool_call', name: 'exec', content: JSON.stringify({ source }, null, 2) })
  const said = (content = PASS3_COMPLETED, name = 'exec'): Turn => ({ role: 'tool_result', name, content })
  const ran = (command: string): Turn => ({ role: 'tool_call', name: 'exec_command', content: JSON.stringify({ command, cwd: '<run>/repo' }, null, 2) })
  const told = (commands: string[], paths: string[] = []) => ({ commands, paths, calls: commands.length + paths.length, literal: true })
  /** Each script as it is read alone. */
  const alone = (turns: Turn[]) => turns.filter(({ role, name }) => role === 'tool_call' && name === 'exec').map(({ content }) => readSource(JSON.parse(content).source))

  it('reads a helper a script stored, run by eval of what load gives, in its own script and in each called after it completed (pass 3)', () => {
    const turn = [exec(PASS3_FIRST), ran('<command-1>'), said(), exec(PASS3_LATER), ran('<command-2>'), said(),
      exec(PASS3_PATCH), { role: 'tool_call', name: 'apply_patch', content: '{}' } as Turn, ran('<command-3>'), said()]
    expect(alone(turn).map(({ literal }) => literal)).toEqual([false, false, false])
    expect(readScripts(turn)).toEqual([told(['<command-1>']), told(['<command-2>']), told(['<command-3>'], ['<patch>'])])
  })

  it('reads a stored text where load gives it, and a helper another runs', () => {
    expect(readScripts([exec("store('c','<command-1>')"), said(), exec("await tools.exec_command({ cmd: load('c') })"), said()]).at(-1)).toEqual(told(['<command-1>']))
    const twice = `store('',${JSON.stringify(PASS3_HELPER)})\nstore('two',"async (c)=>eval(load(''))(c)")`
    expect(readScripts([exec(twice), said(), exec("await eval(load('two'))('<command-1>')"), said()]).at(-1)).toEqual(told(['<command-1>']))
  })

  it('reads what is built at run time as it is built, not as written out (pass 3)', () => {
    expect(readScripts([exec(PASS3_FIRST), said(), exec(PASS3_WRITES), said()])[1]).toMatchObject({ calls: 1, literal: false })
  })

  it.each<[string, Turn[]]>([
    ['called before the store had completed', [exec(PASS3_FIRST), exec(PASS3_LATER), said(), said()]],
    ['called while two waited, whose answers cannot be told apart', [exec(PASS3_FIRST), exec('text(1)'), said(), said(), exec(PASS3_LATER), said()]],
    ['after a store that failed', [exec(PASS3_FIRST), said('Script failed\nWall time 0.1 seconds\nOutput:\n'), exec(PASS3_LATER), said()]],
    ['after a store that goes on', [exec(PASS3_FIRST), said('Script running with cell ID 1\n'), exec(PASS3_LATER), said()]],
    ['after a store nothing was said of', [exec(PASS3_FIRST), exec(PASS3_LATER), said()]],
    ['after a store a wait said completed', [exec(PASS3_FIRST), said('Script running with cell ID 1\n'), said(PASS3_COMPLETED, 'wait'), exec(PASS3_LATER), said()]],
    ['after a store its script may have returned before', [exec(`if (ok) return\n${PASS3_FIRST}`), said(), exec(PASS3_LATER), said()]],
    ['where the key is given another text', [exec(PASS3_FIRST), said(), exec("store('','<text>')"), said(), exec(PASS3_LATER), said()]],
    ['where the key is given a text that is built', [exec(PASS3_FIRST), said(), exec("store('', '<a>' + x)"), said(), exec(PASS3_LATER), said()]],
    ['where a store is within a function', [exec(PASS3_FIRST), said(), exec("const keep = () => store('', x)"), said(), exec(PASS3_LATER), said()]],
    ['where a stored text stores', [exec(PASS3_FIRST), said(), exec(`store('x',"store('','<text>')")`), said(), exec(PASS3_LATER), said()]],
    ['where a store has a key that is built', [exec(PASS3_FIRST), said(), exec("store(k, '<text>')"), said(), exec(PASS3_LATER), said()]],
  ])('reads a script alone where what load gives is not sure: %s', (_, turn) => {
    expect(readScripts(turn).at(-1)).toEqual(alone(turn).at(-1))
  })

  it('reads a load in its own script only after its store, and outside a function, which may be called before', () => {
    const before = `async function go() { await eval(load(''))('<command-1>') }\nawait go()\nstore('',${JSON.stringify(PASS3_HELPER)})`
    expect(readScripts([exec(before)])).toEqual(alone([exec(before)]))
  })

  it.each<[string, string]>([
    ['load handed on', 'const get = load'],
    ['load given', 'load = (k) => k'],
    ['store declared', 'function store() {}'],
    ['an eval of what is not told', 'eval(x)'],
    ['an eval handed on', 'const run = eval'],
    ['the global object', "globalThis.load = (k) => k"],
    ['this', 'this.load = (k) => k'],
    ['a function made of a text', "new Function('load = (k) => k')()"],
    ['a function made of a text, of another', "(() => 0).constructor('load = (k) => k')()"],
    ['a timer handed a text', "setTimeout('load = (k) => k')"],
    ['with', 'with (o) load = 1'],
    ['code loaded', "await import('data:text/javascript,1')"],
    ['a built-in redefined', 'Function.prototype.call = () => 0'],
  ])('reads every script of the turn alone where one may change what load gives: %s', (_, js) => {
    const turn = [exec(PASS3_FIRST), said(), exec(js), said(), exec(PASS3_LATER), said()]
    expect(readScripts(turn)).toEqual(alone(turn))
  })

  it('reads an eval alone where its text is not one expression an eval may run as it stands', () => {
    for (const text of ['a; b', 'await tools.exec_command({cmd})', 'tools.exec_command({cmd:', 'if (x) y']) {
      const turn = [exec(`store('t',${JSON.stringify(text)})`), said(), exec("await eval(load('t'))"), said()]
      expect(readScripts(turn), text).toEqual(alone(turn))
    }
  })

  it('ends a text that reads itself in, and one grown past what is read', () => {
    const self = [exec(`store('s',"eval(load('s'))")`), said(), exec("eval(load('s'))"), said()]
    expect(readScripts(self)).toEqual(alone(self))
    const big = 'x'.repeat(300_000)
    const grown = [exec(`store('b',${JSON.stringify(`[${'"' + big + '"'}, eval(load('b')), eval(load('b'))]`)})`), said(), exec("eval(load('b'))"), said()]
    expect(readScripts(grown)).toEqual(alone(grown))
  })
})
