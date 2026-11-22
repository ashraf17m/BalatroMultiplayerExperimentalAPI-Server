import assert from 'node:assert/strict'
import test from 'node:test'
import Lobby from '../src/Lobby.js'
import {
	cancelLobbyJoinRequestAction,
	requestLobbyListAction,
	respondToLobbyJoinRequestAction,
} from '../src/lobbyAccessHandlers.js'
import { joinLobbyAction } from '../src/lobbyEntryHandlers.js'
import { Lobbies } from '../src/lobbyRegistry.js'
import {
	assertNoEnvelopeByAction,
	assertSystemError,
	clearSent,
	createRecordedClient,
	getEnvelopesByAction,
	getSinglePayloadByAction,
} from './helpers.js'

const withCleanLobbies = (run: () => void) => {
	Lobbies.clear()
	try {
		run()
	} finally {
		Lobbies.clear()
	}
}

test('lobby browser lists available public and ask-first lobbies only', () => {
	withCleanLobbies(() => {
		const publicHost = createRecordedClient()
		publicHost.username = 'Public Host'
		const publicLobby = new Lobby(publicHost, 'attrition', 'teams', 'public')
		publicLobby.options.ruleset = 'ruleset_mp_standard_ranked'

		const askFirstHost = createRecordedClient()
		askFirstHost.username = 'Ask Host'
		const askFirstLobby = new Lobby(askFirstHost, 'showdown', 'ffa', 'ask_first')

		const privateHost = createRecordedClient()
		new Lobby(privateHost, 'attrition', 'teams', 'private')

		const inGameHost = createRecordedClient()
		const inGameLobby = new Lobby(inGameHost, 'attrition', 'teams', 'public')
		inGameLobby.isInGame = true

		const savedHost = createRecordedClient()
		const savedLobby = new Lobby(savedHost, 'coop', 'coop', 'public')
		savedLobby.coopSaveId = 'save-1'

		const browser = createRecordedClient()
		requestLobbyListAction(browser)

		const payload = getSinglePayloadByAction(browser, 'list')
		assert.ok(Array.isArray(payload.lobbies))
		const listed = payload.lobbies as Record<string, unknown>[]
		assert.deepEqual(
			listed.map((entry) => ({
				code: entry.code,
				ownerUsername: entry.ownerUsername,
				accessMode: entry.accessMode,
				gameMode: entry.gameMode,
				ruleset: entry.ruleset,
			})),
			[
				{
					code: publicLobby.code,
					ownerUsername: 'Public Host',
					accessMode: 'public',
					gameMode: 'attrition',
					ruleset: 'ruleset_mp_standard_ranked',
				},
				{
					code: askFirstLobby.code,
					ownerUsername: 'Ask Host',
					accessMode: 'ask_first',
					gameMode: 'showdown',
					ruleset: 'ruleset_mp_standard_ranked',
				},
			],
		)
	})
})

test('ask-first join waits for host approval before attaching requester', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		owner.username = 'Host'
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')

		const requester = createRecordedClient()
		requester.username = 'Joiner'
		requester.blindCol = 4
		requester.modHash = 'same-mods'
		requester.isCached = false

		joinLobbyAction({ code: lobby.code }, requester)

		assert.equal(lobby.getPlayerCount(), 1)
		assert.equal(lobby.hasPlayer(requester.id), false)

		const ownerPayload = getSinglePayloadByAction(owner, 'joinRequest')
		assert.deepEqual(
			(ownerPayload.request as Record<string, unknown>).username,
			'Joiner',
		)
		const pendingPayload = getSinglePayloadByAction(requester, 'joinPending')
		assert.equal(pendingPayload.code, lobby.code)
		assert.equal(typeof pendingPayload.requestId, 'string')
		assert.equal(typeof pendingPayload.expiresAt, 'number')
		assert.equal(typeof pendingPayload.expiresInMs, 'number')
		assert.ok(Number(pendingPayload.expiresInMs) > 0)
		assert.ok(Number(pendingPayload.expiresInMs) <= 10_000)
	})
})

test('duplicate ask-first join while pending does not notify the host again', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()

		joinLobbyAction({ code: lobby.code }, requester)
		const firstPendingPayload = getSinglePayloadByAction(requester, 'joinPending')
		clearSent(requester)

		joinLobbyAction({ code: lobby.code }, requester)

		assert.equal(getEnvelopesByAction(owner, 'joinRequest').length, 1)
		const secondPendingPayload = getSinglePayloadByAction(requester, 'joinPending')
		assert.equal(secondPendingPayload.requestId, firstPendingPayload.requestId)
		assert.equal(lobby.getPendingJoinRequests().length, 1)
	})
})

test('ask-first join rejects blocked requests before notifying host', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', '1v1', 'ask_first')
		const existingGuest = createRecordedClient()
		lobby.attachFreshClient(existingGuest)
		clearSent(owner, existingGuest)

		const requester = createRecordedClient()
		joinLobbyAction({ code: lobby.code }, requester)

		assert.equal(lobby.hasPlayer(requester.id), false)
		assert.equal(lobby.getPendingJoinRequests().length, 0)
		assertNoEnvelopeByAction(owner, 'joinRequest')
		assertNoEnvelopeByAction(requester, 'joinPending')
		assertSystemError(requester, /1v1 lobby is full/)
	})
})

