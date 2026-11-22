import assert from 'node:assert/strict'
import test from 'node:test'
import type { Socket } from 'node:net'
import { createAdminHandlers } from '../src/admin/adminCommands.js'
import {
	MAX_ADMIN_MESSAGE_BYTES,
	createAdminSocketDataHandler,
} from '../src/admin/adminServer.js'
import { handleIncomingAdminMessage } from '../src/admin/adminSocketDispatch.js'
import Lobby from '../src/Lobby.js'
import {
	assertEnvelopeCountByAction,
	assertNoEnvelopeByAction,
	assertSinglePayloadEquals,
	assertSinglePayloadIncludes,
	clearSent,
	createRecordedClient,
} from './helpers.js'

type RecordedAdminSocket = Socket & {
	ended: string[]
}

const createAdminSocket = (): RecordedAdminSocket => {
	const ended: string[] = []
	return {
		ended,
		end(payload?: string) {
			ended.push(String(payload ?? ''))
			return this as Socket
		},
	} as unknown as RecordedAdminSocket
}

const parseLastAdminResponse = (socket: RecordedAdminSocket) => {
	const raw = socket.ended.at(-1)
	assert.ok(raw)
	return JSON.parse(raw) as Record<string, unknown>
}

const signedEnvelope = (payload: Record<string, unknown>) => {
	const payloadText = JSON.stringify(payload)
	return JSON.stringify({ payload: payloadText, signature: 'valid-signature' })
}

const dispatchSigned = (
	payload: Record<string, unknown>,
	socket = createAdminSocket(),
) => {
	handleIncomingAdminMessage(
		signedEnvelope(payload),
		socket,
		(_payload, signature) => signature === 'valid-signature',
		createAdminHandlers(),
	)
	return socket
}

const createSignedAdminDataHandler = (socket = createAdminSocket()) => ({
	socket,
	handleData: createAdminSocketDataHandler(
		socket,
		(_payload, signature) => signature === 'valid-signature',
		createAdminHandlers(),
	),
})

test('handleIncomingAdminMessage rejects invalid JSON, missing auth fields, invalid signatures, and unknown commands', () => {
	const invalidJson = createAdminSocket()
	handleIncomingAdminMessage(
		'not-json',
		invalidJson,
		() => true,
		createAdminHandlers(),
	)
	assert.deepEqual(parseLastAdminResponse(invalidJson), {
		success: false,
		error: 'Invalid JSON',
	})

	const missingAuth = createAdminSocket()
	handleIncomingAdminMessage(
		JSON.stringify({ payload: '{}' }),
		missingAuth,
		() => true,
		createAdminHandlers(),
	)
	assert.deepEqual(parseLastAdminResponse(missingAuth), {
		success: false,
		error: 'Missing payload or signature',
	})

	const badSignature = createAdminSocket()
	handleIncomingAdminMessage(
		signedEnvelope({ command: 'message', message: 'hello' }),
		badSignature,
		() => false,
		createAdminHandlers(),
	)
	assert.deepEqual(parseLastAdminResponse(badSignature), {
		success: false,
		error: 'Invalid signature',
	})

	const unknown = dispatchSigned({ command: 'missingCommand' })
	assert.deepEqual(parseLastAdminResponse(unknown), {
		success: false,
		error: 'Unknown command: missingCommand',
	})
})

test('admin socket data handler buffers split newline-delimited commands', () => {
	const { socket, handleData } = createSignedAdminDataHandler()
	const message = signedEnvelope({ command: 'listLobbies' })

	handleData(Buffer.from(message.slice(0, 12)))
	assert.deepEqual(socket.ended, [])

	handleData(Buffer.from(`${message.slice(12)}\n`))
	assert.equal(parseLastAdminResponse(socket).success, true)
})

test('admin socket data handler preserves UTF-8 characters split across TCP chunks', () => {
	const { socket, handleData } = createSignedAdminDataHandler()
	const message = `${signedEnvelope({ command: 'jimboTalk', text: 'Jímé🂡' })}\n`
	const bytes = Buffer.from(message, 'utf8')
	const splitAt = bytes.indexOf(Buffer.from('é')) + 1

	handleData(bytes.subarray(0, splitAt))
	assert.deepEqual(socket.ended, [])
	handleData(bytes.subarray(splitAt))

	assert.equal(parseLastAdminResponse(socket).success, true)
})

