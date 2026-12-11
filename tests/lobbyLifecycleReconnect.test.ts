import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { InsaneInt } from '../src/InsaneInt.js'
import {
	createLobbyAction,
	joinLobbyAction,
	rejoinLobbyAction,
} from '../src/lobbyEntryHandlers.js'
import {
	disconnectFromLobbyAction,
	kickPlayerAction,
	leaveLobbyAction,
	makePlayerHostAction,
} from '../src/lobbyModerationHandlers.js'
import {
	keepAliveAction,
	readyLobbyAction,
	unreadyLobbyAction,
	usernameAction,
} from '../src/lobbySessionHandlers.js'
import { RECONNECT_GRACE_PERIOD } from '../src/lobbyReconnect/shared.js'
import { getLobbyByCode } from '../src/lobbyRegistry.js'
import {
	assertEnvelopeCountByAction,
	assertHasEnvelopeByAction,
	assertLatestPayloadIncludes,
	assertNoEnvelopeByAction,
	assertOnlyLegacyActions,
	assertSinglePayloadEquals,
	assertSinglePayloadIncludes,
	assertSystemError,
	clearSent,
	clearReservedReconnectSlot,
	createLobbyMatch,
	createRecordedClient,
	getLatestSnapshotPlayerPayload,
	type RecordedClient,
	withMutedConsoleLog,
} from './helpers.js'

test('createLobbyAction creates host lobby state and sends initial joined snapshot', () => {
	const host = createRecordedClient()

	createLobbyAction(
		{
			gameMode: 'survival',
			lobbyType: 'teams',
			options: { max_players: 6, custom_seed: 'SEED' },
		},
		host,
	)

	assert.ok(host.lobby)
	assert.equal(host.isOwner, true)
	assert.equal(host.lobby.gameMode, 'survival')
	assert.equal(host.lobby.lobbyType, 'teams')
	assert.equal(host.lobby.options.max_players, 6)
	assert.equal(host.lobby.options.custom_seed, 'SEED')
	assert.equal(host.lobby.options.starting_lives, 1)
	assert.equal(host.lobby.options.disable_live_and_timer_hud, false)
	assert.equal(getLobbyByCode(host.lobby.code), host.lobby)

	const joined = assertSinglePayloadIncludes(host, 'joined', {
		code: host.lobby.code,
		playerId: host.id,
		isHost: true,
		isInGame: false,
	})
	assert.equal(
		(joined.options as Record<string, unknown>).gamemode,
		'gamemode_mp_survival',
	)
})

test('createLobbyAction forces co-op gamemode onto the co-op lobby type', () => {
	const host = createRecordedClient()

	createLobbyAction({ gameMode: 'coop', lobbyType: 'ffa' }, host)

	assert.ok(host.lobby)
	assert.equal(host.lobby.gameMode, 'coop')
	assert.equal(host.lobby.lobbyType, 'coop')
	assert.equal(host.team, null)

	const joined = assertSinglePayloadIncludes(host, 'joined', {
		type: 'coop',
		lobbyType: 'coop',
	})
	assert.equal((joined.options as Record<string, unknown>).timer, false)
})

test('createLobbyAction rejects invalid game mode and lobby type without assigning lobby', () => {
	const invalidModeClient = createRecordedClient()
	const invalidTypeClient = createRecordedClient()
	const invalidCoopTypeClient = createRecordedClient()

	createLobbyAction(
		{ gameMode: 'unknown' as never, lobbyType: 'teams' },
		invalidModeClient,
	)
	createLobbyAction(
		{ gameMode: 'attrition', lobbyType: 'invalid' as never },
		invalidTypeClient,
	)
	createLobbyAction(
		{ gameMode: 'attrition', lobbyType: 'coop' },
		invalidCoopTypeClient,
	)

	assert.equal(invalidModeClient.lobby, null)
	assertSystemError(invalidModeClient, /invalid game mode/i)
	assert.equal(invalidTypeClient.lobby, null)
	assertSystemError(invalidTypeClient, /invalid lobby type/i)
	assert.equal(invalidCoopTypeClient.lobby, null)
	assertSystemError(invalidCoopTypeClient, /controlled by co-op mode/i)
})

