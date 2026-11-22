import assert from 'node:assert/strict'
import test from 'node:test'
import { InsaneInt } from '../src/InsaneInt.js'
import { playHandAction } from '../src/blindFlowHandlers.js'
import { DEFAULT_HANDS_PER_ROUND } from '../src/constants.js'
import { startGameAction } from '../src/gameFlowHandlers.js'
import {
	createLobbyAction,
	joinLobbyAction,
	rejoinLobbyAction,
} from '../src/lobbyEntryHandlers.js'
import {
	disconnectFromLobbyAction,
	leaveLobbyAction,
} from '../src/lobbyModerationHandlers.js'
import { returnToLobbyAction } from '../src/matchExitHandlers.js'
import { setLocationAction, skipAction } from '../src/matchStateHandlers.js'
import { handleTeamCoopBlindPlayHand } from '../src/teamBlindFlowHandlers.js'
import {
	assertSinglePayloadIncludes,
	assertNoEnvelopeByAction,
	assertSystemError,
	clearSent,
	clearReservedReconnectSlot,
	createLobbyMatch,
	createRecordedClient,
	getLatestSnapshotPlayerPayload,
	setTeamLivesForTest,
	type RecordedClient,
	withMutedConsoleLog,
} from './helpers.js'

test('fresh lobby attachment clears stale lobby and match flags before assigning new lobby identity', () => {
	const host = createRecordedClient()
	host.isOwner = true
	host.isReadyLobby = true
	host.isTeamLocked = true
	host.team = 4
	host.isInMatch = true
	host.isReady = true
	host.firstReady = true
	host.coopBlindActive = true
	host.livesBlocker = true
	host.readyBlindRow = 'Boss'
	host.readyBlindKind = 'pvp'
	host.skipReadyBlindRow = 'Small'
	host.score = InsaneInt.fromString('123')
	host.handsLeft = 2
	host.ante = -3
	host.skips = 8
	host.furthestBlind = 9
	host.reportedMoney = 99
	host.location = 'loc_shop'

	createLobbyAction({ gameMode: 'attrition', lobbyType: 'teams' }, host)

	assert.ok(host.lobby)
	assert.equal(host.isOwner, true)
	assert.equal(host.isReadyLobby, false)
	assert.equal(host.isTeamLocked, false)
	assert.equal(host.team, 1)
	assert.equal(host.isInMatch, false)
	assert.equal(host.isReady, false)
	assert.equal(host.firstReady, false)
	assert.equal(host.coopBlindActive, false)
	assert.equal(host.livesBlocker, false)
	assert.equal(host.readyBlindRow, null)
	assert.equal(host.readyBlindKind, null)
	assert.equal(host.skipReadyBlindRow, null)
	assert.equal(host.score.toString(), '0')
	assert.equal(host.handsLeft, DEFAULT_HANDS_PER_ROUND)
	assert.equal(host.ante, 1)
	assert.equal(host.skips, 0)
	assert.equal(host.furthestBlind, 0)
	assert.equal(host.reportedMoney, 0)
	assert.equal(host.location, 'loc_selecting')
})

