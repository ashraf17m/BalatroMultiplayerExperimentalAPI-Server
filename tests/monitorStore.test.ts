import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import Lobby from '../src/Lobby.js'
import { Lobbies, removeLobbyByCode } from '../src/lobbyRegistry.js'
import {
	disconnectFromLobbyAction,
	leaveLobbyAction,
} from '../src/lobbyModerationHandlers.js'
import { returnToLobbyAction } from '../src/matchExitHandlers.js'
import {
	getMonitorSnapshot,
	recordLobbyCreated,
	recordLobbyEvent,
	recordMatchFinished,
	recordMatchStarted,
	resetMonitorStoreForTests,
} from '../src/monitor/monitorStore.js'
import {
	disconnectActiveClientsByIp,
	getPlayerDirectorySnapshot,
	normalizeIpAddress,
	recordPlayerConnection,
	recordPlayerDisconnected,
	recordPlayerName,
} from '../src/playerDirectory.js'
import { createRecordedClient, withMutedConsoleLog } from './helpers.js'

const getMatchPlayerStatus = (
	matchPlayers: Array<{ username: string; status: string }>,
	username: string,
) => {
	const player = matchPlayers.find((entry) => entry.username === username)
	assert.ok(player)
	return player.status
}

afterEach(() => {
	Lobbies.clear()
	resetMonitorStoreForTests()
})

test('monitor snapshot lists live lobbies with players, options, mods, and events', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	host.modHash = 'Steamodded-1.0.0;Cryptid-0.5.0'
	const guest = createRecordedClient()
	guest.username = 'Guest'

	const lobby = new Lobby(host, 'attrition', 'teams')
	recordLobbyCreated(lobby, host)
	lobby.attachFreshClient(guest)
	recordLobbyEvent(lobby, 'player.joined', 'Guest joined', { player: guest })

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.live, 1)
	assert.equal(snapshot.counts.players, 2)
	assert.equal(snapshot.counts.archived, 0)
	assert.equal(snapshot.live[0].code, lobby.code)
	assert.equal(snapshot.live[0].gameMode, 'attrition')
	assert.equal(snapshot.live[0].lobbyType, 'teams')
	assert.equal(snapshot.live[0].ownerName, 'Host')
	assert.deepEqual(snapshot.live[0].players[0].mods, [
		'Steamodded-1.0.0',
		'Cryptid-0.5.0',
	])
	assert.ok(
		snapshot.live[0].events.some((event) => event.event === 'player.joined'),
	)
})

test('monitor archives finished matches and keeps the live lobby available', () => {
	const host = createRecordedClient()
	host.username = 'Winner'
	const guest = createRecordedClient()
	guest.username = 'Loser'
	const lobby = new Lobby(host, 'attrition', 'teams')
	lobby.attachFreshClient(guest)

	recordLobbyCreated(lobby, host)
	lobby.isInGame = true
	recordMatchStarted(lobby, host)
	lobby.isInGame = false
	recordMatchFinished(lobby, { winners: [host], losers: [guest] })

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.live, 1)
	assert.equal(snapshot.counts.archived, 1)
	assert.equal(snapshot.archived[0].code, lobby.code)
	assert.equal(snapshot.archived[0].outcome.type, 'win')
	assert.deepEqual(snapshot.archived[0].outcome.winners, ['Winner'])
	assert.deepEqual(snapshot.archived[0].outcome.losers, ['Loser'])
	assert.deepEqual(snapshot.archived[0].outcome.remaining, [])
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Winner'),
		'winner',
	)
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Loser'),
		'lost_lives',
	)
	assert.equal(snapshot.archived[0].durationSeconds !== null, true)
	assert.ok(
		snapshot.archived[0].events.some(
			(event) =>
				event.event === 'match.finished' &&
				event.message.includes('Winner'),
		),
	)
})

