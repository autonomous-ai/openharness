/**
 * What a microphone hears beside the person, for a Pro with its real firmware (realPro.ts): a hum, music, a television, people at other desks, a colleague at this one. Each has its own loudness,
 * and whoever says words says them one after the other, for as long as the story lasts. How loud: samples of 16 bits, where the person's own voice is at 4,000.
 */

/** Somebody who talks beside them, or something. [level]: how loud. [pauseMs]: between two sentences; 0 without any. */
export interface Speaker { level: number; pauseMs: number; says: readonly string[] }
export interface Room { name: string; /** What sounds on and on, by the sample. */ noise?: (at: number) => number; speakers?: readonly Speaker[] }
/** The word that somebody says from [from] to [to], both in ms since the epoch, by its number in the recognizer's list. */
export interface Spoken { from: number; to: number; word: number; level: number }

const RATE = 16_000
const seeded = (seed: number) => (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296 }

/** Seven people who speak at other desks, for six seconds that come again and again: it hums, and is never quiet (as in the firmware's test/real_cable.ts). */
function crowd(level: number): (at: number) => number {
  const r = seeded(3), out = new Float64Array(RATE * 6)
  for (let who = 0; who < 7; who++) {
    const pitch = Math.round((95 + 135 * r()) * 6) / 6, pace = Math.round((3.2 + 1.8 * r()) * 6) / 6, shift = 6 * r()
    for (let i = 0; i < out.length; i++) {
      const at = i / RATE, loud = Math.max(0, Math.sin(6.2832 * pace * at + shift) + 0.35), a = 6.2832 * pitch * at
      out[i]! += loud * (Math.sin(a) + 0.7 * Math.sin(3 * a + 1) + 0.5 * Math.sin(7 * a))
    }
  }
  const rms = Math.sqrt(out.reduce((sum, v) => sum + v * v, 0) / out.length)
  return (at) => out[at % out.length]! / rms * level
}
/** A machine that never changes. */
const hum = (level: number) => (at: number): number => level * (0.8 * Math.sin(6.2832 * 100 * at / RATE) + 0.45 * Math.sin(6.2832 * 200 * at / RATE + 1) + 0.25 * Math.sin(6.2832 * 300 * at / RATE + 2))
/** A song: four notes to the second, a beat under them, and a voice that holds its notes. */
const music = (level: number) => (at: number): number => {
  const s = at / RATE, note = [262, 330, 392, 330, 294, 349, 440, 349][Math.floor(s * 4) % 8]!, sung = [392, 440, 523, 440][Math.floor(s / 1.5) % 4]!, beat = Math.exp(-9 * ((s * 2) % 1))
  return level * (0.45 * Math.sin(6.2832 * note * s) + 0.5 * Math.sin(6.2832 * sung * s + 0.9 * Math.sin(6.2832 * 5.5 * s)) + 0.5 * beat * Math.sin(6.2832 * 70 * s))
}

/** Words of others only: none of them is in anything that the person says in a story, so what a recording has of each can be told apart. */
const CHAT = ['Did Peter miss his train?', 'Grandma bakes on Sundays.', 'That umbrella belongs to Oliver.', 'My cousin plays the trombone.', 'Somebody ate all the biscuits.', 'Her holidays begin in August.', 'We should repair that elevator.', 'His bicycle has a flat tyre.']
const SONG = ['Moonlight over Tennessee,', 'darling dance with me,', 'whisper softly, sweetheart,', 'until the stars fall asleep.']
const LAMP = ['Sorry, I could not answer that.', 'Sunrise happens at seven thirty.', 'Would you like another riddle?', 'Volume is at fifty percent.']
const CALL = ['Hello, everybody can hear Marcus?', 'Quarterly revenue grew eleven percent.', 'Let us postpone hiring until April.', 'Angela will circulate those minutes.', 'Any objections from Singapore?']
const FROM_OTHERS = new Set([...CHAT, ...SONG, ...LAMP, ...CALL].flatMap((one) => one.toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 3)))
/** Whether [words], as they were made out, have something of the person's in them: what a good reader would find. */
export const isTheirs = (words: string): boolean => words.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.length > 1 && !isOthers(word))
const isOthers = (word: string): boolean => FROM_OTHERS.has(word) || OTHERS_SHORT.has(word)
const OTHERS_SHORT = new Set([...CHAT, ...SONG, ...LAMP, ...CALL].flatMap((one) => one.toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 0 && word.length <= 3)))
/** [words] without what others said. */
export const withoutOthers = (words: string): string => words.split(/\s+/).filter((word) => !isOthers(word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''))).join(' ')

/** The rooms of the owner's rule of 30 December: "end of 20s window no speech it's auto stops too. make sure background noise doesn't stop it from stopping." */
export const ROOMS: Readonly<Record<string, Room>> = {
  silence: { name: 'silence' },
  hum: { name: 'a loud hum', noise: hum(1_300) },
  music: { name: 'music with singing', noise: music(1_500), speakers: [{ level: 1_500, pauseMs: 300, says: SONG }] },
  colleague: { name: 'one colleague far off', speakers: [{ level: 900, pauseMs: 1_500, says: CHAT }] },
  crowd: { name: 'three far off, no pause', noise: crowd(700), speakers: [{ level: 1_100, pauseMs: 0, says: CHAT }, { level: 900, pauseMs: 0, says: [...CHAT].reverse() }, { level: 800, pauseMs: 0, says: CALL }] },
  lamp: { name: 'a lamp that talks', speakers: [{ level: 1_600, pauseMs: 2_500, says: LAMP }] },
  desk: { name: 'a colleague at the desk', speakers: [{ level: 3_600, pauseMs: 2_800, says: CHAT }] },
  call: { name: 'a call on the speaker', speakers: [{ level: 1_800, pauseMs: 700, says: CALL }] },
}

/** Whoever talks there goes on talking: their words from now until [until], each as somebody says it. [number]: its number in the recognizer's list. */
export class Talkers {
  private readonly rows: Array<{ of: Speaker; at: number; next: number }>
  constructor(room: Room, from: number, private readonly number: (word: string) => number) { this.rows = (room.speakers ?? []).map((of, i) => ({ of, at: from + 700 * i, next: i })) }
  until(until: number): Spoken[] {
    const out: Spoken[] = []
    for (const row of this.rows) while (row.at < until) {
      for (const word of row.of.says[row.next++ % row.of.says.length]!.split(' ')) { out.push({ from: row.at, to: row.at + 260, word: this.number(word), level: row.of.level }); row.at += 320 }
      row.at += row.of.pauseMs
    }
    return out
  }
}
