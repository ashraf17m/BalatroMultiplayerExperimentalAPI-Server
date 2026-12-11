import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import test from 'node:test'
import Client from '../src/Client.js'
import type { ActionJoinedLobby } from '../src/actions.js'
import {
	broadcastProtocolV2Action,
	type ProtocolV2Envelope,
} from '../src/protocol/v2/index.js'
import {
	createSocketActionSender,
	createSocketProtocolV2Sender,
} from '../src/socket/socketSend.js'
import {
	captureConsoleLogAsync as captureConsoleLog,
	createRecordedClient,
	parseServerLogFields,
	withTemporaryEnv,
} from './helpers.js'

class FakeSocket {
	destroyed = false
	readonly writes: string[] = []

	write(data: string) {
		this.writes.push(data)
		return true
	}
}

const withVerboseSocketLogEnv = <T>(action: () => T): T =>
	withTemporaryEnv('MP_SERVER_LOG', undefined, () =>
		withTemporaryEnv('MP_SERVER_LOG_COLOR', undefined, () =>
			withTemporaryEnv('MP_LOCAL_SERVER', undefined, () =>
				withTemporaryEnv('MP_SERVER_LOG_FULL_PAYLOAD', undefined, () =>
					withTemporaryEnv('MP_VERBOSE_SERVER_LOG', '1', action),
				),
			),
		),
	)

const withFullVerboseSocketLogEnv = <T>(action: () => T): T =>
	withTemporaryEnv('MP_SERVER_LOG', undefined, () =>
		withTemporaryEnv('MP_SERVER_LOG_COLOR', undefined, () =>
			withTemporaryEnv('MP_LOCAL_SERVER', undefined, () =>
				withTemporaryEnv('MP_SERVER_LOG_FULL_PAYLOAD', '1', () =>
					withTemporaryEnv('MP_VERBOSE_SERVER_LOG', '1', action),
				),
			),
		),
	)

test('socket action logging redacts reconnect tokens without changing the wire payload', async () => {
	const socket = new FakeSocket()
	const send = createSocketActionSender(socket as unknown as Socket, () => ({
		clientId: 'player-1',
	}))
	const action: ActionJoinedLobby = {
		action: 'joinedLobby',
		code: 'ABCDE',
		type: 'attrition',
		lobbyType: 'ffa',
		reconnectToken: 'secret-reconnect-token',
		playerId: 'player-1',
		options: {},
		players: [
			{
				id: 'player-1',
				username: 'Guest',
				blindCol: 1,
				modHash: 'x'.repeat(1024),
				isCached: false,
				isOwner: true,
				isInMatch: false,
			},
		],
		isHost: true,
		isInGame: false,
	}

	const logs = await captureConsoleLog(() => {
		withVerboseSocketLogEnv(() => send(action))
	})

	assert.equal(socket.writes.length, 1)
	assert.match(socket.writes[0], /secret-reconnect-token/)
	assert.equal(logs.length, 1)
	assert.doesNotMatch(logs[0], /secret-reconnect-token/)
	assert.match(logs[0], /\[redacted\]/)
	assert.match(logs[0], /\[array:1\]/)
})