test('monitor archives multiple matches from the same lobby as separate records', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	const guest = createRecordedClient()
	guest.username = 'Guest'
	const lobby = new Lobby(host, 'attrition', 'teams')
	lobby.attachFreshClient(guest)

	recordLobbyCreated(lobby, host)
	lobby.options.ruleset = 'first_ruleset'
	lobby.isInGame = true
	recordMatchStarted(lobby, host)
	lobby.isInGame = false
	recordMatchFinished(lobby, { winners: [host], losers: [guest] })

	lobby.options.ruleset = 'second_ruleset'
	lobby.isInGame = true
	recordMatchStarted(lobby, host)
	lobby.isInGame = false
	recordMatchFinished(lobby, { winners: [guest], losers: [host] })

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.archived, 2)
	assert.equal(snapshot.archived[0].code, lobby.code)
	assert.equal(snapshot.archived[1].code, lobby.code)
	assert.notEqual(snapshot.archived[0].id, snapshot.archived[1].id)
	assert.notEqual(snapshot.archived[0].matchId, snapshot.archived[1].matchId)
	assert.equal(snapshot.archived[0].matchNumber, 2)
	assert.equal(snapshot.archived[1].matchNumber, 1)
	assert.deepEqual(snapshot.archived[0].outcome.winners, ['Guest'])
	assert.deepEqual(snapshot.archived[1].outcome.winners, ['Host'])
	assert.equal(snapshot.archived[0].options.ruleset, 'second_ruleset')
	assert.equal(snapshot.archived[1].options.ruleset, 'first_ruleset')
	assert.ok(
		snapshot.archived[0].events.some(
			(event) =>
				event.event === 'match.finished' &&
				event.message.includes('Guest'),
		),
	)
	assert.ok(
		snapshot.archived[1].events.some(
			(event) =>
				event.event === 'match.finished' &&
				event.message.includes('Host'),
		),
	)
})

test('monitor marks return-to-lobby one-player endings as abandoned', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	const guest = createRecordedClient()
	guest.username = 'Guest'
	const lobby = new Lobby(host, 'attrition', '1v1')
	lobby.attachFreshClient(guest)
	recordLobbyCreated(lobby, host)

	lobby.isInGame = true
	host.isInMatch = true
	guest.isInMatch = true
	recordMatchStarted(lobby, host)
	returnToLobbyAction(host)

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.live, 1)
	assert.equal(snapshot.counts.archived, 1)
	assert.equal(snapshot.archived[0].archiveReason, 'match_abandoned')
	assert.equal(snapshot.archived[0].outcome.type, 'abandoned')
	assert.equal(snapshot.archived[0].outcome.label, 'Match abandoned')
	assert.deepEqual(snapshot.archived[0].outcome.winners, [])
	assert.deepEqual(snapshot.archived[0].outcome.losers, [])
	assert.deepEqual(snapshot.archived[0].outcome.remaining, ['Guest'])
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Host'),
		'returned_to_lobby',
	)
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Guest'),
		'remaining_abandoned',
	)
})

test('monitor marks leave-lobby one-player endings as abandoned', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	const guest = createRecordedClient()
	guest.username = 'Guest'
	const lobby = new Lobby(host, 'attrition', '1v1')
	lobby.attachFreshClient(guest)
	recordLobbyCreated(lobby, host)

	lobby.isInGame = true
	host.isInMatch = true
	guest.isInMatch = true
	recordMatchStarted(lobby, host)
	leaveLobbyAction(host)

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.live, 1)
	assert.equal(snapshot.counts.archived, 1)
	assert.equal(snapshot.live[0].ownerName, 'Guest')
	assert.equal(snapshot.archived[0].archiveReason, 'match_abandoned')
	assert.equal(snapshot.archived[0].outcome.type, 'abandoned')
	assert.deepEqual(snapshot.archived[0].outcome.winners, [])
	assert.deepEqual(snapshot.archived[0].outcome.remaining, ['Guest'])
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Host'),
		'left_lobby',
	)
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Guest'),
		'remaining_abandoned',
	)
})

test('monitor archives a lobby before it is removed from the registry', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	const lobby = new Lobby(host, 'showdown', 'ffa')
	recordLobbyCreated(lobby, host)

	removeLobbyByCode(lobby.code)
	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.live, 0)
	assert.equal(snapshot.counts.archived, 1)
	assert.equal(snapshot.archived[0].code, lobby.code)
	assert.equal(snapshot.archived[0].outcome.type, 'closed')
	assert.ok(
		snapshot.archived[0].events.some(
			(event) => event.event === 'lobby.removed',
		),
	)
})

