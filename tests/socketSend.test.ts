import assert from 'node:assert/strict'
import type { Socket } from 'node:net'
import test from 'node:test'
import type { ActionJoinedLobby } from '../src/actions.js'
import type { ProtocolV2Envelope } from '../src/protocol/v2/index.js'
import {
	createSocketActionSender,
	createSocketProtocolV2Sender,
} from '../src/socket/socketSend.js'
import {
	captureConsoleLogAsync as captureConsoleLog,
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