test('joinLobbyAction joins open lobby and syncs initial lobby/client state', () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	createLobbyAction({ gameMode: 'attrition', lobbyType: 'teams' }, host)
	assert.ok(host.lobby)
	clearSent(host)

	joinLobbyAction({ code: host.lobby.code }, guest)

	assert.equal(guest.lobby, host.lobby)
	assert.equal(guest.team, 1)
	assert.equal(host.lobby.getPlayerCount(), 2)
	assertSinglePayloadIncludes(guest, 'joined', { code: host.lobby.code })
	assertNoEnvelopeByAction(guest, 'snapshot')
	assertSinglePayloadEquals(guest, 'moneyUpdate', {
		money: 0,
	})
	const joinedPlayer = assertSinglePayloadIncludes(host, 'playerJoined', {})
	assert.equal((joinedPlayer.player as Record<string, unknown>).id, guest.id)
	assertNoEnvelopeByAction(host, 'snapshot')
})

test('joinLobbyAction rejects missing, in-game, and full lobby joins without attaching client', () => {
	const missingClient = createRecordedClient()
	joinLobbyAction({ code: 'NOPE' }, missingClient)
	assert.equal(missingClient.lobby, null)
	assertSystemError(missingClient, /does not exist/i)

	const { lobby: inGameLobby } = createLobbyMatch('teams', true)
	const inGameGuest = createRecordedClient()
	joinLobbyAction({ code: inGameLobby.code }, inGameGuest)
	assert.equal(inGameGuest.lobby, null)
	assertSystemError(inGameGuest, /already started/i)

	const host = createRecordedClient()
	const guest = createRecordedClient()
	const overflow = createRecordedClient()
	createLobbyAction({ gameMode: 'attrition', lobbyType: '1v1' }, host)
	assert.ok(host.lobby)
	joinLobbyAction({ code: host.lobby.code }, guest)
	joinLobbyAction({ code: host.lobby.code }, overflow)

	assert.equal(overflow.lobby, null)
	assertSystemError(overflow, /1v1 lobby is full/i)
})

test('makePlayerHostAction enforces owner authority and transfers host state', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)

	makePlayerHostAction({ playerId: outsider.id }, target)
	assert.equal(lobby.ownerId, sender.id)
	assert.equal(sender.isOwner, true)
	assert.equal(outsider.isOwner, false)
	assertSystemError(target, /only the host/i)

	makePlayerHostAction({ playerId: target.id }, sender)

	assert.equal(lobby.ownerId, target.id)
	assert.equal(sender.isOwner, false)
	assert.equal(target.isOwner, true)
	assertLatestPayloadIncludes(sender, 'snapshot', { isHost: false })
	assertLatestPayloadIncludes(target, 'snapshot', { isHost: true })

	makePlayerHostAction({ playerId: 'missing-player' }, target)
	assert.equal(lobby.ownerId, target.id)
})

test('makePlayerHostAction clears stale owner mirrors across the lobby', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	outsider.isOwner = true

	makePlayerHostAction({ playerId: target.id }, sender)

	assert.equal(lobby.ownerId, target.id)
	assert.equal(sender.isOwner, false)
	assert.equal(target.isOwner, true)
	assert.equal(outsider.isOwner, false)
})

test('kickPlayerAction enforces owner authority and removes connected targets cleanly', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	for (const player of [sender, target, outsider]) {
		player.isInMatch = false
	}

	kickPlayerAction({ playerId: outsider.id }, target)
	assert.equal(lobby.hasPlayer(outsider.id), true)
	assertSystemError(target, /only the host/i)

	kickPlayerAction({ playerId: target.id }, sender)

	assert.equal(lobby.hasPlayer(target.id), false)
	assert.equal(target.lobby, null)
	assert.equal(target.isOwner, false)
	assert.equal(target.isInMatch, false)
	assert.equal(target.team, null)
	assertSinglePayloadEquals(target, 'kicked', {
		message: 'You have been kicked from the lobby.',
	})
	assertSinglePayloadIncludes(sender, 'playerLeft', {
		playerId: target.id,
		ownerPlayerId: sender.id,
		isHost: true,
	})
	assertNoEnvelopeByAction(sender, 'snapshot')
})

test('kickPlayerAction can clear a reserved disconnected target slot', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	const disconnectedPlayerId = target.id

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		assert.ok(lobby.getDisconnectedSlot(disconnectedPlayerId))

		kickPlayerAction({ playerId: disconnectedPlayerId }, sender)

		assert.equal(lobby.getDisconnectedSlot(disconnectedPlayerId), undefined)
		assert.equal(lobby.hasPlayer(disconnectedPlayerId), false)
		assertHasEnvelopeByAction(sender, 'snapshot')
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
	}
})