test('monitor marks removed in-progress matches as abandoned', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	const guest = createRecordedClient()
	guest.username = 'Guest'
	const lobby = new Lobby(host, 'survival', 'ffa')
	lobby.attachFreshClient(guest)
	recordLobbyCreated(lobby, host)

	lobby.isInGame = true
	recordMatchStarted(lobby, host)
	removeLobbyByCode(lobby.code)

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.live, 0)
	assert.equal(snapshot.counts.archived, 1)
	assert.equal(snapshot.archived[0].archiveReason, 'lobby_removed')
	assert.equal(snapshot.archived[0].outcome.type, 'abandoned')
	assert.equal(snapshot.archived[0].outcome.label, 'Abandoned before a result')
	assert.equal(snapshot.archived[0].matchNumber, 1)
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Host'),
		'abandoned',
	)
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Guest'),
		'abandoned',
	)
})

test('monitor preserves disconnected player end state when an active lobby is removed', () => {
	const host = createRecordedClient()
	host.username = 'Host'
	const guest = createRecordedClient()
	guest.username = 'Guest'
	const lobby = new Lobby(host, 'survival', 'ffa')
	lobby.attachFreshClient(guest)
	recordLobbyCreated(lobby, host)

	lobby.isInGame = true
	host.isInMatch = true
	guest.isInMatch = true
	recordMatchStarted(lobby, host)
	withMutedConsoleLog(() => disconnectFromLobbyAction(host))
	const slot = lobby.getDisconnectedSlot(host.id)
	if (slot) clearTimeout(slot.timer)
	removeLobbyByCode(lobby.code)

	const snapshot = getMonitorSnapshot(Lobbies.values())

	assert.equal(snapshot.counts.archived, 1)
	assert.equal(snapshot.archived[0].outcome.type, 'abandoned')
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Host'),
		'disconnected',
	)
	assert.equal(
		getMatchPlayerStatus(snapshot.archived[0].matchPlayers, 'Guest'),
		'abandoned',
	)
})

test('player directory tracks IP names and disconnects all active clients from one IP', () => {
	assert.equal(normalizeIpAddress('::ffff:203.0.113.9'), '203.0.113.9')

	const first = createRecordedClient()
	first.remoteAddress = '::ffff:203.0.113.10'
	first.username = 'First'
	let firstDisconnected = 0
	recordPlayerConnection(first, {
		disconnect: () => {
			firstDisconnected += 1
			recordPlayerDisconnected(first)
		},
	})
	recordPlayerName(first, 'Better Name')

	const second = createRecordedClient()
	second.remoteAddress = '203.0.113.10'
	second.username = 'Second'
	let secondDisconnected = 0
	recordPlayerConnection(second, {
		disconnect: () => {
			secondDisconnected += 1
			recordPlayerDisconnected(second)
		},
	})

	const beforeDisconnect = getPlayerDirectorySnapshot()
	assert.equal(beforeDisconnect.length, 1)
	assert.equal(beforeDisconnect[0].ip, '203.0.113.10')
	assert.deepEqual(beforeDisconnect[0].names, ['First', 'Better Name', 'Second'])
	assert.equal(beforeDisconnect[0].connectionCount, 2)
	assert.equal(beforeDisconnect[0].activeConnections, 2)

	assert.equal(disconnectActiveClientsByIp('203.0.113.10'), 2)
	assert.equal(firstDisconnected, 1)
	assert.equal(secondDisconnected, 1)

	const afterDisconnect = getPlayerDirectorySnapshot()
	assert.equal(afterDisconnect[0].activeConnections, 0)
})

test('player directory disconnects a socket after reconnect restores its player id', () => {
	const client = createRecordedClient()
	client.remoteAddress = '203.0.113.11'
	const originalConnectionId = client.connectionId
	recordPlayerConnection(client, { disconnect: () => undefined })

	client.id = 'restored-player-id'
	assert.equal(client.connectionId, originalConnectionId)
	recordPlayerDisconnected(client)

	const directory = getPlayerDirectorySnapshot()
	const entry = directory.find((record) => record.ip === client.remoteAddress)
	assert.ok(entry)
	assert.equal(entry.activeConnections, 0)
	assert.equal(entry.lastClientId, 'restored-player-id')
})