test('host can accept an ask-first join request', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()

		joinLobbyAction({ code: lobby.code }, requester)
		const requestPayload = getSinglePayloadByAction(owner, 'joinRequest')
		const request = requestPayload.request as Record<string, unknown>
		clearSent(owner, requester)

		respondToLobbyJoinRequestAction(
			{ requestId: String(request.requestId), accepted: true },
			owner,
		)

		assert.equal(lobby.hasPlayer(requester.id), true)
		assert.equal(getEnvelopesByAction(requester, 'joined').length, 1)
		assert.deepEqual(getSinglePayloadByAction(owner, 'joinRequestClosed'), {
			code: lobby.code,
			requestId: String(request.requestId),
			reason: 'accepted',
		})
	})
})

test('host can deny an ask-first join request', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()
		requester.remoteAddress = '203.0.113.10'

		joinLobbyAction({ code: lobby.code }, requester)
		const requestPayload = getSinglePayloadByAction(owner, 'joinRequest')
		const request = requestPayload.request as Record<string, unknown>
		clearSent(owner, requester)

		respondToLobbyJoinRequestAction(
			{ requestId: String(request.requestId), accepted: false },
			owner,
		)

		assert.equal(lobby.hasPlayer(requester.id), false)
		assert.deepEqual(getSinglePayloadByAction(requester, 'joinRejected'), {
			code: lobby.code,
			message: 'Join request denied.',
			requestId: String(request.requestId),
			reason: 'denied',
		})
	})
})

test('denied ask-first requests put the requester on a short lobby cooldown', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()
		requester.remoteAddress = '203.0.113.11'

		joinLobbyAction({ code: lobby.code }, requester)
		const requestPayload = getSinglePayloadByAction(owner, 'joinRequest')
		const request = requestPayload.request as Record<string, unknown>

		respondToLobbyJoinRequestAction(
			{ requestId: String(request.requestId), accepted: false },
			owner,
		)
		clearSent(owner, requester)

		joinLobbyAction({ code: lobby.code }, requester)

		assert.equal(lobby.hasPlayer(requester.id), false)
		assert.equal(lobby.getPendingJoinRequests().length, 0)
		assertNoEnvelopeByAction(owner, 'joinRequest')
		assertNoEnvelopeByAction(requester, 'joinPending')
		assertSystemError(requester, /Please wait \d+s before requesting/)
	})
})

test('host can block future ask-first requests from the requester for that lobby', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()
		requester.remoteAddress = '203.0.113.12'

		joinLobbyAction({ code: lobby.code }, requester)
		const requestPayload = getSinglePayloadByAction(owner, 'joinRequest')
		const request = requestPayload.request as Record<string, unknown>
		clearSent(owner, requester)

		respondToLobbyJoinRequestAction(
			{ requestId: String(request.requestId), accepted: false, blocked: true },
			owner,
		)

		assert.equal(lobby.hasPlayer(requester.id), false)
		assert.deepEqual(getSinglePayloadByAction(requester, 'joinRejected'), {
			code: lobby.code,
			message: 'The host blocked your join requests for this lobby.',
			requestId: String(request.requestId),
			reason: 'blocked',
		})
		clearSent(owner, requester)

		joinLobbyAction({ code: lobby.code }, requester)

		assert.equal(lobby.getPendingJoinRequests().length, 0)
		assertNoEnvelopeByAction(owner, 'joinRequest')
		assertNoEnvelopeByAction(requester, 'joinPending')
		assertSystemError(requester, /blocked your join requests/)
	})
})

test('requester can cancel an ask-first join request', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()
		requester.remoteAddress = '203.0.113.13'

		joinLobbyAction({ code: lobby.code }, requester)
		const requestPayload = getSinglePayloadByAction(owner, 'joinRequest')
		const request = requestPayload.request as Record<string, unknown>
		clearSent(owner, requester)

		cancelLobbyJoinRequestAction({ requestId: String(request.requestId) }, requester)

		assert.equal(lobby.hasPlayer(requester.id), false)
		assert.equal(lobby.getPendingJoinRequests().length, 0)
		assert.deepEqual(getSinglePayloadByAction(owner, 'joinRequestClosed'), {
			code: lobby.code,
			requestId: String(request.requestId),
			reason: 'cancelled',
		})
		assertNoEnvelopeByAction(requester, 'joinRejected')
	})
})

test('cancelled ask-first requests put the requester on a short lobby cooldown', () => {
	withCleanLobbies(() => {
		const owner = createRecordedClient()
		const lobby = new Lobby(owner, 'attrition', 'teams', 'ask_first')
		const requester = createRecordedClient()
		requester.remoteAddress = '203.0.113.14'

		joinLobbyAction({ code: lobby.code }, requester)
		const requestPayload = getSinglePayloadByAction(owner, 'joinRequest')
		const request = requestPayload.request as Record<string, unknown>

		cancelLobbyJoinRequestAction({ requestId: String(request.requestId) }, requester)
		clearSent(owner, requester)

		joinLobbyAction({ code: lobby.code }, requester)

		assert.equal(lobby.hasPlayer(requester.id), false)
		assert.equal(lobby.getPendingJoinRequests().length, 0)
		assertNoEnvelopeByAction(owner, 'joinRequest')
		assertNoEnvelopeByAction(requester, 'joinPending')
		assertSystemError(requester, /Please wait \d+s before requesting/)
	})
})