test('socket full logging shows nested outgoing player mod payloads', async () => {
	const socket = new FakeSocket()
	const send = createSocketActionSender(socket as unknown as Socket, () => ({
		clientId: 'player-1',
	}))
	const action: ActionJoinedLobby = {
		action: 'joinedLobby',
		code: 'ABCDE',
		type: 'attrition',
		lobbyType: 'ffa',
		reconnectToken: 'secret-reconnect-token',
		playerId: 'player-1',
		options: {},
		players: [
			{
				id: 'player-1',
				username: 'Guest',
				blindCol: 1,
				modHash: 'Steamodded-1.0.0;Cryptid-0.5.0',
				isCached: false,
				isOwner: true,
				isInMatch: false,
			},
		],
		isHost: true,
		isInGame: false,
	}

	const logs = await captureConsoleLog(() => {
		withFullVerboseSocketLogEnv(() => send(action))
	})

	assert.equal(socket.writes.length, 1)
	assert.equal(logs.length, 1)
	assert.match(logs[0], /"players":\[/)
	assert.match(logs[0], /Steamodded-1\.0\.0;Cryptid-0\.5\.0/)
	assert.match(logs[0], /"message":/)
	const fields = parseServerLogFields(logs[0])
	assert.equal(fields.payload, undefined)
	assert.doesNotMatch(logs[0], /\[array:1\]/)
	assert.doesNotMatch(logs[0], /\[string:/)
})

test('protocol v2 logging summarizes large end-game payloads without changing the wire payload', async () => {
	const socket = new FakeSocket()
	const send = createSocketProtocolV2Sender(
		socket as unknown as Socket,
		() => ({ clientId: 'player-1' }),
	)
	const cards = 'card-payload-'.repeat(300)
	const envelope: ProtocolV2Envelope = {
		version: 2,
		family: 'endgame',
		action: 'receiveNemesisDeck',
		schemaId: 'endgame.state.v2',
		payload: {
			cards,
			requesterPlayerId: 'player-1',
			sourcePlayerId: 'player-2',
		},
	}

	const logs = await captureConsoleLog(() => {
		withVerboseSocketLogEnv(() => send(envelope))
	})

	assert.equal(socket.writes.length, 1)
	assert.match(socket.writes[0], /card-payload-/)
	assert.equal(logs.length, 1)
	assert.doesNotMatch(logs[0], /card-payload-/)
	assert.match(logs[0], /\[string:3900\]/)
})

class BackpressureFakeSocket extends EventEmitter {
	destroyed = false
	remoteAddress = '127.0.0.1'
	remotePort = 5555
	pauseAfterWrites = Number.POSITIVE_INFINITY
	readonly writes: string[] = []

	write(data: string) {
		this.writes.push(data)
		return this.writes.length < this.pauseAfterWrites
	}

	destroy(_error?: Error) {
		this.destroyed = true
		this.emit('close')
		return this
	}
}

test('broadcastProtocolV2Action frames once across socket clients and supports recorded clients', () => {
	const sockA = new FakeSocket()
	const sockB = new FakeSocket()
	const clientA = new Client(
		'127.0.0.1',
		createSocketActionSender(sockA as unknown as Socket, () => ({ clientId: 'a' })),
		createSocketProtocolV2Sender(sockA as unknown as Socket, () => ({ clientId: 'a' })),
	)
	const clientB = new Client(
		'127.0.0.1',
		createSocketActionSender(sockB as unknown as Socket, () => ({ clientId: 'b' })),
		createSocketProtocolV2Sender(sockB as unknown as Socket, () => ({ clientId: 'b' })),
	)
	const recorded = createRecordedClient()

	broadcastProtocolV2Action(
		[clientA, clientB, recorded],
		{ action: 'startGame', deck: 'Red Deck', stake: 1 },
	)

	assert.equal(sockA.writes.length, 1)
	assert.equal(sockB.writes.length, 1)
	assert.equal(sockA.writes[0], sockB.writes[0])
	assert.equal(recorded.sentEnvelopes.length, 1)
	assert.equal(JSON.parse(sockA.writes[0]).action, 'startGame')
	assert.deepEqual(recorded.sentEnvelopes[0], JSON.parse(sockA.writes[0]))

	broadcastProtocolV2Action(
		[clientA, clientB, recorded],
		{ action: 'startGame', deck: 'Blue Deck', stake: 2 },
		() => false,
	)
	assert.equal(sockA.writes.length, 1)
	assert.equal(recorded.sentEnvelopes.length, 1)
})

test('socketSend queue drains in FIFO order across partial and full backpressure drains', () => {
	const socket = new BackpressureFakeSocket()
	socket.pauseAfterWrites = 1
	const send = createSocketActionSender(socket as unknown as Socket, () => ({
		clientId: 'bp-1',
	}))

	send({ action: 'playerInfo', lives: 1 })
	send({ action: 'playerInfo', lives: 2 })
	send({ action: 'playerInfo', lives: 3 })
	send({ action: 'playerInfo', lives: 4 })

	assert.equal(socket.writes.length, 1)

	// Drain one item before re-pausing mid-queue
	socket.pauseAfterWrites = 2
	socket.emit('drain')
	assert.equal(socket.writes.length, 2)

	// Fully open socket and drain remaining queued frames
	socket.pauseAfterWrites = Number.POSITIVE_INFINITY
	socket.emit('drain')
	assert.equal(socket.writes.length, 4)
	assert.deepEqual(
		socket.writes.map((raw) => JSON.parse(raw).payload.lives),
		[1, 2, 3, 4],
	)
})