test('admin socket data handler processes complete commands and keeps trailing partial data', () => {
	const { socket, handleData } = createSignedAdminDataHandler()
	const first = signedEnvelope({ command: 'listLobbies' })
	const second = signedEnvelope({ command: 'missingCommand' })
	const third = signedEnvelope({ command: 'listLobbies' })

	handleData(Buffer.from(`${first}\n${second}\n${third.slice(0, 8)}`))
	assert.equal(socket.ended.length, 2)
	assert.equal(parseLastAdminResponse(socket).error, 'Unknown command: missingCommand')

	handleData(Buffer.from(`${third.slice(8)}\n`))
	assert.equal(socket.ended.length, 3)
	assert.equal(parseLastAdminResponse(socket).success, true)
})

test('admin socket data handler rejects oversized incomplete commands', () => {
	const { socket, handleData } = createSignedAdminDataHandler()

	handleData(Buffer.from('x'.repeat(MAX_ADMIN_MESSAGE_BYTES + 1)))
	assert.deepEqual(parseLastAdminResponse(socket), {
		success: false,
		error: 'Admin message exceeded size limit',
	})

	handleData(Buffer.from(`${signedEnvelope({ command: 'listLobbies' })}\n`))
	assert.equal(socket.ended.length, 1)
})

test('admin socket data handler rejects oversized complete commands before parsing', () => {
	const { socket, handleData } = createSignedAdminDataHandler()

	handleData(Buffer.from(`${'x'.repeat(MAX_ADMIN_MESSAGE_BYTES + 1)}\n`))
	assert.deepEqual(parseLastAdminResponse(socket), {
		success: false,
		error: 'Admin message exceeded size limit',
	})
})

test('admin message command targets lobby players and can filter to host only', () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	const lobby = new Lobby(host, 'attrition', 'teams')
	lobby.attachFreshClient(guest)
	clearSent(host, guest)

	const allSocket = dispatchSigned({
		command: 'message',
		message: 'server notice',
		lobby_code: lobby.code,
	})
	assert.equal(parseLastAdminResponse(allSocket).recipients, 2)
	assertSinglePayloadIncludes(host, 'error', { message: 'server notice' })
	assertSinglePayloadIncludes(guest, 'error', { message: 'server notice' })

	clearSent(host, guest)
	const hostSocket = dispatchSigned({
		command: 'message',
		message: 'host notice',
		lobby_code: lobby.code,
		is_host: true,
	})
	assert.equal(parseLastAdminResponse(hostSocket).recipients, 1)
	assertSinglePayloadIncludes(host, 'error', { message: 'host notice' })
	assertNoEnvelopeByAction(guest, 'error')
})

test('admin Jimbo commands validate payloads and broadcast valid overlay actions', () => {
	const host = createRecordedClient()
	new Lobby(host, 'attrition', 'teams')
	clearSent(host)

	const invalidAppear = dispatchSigned({
		command: 'jimboAppear',
		pos: 5,
	})
	assert.deepEqual(parseLastAdminResponse(invalidAppear), {
		success: false,
		error: 'pos must be a number 1-4',
	})

	const invalidTalk = dispatchSigned({
		command: 'jimboTalk',
	})
	assert.deepEqual(parseLastAdminResponse(invalidTalk), {
		success: false,
		error: 'Missing text',
	})

	const validAppear = dispatchSigned({
		command: 'jimboAppear',
		pos: 2,
		text: 'hi',
	})
	assert.equal(parseLastAdminResponse(validAppear).success, true)
	assertSinglePayloadEquals(host, 'jimboAppear', {
		pos: 2,
		text: 'hi',
	})

	dispatchSigned({ command: 'jimboTalk', text: 'talk' })
	dispatchSigned({ command: 'jimboMove', pos: 4 })
	dispatchSigned({ command: 'jimboRemove' })
	assertSinglePayloadIncludes(host, 'jimboTalk', { text: 'talk' })
	assertSinglePayloadIncludes(host, 'jimboMove', { pos: 4 })
	assertEnvelopeCountByAction(host, 'jimboRemove', 1)
})

test('admin listLobbies reports registered lobby names', () => {
	const host = createRecordedClient()
	host.username = 'HostName'
	const guest = createRecordedClient()
	guest.username = 'GuestName'
	const lobby = new Lobby(host, 'attrition', 'teams')
	lobby.attachFreshClient(guest)

	const socket = dispatchSigned({ command: 'listLobbies' })
	const response = parseLastAdminResponse(socket)
	assert.equal(response.success, true)
	assert.ok(
		(response.lobbies as string[]).some((entry) =>
			entry.includes(`${lobby.code} - HostName, GuestName`),
		),
	)
})
