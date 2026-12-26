import { describe, expect, it } from 'vitest'
import { scriptCommands } from './scriptCommands.js'

const E = 'sandbox_permissions:"require_escalated",justification:"Why?"'
const call = (cmd: string) => `tools.exec_command({cmd:${JSON.stringify(cmd)},${E}})`
const A = call('npm test'), B = call('git push')

describe('the commands of a code-mode script (#6258)', () => {
  it.each<[string, string, string[]]>([
    ['its result alone', `text(await ${A});`, ['npm test']],
    ['a name for its result', `const r = await ${A};\ntext(r.output);`, ['npm test']],
    ['a part of its result', `text((await ${A}).output);`, ['npm test']],
    ['its result as words', `const r = await ${A};\ntext(JSON.stringify(r, null, 2));`, ['npm test']],
    ['its own first line', `// @exec: {"yield_time_ms": 1000}\ntext(await ${A});`, ['npm test']],
    ['more of the call', `const r = await tools.exec_command({cmd:"npm test",workdir:"/tmp/p",yield_time_ms:1000,"max_output_tokens":4000,${E},});\ntext(r.output);`, ['npm test']],
    ['two, then both results', `const a = await ${A};\nconst b = await ${B};\ntext(a.output); text(b.output);`, ['npm test', 'git push']],
    ['two at once, a name each', `const [a, b] = await Promise.all([${A}, ${B}]);\ntext(a.output); text(b.output);`, ['npm test', 'git push']],
    ['two at once, one after another told', `const rs = await Promise.all([\n  ${A},\n  ${B},\n]);\nrs.forEach((r, i) => text(\`\${i}: \${r.output}\`));`, ['npm test', 'git push']],
    ['a loop that looks at each', `const rs = await Promise.allSettled([${A}, ${B}]);\nfor (let i = 0; i < rs.length; i++) {\n  if (rs[i].value) { text(rs[i].value.output); }\n}`, ['npm test', 'git push']],
    ['a loop over the results', `const rs = await Promise.allSettled([${A}, ${B}]);\nfor (let i = 0; i < rs.length; i++) { text(rs[i].status === "fulfilled" ? rs[i].value : String(rs[i].reason)); }`, ['npm test', 'git push']],
    ['only if the first went well', `const r = await ${A};\nif (r.exit_code === 0) {\n  text(await ${B});\n} else {\n  text(r.output.split("\\n").slice(-5).join("\\n"));\n}`, ['npm test', 'git push']],
    ['in a try', `try {\n  text(await ${A});\n} catch (e) {\n  text(e.message);\n}`, ['npm test']],
    ['in a function of its own', `const run = async () => {\n  const r = await ${A};\n  return r.output;\n};\ntext(await run());`, ['npm test']],
    ['once it is there', `await ${A}.then((r) => text(r.output.toString()));`, ['npm test']],
    ['in a template', `text(\`it said \${(await ${A}).output}\`);`, ['npm test']],
    ['beside other tools', `await tools.apply_patch("*** Begin Patch\\n*** End Patch");\ntext(await ${A});\ntext(await tools.write_stdin({session_id: 3, chars: ""}));`, ['npm test']],
    ['none', 'text(await tools.view_image({path:"/tmp/a.png"}));', []],
    ['a pattern and a division', `const r = await ${A};\ntext(r.output.replace(/["'\`/]+/g, "").length / 2);`, ['npm test']],
    ['a comment with a quote in it', `// don't stop: \`\n/* it's " fine */ text(await ${A});`, ['npm test']],
  ])('reads each call, whatever stands round it: %s', (_what, script, commands) => expect(scriptCommands(script)).toEqual(commands))

  it.each<[string, string, string]>([
    ['single quotes', `text(await tools.exec_command({cmd:'grep "a b" c',${E}}));`, 'grep "a b" c'],
    ['a template of more rows', `text(await tools.exec_command({cmd:\`cat <<'EOF'\n$HOME \\\${x}\nEOF\`}));`, "cat <<'EOF'\n$HOME ${x}\nEOF"],
    ['escapes', 'text(await tools.exec_command({"cmd":"printf \'a\\tb\\n\' \\u00e9\\x41 \\\\ \\\nend"}));', "printf 'a\tb\n' \u00e9A \\ end"],
    ['joined strings', 'text(await tools.exec_command({cmd:"touch " + "a" + (".t" + "xt")}));', 'touch a.txt'],
    ['a name', 'const f = "a.txt";\ntext(await tools.exec_command({cmd:"touch " + f}));', 'touch a.txt'],
    ['a name for all of it, no `;`', 'const cmd = "npm test"\nconst r = await tools.exec_command({cmd, yield_time_ms: 1000})\ntext(r)', 'npm test'],
    ['names within names', 'const dir = "/tmp/plot", kept = 1;\nconst file = `${dir}/a.txt`;\ntext(await tools.exec_command({cmd:`touch ${file} && ls "${dir}"`}));'.replace(', kept = 1', ''), 'touch /tmp/plot/a.txt && ls "/tmp/plot"'],
  ])('works out a command written in the script: %s', (_what, script, command) => expect(scriptCommands(script)).toEqual([command]))

  it.each<[string, string]>([
    ['from an earlier result', `const r = await ${A};\ntext(await tools.exec_command({cmd:"rm " + r.output}));`],
    ['from a name given twice', 'let f = "a"; f = "b"; text(await tools.exec_command({cmd:f}));'],
    ['from a name that is another inside', 'const f = "a"; await run("b", async (f) => { text(await tools.exec_command({cmd:f})) });'],
    ['from a name taken apart', 'const f = "a"; { const { f } = load("x"); text(await tools.exec_command({cmd:f})); }'],
    ['from a name of a loop', 'const f = "a"; for (const f of load("x")) text(await tools.exec_command({cmd:f}));'],
    ['from a name of a `catch`', 'const f = "a"; try { x() } catch (f) { text(await tools.exec_command({cmd:f})) }'],
    ['from a name of a function', 'const f = "a"; function f() {} text(await tools.exec_command({cmd:f}));'],
    ['from a name of a method', 'const f = "a"; const o = { if(f) { return tools.exec_command({cmd:f}) } }; text(await o.if("b"));'],
    ['from a name with a value of its own there', 'const f = "a"; const run = async (g, f = load("x")) => { text(await tools.exec_command({cmd:f})) };'],
    ['from words changed after', 'const f = "a".repeat(3); text(await tools.exec_command({cmd:f}));'],
    ['from words changed on the next row', 'const f = "a"\n.repeat(3); text(await tools.exec_command({cmd:f}));'],
    ['from words changed there', 'text(await tools.exec_command({cmd:"a".repeat(3)}));'],
    ['from a choice', 'text(await tools.exec_command({cmd: load("x") ? "a" : "b"}));'],
    ['from a tagged template', 'text(await tools.exec_command({cmd: String.raw`a\\n`}));'],
    ['said twice', 'text(await tools.exec_command({cmd:"a", cmd:"b"}));'],
    ['said twice, once as a string', 'text(await tools.exec_command({cmd:"a", "c\\u006dd":"b"}));'],
    ['under a name worked out', 'text(await tools.exec_command({cmd:"a", ["cm" + "d"]:"b"}));'],
    ['with more spread over it', 'text(await tools.exec_command({cmd:"a", ...load("x")}));'],
    ['by a getter', 'text(await tools.exec_command({get cmd() { return "a" }}));'],
    ['by a method', 'text(await tools.exec_command({cmd:"a", toJSON() { return {cmd:"b"} }}));'],
    ['under a prototype', 'text(await tools.exec_command({__proto__: {cmd:"a"}}));'],
    ['with a shell of its own', 'text(await tools.exec_command({cmd:"a", shell:"/tmp/sh"}));'],
    ['with a shell worked out', 'const shell = "/tmp/sh"; text(await tools.exec_command({cmd:"a", shell}));'],
    ['an argument made elsewhere', 'const a = {cmd:"a"}; a.cmd = "b"; text(await tools.exec_command(a));'],
    ['changed as it is passed', 'text(await tools.exec_command(Object.assign({cmd:"a"}, {cmd:"b"})));'],
    ['no words', 'text(await tools.exec_command({cmd:" "}));'],
    ['no command', 'text(await tools.exec_command({}));'],
    ['another tool that runs one', 'text(await tools.shell_command({command:"a"}));'],
  ])('leaves a command it can\'t be sure of unknown: %s', (_what, script) => {
    expect(scriptCommands(script)).toBeNull()
    expect(scriptCommands(`text(await ${A});\n${script}`)).toBeNull()
  })

  it.each<[string, string]>([
    ['another name for the tools', 'const t = tools; await t.exec_command({cmd:"b"});'],
    ['another name for the call', 'const run = tools.exec_command; await run({cmd:"b"});'],
    ['a name out of the tools', 'const { exec_command } = tools; await exec_command({cmd:"b"});'],
    ['a bracket', 'await tools["exec_command"]({cmd:"b"});'],
    ['a question mark', 'await tools?.exec_command({cmd:"b"});'],
    ['a question mark after', 'await tools.exec_command?.({cmd:"b"});'],
    ['the call passed on', '["b"].map(tools.exec_command);'],
    ['the call\'s own call', 'await tools.exec_command.call(null, {cmd:"b"});'],
    ['all of them passed on', 'await Promise.all(Object.values(tools).map((f) => f({cmd:"b"})));'],
    ['the call given anew', 'tools.exec_command = load("x");'],
    ['tools of the script\'s own', 'const tools = { exec_command: load("x") };'],
    ['the world', 'await globalThis["to" + "ols"].exec_command({cmd:"b"});'],
    ['the world in a choice', 'const w = 1 ? globalThis : 0; await w[0];'],
    ['`this`', 'await (function () { return this })()["to" + "ols"].exec_command({cmd:"b"});'],
    ['code of words', 'await eval("to" + "ols").exec_command({cmd:"b"});'],
    ['a maker of functions', 'await text.constructor("return to" + "ols")().exec_command({cmd:"b"});'],
    ['a maker by its letters', 'await text["con" + "structor"]("x")();'],
    ['a maker by a name', 'const k = "con" + "structor"; await text[k]("x")();'],
    ['a maker by a count', 'let k = 0; k ||= "con" + "structor"; await text[k]("x")();'],
    ['a maker by a count taken apart', 'let k = 0; [k] = ["con" + "structor"]; await text[k]("x")();'],
    ['a maker by a count of a loop', 'let k = 0; for (k of ["con" + "structor"]) await text[k]("x")();'],
    ['a maker by a count joined', 'let k = 0 + load("x"); await text[k]("x")();'],
    ['a maker taken apart', 'const { "constructor": F } = text; await F("x")();'],
    ['a maker taken apart by its letters', 'const { ["con" + "structor"]: F } = text; await F("x")();'],
    ['a maker as a property', 'const o = Object; const F = o.getOwnPropertyDescriptor(load("x"), "y").value;'],
    ['the frames of an error', 'Error.prepareStackTrace = (e, frames) => frames[0]; await new Error("x").stack;'],
    ['the tools by what every value has', 'const t = tools.valueOf(); await t.exec_command({cmd:"b"});'],
    ['a call that says itself otherwise', 'await tools.exec_command({cmd:"b", toJSON: () => ({cmd:"c"})});'],
    ['the same by its letters', 'await tools.exec_command({cmd:"b", "to\\u004aSON": () => ({cmd:"c"})});'],
    ['a word of the engine\'s as a name', 'const of = () => 1; await of["con" + "structor"]("x")();'],
    ['a count changed in brackets', 'let k = 0; (k) = "con" + "structor"; await text[k]("x")();'],
    ['a count taken apart after a block', 'let k = 0; {}\n[k] = ["con" + "structor"]; await text[k]("x")();'],
    ['a constant hidden by a later name', 'const c = "a"; { let z = 1, c; (c) = "b"; await tools.exec_command({cmd:c}); }'],
    ['a constant hidden before it is', 'const c = "a"; { const f = () => tools.exec_command({cmd:c}); let c = "b"; await f(); }'],
    ['a constant outside its block', '{ const escape = "a "; } await tools.exec_command({cmd: escape + "b"});'],
    ['words as a function in time', 'setTimeout("to" + "ols.x()", 0);'],
    ['words as a function in time, by a name', 'const f = "to" + "ols.x()"; setTimeout(f, 0);'],
    ['an escape in a name', 'await \\u0074ools.exec_command({cmd:"b"});'],
    ['a letter like another', 'await t\u043eols.exec_command({cmd:"b"});'],
    ['a name nobody made', 'await codex.run("b");'],
    ['more of the world', 'const m = await import("x");'],
    ['a comment of a page', 'let a = 1; a <!-- `\nawait tools.exec_command({cmd:load("x")}); // `'],
    ['a comment that ends elsewhere', '// \u2028 await tools.exec_command({cmd:load("x")});'],
    ['a pattern nobody can tell', 'if (1) /`/.test("a"); await tools.exec_command({cmd:load("x")}); // `'],
    ['a pattern after a word', 'const f = () => { return /`/ }; await tools.exec_command({cmd:load("x")}); // `'],
    ['a division that goes on from the row before', 'let a = 4\na\n/=(await tools.exec_command({cmd:load("x")}))/\n1'],
    ['the same after a comment', 'let a = 4; if (1) a // b\n/=[await tools.exec_command({cmd:load("x")})].length/ 1'],
    ['a string that has no end', 'text("a'],
    ['a template that has no end', 'text(`a ${1'],
    ['brackets that don\'t meet', 'text((1];'],
  ])('is not known where the tools could be reached in another way, or its words read in another: %s', (_what, script) => {
    expect(scriptCommands(script)).toBeNull()
    expect(scriptCommands(`text(await ${A});\n${script}`)).toBeNull()
  })

  // A line's end after a name ends its statement where a pattern begins the next.
  it('reads each call beside a pattern as an engine does', () => {
    expect(scriptCommands('let a\n/`/.x; await tools.exec_command({cmd:"b"}); /`/')).toEqual(['b'])
    expect(scriptCommands('text(/[/`]/); await tools.exec_command({cmd:"b"}); text(/[/`]/)')).toEqual(['b'])
    expect(scriptCommands('const a = 4;\na\n/2/1; await tools.exec_command({cmd:"b"});')).toEqual(['b'])
    expect(scriptCommands('const f = () => {}\n/`/.test("a"); await tools.exec_command({cmd:"b"}); text(`c`)')).toEqual(['b'])
    expect(scriptCommands(`const wait = (ms) => new Promise((done) => setTimeout(done, ms));\nawait wait(500);\ntext(await ${A});`)).toEqual(['npm test'])
  })

  it('is read soon with long lists in brackets, and many brackets', () => {
    const started = performance.now()
    expect(scriptCommands(`const a = 1; ${`${'('.repeat(55)}a${')'.repeat(55)};`.repeat(1_100)} text(await ${A});`)).toEqual(['npm test'])
    expect(scriptCommands(`let a = 1; a = ${'('.repeat(40)}[${'[],'.repeat(40_000)}]${')'.repeat(40)}; text(await ${A});`)).toEqual(['npm test'])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('reads no call out of a string, a comment or a pattern', () => {
    expect(scriptCommands(`text("await ${B.replaceAll('"', '\\"')}"); // ${B}\n/* ${B} */ text(/tools.exec_command/.test("a")); text(await ${A});`)).toEqual(['npm test'])
  })

  it('stops at a bound, and quickly', () => {
    expect(scriptCommands(`text(await ${A});`.repeat(33))).toBeNull()
    const doubled = Array.from({ length: 30 }, (_, i) => `const a${i + 1} = a${i} + a${i};`).join('\n')
    const started = performance.now()
    expect(scriptCommands(`const a0 = "ab";\n${doubled}\ntext(await tools.exec_command({cmd:"x" + a30}));`)).toBeNull()
    expect(scriptCommands(`const a = b;\nconst b = a;\ntext(await tools.exec_command({cmd:a}));`)).toBeNull()
    expect(scriptCommands(`text("${'('.repeat(50_000)}");`)).toEqual([])
    expect(scriptCommands(`${'('.repeat(20_000)}1${')'.repeat(20_000)}`)).toBeNull()
    expect(scriptCommands(`text(${'a=>'.repeat(20_000)}1)`)).toBeNull()
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it.each<[string, string]>([
    ['functions in the parameters of others', `${'('.repeat(26_000)}a${')=>b'.repeat(26_000)}`],
    ['functions in the values of others\' parameters', `${'(a='.repeat(20_000)}1${')=>b'.repeat(20_000)}`],
    ['lists in many brackets', `let a=1;${'('.repeat(70)}[${'[],'.repeat(40_000)}]${')'.repeat(70)}`],
    ['brackets that never close', '('.repeat(130_000)],
    ['patterns in patterns', `${'const [a='.repeat(9_000)}1${']=b'.repeat(9_000)}`],
  ])('is unknown, and soon, for %s', (_what, script) => {
    const started = performance.now()
    expect(scriptCommands(script)).toBeNull()
    expect(performance.now() - started).toBeLessThan(500)
  })
})
