import assert from 'node:assert/strict'
import type { Socket } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createSocketKeepAliveManager } from '../src/socket/socketKeepAlive.js'
import { createRecordedClient } from './helpers.js'

const TIMER_MS = 10

class FakeSocket {
	endCount = 0

	end() {
		this.endCount += 1
		return this
	}
}

const keepAliveCount = (client: ReturnType<typeof createRecordedClient>) =>
	client.sentActions.filter((action) => action.action === 'keepAlive').length

const waitFor = async (
	predicate: () => boolean,
	description: string,
	timeoutMs = 500,
) => {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (predicate()) return
		await delay(1)
	}
	assert.ok(predicate(), description)
}

test('socket keepalive sends probes and ends after retry exhaustion', async () => {
	const socket = new FakeSocket()
	const client = createRecordedClient()
	const keepAlive = createSocketKeepAliveManager(
		socket as unknown as Socket,
		client,
		{
			initialTimeout: TIMER_MS,
			retryTimeout: TIMER_MS,
			retryCount: 2,
		},
	)

	try {
		await waitFor(
			() => keepAliveCount(client) === 3 && socket.endCount === 1,
			'expected keepalive retry exhaustion',
		)

		assert.equal(keepAliveCount(client), 3)
		assert.equal(socket.endCount, 1)
	} finally {
		keepAlive.dispose()
	}
})

test('socket keepalive data notification resets retry exhaustion', async () => {
	const socket = new FakeSocket()
	const client = createRecordedClient()
	const keepAlive = createSocketKeepAliveManager(
		socket as unknown as Socket,
		client,
		{
			initialTimeout: TIMER_MS,
			retryTimeout: TIMER_MS,
			retryCount: 1,
		},
	)

	try {
		await waitFor(
			() => keepAliveCount(client) === 1,
			'expected initial keepalive probe',
		)
		assert.equal(socket.endCount, 0)

		keepAlive.notifyDataReceived()
		await waitFor(
			() => keepAliveCount(client) === 2,
			'expected keepalive probe after data reset',
		)

		assert.equal(socket.endCount, 0)

		await waitFor(
			() => keepAliveCount(client) === 3 && socket.endCount === 1,
			'expected retry exhaustion after reset',
		)

		assert.equal(keepAliveCount(client), 3)
		assert.equal(socket.endCount, 1)
	} finally {
		keepAlive.dispose()
	}
})

test('socket keepalive dispose clears pending timers', async () => {
	const socket = new FakeSocket()
	const client = createRecordedClient()
	const keepAlive = createSocketKeepAliveManager(
		socket as unknown as Socket,
		client,
		{
			initialTimeout: TIMER_MS,
			retryTimeout: TIMER_MS,
			retryCount: 1,
		},
	)

	keepAlive.dispose()
	await delay(TIMER_MS * 4)

	assert.equal(keepAliveCount(client), 0)
	assert.equal(socket.endCount, 0)
})
