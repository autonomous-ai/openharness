/** Machine-local API connections. Only child tools receive credentials; model/subscription
 * selection and the daemon's own environment are never changed by saving a key. */
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import { API_CONNECTIONS_DIR, API_LIST_FILE, API_LIST_MAX_BYTES, UNREADABLE, baseUrl, id, metadata, ApiConnectionError,
  type ApiConnection } from './apiConnectionMetadata.js'
import { readPrivateStateFile, secureStateDirectory } from './secureState.js'
import { errorKind } from './log.js'
import { removeQuietly } from './removePath.js'
export { ApiConnectionError, type ApiConnection } from './apiConnectionMetadata.js'

const stored = metadata.extend({ apiKey: z.string().trim().min(1).max(8192).regex(/^[^\s\x00-\x1f\x7f]+$/) })
const storeSchema = z.object({ version: z.literal(1), connections: z.array(stored).max(100), recognizedBases: z.array(baseUrl).optional() })
type StoredConnection = z.infer<typeof stored>

/** The store with the keys, `connections.json`, checked: read only here, by the models service and `harness api`, and by
 *  the engine probe for the authentication it names (./engineAccount.ts). A launch reads the list without them
 *  (./apiConnectionMetadata.ts). Its shape is the one every build since September reads, so an older build put back
 *  reads and writes it as before. */
export function readApiConnectionStore(dataDir: string): z.infer<typeof storeSchema> {
  const dir = join(dataDir, API_CONNECTIONS_DIR)
  const file = join(dir, 'connections.json')
  try {
    const directory = lstatSync(dir, { throwIfNoEntry: false })
    if (!directory) return { version: 1, connections: [] }
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error()
    secureStateDirectory(dir, false)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return { version: 1, connections: [] }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) throw new Error()
    const parsed = storeSchema.parse(JSON.parse(readPrivateStateFile(file, 2 * 1024 * 1024)))
    if (new Set(parsed.connections.map(row => row.id)).size !== parsed.connections.length) throw new Error()
    return parsed
  } catch { throw new ApiConnectionError(UNREADABLE) }
}
export type ApiPreset = Omit<ApiConnection, 'id'> & { keyUrl: string; docsUrl: string }

/** Defaults verified against each provider's public authentication docs. Custom APIs use the
 * same store and execution path; presets are conveniences, never a provider allowlist. */