test('leaveLobbyAction removes players, reassigns owner, and removes empty lobbies', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	for (const player of [sender, target, outsider]) {
		player.isInMatch = false
	}
	const code = lobby.code

	leaveLobbyAction(sender)

	assert.equal(sender.lobby, null)
	assert.equal(sender.isOwner, false)
	assert.equal(lobby.hasPlayer(sender.id), false)
	assert.equal(lobby.ownerId, target.id)
	assert.equal(target.isOwner, true)
	assert.equal(getLobbyByCode(code), lobby)
	assertSinglePayloadIncludes(target, 'playerLeft', {
		playerId: sender.id,
		ownerPlayerId: target.id,
		isHost: true,
	})
	assertNoEnvelopeByAction(target, 'snapshot')

	leaveLobbyAction(target)
	leaveLobbyAction(lobby.getPlayer(lobby.ownerId) as RecordedClient)

	assert.equal(getLobbyByCode(code), undefined)
})

test('disconnectFromLobbyAction outside an active match leaves immediately without reserving reconnect state', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	for (const player of [sender, target, outsider]) {
		player.isInMatch = false
	}

	disconnectFromLobbyAction(target)

	assert.equal(target.lobby, null)
	assert.equal(lobby.hasPlayer(target.id), false)
	assert.equal(lobby.getDisconnectedSlot(target.id), undefined)
	assertSinglePayloadIncludes(sender, 'playerLeft', {
		playerId: target.id,
		ownerPlayerId: sender.id,
		isHost: true,
	})
	assertNoEnvelopeByAction(sender, 'snapshot')
})

test('disconnectFromLobbyAction during a match reserves state and broadcasts disconnect snapshot', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	target.username = 'Target'
	target.reportedMoney = 14
	target.location = 'loc_ready'
	const reconnectToken = target.reconnectToken

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))

		const slot = lobby.getDisconnectedSlot(target.id)
		assert.ok(slot)
		assert.equal(slot.savedState.id, target.id)
		assert.equal(slot.savedState.reconnectToken, reconnectToken)
		assert.equal(slot.savedState.money, 14)
		assert.equal(slot.savedState.location, 'loc_selecting')
		assert.equal(target.lobby, null)
		assert.equal(lobby.hasPlayer(target.id), false)

	const disconnectPayload = assertSinglePayloadIncludes(sender, 'enemyDisconnected', {
		playerId: target.id,
		username: 'Target',
	})
	assert.equal(typeof disconnectPayload.timeout, 'number')

		const disconnectedPlayer = getLatestSnapshotPlayerPayload(sender, target.id)
		assert.deepEqual(
			{
				isDisconnected: disconnectedPlayer.isDisconnected,
				location: disconnectedPlayer.location,
			},
			{
				isDisconnected: true,
				location: 'loc_disconnected',
			},
		)
	} finally {
		clearReservedReconnectSlot(lobby, target.id)
	}
})

test('disconnectFromLobbyAction expires reserved reconnect slots after grace period', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	const disconnectedPlayerId = target.id
	mock.timers.enable({ apis: ['setTimeout'] })

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))

		assert.ok(lobby.getDisconnectedSlot(disconnectedPlayerId))
		assert.equal(lobby.hasPlayer(disconnectedPlayerId), false)
		assert.equal(target.lobby, null)
		clearSent(sender)

		withMutedConsoleLog(() => {
			mock.timers.tick(RECONNECT_GRACE_PERIOD)
		})

		assert.equal(lobby.getDisconnectedSlot(disconnectedPlayerId), undefined)
		assert.equal(lobby.hasPlayer(disconnectedPlayerId), false)
		assert.equal(target.lobby, null)
		assertHasEnvelopeByAction(sender, 'snapshot')
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
		mock.timers.reset()
	}
})

test('expired co-op slot resolves the pending blind when the disconnected player held the last hands', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('100'))
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		player.score = InsaneInt.fromString('20')
	}
	target.handsLeft = 1
	const disconnectedPlayerId = target.id
	mock.timers.enable({ apis: ['setTimeout'] })

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		clearSent(sender, outsider)

		withMutedConsoleLog(() => {
			mock.timers.tick(RECONNECT_GRACE_PERIOD)
		})

		assert.equal(lobby.isInGame, false)
		assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
		assertEnvelopeCountByAction(sender, 'lose', 1)
		assertEnvelopeCountByAction(outsider, 'lose', 1)
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
		mock.timers.reset()
	}
})

