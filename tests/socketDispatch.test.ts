import assert from 'node:assert/strict'
import test from 'node:test'
import { handleIncomingSocketMessage } from '../src/socket/socketDispatch.js'
import {
	assertEnvelopeCountByAction,
	assertNoSent,
	assertOnlyLegacyActions,
	assertSystemError,
	captureConsoleLog,
	captureConsoleLogAsync,
	createRecordedClient,
	parseServerLogFields,
	withTemporaryEnv,
} from './helpers.js'

const withMutedConsoleError = (action: () => void) => {
	const originalConsoleError = console.error
	console.error = () => undefined
	try {
		action()
	} finally {
		console.error = originalConsoleError
	}
}

const dispatchSocketJson = (
	message: Record<string, unknown>,
	client: Parameters<typeof handleIncomingSocketMessage>[1],
) => {
	handleIncomingSocketMessage(JSON.stringify(message), client)
}

const lobbyCreateEnvelope = (
	schemaId = 'lobby.intent.v2',
	payload: Record<string, unknown> = {
		gameMode: 'attrition',
		lobbyType: 'teams',
	},
) => ({
	version: 2,
	family: 'lobby',
	action: 'create',
	schemaId,
	payload,
})

const identityEnvelope = (modHash: string) => ({
	version: 2,
	family: 'system',
	action: 'identity',
	schemaId: 'system.hello.v2',
	payload: {
		username: 'Tester',
		blindCol: 1,
		modHash,
	},
})

test('handleIncomingSocketMessage reports invalid JSON without throwing', () => {
	const client = createRecordedClient()

	withMutedConsoleError(() => handleIncomingSocketMessage('not-json', client))

	assertSystemError(client, /failed to parse message/i)
})

test('handleIncomingSocketMessage rejects unsupported legacy gameplay actions', () => {
	const client = createRecordedClient()

	dispatchSocketJson({ action: 'startGame' }, client)

	assertSystemError(client, /only protocol_v2 envelopes/i)
})

test('handleIncomingSocketMessage rejects non-object JSON without handler exceptions', () => {
	const client = createRecordedClient()
	let consoleErrorCount = 0
	const originalConsoleError = console.error
	console.error = () => {
		consoleErrorCount += 1
	}
	try {
		handleIncomingSocketMessage('null', client)
		handleIncomingSocketMessage('[1,2,3]', client)
	} finally {
		console.error = originalConsoleError
	}

	assert.equal(consoleErrorCount, 0)
	assertEnvelopeCountByAction(client, 'error', 2)
	assertSystemError(client, /only protocol_v2 envelopes/i)
})

test('handleIncomingSocketMessage keeps legacy keepAlive utility action working', () => {
	const client = createRecordedClient()

	dispatchSocketJson({ action: 'keepAlive' }, client)

	assertOnlyLegacyActions(client, [{ action: 'keepAliveAck' }])
})

test('handleIncomingSocketMessage ignores legacy keepAliveAck utility action', () => {
	const client = createRecordedClient()

	dispatchSocketJson({ action: 'keepAliveAck' }, client)

	assertNoSent(client)
})

test('handleIncomingSocketMessage rejects malformed v2-prefixed keepAlive objects instead of ACKing', () => {
	const client = createRecordedClient()

	dispatchSocketJson(
		{ version: 2, family: 'system', action: 'keepAlive' },
		client,
	)

	assertSystemError(client, /only protocol_v2 envelopes/i)
})

test('handleIncomingSocketMessage excludes keepAlive utility messages from verbose wire logs', async () => {
	const client = createRecordedClient()

	const logs = await captureConsoleLogAsync(() => {
		withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
			withTemporaryEnv('MP_SERVER_LOG_COLOR', undefined, () => {
				withTemporaryEnv('MP_VERBOSE_SERVER_LOG', '1', () => {
					dispatchSocketJson({ action: 'keepAlive' }, client)
					dispatchSocketJson({ action: 'keepAliveAck' }, client)
				})
			})
		})
	})

	assert.deepEqual(logs, [])
	assertOnlyLegacyActions(client, [{ action: 'keepAliveAck' }])
})

test('handleIncomingSocketMessage verbose wire logs handled protocol messages once', async () => {
	const client = createRecordedClient()

	const logs = await captureConsoleLogAsync(() => {
		withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
			withTemporaryEnv('MP_SERVER_LOG_COLOR', undefined, () => {
				withTemporaryEnv('MP_VERBOSE_SERVER_LOG', '1', () => {
					dispatchSocketJson(lobbyCreateEnvelope(), client)
				})
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(logs[0], /\[server\] socket\.incoming/)
	assert.doesNotMatch(logs[0], /socket\.incoming_handled/)
	assert.match(logs[0], /"action":"create"/)
})

test('handleIncomingSocketMessage full wire logs include unsummarized identity payloads', async () => {
	const client = createRecordedClient()
	const modHash = 'Steamodded-1.0.0;Cryptid-0.5.0'

	const logs = await captureConsoleLogAsync(() => {
		withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
			withTemporaryEnv('MP_SERVER_LOG_COLOR', undefined, () => {
				withTemporaryEnv('MP_LOCAL_SERVER', undefined, () => {
					withTemporaryEnv('MP_SERVER_LOG_FULL_PAYLOAD', '1', () => {
						withTemporaryEnv('MP_VERBOSE_SERVER_LOG', '1', () => {
							dispatchSocketJson(identityEnvelope(modHash), client)
						})
					})
				})
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(logs[0], /"action":"identity"/)
	assert.match(logs[0], /Steamodded-1\.0\.0;Cryptid-0\.5\.0/)
	assert.match(logs[0], /"message":/)
	const fields = parseServerLogFields(logs[0])
	assert.equal(fields.rawMessage, undefined)
	assert.equal(fields.payload, undefined)
	assert.doesNotMatch(logs[0], /\[string:/)
})

test('handleIncomingSocketMessage reports malformed protocol v2 envelopes before dispatch', () => {
	const client = createRecordedClient()

	dispatchSocketJson(lobbyCreateEnvelope('wrong-schema', {}), client)

	assertSystemError(client, /invalid protocol_v2 message/i)
})

test('handleIncomingSocketMessage dispatches valid protocol v2 payloads through server routes', () => {
	const client = createRecordedClient()

	dispatchSocketJson(lobbyCreateEnvelope(), client)

	assert.ok(client.lobby)
	assertEnvelopeCountByAction(client, 'joined', 1)
})

test('handleIncomingSocketMessage catches handler exceptions and reports failure', () => {
	const client = createRecordedClient()
	Object.defineProperty(client, 'lobby', {
		configurable: true,
		get: () => null,
		set: (value) => {
			if (value) {
				throw new Error('attach failed')
			}
		},
	})

	withMutedConsoleError(() =>
		dispatchSocketJson(lobbyCreateEnvelope(), client),
	)

	assertSystemError(client, /failed to handle message/i)
})