test('joinLobbyAction attaches a stale client as a fresh non-owner lobby member', () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	guest.isOwner = true
	guest.isReadyLobby = true
	guest.isTeamLocked = true
	guest.team = 4
	guest.isInMatch = true
	guest.isReady = true
	guest.firstReady = true
	guest.coopBlindActive = true
	guest.livesBlocker = true
	guest.readyBlindRow = 'Boss'
	guest.readyBlindKind = 'pvp'
	guest.skipReadyBlindRow = 'Big'
	guest.score = InsaneInt.fromString('777')
	guest.handsLeft = 1
	guest.ante = -8
	guest.skips = 4
	guest.furthestBlind = 6
	guest.reportedMoney = 42
	guest.location = 'loc_shop'

	createLobbyAction({ gameMode: 'attrition', lobbyType: 'ffa' }, host)
	assert.ok(host.lobby)

	joinLobbyAction({ code: host.lobby.code }, guest)

	assert.equal(guest.lobby, host.lobby)
	assert.equal(guest.isOwner, false)
	assert.equal(guest.isReadyLobby, false)
	assert.equal(guest.isTeamLocked, false)
	assert.equal(guest.team, null)
	assert.equal(guest.isInMatch, false)
	assert.equal(guest.isReady, false)
	assert.equal(guest.firstReady, false)
	assert.equal(guest.coopBlindActive, false)
	assert.equal(guest.livesBlocker, false)
	assert.equal(guest.readyBlindRow, null)
	assert.equal(guest.readyBlindKind, null)
	assert.equal(guest.skipReadyBlindRow, null)
	assert.equal(guest.score.toString(), '0')
	assert.equal(guest.handsLeft, DEFAULT_HANDS_PER_ROUND)
	assert.equal(guest.ante, 1)
	assert.equal(guest.skips, 0)
	assert.equal(guest.furthestBlind, 0)
	assert.equal(guest.reportedMoney, 0)
	assert.equal(guest.location, 'loc_selecting')
})

test('leaveLobbyAction clears stale lobby and match flags from the departing client', () => {
	const { target } = createLobbyMatch('teams', true)
	target.isReadyLobby = true
	target.isTeamLocked = true
	target.isReady = true
	target.firstReady = true
	target.coopBlindActive = true
	target.livesBlocker = true
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	target.skipReadyBlindRow = 'Small'

	leaveLobbyAction(target)

	assert.equal(target.lobby, null)
	assert.equal(target.isOwner, false)
	assert.equal(target.isReadyLobby, false)
	assert.equal(target.isTeamLocked, false)
	assert.equal(target.team, null)
	assert.equal(target.isInMatch, false)
	assert.equal(target.isReady, false)
	assert.equal(target.firstReady, false)
	assert.equal(target.coopBlindActive, false)
	assert.equal(target.livesBlocker, false)
	assert.equal(target.readyBlindRow, null)
	assert.equal(target.readyBlindKind, null)
	assert.equal(target.skipReadyBlindRow, null)
})

test('blocked startGameAction does not partially promote players into match state', () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	createLobbyAction({ gameMode: 'attrition', lobbyType: '1v1' }, host)
	assert.ok(host.lobby)
	joinLobbyAction({ code: host.lobby.code }, guest)
	clearSent(host, guest)

	host.isInMatch = false
	guest.isInMatch = false
	host.furthestBlind = 9
	guest.furthestBlind = 8
	host.location = 'loc_shop'
	guest.location = 'loc_ready'
	host.lives = 11
	guest.lives = 12
	guest.isReadyLobby = false

	startGameAction(host)

	assert.equal(host.lobby.isInGame, false)
	assert.equal(host.isInMatch, false)
	assert.equal(guest.isInMatch, false)
	assert.equal(host.furthestBlind, 9)
	assert.equal(guest.furthestBlind, 8)
	assert.equal(host.location, 'loc_shop')
	assert.equal(guest.location, 'loc_ready')
	assert.equal(host.lives, 11)
	assert.equal(guest.lives, 12)
	assertSystemError(host, /not ready to start/i)
	assert.deepEqual(guest.sentEnvelopes, [])
})

