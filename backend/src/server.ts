import 'dotenv/config'
import cors from '@fastify/cors'
import { CORS_OPTIONS } from './lib/corsOptions.js'
import Fastify from 'fastify'
import http from 'http'
import net from 'net'
import { DAEMONS, env } from './config/env.js'
import { registerJsonBodyParser } from './lib/jsonBodyParser.js'
import { errorHandler } from './middlewares/errorHandler.js'
import { registerAuthMiddleware } from './middlewares/authMiddleware.js'
import { registerControlRoutes } from './routes/control.js'
import { describeDaemonsSwitch } from './lib/daemonsSwitch.js'
import { handleObserverUpgrade } from './lib/observerWs.js'
import { handleAgentMessagesUpgrade } from './lib/agentMessagesWs.js'
import { startSubdomainProxy, startMeshProxy } from './lib/subdomainProxy.js'
import { handleDeviceUpgrade } from './lib/deviceWs.js'
import { handleWebUpgrade } from './lib/webWs.js'
import { handleManagerUpgrade } from './lib/managerWs.js'
import { handleAdapterUpgrade } from './lib/adapterWs.js'
import { createVoiceStreamUpgrade, VOICE_STREAM_PATH } from './lib/voiceStreamWs.js'
import { logger } from './utils/logger.js'
import { registerSecurityHeaders } from './middlewares/securityHeaders.js'
import { metrics, metricsAddress, startMetricsServer } from './lib/metrics.js'
import { startLastHour } from './lib/lastHour.js'
import { WORKER_INDEX } from './lib/instance.js'
import { startTurnCredentialRefresh } from './lib/turnCredentials.js'
import { closeBus, pub, redisCount, redisSsoProfileStore } from './lib/bus.js'
import { startRenewing } from './lib/renewingClient.js'
import { stampsWritten } from './lib/stampLane.js'
import { pingDatabase, prisma, prismaPing, prismaSecondary } from './lib/prisma.js'
import { backendReadinessChecks, createReadiness, drainBeforeClosing, processDrain } from './lib/readiness.js'
import { startMemoryStats } from './lib/memoryStats.js'
import { useSharedSsoProfileStore } from './lib/ssoAuth.js'
import { useSharedRateCounter } from './lib/rateLimit.js'
import { createRouteRateLimit } from './middlewares/routeRateLimit.js'
import { redisWindowCounter } from './lib/redisRateCounter.js'
import { useSharedVoiceSlots } from './lib/voiceSlots.js'
import { redisVoiceSlots } from './lib/redisVoiceSlots.js'
import { selfProfileFromEnv } from './lib/selfProfile.js'
import { registerReplyJsonTiming, startCpuStats } from './lib/cpuStats.js'
import { startRelayUsageFlush } from './lib/productUsage.js'
import { registerWorkContext, startQueryStats } from './lib/queryStats.js'
import { startEngineCpu } from './lib/engineCpu.js'
import { startRelayStats } from './lib/relayStats.js'
import { startPodRoutes } from './lib/hub.js'
import { registerRouteLatency, startRouteLatency } from './lib/routeLatency.js'
import { drainServers, KEEP_ALIVE_MS, keepErrorListener, openSocketCount, RELEASE_UPGRADE_SLOT, type SlotSocket } from './lib/wsServer.js'
import { endpointOf, refusedUpgrade, startWsCounterLog, watchUpgrade } from './lib/wsAttribution.js'

// Node ≥ 15 turns an unhandled rejection into a process exit. On a cluster worker that holds thousands of
// sockets, one DB/Redis hiccup inside a fire-and-forget promise would then drop every one of them and
// leave their presence keys as ghosts until TTL. Log it instead; `fireAndForget` (utils/async.ts) is the
// per-call-site fix, this is the net under it.
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection', reason instanceof Error ? reason : new Error(String(reason)))
})

// Made once at start, which is when a missing Deepgram key is said: the route then answers 503.
const handleVoiceStreamUpgrade = createVoiceStreamUpgrade({ apiKey: env.DEEPGRAM_API_KEY })

// Handshakes in flight: each one holds a raw socket AND an outbound SSO profile call (5s timeout) before
// we know whether it is legitimate. Without a ceiling, a flood of junk tokens is a cheap way to pin file
// descriptors and outbound HTTP on this worker. Over the cap → 503 + Retry-After; a healthy client's
// reconnect backoff handles that fine.
const MAX_PENDING_UPGRADES = 500
const UPGRADE_HANDSHAKE_TIMEOUT_MS = 10_000
let pendingUpgrades = 0

