import type { Socket } from 'node:net'
import type { ActionServerToClient } from '../actions.js'
import {
	buildProtocolV2EnvelopeFromAction,
	isUtilityServerAction,
} from '../protocol/v2/index.js'
import type { ProtocolV2Envelope } from '../protocol/v2/index.js'
import {
	isFullServerPayloadLogEnabled,
	isVerboseServerLogEnabled,
	traceServerEventDeferred,
} from '../runtimeTrace.js'

type SocketLogContextProvider = () => Record<string, unknown>

type QueuedSocketFrame = {
	framed: string
	bytes: number
}

// Per-socket backpressure state. Stored on the socket itself so it survives
// across multiple sender invocations and is cleaned up when the socket closes.
//
// `socket.pause()` / `socket.resume()` would also work for flow control, but
// they stop the kernel from delivering more *incoming* data too — which would
// also stop keep-alive acks and break the receive side. We only want to
// throttle the *write* side, so we do it explicitly.
type SocketBackpressureState = {
	/** True when the last write returned false (kernel buffer full). */
	paused: boolean
	/** Messages that arrived while paused, queued for the next drain. */
	queue: QueuedSocketFrame[]
	/** Index of the next queued message to drain without shifting the array. */
	queueHead: number
	/** Running UTF-8 byte total of messages currently remaining in `queue`. */
	queuedBytes: number
	/** True when the socket is being torn down and we should drop further writes. */
	closed: boolean
}

export type PreparedProtocolV2Frame = {
	envelope: ProtocolV2Envelope
	framed: string
	serializedBytes: number
	logLabel: string
}

const preparedSendersByFn = new WeakMap<
	(envelope: ProtocolV2Envelope) => void,
	(frame: PreparedProtocolV2Frame) => void
>()

export const prepareProtocolV2Frame = (
	envelope: ProtocolV2Envelope,
): PreparedProtocolV2Frame => {
	const serializedMessage = JSON.stringify(envelope)
	return {
		envelope,
		framed: `${serializedMessage}\n`,
		serializedBytes: Buffer.byteLength(serializedMessage, 'utf8'),
		logLabel: `protocol_v2 ${envelope.family}.${envelope.action}`,
	}
}

export const sendPreparedProtocolV2Envelope = (
	sendProtocolV2: (envelope: ProtocolV2Envelope) => void,
	frame: PreparedProtocolV2Frame,
) => {
	const preparedSender = preparedSendersByFn.get(sendProtocolV2)
	if (preparedSender) {
		preparedSender(frame)
		return
	}

	sendProtocolV2(frame.envelope)
}

const SOCKET_BACKPRESSURE = Symbol.for('mp.socketBackpressure')

/**
 * Test fakes (and any other non-EventEmitter duck-type) cannot accept event
 * subscriptions. For those we just skip the backpressure wiring — the
 * in-memory queue + the synchronous write path are still safe, we just won't
 * catch the (theoretical) kernel-buffer-full case on a fake.
 */
const hasEventEmitterInterface = (
	socket: Socket,
): socket is Socket & { on: (...a: never[]) => unknown; once: (...a: never[]) => unknown } =>
	typeof (socket as { on?: unknown }).on === 'function' &&
	typeof (socket as { once?: unknown }).once === 'function'

const getSocketBackpressure = (socket: Socket): SocketBackpressureState => {
	const existing = (socket as Socket & { [SOCKET_BACKPRESSURE]?: SocketBackpressureState })[
		SOCKET_BACKPRESSURE
	]
	if (existing) return existing

	const state: SocketBackpressureState = {
		paused: false,
		queue: [],
		queueHead: 0,
		queuedBytes: 0,
		closed: false,
	}
	;(socket as Socket & { [SOCKET_BACKPRESSURE]?: SocketBackpressureState })[
		SOCKET_BACKPRESSURE
	] = state

	if (!hasEventEmitterInterface(socket)) {
		// Nothing more to do; queue + sync write path still work.
		return state
	}

	// Persistent drain handler flushes the queue when kernel buffers recover.
	const flush = () => {
		if (state.closed) return
		state.paused = false
		while (state.queueHead < state.queue.length) {
			const entry = state.queue[state.queueHead]!
			state.queue[state.queueHead] = undefined as never
			state.queueHead += 1
			state.queuedBytes = Math.max(0, state.queuedBytes - entry.bytes)
			const ok = socket.write(entry.framed)
			if (!ok) {
				state.paused = true
				if (state.queueHead >= 64 && state.queueHead * 2 >= state.queue.length) {
					state.queue = state.queue.slice(state.queueHead)
					state.queueHead = 0
				}
				return
			}
		}
		state.queue.length = 0
		state.queueHead = 0
	}
	socket.on('drain', flush)
	socket.on('close', () => {
		state.closed = true
		state.queue.length = 0
		state.queueHead = 0
		state.queuedBytes = 0
	})
	return state
}

