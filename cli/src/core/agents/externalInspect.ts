/** Bounded observation admission also applies to the inline/debug service. A hung read occupies a slot. */
import { externalSessionAnswer, externalUnavailable, type ExternalSessionRequest, type ExternalSessionAnswer, type ExternalSessionObservation, type ExternalSessionUnavailable } from '../../lib/externalSessionWire.js'
import { checkFolder, checkFolderAgain, type FolderAnswer } from '../../lib/folderCheck.js'

export type InspectedAnswer = ExternalSessionUnavailable | (ExternalSessionObservation & { folder: FolderAnswer | null })

/** The search's answer with its conversation's folder asked of the folder check; null when there is no conversation.
 *  Asked here, not by a synchronous call in the admission: a folder on a computer that does not answer would hold the
 *  whole core for 43 s on Windows. */
export async function withFolder(answer: ExternalSessionAnswer, check: (path: string) => Promise<FolderAnswer> = checkFolder): Promise<InspectedAnswer> {
  if (!answer.ok) return answer
  return { ...answer, folder: answer.session ? await check(answer.session.cwd) : null }
}

export function createExternalInspector(deps: {
  call(request: ExternalSessionRequest): Promise<ExternalSessionAnswer>
  generation(): unknown
  timeoutMs?: number
  checkFolder?: (path: string) => Promise<FolderAnswer>
  checkFolderAgain?: (path: string) => Promise<FolderAnswer>
}) {
  let generation = deps.generation()
  let active = new Set<symbol>()
  /** [cwd]: the folder an earlier read found, asked before this read, so no wait separates the search's answer from the
   *  admission that acts on it (externalResume.ts). A read that names another folder asks that one after; its caller,
   *  which checks the folder is unchanged, admits nothing on it. [fresh]: a person's adoption, whose folder is asked
   *  with a call, never from the memory of a computer that did not answer (lib/folderCheck.ts `again`). */
  return async (request: ExternalSessionRequest, cwd?: string, fresh = false): Promise<InspectedAnswer> => {
    const check = fresh ? deps.checkFolderAgain ?? checkFolderAgain : deps.checkFolder ?? checkFolder
    const asked = cwd === undefined ? undefined : await check(cwd)
    const epoch = deps.generation()
    if (epoch !== generation) { generation = epoch; active = new Set() }
    if (active.size >= 4) return externalUnavailable('Waiting for the search service to finish verifying conversations.')
    const token = Symbol(), slots = active
    slots.add(token)
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = Promise.resolve().then(() => deps.call(request)).then(answer =>
      deps.generation() === epoch ? externalSessionAnswer(answer, request) : externalUnavailable(), () => externalUnavailable())
      .finally(() => slots.delete(token))
    let answer: ExternalSessionAnswer
    try {
      answer = await Promise.race([read, new Promise<ExternalSessionAnswer>(resolve => {
        timer = setTimeout(() => resolve(externalUnavailable()), deps.timeoutMs ?? 5_000); timer.unref()
      })])
    } finally { clearTimeout(timer) }
    // Outside the search's race, which bounds the search alone.
    return withFolder(answer, path => asked !== undefined && path === cwd ? Promise.resolve(asked) : check(path))
  }
}
