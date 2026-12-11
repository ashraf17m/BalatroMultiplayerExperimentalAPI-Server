import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
	flushServerLogs,
	getServerLogPath,
	isServerConsoleLogEnabled,
	isServerLogColorEnabled,
	isServerLogEnabled,
	traceRuntimeEvent,
	traceServerEvent,
} from '../src/runtimeTrace.js'
import { captureConsoleLog, withTemporaryEnv } from './helpers.js'

test('traceRuntimeEvent is quiet unless runtime tracing is explicitly enabled', () => {
	for (const value of [undefined, '0', 'true']) {
		const logs = captureConsoleLog(() => {
			withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
				withTemporaryEnv('MP_SERVER_LOG_CONSOLE', undefined, () => {
					withTemporaryEnv('MP_VERBOSE_SERVER_LOG', undefined, () => {
						withTemporaryEnv('MP_RUNTIME_TRACE', value, () => {
							traceRuntimeEvent('team_money.sync', { playerId: 'p1' })
						})
					})
				})
			})
		})

		assert.deepEqual(logs, [])
	}
})

test('traceRuntimeEvent writes stable sorted field output when enabled', () => {
	const logs = captureConsoleLog(() => {
		withTemporaryEnv('MP_RUNTIME_TRACE', '1', () => {
			traceRuntimeEvent('team_money.send_applied', {
				playerId: 'p1',
				amount: 3,
				ok: true,
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(
		logs[0],
		/^\d{4}-\d{2}-\d{2}T.*: \[runtime\] team_money\.send_applied amount=3 ok=true playerId=p1$/,
	)
})

test('traceRuntimeEvent formats non-primitive values without dumping payloads', () => {
	const logs = captureConsoleLog(() => {
		withTemporaryEnv('MP_RUNTIME_TRACE', '1', () => {
			traceRuntimeEvent('end_game.response_received', {
				nullValue: null,
				objectValue: { nested: true },
				undefinedValue: undefined,
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(
		logs[0],
		/ end_game\.response_received nullValue=null objectValue=<object> undefinedValue=undefined$/,
	)
})

test('traceServerEvent writes redacted summarized file output when enabled', async () => {
	const logPath = join(mkdtempSync(join(tmpdir(), 'mp-server-log-')), 'server.log')

	withTemporaryEnv('MP_SERVER_LOG', '1', () => {
		withTemporaryEnv('MP_SERVER_LOG_CONSOLE', undefined, () => {
			withTemporaryEnv('MP_VERBOSE_SERVER_LOG', undefined, () => {
				withTemporaryEnv('MP_SERVER_LOG_PATH', logPath, () => {
					traceServerEvent('socket.incoming', {
						cards: 'card-payload-'.repeat(300),
						playerId: 'p1',
						reconnectToken: 'secret-token',
					})
				})
			})
		})
	})

	await flushServerLogs()
	const contents = readFileSync(logPath, 'utf8')
	assert.match(contents, /\[server\] socket\.incoming/)
	assert.match(contents, /"reconnectToken":"\[redacted\]"/)
	assert.match(contents, /"cards":"\[string:3900\]"/)
	assert.doesNotMatch(contents, /secret-token/)
	assert.doesNotMatch(contents, /card-payload-/)
})

test('traceServerEvent mirrors summarized output to console when enabled', () => {
	const logs = captureConsoleLog(() => {
		withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
			withTemporaryEnv('MP_SERVER_LOG_CONSOLE', '1', () => {
				withTemporaryEnv('MP_SERVER_LOG_COLOR', undefined, () => {
					withTemporaryEnv('MP_VERBOSE_SERVER_LOG', undefined, () => {
						traceServerEvent('socket.incoming', {
							cards: 'card-payload-'.repeat(300),
							playerId: 'p1',
							reconnectToken: 'secret-token',
						})
					})
				})
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(logs[0], /\[server\] socket\.incoming/)
	assert.match(logs[0], /"reconnectToken":"\[redacted\]"/)
	assert.match(logs[0], /"cards":"\[string:3900\]"/)
	assert.doesNotMatch(logs[0], /secret-token/)
	assert.doesNotMatch(logs[0], /card-payload-/)
})

test('traceServerEvent shows full payloads whenever full payload logging is enabled', () => {
	const fields = {
		clientId: 'client-a',
		payload: {
			players: [
				{
					id: 'player-1',
					modHash: 'Steamodded-1.0.0;Cryptid-0.5.0',
				},
			],
		},
	}

	const logs = captureConsoleLog(() => {
		withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
			withTemporaryEnv('MP_SERVER_LOG_CONSOLE', '1', () => {
				withTemporaryEnv('MP_LOCAL_SERVER', undefined, () => {
					withTemporaryEnv('MP_SERVER_LOG_FULL_PAYLOAD', '1', () => {
						traceServerEvent('socket.outgoing', fields)
					})
				})
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(logs[0], /"players":\[/)
	assert.match(logs[0], /Steamodded-1\.0\.0;Cryptid-0\.5\.0/)
	assert.doesNotMatch(logs[0], /\[array:1\]/)
})

test('traceServerEvent uses stable client color when console colors are enabled', () => {
	const logs = captureConsoleLog(() => {
		withTemporaryEnv('MP_SERVER_LOG', undefined, () => {
			withTemporaryEnv('MP_SERVER_LOG_CONSOLE', '1', () => {
				withTemporaryEnv('MP_LOCAL_SERVER', '1', () => {
					withTemporaryEnv('MP_SERVER_LOG_COLOR', '1', () => {
						withTemporaryEnv('NO_COLOR', undefined, () => {
							traceServerEvent('socket.incoming', {
								clientId: 'client-a',
								payload: { action: 'hello' },
							})
						})
					})
				})
			})
		})
	})

	assert.equal(logs.length, 1)
	assert.match(logs[0], /^\u001b\[\d+m/)
	assert.match(logs[0], /\u001b\[0m$/)
	assert.match(logs[0], /"clientId":"client-a"/)
})

test('server log enabling accepts common true values', () => {
	for (const value of ['1', 'true', 'yes', 'on']) {
		withTemporaryEnv('MP_SERVER_LOG', value, () => {
			assert.equal(isServerLogEnabled(), true)
		})
	}
})

test('server console log enabling accepts explicit and verbose flags', () => {
	for (const value of ['1', 'true', 'yes', 'on']) {
		withTemporaryEnv('MP_SERVER_LOG_CONSOLE', value, () => {
			withTemporaryEnv('MP_VERBOSE_SERVER_LOG', undefined, () => {
				assert.equal(isServerConsoleLogEnabled(), true)
			})
		})
	}

	withTemporaryEnv('MP_SERVER_LOG_CONSOLE', undefined, () => {
		withTemporaryEnv('MP_VERBOSE_SERVER_LOG', '1', () => {
			assert.equal(isServerConsoleLogEnabled(), true)
		})
	})
})

test('server log color enabling respects explicit color flag and NO_COLOR', () => {
	withTemporaryEnv('MP_LOCAL_SERVER', '1', () => {
		withTemporaryEnv('MP_SERVER_LOG_COLOR', '1', () => {
			withTemporaryEnv('NO_COLOR', undefined, () => {
				assert.equal(isServerLogColorEnabled(), true)
			})
		})
	})

	withTemporaryEnv('MP_LOCAL_SERVER', undefined, () => {
		withTemporaryEnv('MP_SERVER_LOG_COLOR', '1', () => {
			withTemporaryEnv('NO_COLOR', undefined, () => {
				assert.equal(isServerLogColorEnabled(), false)
			})
		})
	})

	withTemporaryEnv('MP_LOCAL_SERVER', '1', () => {
		withTemporaryEnv('MP_SERVER_LOG_COLOR', '1', () => {
			withTemporaryEnv('NO_COLOR', '1', () => {
				assert.equal(isServerLogColorEnabled(), false)
			})
		})
	})
})

test('server log default path is anchored to the server project folder', () => {
	withTemporaryEnv('MP_SERVER_LOG_PATH', undefined, () => {
		assert.equal(
			getServerLogPath(),
			join(process.cwd(), 'logs', 'server-runtime.log'),
		)
	})
})