test('rejoinLobbyAction rejects invalid token without consuming reserved slot', () => {
	const { lobby, target } = createLobbyMatch('teams', true)
	withMutedConsoleLog(() => disconnectFromLobbyAction(target))
	const replacement = createRecordedClient()

	try {
		rejoinLobbyAction(
			{ code: lobby.code, reconnectToken: 'wrong-token' },
			replacement,
		)

		assert.equal(replacement.lobby, null)
		assertSystemError(replacement, /could not rejoin/i)
		assert.ok(lobby.getDisconnectedSlot(target.id))
	} finally {
		clearReservedReconnectSlot(lobby, target.id)
	}
})

test('rejoinLobbyAction rejects active same-lobby clients before consuming a reserved slot', () => {
	const { lobby, target, outsider } = createLobbyMatch('teams', true)
	const disconnectedPlayerId = target.id
	const reconnectToken = target.reconnectToken
	const activePlayerId = outsider.id

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))

		rejoinLobbyAction({ code: lobby.code, reconnectToken }, outsider)

		assert.equal(outsider.id, activePlayerId)
		assert.equal(outsider.lobby, lobby)
		assert.ok(lobby.getDisconnectedSlot(disconnectedPlayerId))
		assertSystemError(outsider, /could not rejoin/i)
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
	}
})

test('rejoinLobbyAction accepts active-socket handoff before disconnect reservation', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	target.username = 'Returning'
	target.lives = 2
	target.reportedMoney = 23
	target.ante = 5
	target.location = 'loc_ready'
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	target.isReady = true
	target.firstReady = true
	const originalId = target.id
	const reconnectToken = target.reconnectToken
	const replacement = createRecordedClient()
	clearSent(sender, target, replacement)

	rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

	assert.equal(replacement.id, originalId)
	assert.equal(replacement.reconnectToken, reconnectToken)
	assert.equal(replacement.username, 'Returning')
	assert.equal(replacement.lives, 2)
	assert.equal(replacement.reportedMoney, 23)
	assert.equal(replacement.ante, 5)
	assert.equal(replacement.location, 'loc_selecting')
	assert.equal(replacement.isReady, false)
	assert.equal(replacement.firstReady, false)
	assert.equal(replacement.readyBlindRow, null)
	assert.equal(replacement.readyBlindKind, null)
	assert.equal(replacement.lobby, lobby)
	assert.equal(target.lobby, null)
	assert.equal(lobby.getPlayer(originalId), replacement)
	assert.equal(lobby.getDisconnectedSlot(originalId), undefined)

	assertSinglePayloadIncludes(replacement, 'rejoined', { playerId: originalId })
	assertSinglePayloadEquals(replacement, 'moneyUpdate', {
		money: 23,
	})
	assertSinglePayloadEquals(sender, 'enemyReconnected', {
		playerId: originalId,
		username: 'Returning',
	})

	withMutedConsoleLog(() => disconnectFromLobbyAction(target))
	assert.equal(lobby.getPlayer(originalId), replacement)
	assert.equal(replacement.lobby, lobby)
	assert.equal(lobby.getDisconnectedSlot(originalId), undefined)
})

test('rejoinLobbyAction restores saved state, clears slot, and broadcasts reconnect', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	target.username = 'Returning'
	target.lives = 2
	target.reportedMoney = 17
	target.ante = 4
	target.location = 'shop'
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	target.isReady = true
	target.firstReady = true
	const originalId = target.id
	const reconnectToken = target.reconnectToken

	withMutedConsoleLog(() => disconnectFromLobbyAction(target))
	const replacement = createRecordedClient()

	rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

	assert.equal(replacement.id, originalId)
	assert.equal(replacement.reconnectToken, reconnectToken)
	assert.equal(replacement.username, 'Returning')
	assert.equal(replacement.lives, 2)
	assert.equal(replacement.reportedMoney, 17)
	assert.equal(replacement.ante, 4)
	assert.equal(replacement.location, 'shop')
	assert.equal(replacement.isReady, false)
	assert.equal(replacement.firstReady, false)
	assert.equal(replacement.readyBlindRow, null)
	assert.equal(replacement.readyBlindKind, null)
	assert.equal(replacement.lobby, lobby)
	assert.equal(lobby.hasPlayer(originalId), true)
	assert.equal(lobby.getDisconnectedSlot(originalId), undefined)

	assertSinglePayloadIncludes(replacement, 'rejoined', { playerId: originalId })
	assertSinglePayloadEquals(replacement, 'moneyUpdate', {
		money: 17,
	})
	assertSinglePayloadEquals(sender, 'enemyReconnected', {
		playerId: originalId,
		username: 'Returning',
	})
})

