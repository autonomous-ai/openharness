// Always voice, never UI (chief.md): what Chief says never asks for a tap, a button or a look at a screen.
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { asksForHands, byVoice } from './byVoice.js'
import { sentences } from './speech.js'
import { KEPT_SAID } from './testing/onScreen.js'

const CHIEF = fileURLToPath(new URL('..', import.meta.url)), CABLE = fileURLToPath(new URL('../../cable', import.meta.url))
const filesOf = (dir: string, end: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((one) => one.isDirectory() ? (one.name === 'testing' ? [] : filesOf(join(dir, one.name), end)) : one.name.endsWith(end) && !one.name.endsWith(`.spec${end}`) ? [join(dir, one.name)] : [])
/** Every text that a file writes, a name or a number standing for what is put into it. */
function textsOf(file: string): string[] {
  const texts: string[] = []
  const look = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) texts.push(node.text)
    else if (ts.isTemplateExpression(node)) texts.push(node.head.text + node.templateSpans.map(({ literal }) => `Shop${literal.text}`).join(''))
    ts.forEachChild(node, look)
  }
  look(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true))
  return texts
}
/** Still there, each until its own change is in. */
const STILL: string[] = [
  // A form that is open on an agent's own screen, told on its line of LIVE: it can be answered nowhere else.
  'says.ts: What I ask on my screen is answered at the computer.', 'says.ts: Câu hỏi trên màn hình thì trả lời ngay trên máy nhé.',
  // One in another app that waits for them there: it can be answered nowhere else either, so they hear where.
  'blocked.ts: Open it to answer.', 'speech.ts: Open Shop to answer.',
]

describe('nothing that Chief says asks for a hand', () => {
  it('in the code', () => {
    const files = [...filesOf(CHIEF, '.ts'), ...filesOf(CABLE, '.ts').filter((file) => basename(file).startsWith('chief'))].filter((file) => basename(file) !== 'byVoice.ts')
    expect(files.length).toBeGreaterThan(60)
    const found = files.flatMap((file) => textsOf(file).flatMap(sentences).filter(asksForHands).map((one) => `${basename(file)}: ${one.replace(/\[\w+\] /g, '')}`))
    expect([...new Set(found)].filter((one) => !STILL.includes(one) && !KEPT_SAID.includes(one.replace(/^\S+: /, '')))).toEqual([])
    expect(STILL.filter((one) => !found.includes(one)), 'gone, so take it out here').toEqual([])
  })
  it('in what the models are told', () => {
    // Whose words are on a line of LIVE is asked with one word for an answer: how a line begins is told there, and nobody hears any of it.
    const lines = filesOf(join(CHIEF, 'brain', 'prompts'), '.md').filter((file) => basename(file) !== 'line-whom.md').flatMap((file) => readFileSync(file, 'utf8').split('\n').flatMap((line) => sentences(line.replace(/^\s*(?:[-*#]+|\d+\.)\s*/, ''))).map((one) => `${basename(file)}: ${one}`))
    expect(lines.length).toBeGreaterThan(200)
    // There Chief is told of the person: "They tap the light".
    expect(lines.filter((one) => asksForHands(one.replace(/^[\w-]+\.md: /, '')) || /\bthey (?:tap|swipe|hold|press|click|touch)\b|one swipe away|after a tap/iu.test(one))).toEqual([])
  })
})

describe('what the model writes itself', () => {
  it.each(['Tap the light and tell me.', 'Just tap the light when you want more.', 'To send it, press the button.', 'Swipe right for the rest.', 'One tap, and it is gone.', 'You can see the rest on your screen.', 'Look at it on the computer first.', 'Check the screen for the details.',
    'Open Shop to read it.', 'It is on your screen now.', 'The rest is on your screen.', 'Three more wait on your screen.', "On your MacBook, review Shop's request.", 'You need to approve that at the keyboard.', 'Hold the light to keep me quiet.', 'Want to look at it on your screen?', 'Could you tap the light?',
    'Chạm vào đèn rồi nói nhé.', 'Xem trên màn hình nhé.', 'Vuốt sang để xem tiếp.', 'Mở Shop để xem.', 'Giữ đèn là Chief im.', 'Việc đó vẫn ở trên màn hình.', 'Trên MacBook, hãy xem lệnh đó.'])('leaves out "%s"', (one) => {
    expect(byVoice(`Shop has the prices. ${one}`)).toEqual({ text: 'Shop has the prices.', out: [one] })
  })
  it.each(['The login screen is done.', 'Shop moved the button to the top of the screen.', 'Docs wants you to tap Allow on the phone.', 'Should Shop open the page on the phone?', 'Should I ask Docs to check the screen sizes?', 'Tap water is safe there.', 'Press coverage was good.', 'The light on the shop sign is fixed.',
    'It taps the button twice in the test.', 'The keyboard test is green.', 'Shop needs permission to run a command on your MacBook.', 'I listen while the light is bright.', 'Open the shop on Friday?', "It's on your list.", 'Hold the launch until Friday?', 'Hold the project until Friday.', 'Three more are waiting.', 'Private · before 11:45', 'Riêng tư · trước 11:45',
    'Màn hình đăng nhập xong rồi.', 'Shop đã sửa nút trên màn hình đăng nhập.', 'Bảo Docs mở trang đó nhé?', 'Mở bán thứ Sáu nhé?', 'Còn ba việc đang chờ.', 'Chief nghe khi đèn sáng.'])('keeps "%s"', (one) => {
    expect(byVoice(`Shop has the prices. ${one}`)).toEqual({ text: `Shop has the prices. ${one}`, out: [] })
  })
})
