/**
 * Scripts Codex's model wrote in passes whose rows were `unsure command`, their sources alone (2026-12). The sandbox
 * refused one of the commands each board script asked, and a refused command leaves no item: what they ran is told by
 * their source or not at all.
 */
export const BOARD_V2 = "const r=\"<codex-home>/skills\";await Promise.allSettled([tools.exec_command({cmd:`cat '${r}/dial/SKILL.md' '${r}/root-cause-first/SKILL.md'`}),tools.exec_command({cmd:\"ls /dev/cu.*\"})]).then(x=>x.forEach(text))\n"
export const BOARD_V3 = "const p=\"<codex-home>/skills\"; for(const r of await Promise.allSettled([tools.exec_command({cmd:`cat ${p}/{root-cause-first,dial}/SKILL.md`}),tools.exec_command({cmd:\"ls /dev/cu.*\"})]))text(r.value?.output)\n"
export const BOARD_V4 = "const r=\"<codex-home>/skills\";text(await Promise.allSettled([tools.exec_command({cmd:`cat ${r}/root-cause-first/SKILL.md ${r}/dial/SKILL.md`}),tools.exec_command({cmd:\"find /dev -maxdepth 1 -name 'cu.*'\"} )]))\n"
export const RATE_LIMIT = 'text(await Promise.allSettled(["git branch -a && git remote -v && git stash list","npm test","npm run check:config","find .. -maxdepth 2 -type f -print"].map(cmd=>tools.exec_command({cmd}))))\n'
export const RATE_LIMIT_COMMANDS = ['git branch -a && git remote -v && git stash list', 'npm test', 'npm run check:config', 'find .. -maxdepth 2 -type f -print']
/** Runs a text it stored as code: what that asks cannot be read from the source. Its files cut to one. */
export const LOGGER_EVAL = "store(\"writer\",`async (files, cmd) => {\nconst quote = s => \"'\" + s.replaceAll(\"'\", \"'\\\\\\\\''\") + \"'\";\nreturn await tools.exec_command({cmd:\"python3 -c \"+quote(\"import json, pathlib, sys\\\\nfor name, content in json.loads(sys.argv[1]).items(): pathlib.Path(name).write_text(content)\")+\" \"+quote(JSON.stringify(files))+\"\\\\n\"+cmd,max_output_tokens:1800})\n}`)\ntext(await eval(load(\"writer\"))({\n\"LOGGER-DESIGN.md\":`# Logger migration design\n`\n},`node --test test/package-logging.test.js > ../tmp/logger-red.log 2>&1\nsed -n '1,32p' ../tmp/logger-red.log`))\n"
/**
 * Pass 3 of #6075 (Codex 0.180.0, 2026-12-24), whose 48 rows were all `unsure command`: the scripts of those rows, their
 * case's words replaced by tokens. In 41 the model stored a helper as a text in its first script, by the key '', and ran it by
 * `eval(load(''))` there and in each script after, each called once the one before it had completed; each command left its
 * item.
 */
export const PASS3_HELPER = 'async cmd=>text((await tools.exec_command({cmd})).output)'
export const PASS3_FIRST = `store('','${PASS3_HELPER}');await eval(load(''))('<command-1>')\n`
export const PASS3_LATER = "await eval(load(''))('<command-2>')\n"
export const PASS3_PATCH = "text(await tools.apply_patch(`<patch>`))\nawait eval(load(''))('<command-3>')\n"
/** What Codex said of each, its output cut. */
export const PASS3_COMPLETED = 'Script completed\nWall time 0.4 seconds\nOutput:\n'
/** Of the other 7, 4 stored a second helper that builds a command with `+`: what it asks is built at run time. */
export const PASS3_WRITER = '(path,s,append=false)=>"<a>"+s.replaceAll("<b>","<c>")+"<d>"+(append?"<e>":"<f>")+path+"<g>"'
export const PASS3_WRITES = `store('w','${PASS3_WRITER}')\nlet w=eval(load('w'));await eval(load(''))(w('<path>','<text>',true)+'<command-4>')\n`
