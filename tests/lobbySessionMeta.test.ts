import assert from 'node:assert/strict'
import test from 'node:test'
import {
	syncClientAction,
	versionAction,
} from '../src/actionMetaHandlers.js'
import { rejoinLobbyAction } from '../src/lobbyEntryHandlers.js'
import {
	keepAliveAction,
	readyLobbyAction,
	unreadyLobbyAction,
	usernameAction,
} from '../src/lobbySessionHandlers.js'
import { buildSavedGameState } from '../src/lobbyReconnect/savedState.js'
import {
	assertNoEnvelopeByAction,
	assertNoSent,
	assertNoSentEnvelopes,
	assertOnlyLegacyActions,
	assertSinglePayloadEquals,
	assertSinglePayloadIncludes,
	assertSystemError,
	clearSent,
	createLobbyMatch,
	createRecordedClient,
	getLatestPayloadByAction,
} from './helpers.js'

test('usernameAction clamps blind colour, stores metadata, and is quiet outside lobbies', () => {
	const { sender, target } = createLobbyMatch('teams', false)
	clearSent(target)

	usernameAction(
		{ username: 'Updated', modHash: 'hash-a' },
		sender,
	)

	assert.equal(sender.username, 'Updated')
	assert.equal(sender.blindCol, 1)
	assert.equal(sender.modHash, 'hash-a')
	const playerUpdate = getLatestPayloadByAction(target, 'playerUpdated')
	const senderPayload = playerUpdate.player as Record<string, unknown>
	assert.equal(senderPayload.username, 'Updated')
	assert.equal(senderPayload.blindCol, 1)
	assert.equal(senderPayload.modHash, 'hash-a')

	const solo = createRecordedClient()
	usernameAction({ username: 'Solo', blindCol: 8, modHash: 'hash-b' }, solo)
	assert.equal(solo.username, 'Solo')
	assert.equal(solo.blindCol, 8)
	assert.equal(solo.modHash, 'hash-b')
	assertNoSent(solo)
})

test('readyLobbyAction and unreadyLobbyAction stay quiet outside ready-gated lobbies', () => {
	const solo = createRecordedClient()
	readyLobbyAction(solo)
	unreadyLobbyAction(solo)
	assert.equal(solo.isReadyLobby, false)
	assertNoSentEnvelopes(solo)

	const { sender, target } = createLobbyMatch('teams', false)
	clearSent(sender, target)

	readyLobbyAction(target)
	unreadyLobbyAction(target)

	assert.equal(target.isReadyLobby, false)
	assertNoSentEnvelopes(sender, target)
})

test('syncClientAction and versionAction only mutate/report metadata', () => {
	const client = createRecordedClient()

	syncClientAction({ isCached: false }, client)
	assert.equal(client.isCached, false)
	assertNoSentEnvelopes(client)

	versionAction({ version: '0.0.9' }, client)
	assertSystemError(client, /compatible Multiplayer client/i)

	clearSent(client)
	versionAction({ version: '0.1.0' }, client)
	versionAction({ version: 'not-a-version' }, client)
	assertNoSentEnvelopes(client)
})

test('rejoinLobbyAction restores a stale inactive slot without sending match state', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	target.username = 'InactiveSlot'
	target.isInMatch = false
	target.reportedMoney = 23
	const reconnectToken = target.reconnectToken
	const savedState = buildSavedGameState(target)
		const timer = setTimeout(() => {}, 120000)

	try {
		lobby.removePlayer(target.id)
		target.lobby = null
		lobby.isInGame = false
		lobby.setDisconnectedSlot(target.id, {
			timer,
			savedState,
		})
		clearSent(sender)

		const replacement = createRecordedClient()
		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(replacement.id, target.id)
		assert.equal(replacement.lobby, lobby)
		assert.equal(replacement.isInMatch, false)
		assert.equal(replacement.reportedMoney, 23)
		assertSinglePayloadIncludes(replacement, 'rejoined', { isInGame: false })
		assertSinglePayloadEquals(replacement, 'moneyUpdate', {
			money: 23,
		})
		assertNoEnvelopeByAction(replacement, 'playerInfo')
		assertNoEnvelopeByAction(replacement, 'enemyInfo')
	} finally {
		clearTimeout(timer)
	}
})

test('keepAliveAction remains a legacy utility response', () => {
	const client = createRecordedClient()

	keepAliveAction(client)

	assertOnlyLegacyActions(client, [{ action: 'keepAliveAck' }])
})