export const API_PRESETS: ApiPreset[] = [
  { provider: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', keyUrl: 'https://openrouter.ai/settings/keys', docsUrl: 'https://openrouter.ai/docs/api/reference/authentication' },
  { provider: 'requesty', name: 'Requesty', baseUrl: 'https://router.requesty.ai/v1', keyEnv: 'REQUESTY_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', keyUrl: 'https://app.requesty.ai/api-keys', docsUrl: 'https://docs.requesty.ai/api-reference/introduction' },
  { provider: 'standardcompute', name: 'Standard Compute', baseUrl: 'https://api.stdcmpt.com/v1', keyEnv: 'STANDARDCOMPUTE_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', keyUrl: 'https://standardcompute.com/dashboard/api-keys', docsUrl: 'https://docs.standardcompute.com/authentication' },
  { provider: 'fal', name: 'fal.ai', baseUrl: 'https://queue.fal.run', keyEnv: 'FAL_KEY', authHeader: 'Authorization', authPrefix: 'Key', keyUrl: 'https://fal.ai/dashboard/keys', docsUrl: 'https://fal.ai/docs' },
  { provider: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer', keyUrl: 'https://platform.openai.com/api-keys', docsUrl: 'https://developers.openai.com/api/reference/overview' },
  { provider: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', keyEnv: 'ANTHROPIC_API_KEY', authHeader: 'x-api-key', authPrefix: '', keyUrl: 'https://platform.claude.com/settings/keys', docsUrl: 'https://platform.claude.com/docs/en/api/overview' },
  { provider: 'replicate', name: 'Replicate', baseUrl: 'https://api.replicate.com/v1', keyEnv: 'REPLICATE_API_TOKEN', authHeader: 'Authorization', authPrefix: 'Bearer', keyUrl: 'https://replicate.com/account/api-tokens', docsUrl: 'https://replicate.com/docs/topics/security/api-tokens' },
]

const message = (value: string): never => { throw new ApiConnectionError(value) }
const publicConnection = (value: StoredConnection): ApiConnection => metadata.parse(value)

/** Whether coding agents can run on this API's models. Every engine authenticates to a custom
 * endpoint as `Authorization: Bearer <key>` and takes no other header or prefix (`gridLaunch.ts`). */
export function servesModels(connection: Pick<ApiConnection, 'authHeader' | 'authPrefix'>): boolean {
  return connection.authHeader.toLowerCase() === 'authorization' && connection.authPrefix.toLowerCase() === 'bearer'
}

export class ApiConnections {
  private readonly dir: string
  private readonly file: string
  private readonly listFile: string
  constructor(private readonly dataDir: string) {
    this.dir = join(dataDir, API_CONNECTIONS_DIR)
    this.file = join(this.dir, 'connections.json')
    this.listFile = join(this.dir, API_LIST_FILE)
  }

  /** Every read keeps the list a launch reads in step with the store: an older build, put back, writes only the store,
   *  and a store from before the list has none until it is first read here (models reads it as it starts). */
  private read(): StoredConnection[] {
    const connections = readApiConnectionStore(this.dataDir).connections
    if (existsSync(this.dir)) this.keepList(connections)
    return connections
  }

  private write(connections: StoredConnection[]): void {
    try {
      const previous = readApiConnectionStore(this.dataDir)
      // Endpoint recognition must survive a models restart, even before an organic agent's first scan.
      // Keep it in this same atomic document so saving a key cannot half-write its endpoint vocabulary.
      const recognizedBases = [...new Set([...(previous.recognizedBases ?? []),
        ...previous.connections.map(row => row.baseUrl), ...connections.map(row => row.baseUrl)])]
      const contents = JSON.stringify({ version: 1, connections, recognizedBases })
      if (Buffer.byteLength(contents) > 2 * 1024 * 1024) throw new Error('API store is full')
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      if (lstatSync(this.dir).isSymbolicLink()) throw new Error()
      secureStateDirectory(this.dir, false)
      this.replace('connections', this.file, contents)
    } catch { message('This API could not be saved. Try again.') }
    this.keepList(connections)
  }

  /** [file] replaced by [contents] at once, owner-only: a crash leaves the old file or the new, never half of one. */
  private replace(name: string, file: string, contents: string): void {
    const temporary = join(this.dir, `.${name}-${randomUUID()}.tmp`)
    let fd: number | undefined
    let created = false
    try {
      fd = openSync(temporary, 'wx', 0o600)
      created = true
      writeFileSync(fd, contents)
      fsyncSync(fd)
      closeSync(fd)
      fd = undefined
      renameSync(temporary, file)
      created = false
    } finally {
      if (fd !== undefined) closeSync(fd)
      if (created) removeQuietly(temporary)
    }
  }

  /** The list without keys, rewritten when it is not what the store holds. The store is already saved, so a list that
   *  cannot be written is said, not thrown: the next read writes it. */
  private keepList(connections: readonly StoredConnection[]): void {
    // Their metadata only: `metadata` drops the key (./apiConnectionMetadata.ts reads it back, strictly).
    const contents = JSON.stringify({ version: 1, connections: connections.map(publicConnection) })
    try {
      try {
        const stat = lstatSync(this.listFile, { throwIfNoEntry: false })
        // Never open an unbounded or non-regular derivative (a FIFO would hang every API read). A link may alias
        // the key store; replace the directory entry instead, without reading or changing its target.
        if (stat?.isFile() && stat.nlink === 1 && stat.size <= API_LIST_MAX_BYTES
          && readPrivateStateFile(this.listFile, API_LIST_MAX_BYTES) === contents) return
      } catch { /* A damaged derivative is replaced from the already validated key store. */ }
      this.replace('list', this.listFile, contents)
    } catch (error) { console.warn(`[apis] The list of saved APIs a launch reads could not be written; the next read of them writes it · ${errorKind(error)}`) }
  }

  recognizedBases(): string[] {
    const store = readApiConnectionStore(this.dataDir)
    return [...new Set([...(store.recognizedBases ?? []), ...store.connections.map(row => row.baseUrl)])]
  }

  list(): ApiConnection[] { return this.read().map(publicConnection) }

  save(input: Record<string, unknown>): ApiConnection {
    const connections = this.read()
    const previous = input.id === undefined ? undefined : connections.find(row => row.id === input.id)
    if (input.id !== undefined && !previous) return message('This API was removed. Add it again.')
    const preset = API_PRESETS.find(row => row.provider === input.provider)
    if (input.provider !== 'custom' && !preset) return message('Choose an API or Custom API.')
    const name = typeof input.name === 'string' ? input.name.trim() : preset?.name ?? ''
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64)
    const parsed = stored.safeParse({
      ...preset, ...previous, ...input,
      id: previous?.id ?? slug,
      name,
      baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim().replace(/\/+$/, '') : preset?.baseUrl,
      keyEnv: input.keyEnv || preset?.keyEnv || `${slug.replace(/-/g, '_').toUpperCase()}_API_KEY`,
      authHeader: input.authHeader ?? preset?.authHeader ?? 'Authorization',
      authPrefix: input.authPrefix ?? preset?.authPrefix ?? 'Bearer',
      apiKey: typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : previous?.apiKey,
    })
    if (!parsed.success) return message('Check the name, URL, key, and authentication settings.')
    const value = parsed.data
    if (connections.some(row => row.id !== previous?.id && (row.id === value.id || row.name.toLowerCase() === value.name.toLowerCase()))) {
      return message('An API with this name already exists. Choose another name.')
    }
    if (!previous && connections.length >= 100) return message('Remove an API before adding another.')
    this.write(previous ? connections.map(row => row.id === value.id ? value : row) : [...connections, value])
    return publicConnection(value)
  }

  remove(connectionId: unknown): void {
    if (!id.safeParse(connectionId).success) return message('Choose a saved API.')
    this.write(this.read().filter(row => row.id !== connectionId))
  }

  private connection(connectionId: string): StoredConnection {
    return this.read().find(row => row.id === connectionId) ?? message('This API is not saved. Add it in Models → APIs.')
  }

  /** The settings and key a model launch needs (`apiModels.ts`). The key goes only into the one
   * engine process the person moved onto this API, never into argv, a log line or a reply. */
  modelAccess(connectionId: string): { connection: ApiConnection; apiKey: string } {
    const connection = this.connection(connectionId)
    if (!servesModels(connection)) return message(`${connection.name} does not take a Bearer key, so coding agents cannot run on it.`)
    return { connection: publicConnection(connection), apiKey: connection.apiKey }
  }

  /** Never merge this into an agent's global environment: a vendor key can override its subscription.
   * It belongs ONLY to the explicitly requested tool process (harness api run). */
  toolEnvironment(connectionId: string): Record<string, string> {
    const connection = this.connection(connectionId)
    return { [connection.keyEnv]: connection.apiKey, HARNESS_API_BASE_URL: connection.baseUrl }
  }

  requestConfig(connectionId: string, path: string): { url: URL; headers: Record<string, string> } {
    const connection = this.connection(connectionId)
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path)) return message('Use a path relative to this API.')
    const url = new URL(`${connection.baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`)
    if (url.origin !== new URL(connection.baseUrl).origin || url.username || url.password) return message('Use a path relative to this API.')
    return { url, headers: {
      [connection.authHeader]: `${connection.authPrefix ? `${connection.authPrefix} ` : ''}${connection.apiKey}`,
      ...(connection.provider === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}),
    } }
  }
}

/** No credentials in replies, including validation, filesystem and unexpected failures. */
export function apiConnectionsRequest(store: ApiConnections, payload: Record<string, unknown>): Record<string, unknown> {
  try {
    if (payload.action === 'save') {
      if (!payload.connection || typeof payload.connection !== 'object' || Array.isArray(payload.connection)) return { error: 'API_CONNECTIONS_FAILED', detail: 'Choose an API to save.' }
      store.save(payload.connection as Record<string, unknown>)
    } else if (payload.action === 'remove') store.remove(payload.id)
    else if (payload.action !== 'list') return { error: 'API_CONNECTIONS_FAILED', detail: 'Choose an API action.' }
    return { connections: store.list(), presets: API_PRESETS }
  } catch (error) {
    return { error: 'API_CONNECTIONS_FAILED', detail: error instanceof ApiConnectionError ? error.message : 'APIs are unavailable. Try again.' }
  }
}