test('startGameAction promotes lobby players into match state without changing identity ownership or teams', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	const players = [sender, target, outsider]

	lobby.options.starting_lives = 3
	lobby.anteTimer.setRunning(12)
	for (const player of players) {
		player.isInMatch = false
		player.score = InsaneInt.fromString('12345')
		player.handsLeft = 9
		player.ante = -4
		player.skips = 7
		player.reportedMoney = 99
		player.furthestBlind = 9
		player.isReady = true
		player.firstReady = true
		player.coopBlindActive = true
		player.livesBlocker = true
		player.readyBlindRow = 'Boss'
		player.readyBlindKind = 'pvp'
		player.skipReadyBlindRow = 'Small'
		player.location = 'loc_shop'
		player.lives = 99
	}
	const originalIds = players.map((player) => player.id)
	const originalTeams = players.map((player) => player.team)
	const originalOwnership = players.map((player) => player.isOwner)
	clearSent(...players)

	startGameAction(sender)

	assert.equal(lobby.isInGame, true)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.lockedForAnte, false)
	players.forEach((player, index) => {
		assert.equal(player.id, originalIds[index])
		assert.equal(player.lobby, lobby)
		assert.equal(player.team, originalTeams[index])
		assert.equal(player.isOwner, originalOwnership[index])
		assert.equal(player.isInMatch, true)
		assert.equal(player.score.toString(), '0')
		assert.equal(player.handsLeft, 0)
		assert.equal(player.ante, 1)
		assert.equal(player.skips, 0)
		assert.equal(player.reportedMoney, 0)
		assert.equal(player.furthestBlind, 0)
		assert.equal(player.isReady, false)
		assert.equal(player.firstReady, false)
		assert.equal(player.coopBlindActive, false)
		assert.equal(player.livesBlocker, false)
		assert.equal(player.readyBlindRow, null)
		assert.equal(player.readyBlindKind, null)
		assert.equal(player.skipReadyBlindRow, null)
		assert.equal(player.location, 'loc_selecting')
		assert.equal(player.lives, 3)
		assertSinglePayloadIncludes(player as RecordedClient, 'startGame', {
			deck: 'c_multiplayer_1',
		})
		assertSinglePayloadIncludes(player as RecordedClient, 'playerInfo', {
			lives: 3,
		})
		assertNoEnvelopeByAction(player as RecordedClient, 'enemyLocation')
	})
})

test('rejoinLobbyAction restores disconnected host identity and lobby ownership', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.username = 'Host Returning'
	sender.reportedMoney = 21
	const originalId = sender.id
	const reconnectToken = sender.reconnectToken

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(sender))
		assert.equal(sender.lobby, null)
		assert.equal(lobby.hasPlayer(originalId), false)
		assert.equal(lobby.ownerId, originalId)

		const replacement = createRecordedClient()
		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(replacement.id, originalId)
		assert.equal(replacement.reconnectToken, reconnectToken)
		assert.equal(replacement.lobby, lobby)
		assert.equal(replacement.username, 'Host Returning')
		assert.equal(replacement.reportedMoney, 21)
		assert.equal(replacement.isOwner, true)
		assert.equal(lobby.ownerId, originalId)
		assert.equal(lobby.hasPlayer(originalId), true)
		assert.equal(lobby.getDisconnectedSlot(originalId), undefined)

		const restoredSnapshot = getLatestSnapshotPlayerPayload(target, originalId)
		assert.deepEqual(
			{
				isOwner: restoredSnapshot.isOwner,
				isDisconnected: restoredSnapshot.isDisconnected,
				username: restoredSnapshot.username,
			},
			{
				isOwner: true,
				isDisconnected: false,
				username: 'Host Returning',
			},
		)
	} finally {
		clearReservedReconnectSlot(lobby, originalId)
	}
})

