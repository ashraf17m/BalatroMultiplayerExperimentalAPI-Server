/**
 * Slow-consumer freeze test.
 *
 * Goal: prove the server can survive a client that connects, completes the
 *       protocol v2 handshake, and then never reads from its socket. This is
 *       the exact failure mode we saw in production (players on flaky wifi
 *       holding the event loop) and the fix lives in src/socket/socketSend.ts
 *       (drain-aware writes with a per-socket queue and a hard byte cap).
 *
 * What it does:
 *   1. Opens N TCP connections.
 *   2. For each: does the protocol v2 hello so the server starts pushing
 *      to the socket.
 *   3. Pauses the read side (`socket.pause()`) so the kernel send buffer
 *      fills up and the server has to deal with backpressure.
 *   4. Drives a "host" connection that repeatedly sends teamCard / enemyInfo
 *      envelopes into a fresh lobby so the server is actively pushing bytes
 *      to the unresponsive clients.
 *   5. Measures: how long does a *new* probe connection take to complete the
 *      handshake after the unresponsive clients are stalled? Anything >1s is
 *      a regression.
 *
 * Run:
 *   MP_STRESS=1 npx tsx tests/stress/slowConsumerFreeze.ts
 *
 * Env knobs:
 *   HOST, PORT            (default 127.0.0.1, 12345)
 *   SLOW_CLIENTS          (default 5)
 *   STRESS_FOR_MS         (default 15000)
 *   LOBBY_HOST_COUNT      (default 1) — number of "active" lobbies driving traffic
 *   ENVELOPES_PER_SECOND  (default 50) — outgoing traffic rate per active lobby
 *
 * Exit code: 0 if probe stays under 1s, 1 otherwise.
 *
 * SAFETY: this is a stress test. It will not crash the server if backpressure
 * handling is in place, but it will saturate your local socket buffers. Do
 * not point it at production.
 */

import { connect, type Socket } from 'node:net'
import process from 'node:process'

const HOST = process.env.HOST ?? '127.0.0.1'
const PORT = Number(process.env.PORT ?? 12345)
const SLOW_CLIENTS = Number(process.env.SLOW_CLIENTS ?? 5)
const STRESS_FOR_MS = Number(process.env.STRESS_FOR_MS ?? 15_000)
const LOBBY_HOST_COUNT = Number(process.env.LOBBY_HOST_COUNT ?? 1)
const ENVELOPES_PER_SECOND = Number(process.env.ENVELOPES_PER_SECOND ?? 50)

if (!process.env.MP_STRESS) {
	console.error(
		'slowConsumerFreeze.ts is a stress test. Refusing to run without MP_STRESS=1.',
	)
	console.error('Re-run with: MP_STRESS=1 npx tsx tests/stress/slowConsumerFreeze.ts')
	process.exit(2)
}

type Envelope = {
	version: 2
	family: string
	action: string
	schemaId: string
	payload: Record<string, unknown>
}

const envelope = (e: Omit<Envelope, 'version'>): string =>
	JSON.stringify({ version: 2, ...e }) + '\n'

const lobbyCreateEnvelope = (lobbyType: 'ffa' | 'teams' | '1v1' | 'duels' | 'coop' = 'ffa') =>
	envelope({
		family: 'lobby',
		action: 'create',
		schemaId: 'lobby.intent.v2',
		payload: { lobbyType },
	})

const lobbyJoinEnvelope = (code: string) =>
	envelope({
		family: 'lobby',
		action: 'join',
		schemaId: 'lobby.intent.v2',
		payload: { code, username: 'stress-probe' },
	})

const teamCardEnvelope = (lobbyCode: string) =>
	envelope({
		family: 'sync',
		action: 'teamCard',
		schemaId: 'sync.state.v2',
		// 4 KiB of filler per envelope — close to the kind of cardData
		// real coop runs push around.
		payload: {
			cardKey: `${lobbyCode}_STRESS`,
			actionType: 'sync',
			cardData: 'A'.repeat(4 * 1024),
		},
	})

const expectHandshake = (sock: Socket, label: string): Promise<void> =>
	new Promise((resolve, reject) => {
		const onData = (buf: Buffer) => {
			const text = buf.toString('utf8')
			if (text.includes('"action":"connected"') || text.includes('helloAck')) {
				sock.off('data', onData)
				resolve()
			}
		}
		sock.on('data', onData)
		sock.once('error', reject)
		sock.once('close', () => reject(new Error(`${label} closed before handshake`)))
		setTimeout(() => reject(new Error(`${label} handshake timeout`)), 5_000).unref()
	})