// One http.Server fronts everything. Inverted transport: there is NO data-plane HTTP reverse-proxy
// anymore (web + device data ride the hub WS). HTTP is entirely the Fastify control API
// (auth / users / agents / health); WS upgrades are routed below (web-ws / manager-ws / commander-ws / voice).
const app = Fastify({
  logger: false,
  requestIdLogLabel: 'reqId',
  serverFactory: (handler) => {
    const server = http.createServer((req, res) => {
      handler(req, res)
    })
    // Set here: Fastify applies its own timeout options only to a server it makes itself.
    server.keepAliveTimeout = KEEP_ALIVE_MS
    server.on('upgrade', (req, socket, head) => {
      keepErrorListener(socket)
      // Interactive low-latency channels (terminal PTY bytes, voice frames, control chat) — disable
      // Nagle's algorithm so small writes aren't held back up to ~40ms waiting to coalesce with more
      // data. Nothing in this codebase called setNoDelay() before, so every socket here defaulted to
      // Nagle-enabled.
      if (socket instanceof net.Socket) socket.setNoDelay(true)
      const path = (req.url ?? '').split('?')[0]
      // Counted apart from real connects (lib/wsAttribution.ts): a socket that closes before it is tracked was refused.
      const endpoint = endpointOf(path)
      if (pendingUpgrades >= MAX_PENDING_UPGRADES) {
        if (endpoint) refusedUpgrade(endpoint)
        try { socket.write('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 2\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* ignore */ }
        socket.destroy()
        return
      }
      pendingUpgrades++
      // The slot covers only the PRE-auth handshake (the expensive, unauthenticated phase: an open socket
      // plus one outbound SSO call). It is released the instant that phase settles — on a successful
      // upgrade (createWss calls RELEASE_UPGRADE_SLOT as the handshake completes) or on the socket
      // dying (auth-fail destroy / ws.close) — NOT held for the connection's life or a fixed window, so a
      // burst of completed reconnects never starves new handshakes. The timer is only a backstop for a
      // handshake that neither completes nor closes (a hung peer mid-negotiation).
      let released = false
      const release = (): void => { if (!released) { released = true; pendingUpgrades-- } }
      ;(socket as SlotSocket)[RELEASE_UPGRADE_SLOT] = release
      socket.once('close', release)
      setTimeout(release, UPGRADE_HANDSHAKE_TIMEOUT_MS).unref()
      // A handshake that never completes (auth call hung, peer went silent) must not hold the socket.
      // `ws` resets the timeout to 0 once it completes the upgrade, so this only ever fires pre-upgrade.
      if (socket instanceof net.Socket) socket.setTimeout(UPGRADE_HANDSHAKE_TIMEOUT_MS, () => socket.destroy())
      if (endpoint) watchUpgrade(endpoint, socket)
      if (path === '/api/observer-ws') {
        handleObserverUpgrade(req, socket, head)
        return
      }
      if (path === '/api/agent-messages-ws') {
        handleAgentMessagesUpgrade(req, socket, head)
        return
      }
      // Inverted-transport hub endpoints (terminated here, not proxied):
      //   /api/web-ws     — web clients (replaces the old proxied /proxy/api/ws)
      //   /api/manager-ws — managers dial in and multiplex all their agents
      if (path === '/api/web-ws') {
        handleWebUpgrade(req, socket, head)
        return
      }
      if (path === '/api/manager-ws') {
        handleManagerUpgrade(req, socket, head)
        return
      }
      // Remote-machine adapters (machine-adapter CLI) dial in and play the node role for their agent.
      if (path === '/api/adapter-ws') {
        handleAdapterUpgrade(req, socket, head)
        return
      }
      // Device WS: TERMINATE + relay (per-user; we sniff voice frames for STT). Auth is the owner's
      // SSO access token as the first subprotocol, plus a required `?computer=` id.
      if (path === '/api/device-ws') {
        handleDeviceUpgrade(req, socket, head)
        return
      }
      // The daemon's streaming speech for a Pro's Talk turn, relayed to Deepgram's live API (#5666).
      if (path === VOICE_STREAM_PATH) {
        handleVoiceStreamUpgrade(req, socket, head)
        return
      }
      // Inverted transport: all WS is now terminated above (web-ws / manager-ws / commander-ws / voice).
      // Nothing is reverse-proxied over WS anymore (REST still rides /proxy → handleProxyRequest).
      socket.destroy()
    })
    return server
  },
})

async function start(): Promise<void> {
  // A client whose queries will never be answered is replaced by a new one (lib/renewingClient.ts); the worker's never is.
  startRenewing()
  // Mint the Cloudflare TURN credential before the first socket lands; no-op when TURN is unconfigured.
  startTurnCredentialRefresh()
  // Every request is named by its route pattern before any hook reads the database, so its queries count for it.
  registerWorkContext(app)
  // Off by default: logs this process's CPU by kind of work every minute, and a 30 s profile every 15 min (#314).
  selfProfileFromEnv(app, process.env, { onWindow: busy => metrics.busyWindow(busy) })
  // Always on, every minute: process CPU by thread (main, Prisma engine, libuv pool, V8 workers), GC pauses and reply JSON.
  // Before any route is added, so every route's object replies are timed (lib/cpuStats.ts).
  const cpuStats = startCpuStats()
  registerReplyJsonTiming(app, cpuStats)
  // Always on, every minute (DB roadmap Phase 1): queries by model.action, filter shape and route, and each route's p50/p95.
  const stopQueryStats = startQueryStats({ onWindow: routes => metrics.dbWindow(routes) })
  // Always on, every minute: the Prisma engine's CPU by query, from queries sampled while they run alone
  // (lib/engineCpu.ts, task #3041), to read beside `cpu by thread`'s prismaEngineMs.
  const stopEngineCpu = startEngineCpu()
  // Always on, every minute: `last hour`, the sums of the last 60 minutes the production scan reads from a log tail
  // (lib/lastHour.ts, task #2957).
  const stopLastHour = startLastHour(metrics.hour)
  // Every minute: the process's memory (lib/memoryStats.ts; the HPA scales on memory).
  const stopMemoryStats = startMemoryStats()
  // The same hook feeds the Prometheus histogram and the last hour (lib/metrics.ts); WS upgrades never reach Fastify.
  const stopRouteLatency = startRouteLatency(registerRouteLatency(app, { observe: metrics.request }))
  // Every minute: how each frame an adapter sends for one viewer reached it, and how many processes each publish woke.
  const stopRelayStats = startRelayStats()
  // Frames for one viewer go to the process holding it (lib/terminalRoute.ts), unless TERMINAL_POD_ROUTES=off.
  let stopPodRoutes = (): void => {}
  if (env.TERMINAL_POD_ROUTES !== 'off') {
    startPodRoutes().then(stop => { stopPodRoutes = stop }, err => logger.warn('pod routes failed to start; frames use the machine channels', { error: String(err) }))
  }

  app.setErrorHandler(errorHandler)

  registerJsonBodyParser(app)

  registerSecurityHeaders(app)

  await app.register(cors, CORS_OPTIONS)

  // Every process shares one memory of validated tokens; without it each worker asks the profile API
  // for itself. Attached before anything can authenticate — the REST gate below and the socket upgrades.
  useSharedSsoProfileStore(redisSsoProfileStore)
  // Rate limits count across every process and pod (lib/rateLimit.ts), not once per process.
  useSharedRateCounter(redisWindowCounter(pub))
  // So do an account's voice streams and uploads running at once (lib/voiceSlots.ts).
  useSharedVoiceSlots(redisVoiceSlots(pub))
  // Each pod's socket counts once a minute: open, connects by client, short-lived, refused (WebSocket roadmap Phase 0).
  startWsCounterLog()

  // SSO access-token gate for the control API (data-plane auth happens before Fastify), inside the per-route limit
  // (Stability 3.2): a request counts for the person it signed in as, and a token already refused this window is
  // answered before it costs a sign-in.
  const routeLimit = createRouteRateLimit({
    perPersonPerMinute: env.ROUTE_RATE_LIMIT_PER_PERSON_MINUTE,
    perCallerPerSecond: env.ROUTE_RATE_LIMIT_PER_CALLER_SECOND,
    perPersonPerSecond: env.ROUTE_RATE_LIMIT_PER_PERSON_SECOND,
  })
  app.addHook('onRequest', routeLimit.beforeSignIn)
  registerAuthMiddleware(app)
  app.addHook('onRequest', routeLimit.afterSignIn)

  // Mongo always; Redis where one is configured. Each answers within 1 s or counts as down (lib/readiness.ts).
  const readiness = createReadiness(backendReadinessChecks(process.env, {
    mongo: pingDatabase,
    redis: () => pub.ping(),
  }))
  await registerControlRoutes(app, { daemons: DAEMONS, count: redisCount, readiness })
  logger.info(describeDaemonsSwitch(DAEMONS))

  // Dedicated public subdomain app-proxy on its own port (Host-header routed → tunnelled to the node app).
  const appProxyServer = startSubdomainProxy()
  // Internal mesh listener (Phase 2, MESH_ENABLED) — peers forward here when this instance owns the socket.
  const meshServer = startMeshProxy()
  // Prometheus scrape on an internal port of its own (loopback unless METRICS_HOST says otherwise).
  const metricsServer = startMetricsServer(metrics.registry, metricsAddress({ portBase: env.METRICS_PORT_BASE, host: env.METRICS_HOST }, WORKER_INDEX))

  // Connect counts are kept in memory and written once a minute; shutdown writes what is left (lib/productUsageRelay.ts).
  const stopRelayUsage = startRelayUsageFlush()
  let shuttingDown = false
  const shutdown = async (signal: string, exitCode = 0) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info(`Received ${signal}, shutting down...`, { openSockets: openSocketCount() })
    try {
      // Readiness answers 503 from here on. On a signal, keep serving for DRAIN_DELAY_MS first so the load balancer
      // takes this process out of rotation before its listeners close; a crash closes at once.
      await drainBeforeClosing(processDrain, exitCode === 0 ? env.DRAIN_DELAY_MS : 0)
      appProxyServer.close()
      meshServer?.close()
      metricsServer.close()
      // Start Fastify's close (it tells the http server to stop accepting new connections) but DON'T await
      // it yet: http.Server#close only resolves once every connection has ended, and an upgraded WebSocket
      // is a connection that never ends on its own — so awaiting here would hang until clients happened to
      // disconnect, and the drain below would never run.
      const fastifyClosed = app.close().catch((err) => logger.error('fastify close error', err))
      // Now end the WebSockets (invisible to http.Server#close), which is what lets fastifyClosed settle.
      await drainServers([app.server, appProxyServer])
      // Sockets terminated at the end of the drain fire their 'close' handler on the next tick, and those
      // handlers clear presence/owner keys as fire-and-forget Redis writes. Let them land before closeBus
      // quits the connection, else a half-open socket's key survives on TTL alone.
      await new Promise((resolve) => setTimeout(resolve, 250))
      // Bounded wait for Fastify to finish its onClose hooks; never block shutdown on it.
      await Promise.race([fastifyClosed, new Promise((resolve) => setTimeout(resolve, 5_000))])
      // The sockets have closed, so no connect is left to count. Bounded: a slow database must not hold the exit.
      // The stamps those closes asked for land in the same time.
      await Promise.race([Promise.all([stopRelayUsage().catch(() => {}), stampsWritten()]), new Promise((resolve) => setTimeout(resolve, 3_000))])
      // The last partial minute of these logs, once the drain and the usage flush have run their queries.
      stopQueryStats()
      stopEngineCpu()
      stopLastHour()
      stopMemoryStats()
      cpuStats.stop()
      stopRouteLatency()
      stopRelayStats()
      stopPodRoutes()
      // The database stays connected through the drain, for the requests still being served (lib/prisma.ts).
      await Promise.allSettled([prisma.$disconnect(), prismaPing.$disconnect(), ...prismaSecondary === prisma ? [] : [prismaSecondary.$disconnect()], closeBus()])
      process.exit(exitCode)
    } catch (err) {
      logger.error('Error during shutdown', err)
      process.exit(1)
    }
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  // Truly unrecoverable: drain politely so clients reconnect elsewhere, then let PM2/k8s restart us.
  process.on('uncaughtException', (err) => {
    logger.error('uncaughtException — draining', err)
    void shutdown('uncaughtException', 1)
    setTimeout(() => process.exit(1), 8_000).unref()
  })

  await app.listen({ port: env.PORT, host: '0.0.0.0' })
  // The bound port, not the configured one: with PORT=0 the system picks it, and the CLI's end-to-end harness and
  // stack scripts read it from this line (cli/src/testing/backendListeningPort.ts). A fixed PORT reads as before.
  logger.info(`backend listening on ${(app.server.address() as net.AddressInfo).port}`)
}

start().catch((err) => {
  logger.error('Failed to start backend', err)
  process.exit(1)
})