test('rejoinLobbyAction detaches replacement sockets from their previous lobby before restoring saved state', () => {
	const { lobby, target } = createLobbyMatch('teams', true)
	target.username = 'Returning'
	target.reportedMoney = 31
	const originalId = target.id
	const reconnectToken = target.reconnectToken

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		assert.ok(lobby.getDisconnectedSlot(originalId))

		const otherHost = createRecordedClient()
		const replacement = createRecordedClient()
		createLobbyAction({ gameMode: 'attrition', lobbyType: 'teams' }, otherHost)
		assert.ok(otherHost.lobby)
		joinLobbyAction({ code: otherHost.lobby.code }, replacement)
		const previousLobby = otherHost.lobby
		const previousReplacementId = replacement.id

		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(replacement.id, originalId)
		assert.equal(replacement.lobby, lobby)
		assert.equal(replacement.username, 'Returning')
		assert.equal(replacement.reportedMoney, 31)
		assert.equal(lobby.hasPlayer(originalId), true)
		assert.equal(previousLobby.hasPlayer(previousReplacementId), false)
		assert.equal(previousLobby.getPlayerCount(), 1)
		assert.equal(lobby.getDisconnectedSlot(originalId), undefined)
		assertSinglePayloadIncludes(replacement, 'rejoined', { playerId: originalId })
	} finally {
		clearReservedReconnectSlot(lobby, originalId)
	}
})

test('rejoinLobbyAction reports missing lobby without attaching client', () => {
	const replacement = createRecordedClient()

	rejoinLobbyAction(
		{ code: 'MISSING', reconnectToken: 'token' },
		replacement,
	)

	assert.equal(replacement.lobby, null)
	assertSystemError(replacement, /lobby no longer exists/i)
})

test('usernameAction stores sanitized lobby metadata and broadcasts player update', () => {
	const { sender, target } = createLobbyMatch('teams', false)
	clearSent(target)

	usernameAction(
		{ username: 'Updated', blindCol: 99, modHash: 'hash-1' },
		sender,
	)

	assert.equal(sender.username, 'Updated')
	assert.equal(sender.blindCol, 25)
	assert.equal(sender.modHash, 'hash-1')

	const senderUpdate = assertSinglePayloadIncludes(target, 'playerUpdated', {})
	const senderPlayer = senderUpdate.player as Record<string, unknown>
	assert.deepEqual(
		{
			username: senderPlayer.username,
			blindCol: senderPlayer.blindCol,
			modHash: senderPlayer.modHash,
		},
		{
			username: 'Updated',
			blindCol: 25,
			modHash: 'hash-1',
		},
	)
})

test('readyLobbyAction and unreadyLobbyAction only mutate ready state when lobby requires ready', () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	createLobbyAction({ gameMode: 'attrition', lobbyType: '1v1' }, host)
	assert.ok(host.lobby)
	joinLobbyAction({ code: host.lobby.code }, guest)
	clearSent(host)

	readyLobbyAction(guest)
	assert.equal(guest.isReadyLobby, true)
	let playerUpdate = assertLatestPayloadIncludes(host, 'playerUpdated', {})
	assert.equal(
		(playerUpdate.player as Record<string, unknown>).isReadyLobby,
		true,
	)

	unreadyLobbyAction(guest)
	assert.equal(guest.isReadyLobby, false)
	playerUpdate = assertLatestPayloadIncludes(host, 'playerUpdated', {})
	assert.equal(
		(playerUpdate.player as Record<string, unknown>).isReadyLobby,
		false,
	)

	const teamsContext = createLobbyMatch('teams', false)
	readyLobbyAction(teamsContext.target)
	assert.equal(teamsContext.target.isReadyLobby, false)
})

test('keepAliveAction replies on the legacy utility action path', () => {
	const client = createRecordedClient()

	keepAliveAction(client)

	assertOnlyLegacyActions(client, [{ action: 'keepAliveAck' }])
})

test('temporary grace disconnect does not reassign active FFA nemesis pairs', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('ffa', true)
	const fourth = createRecordedClient()
	lobby.attachFreshClient(fourth)
	fourth.isInMatch = true

	sender.nemesisPlayerId = target.id
	target.nemesisPlayerId = sender.id
	outsider.nemesisPlayerId = fourth.id
	fourth.nemesisPlayerId = outsider.id

	mock.timers.enable({ apis: ['setTimeout'] })
	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))

		assert.equal(sender.nemesisPlayerId, target.id)
		assert.equal(outsider.nemesisPlayerId, fourth.id)
		assert.equal(fourth.nemesisPlayerId, outsider.id)
	} finally {
		clearReservedReconnectSlot(lobby, target.id)
		mock.timers.reset()
	}
})