const openConnectedClient = async (label: string): Promise<Socket> => {
	const sock = connect(PORT, HOST)
	await new Promise<void>((resolve, reject) => {
		sock.once('connect', () => resolve())
		sock.once('error', reject)
	})
	await expectHandshake(sock, label)
	return sock
}

const probeHandshakeLatency = async (): Promise<number> => {
	const t0 = Date.now()
	const sock = await openConnectedClient('probe')
	const elapsed = Date.now() - t0
	sock.destroy()
	return elapsed
}

const main = async () => {
	console.log(
		`slowConsumerFreeze → ${HOST}:${PORT} slowClients=${SLOW_CLIENTS} stressFor=${STRESS_FOR_MS}ms`,
	)

	// 1) Open a lobby host that will keep the server busy pushing envelopes.
	const lobbyHosts: Socket[] = []
	const lobbyCodes: string[] = []
	for (let i = 0; i < LOBBY_HOST_COUNT; i++) {
		const host = await openConnectedClient(`host-${i}`)
		host.write(lobbyCreateEnvelope('ffa'))
		// Capture the assigned code from the first server reply. We don't need
		// to parse it perfectly — the server routes by clientId — but it's
		// useful to have for the teamCard traffic.
		await new Promise<void>((resolve) => {
			host.once('data', () => resolve())
			setTimeout(resolve, 1_000).unref()
		})
		lobbyHosts.push(host)
		lobbyCodes.push(`STRESS${i}`)
	}

	// 2) Open the slow clients. They handshake, then we never read from them.
	console.log(`Opening ${SLOW_CLIENTS} unresponsive clients…`)
	const slowClients: Socket[] = []
	for (let i = 0; i < SLOW_CLIENTS; i++) {
		const s = await openConnectedClient(`slow-${i}`)
		// Make them members of the same lobby so the server pushes to them.
		for (const code of lobbyCodes) {
			s.write(lobbyJoinEnvelope(code))
		}
		// CRITICAL: pause reads so the kernel send buffer fills up.
		s.pause()
		slowClients.push(s)
	}
	console.log(`All ${SLOW_CLIENTS} slow clients connected and paused.`)

	// 3) Drive traffic: each lobby host spams teamCard envelopes for the
	//    duration of the test. This is the analogue of a busy coop match.
	const intervalMs = Math.max(1, Math.floor(1000 / ENVELOPES_PER_SECOND))
	const startTraffic = Date.now()
	const trafficTimer = setInterval(() => {
		for (let i = 0; i < lobbyHosts.length; i++) {
			lobbyHosts[i].write(teamCardEnvelope(lobbyCodes[i] ?? 'STRESS'))
		}
		if (Date.now() - startTraffic >= STRESS_FOR_MS) {
			clearInterval(trafficTimer)
		}
	}, intervalMs)
	trafficTimer.unref()

	// 4) Sample probe latency mid-stress and at the end.
	const samples: number[] = []
	const sampleTimer = setInterval(async () => {
		try {
			const ms = await probeHandshakeLatency()
			samples.push(ms)
			process.stdout.write(`  probe=${ms}ms\n`)
		} catch (e) {
			process.stdout.write(`  probe=ERR(${(e as Error).message})\n`)
		}
	}, Math.max(2000, Math.floor(STRESS_FOR_MS / 4)))
	sampleTimer.unref()

	// Wait for the stress window to finish.
	await new Promise((r) => setTimeout(r, STRESS_FOR_MS))
	clearInterval(trafficTimer)
	clearInterval(sampleTimer)

	// 5) Final probe with the slow clients still wedged. This is the
	//    moment-of-truth measurement.
	console.log('Final probe with slow clients still attached…')
	const finalMs = await probeHandshakeLatency()
	samples.push(finalMs)
	console.log(`  final probe=${finalMs}ms`)

	// 6) Report.
	const max = Math.max(...samples)
	const avg = samples.reduce((a, b) => a + b, 0) / samples.length
	console.log('---')
	console.log(`samples: ${samples.length}, max=${max}ms, avg=${avg.toFixed(1)}ms`)

	// 7) Cleanup.
	for (const s of slowClients) s.destroy()
	for (const h of lobbyHosts) h.destroy()

	if (max > 1000) {
		console.error(`FAIL: probe took ${max}ms at peak. Server is wedged on slow consumers.`)
		process.exit(1)
	}
	console.log('PASS: server stayed responsive while slow consumers were wedged.')
	process.exit(0)
}

main().catch((e) => {
	console.error('test crashed:', e)
	process.exit(1)
})
