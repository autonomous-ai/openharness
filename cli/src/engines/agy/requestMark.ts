import { createHmac, randomBytes } from 'node:crypto'

const SALT = randomBytes(16)

/** A mark that tells one request from another and says nothing of its [words]: salted, as it leaves the computer and a
 *  weak password in a command could be tried against a plain hash. */
export const requestMark = (words: string): string => createHmac('sha256', SALT).update(words).digest('hex').slice(0, 8)