test('returnToLobbyAction clears match-only player state while preserving lobby identity', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.score = InsaneInt.fromString('123')
	sender.handsLeft = 2
	sender.lives = 4
	sender.firstReady = true
	sender.isReady = true
	sender.coopBlindActive = true
	sender.livesBlocker = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	sender.skipReadyBlindRow = 'Small'
	sender.location = 'loc_shop'
	clearSent(sender, target)

	returnToLobbyAction(sender)

	assert.equal(sender.lobby, lobby)
	assert.equal(sender.isOwner, true)
	assert.equal(sender.team, 1)
	assert.equal(sender.isInMatch, false)
	assert.equal(sender.isReady, false)
	assert.equal(sender.firstReady, false)
	assert.equal(sender.coopBlindActive, false)
	assert.equal(sender.livesBlocker, false)
	assert.equal(sender.readyBlindRow, null)
	assert.equal(sender.readyBlindKind, null)
	assert.equal(sender.skipReadyBlindRow, null)
	assert.equal(sender.score.toString(), '0')
	assert.equal(sender.handsLeft, 0)
	assert.equal(sender.lives, 0)
	assert.equal(sender.location, 'Returned to Lobby')

	const senderSnapshot = getLatestSnapshotPlayerPayload(target, sender.id)
	assert.deepEqual(
		{
			id: senderSnapshot.id,
			isOwner: senderSnapshot.isOwner,
			team: senderSnapshot.team,
			isInMatch: senderSnapshot.isInMatch,
			location: senderSnapshot.location,
		},
		{
			id: sender.id,
			isOwner: true,
			team: 1,
			isInMatch: false,
			location: 'Returned to Lobby',
		},
	)
})

test('active match handlers ignore lobby players that are not in the current match', () => {
	const { lobby, target } = createLobbyMatch('teams', true)
	const spectator = createRecordedClient()
	lobby.attachFreshClient(spectator)
	spectator.isInMatch = false
	spectator.team = 1
	spectator.location = 'loc_selecting'
	spectator.skips = 0
	spectator.score = InsaneInt.fromString('0')
	clearSent(spectator, target)

	setLocationAction({ location: 'loc_shop' }, spectator)
	skipAction({ skips: 5 }, spectator)
	playHandAction({ score: '99', handsLeft: 0 }, spectator)

	assert.equal(spectator.location, 'loc_selecting')
	assert.equal(spectator.skips, 0)
	assert.equal(spectator.score.toString(), '0')
	assert.deepEqual(spectator.sentEnvelopes, [])
	assert.deepEqual(target.sentEnvelopes, [])
})

test('rejoinLobbyAction restores lobby player fields and clears unsafe ready state', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	target.username = 'Returning'
	target.blindCol = 7
	target.modHash = 'hash-returning'
	target.team = 2
	target.isTeamLocked = true
	target.isReadyLobby = true
	target.isCached = false
	target.reportedMoney = 12
	target.lives = 2
	target.location = 'loc_ready_teams'
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	target.isReady = true
	target.firstReady = true
	target.skipReadyBlindRow = 'Small'
	lobby.teamState.setLives(1, 2)
	lobby.teamState.setLives(2, 2)
	const originalId = target.id
	const reconnectToken = target.reconnectToken

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		assert.equal(lobby.hasPlayer(originalId), false)
		assert.ok(lobby.getDisconnectedSlot(originalId))

		const replacement = createRecordedClient()
		replacement.skipReadyBlindRow = 'Big'
		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(replacement.id, originalId)
		assert.equal(replacement.reconnectToken, reconnectToken)
		assert.equal(replacement.lobby, lobby)
		assert.equal(replacement.username, 'Returning')
		assert.equal(replacement.blindCol, 7)
		assert.equal(replacement.modHash, 'hash-returning')
		assert.equal(replacement.team, 2)
		assert.equal(replacement.isTeamLocked, true)
		assert.equal(replacement.isReadyLobby, true)
		assert.equal(replacement.isCached, false)
		assert.equal(replacement.reportedMoney, 12)
		assert.equal(replacement.lives, 2)
		assert.equal(replacement.isInMatch, true)
		assert.equal(replacement.location, 'loc_selecting')
		assert.equal(replacement.isReady, false)
		assert.equal(replacement.firstReady, false)
		assert.equal(replacement.readyBlindRow, null)
		assert.equal(replacement.readyBlindKind, null)
		assert.equal(replacement.skipReadyBlindRow, null)
		assert.equal(lobby.hasPlayer(originalId), true)
		assert.equal(lobby.getDisconnectedSlot(originalId), undefined)

		const restoredSnapshot = getLatestSnapshotPlayerPayload(sender, originalId)
		assert.deepEqual(
			{
				username: restoredSnapshot.username,
				team: restoredSnapshot.team,
				isTeamLocked: restoredSnapshot.isTeamLocked,
				isInMatch: restoredSnapshot.isInMatch,
				isDisconnected: restoredSnapshot.isDisconnected,
				location: restoredSnapshot.location,
			},
			{
				username: 'Returning',
				team: 2,
				isTeamLocked: true,
				isInMatch: true,
				isDisconnected: false,
				location: 'loc_selecting',
			},
		)
	} finally {
		clearReservedReconnectSlot(lobby, originalId)
	}
})