const MAX_QUEUED_BYTES = 8 * 1024 * 1024

const writeFramedSocketMessage = (
	socket: Socket,
	framed: string,
	serializedBytes: number | null,
	message: Record<string, unknown>,
	logLabel: string,
	logPayload: Record<string, unknown>,
	getLogContext: SocketLogContextProvider,
	shouldLog = true,
) => {
	if (!socket || socket.destroyed) {
		return
	}

	let cachedBytes = serializedBytes
	const getPayloadBytes = () => {
		if (cachedBytes === null) {
			cachedBytes = Math.max(0, Buffer.byteLength(framed, 'utf8') - 1)
		}
		return cachedBytes
	}

	const state = getSocketBackpressure(socket)

	if (state.paused) {
		// Don't keep queueing forever — cap queued bytes and drop a dead peer.
		const totalFrameBytes = getPayloadBytes() + 1
		const projected = state.queuedBytes + totalFrameBytes
		if (projected > MAX_QUEUED_BYTES) {
			state.closed = true
			state.queue.length = 0
			state.queueHead = 0
			state.queuedBytes = 0
			socket.destroy(new Error('Outgoing write queue exceeded backpressure cap'))
			return
		}
		state.queue.push({ framed, bytes: totalFrameBytes })
		state.queuedBytes = projected
	} else if (!state.closed && !socket.write(framed)) {
		state.paused = true
	}

	if (shouldLog && isVerboseServerLogEnabled()) {
		const traceFields: Record<string, unknown> = {
			bytes: getPayloadBytes(),
			label: logLabel,
			remoteAddress: socket.remoteAddress,
			remotePort: socket.remotePort,
			...getLogContext(),
		}

		if (isFullServerPayloadLogEnabled()) {
			traceFields.message = message
		} else {
			traceFields.payload = logPayload
		}

		traceServerEventDeferred('socket.outgoing', traceFields)
	}
}

const writeSocketMessage = (
	socket: Socket,
	message: Record<string, unknown>,
	logLabel: string,
	logPayload: Record<string, unknown>,
	getLogContext: SocketLogContextProvider,
	shouldLog = true,
) => {
	if (!socket || socket.destroyed) {
		return
	}

	const framed = `${JSON.stringify(message)}\n`
	writeFramedSocketMessage(
		socket,
		framed,
		null,
		message,
		logLabel,
		logPayload,
		getLogContext,
		shouldLog,
	)
}

export const createSocketActionSender =
	(socket: Socket, getLogContext: SocketLogContextProvider) =>
	(action: ActionServerToClient) => {
		const outgoingMessage = isUtilityServerAction(action.action)
			? action
			: buildProtocolV2EnvelopeFromAction(action)
		const { action: actionName, ...actionArgs } = action
		if (!outgoingMessage) {
			throw new Error(
				`No protocol_v2 descriptor registered for socket action "${actionName}"`,
			)
		}

		writeSocketMessage(
			socket,
			outgoingMessage as Record<string, unknown>,
			`action ${actionName}`,
			actionArgs,
			getLogContext,
			actionName !== 'keepAlive' && actionName !== 'keepAliveAck',
		)
	}

export const createSocketProtocolV2Sender =
	(socket: Socket, getLogContext: SocketLogContextProvider) => {
		const send = (envelope: ProtocolV2Envelope) => {
			writeSocketMessage(
				socket,
				envelope as Record<string, unknown>,
				`protocol_v2 ${envelope.family}.${envelope.action}`,
				envelope.payload,
				getLogContext,
			)
		}
		preparedSendersByFn.set(send, (frame: PreparedProtocolV2Frame) => {
			writeFramedSocketMessage(
				socket,
				frame.framed,
				frame.serializedBytes,
				frame.envelope as Record<string, unknown>,
				frame.logLabel,
				frame.envelope.payload,
				getLogContext,
			)
		})
		return send
	}
