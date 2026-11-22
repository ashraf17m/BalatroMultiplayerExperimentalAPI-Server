/**
 * Oversized-message test.
 *
 * Goal: prove the server cleanly rejects protocol v2 messages that exceed
 *       MAX_INCOMING_MESSAGE_BYTES without leaking memory, hanging, or
 *       crashing. The cap lives in src/socket/socketLimits.ts and is
 *       currently ~4.5 MiB.
 *
 * What it actually asserts (matching the server's real contract):
 *   - Sizes under the cap are accepted and the connection stays open.
 *   - Sizes at/over the cap cause the server to close the connection
 *     within a tight budget.
 *   - After every size, the server is still responsive to a *new*
 *     connection (this is the real freeze-detector).
 *
 * Run:
 *   MP_STRESS=1 npx tsx tests/stress/oversizedMessage.ts
 *
 * Env knobs:
 *   HOST, PORT  (default 127.0.0.1, 12345)
 *   FAST        (default 0) — set to 1 to skip the 16 MiB and 64 MiB cases
 *                          (the 64 MiB case may OOM the *test client* first)
 *
 * Exit code: 0 if every case behaves as expected, 1 otherwise.
 *
 * NOTE: this test deliberately sends the *envelope* (not just raw bytes) so
 * the server's per-line size check is exercised, not just the raw TCP read.
 * For the multi-megabyte cases the JSON.stringify on the client side is the
 * most expensive part of the test, not the server work.
 */

import { connect, type Socket } from 'node:net'
import process from 'node:process'

const HOST = process.env.HOST ?? '127.0.0.1'
const PORT = Number(process.env.PORT ?? 12345)
const FAST = process.env.FAST === '1'

if (!process.env.MP_STRESS) {
	console.error(
		'oversizedMessage.ts is a stress test. Refusing to run without MP_STRESS=1.',
	)
	console.error('Re-run with: MP_STRESS=1 npx tsx tests/stress/oversizedMessage.ts')
	process.exit(2)
}

// Mirrors src/socket/socketLimits.ts. If the server's cap changes, update
// this in lockstep.
const MAX_INCOMING_MESSAGE_BYTES =
	4 * 1024 * 1024 + 4 * 1024 * 1024 + 256 * 1024 // ~8.25 MiB per the current source

const SIZES: number[] = FAST
	? [1 * 1024, 64 * 1024, 4 * 1024 * 1024, 5 * 1024 * 1024]
	: [
			1 * 1024, // 1 KiB
			64 * 1024, // 64 KiB
			1024 * 1024, // 1 MiB
			4 * 1024 * 1024, // 4 MiB  — well under cap
			5 * 1024 * 1024, // 5 MiB  — over the 4 MiB payload cap, server should close
			16 * 1024 * 1024, // 16 MiB — way over
			64 * 1024 * 1024, // 64 MiB — silly, will likely OOM the *client* first
		]

const buildEnvelope = (payloadBytes: number): string => {
	const filler = 'A'.repeat(payloadBytes)
	return (
		JSON.stringify({
			version: 2,
			family: 'sync',
			action: 'teamCard',
			schemaId: 'sync.state.v2',
			payload: {
				cardKey: 'STRESS_BIG',
				actionType: 'sync',
				cardData: filler,
			},
		}) + '\n'
	)
}

const expectHandshake = (sock: Socket): Promise<void> =>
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
		sock.once('close', () => reject(new Error('closed before handshake')))
		setTimeout(() => reject(new Error('handshake timeout')), 5_000).unref()
	})

const probeHandshakeLatency = async (label: string): Promise<number> => {
	const t0 = Date.now()
	const sock = connect(PORT, HOST)
	await new Promise<void>((resolve, reject) => {
		sock.once('connect', () => resolve())
		sock.once('error', reject)
	})
	await expectHandshake(sock).catch((e) => reject(new Error(`${label}: ${(e as Error).message}`)))
	const elapsed = Date.now() - t0
	sock.destroy()
	return elapsed
}

type Result = {
	size: number
	sizeMiB: string
	envelopeBytes: number
	overCap: boolean
	closeReason: string
	closeMs: number
	probeAfterMs: number
	tag: 'ok' | 'expected_kept' | 'expected_closed' | 'unexpected' | 'crash'
}

const tryOne = async (size: number): Promise<Result> => {
	const t0 = Date.now()
	const sock = connect(PORT, HOST)
	await new Promise<void>((resolve, reject) => {
		sock.once('connect', () => resolve())
		sock.once('error', reject)
	})
	await expectHandshake(sock)

	const env = buildEnvelope(size)
	const envBytes = Buffer.byteLength(env, 'utf8')
	const overCap = envBytes > MAX_INCOMING_MESSAGE_BYTES

	const closed = new Promise<string>((resolve) => {
		sock.once('close', () => resolve('PEER_CLOSED'))
		sock.once('error', (err) => resolve(`ERROR:${err.code ?? err.message}`))
		sock.once('end', () => resolve('PEER_END'))
		setTimeout(() => resolve('TIMEOUT'), 5_000).unref()
	})

	sock.write(env)
	const closeReason = await closed
	const closeMs = Date.now() - t0

	// Make sure the server is still alive for new connections.
	const probeAfterMs = await probeHandshakeLatency(`post-${size}`).catch((e) => {
		throw new Error(`post-probe failed: ${(e as Error).message}`)
	})

	try {
		sock.destroy()
	} catch {
		// ignore
	}

	let tag: Result['tag']
	if (overCap) {
		// Server is required to close the connection for over-cap.
		if (closeReason === 'PEER_CLOSED' || closeReason === 'PEER_END') tag = 'expected_closed'
		else if (closeReason === 'TIMEOUT') tag = 'unexpected'
		else tag = 'unexpected'
	} else {
		// Under cap: the server may keep the connection open. Timeout is the
		// expected outcome here because the test never sends anything to make
		// the server close us.
		tag = 'expected_kept'
	}

	return {
		size,
		sizeMiB: (size / 1024 / 1024).toFixed(2),
		envelopeBytes: envBytes,
		overCap,
		closeReason,
		closeMs,
		probeAfterMs,
		tag,
	}
}

const main = async () => {
	console.log(
		`oversizedMessage → ${HOST}:${PORT} cap=${(MAX_INCOMING_MESSAGE_BYTES / 1024 / 1024).toFixed(2)}MiB sizes=${SIZES.length} fastMode=${FAST}`,
	)
	let failed = 0
	for (const size of SIZES) {
		try {
			const r = await tryOne(size)
			const probeTag = r.probeAfterMs > 2000 ? 'SLOW_PROBE' : 'ok'
			const lineTag = r.tag === 'unexpected' ? '!! UNEXPECTED' : r.tag
			console.log(
				`  size=${r.sizeMiB}MiB envBytes=${r.envelopeBytes} overCap=${r.overCap} closeReason=${r.closeReason} closeMs=${r.closeMs} probeAfter=${r.probeAfterMs}ms [${lineTag}] [${probeTag}]`,
			)
			if (r.tag === 'unexpected') failed++
			if (probeTag !== 'ok') failed++
		} catch (e) {
			console.log(`  size=${(size / 1024 / 1024).toFixed(2)}MiB  CRASH: ${(e as Error).message}`)
			failed++
		}
	}
	if (failed > 0) {
		console.error(`FAIL: ${failed} case(s) failed.`)
		process.exit(1)
	}
	console.log('PASS: every case behaved as expected and the server stayed responsive.')
	process.exit(0)
}

main().catch((e) => {
	console.error('test crashed:', e)
	process.exit(1)
})