test('rejoinLobbyAction syncs resolved team blind lives before ending the coop blind for a disconnected teammate', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	setTeamLivesForTest(lobby, 1, 2)
	setTeamLivesForTest(lobby, 2, 2)
	sender.coopBlindActive = true
	sender.handsLeft = 0
	sender.score = InsaneInt.fromString('20')
	target.coopBlindActive = true
	target.handsLeft = 0
	target.score = InsaneInt.fromString('20')
	const originalId = target.id
	const reconnectToken = target.reconnectToken

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		assert.equal(lobby.hasPlayer(originalId), false)

		assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)
		assert.equal(lobby.teamState.getLives(1), 1)
		assert.equal(lobby.teamState.hasResolvedCoopTeam(1), true)

		const replacement = createRecordedClient()
		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(replacement.id, originalId)
		assert.equal(replacement.lives, 1)
		assert.equal(replacement.coopBlindActive, false)
		assertSinglePayloadIncludes(replacement, 'playerInfo', {
			lives: 1,
		})
		assertSinglePayloadIncludes(replacement, 'endCoopBlind', {
			lost: true,
		})
		const playerInfoIndex = replacement.sentEnvelopes.findIndex(
			(envelope) => envelope.action === 'playerInfo',
		)
		const endCoopBlindIndex = replacement.sentEnvelopes.findIndex(
			(envelope) => envelope.action === 'endCoopBlind',
		)
		assert.ok(playerInfoIndex >= 0)
		assert.ok(endCoopBlindIndex >= 0)
		assert.ok(playerInfoIndex < endCoopBlindIndex)
	} finally {
		clearReservedReconnectSlot(lobby, originalId)
	}
})

test('rejoinLobbyAction catches up a disconnected coop teammate after the group clears the active blind', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 1
		player.lives = 4
	}
	sender.score = InsaneInt.fromString('125')
	target.score = InsaneInt.fromString('0')
	outsider.score = InsaneInt.fromString('0')
	const originalId = target.id
	const reconnectToken = target.reconnectToken

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		assert.equal(lobby.hasPlayer(originalId), false)

		assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)
		assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
		assert.equal(sender.coopBlindActive, false)
		assert.equal(outsider.coopBlindActive, false)

		const replacement = createRecordedClient()
		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(replacement.id, originalId)
		assert.equal(replacement.lives, 4)
		assert.equal(replacement.coopBlindActive, false)
		assert.equal(replacement.activeBlindStarted, false)
		assert.equal(replacement.activeBlindRow, null)
		assert.equal(replacement.activeBlindKind, null)
		assertSinglePayloadIncludes(replacement, 'playerInfo', {
			lives: 4,
		})
		assertSinglePayloadIncludes(replacement, 'endCoopBlind', {
			lost: false,
		})
		const playerInfoIndex = replacement.sentEnvelopes.findIndex(
			(envelope) => envelope.action === 'playerInfo',
		)
		const endCoopBlindIndex = replacement.sentEnvelopes.findIndex(
			(envelope) => envelope.action === 'endCoopBlind',
		)
		assert.ok(playerInfoIndex >= 0)
		assert.ok(endCoopBlindIndex >= 0)
		assert.ok(playerInfoIndex < endCoopBlindIndex)
	} finally {
		clearReservedReconnectSlot(lobby, originalId)
	}
})
