import assert from 'node:assert/strict'
import test from 'node:test'
import { setLobbyTypeAction } from '../src/lobbyTypeHandlers.js'
import { setTeamAction, setTeamLockAction } from '../src/teamHandlers.js'
import {
	assertLatestPayloadEquals,
	assertNoEnvelopeByAction,
	assertPayloadAtEquals,
	assertSystemError,
	clearSent,
	createLobbyMatch,
	getLatestPayloadByAction,
} from './helpers.js'

test('setTeamAction rebroadcasts nemesis assignment removals when a team move invalidates enemies', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	sender.nemesisPlayerId = outsider.id
	target.nemesisPlayerId = outsider.id
	outsider.nemesisPlayerId = sender.id
	clearSent(sender, target, outsider)

	setTeamAction({ playerId: outsider.id, team: 1 }, sender)

	assert.equal(outsider.team, 1)
	for (const player of [sender, target, outsider]) {
		assert.equal(player.nemesisPlayerId, null)
	}

	assertLatestPayloadEquals(sender, 'playerTeam', {
		playerId: outsider.id,
		team: 1,
	})
	const assignments = getLatestPayloadByAction(sender, 'nemesisAssignments')
		.assignments as Array<Record<string, unknown>>
	assert.deepEqual(
		assignments
			.map((assignment) => [
				assignment.playerId,
				assignment.nemesisPlayerId,
			])
			.sort(),
		[
			[outsider.id, undefined],
			[sender.id, undefined],
			[target.id, undefined],
		].sort(),
	)
	assert.equal(lobby.teamState.getDeck(1), undefined)
})

test('setTeamAction lets the host move locked players and replays target team sync caches', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	target.isTeamLocked = true
	lobby.teamState.ensureDeck(2).set('c_cached', 'card-data')
	lobby.teamState.ensureDeck(2).set('c_removed', null)
	lobby.teamState.ensureHandLevels(2).set('Pair', '3')
	clearSent(sender, target)

	setTeamAction({ playerId: target.id, team: 2 }, sender)

	assert.equal(target.team, 2)
	assert.equal(target.isTeamLocked, true)
	assertLatestPayloadEquals(sender, 'playerTeam', {
		playerId: target.id,
		team: 2,
	})
	assertPayloadAtEquals(target, 'teamCard', 0, {
		playerId: 'SERVER',
		username: 'SERVER',
		cardKey: 'c_cached',
		actionType: 'sync',
		cardData: 'card-data',
	})
	assertPayloadAtEquals(target, 'teamCard', 1, {
		playerId: 'SERVER',
		username: 'SERVER',
		cardKey: 'c_removed',
		actionType: 'removed',
		cardData: undefined,
	})
	assertPayloadAtEquals(target, 'teamHandLevel', 0, {
		playerId: 'SERVER',
		username: 'SERVER',
		hand: 'Pair',
		level: '3',
	})
})

test('setTeamAction reports missing players and avoids broadcasts or cache replay', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	lobby.teamState.ensureDeck(2).set('c_cached', 'card-data')
	clearSent(sender, target)

	setTeamAction({ playerId: 'missing-player', team: 2 }, sender)

	assertSystemError(sender, /player not found/i)
	assert.equal(target.team, 1)
	assertNoEnvelopeByAction(sender, 'playerTeam')
	assertNoEnvelopeByAction(target, 'teamCard')
})

test('setTeamLockAction reports missing players without changing existing locks', () => {
	const { sender, target } = createLobbyMatch('teams', false)
	target.isTeamLocked = false
	clearSent(sender, target)

	setTeamLockAction({ playerId: 'missing-player', locked: true }, sender)

	assertSystemError(sender, /player not found/i)
	assert.equal(target.isTeamLocked, false)
	assertNoEnvelopeByAction(target, 'snapshot')
})

test('setLobbyTypeAction switching teams to FFA clears team runtime state and recalculates nemesis candidates', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	target.team = 2
	outsider.team = 3
	target.isReadyLobby = true
	target.isTeamLocked = true
	target.firstReady = true
	target.coopBlindActive = true
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	target.skipReadyBlindRow = 'Small'
	outsider.isTeamLocked = true
	lobby.teamState.ensureDeck(2).set('c_cached', 'card-data')
	lobby.teamState.ensureHandLevels(2).set('Pair', '3')
	lobby.teamState.setLives(2, 4)
	clearSent(sender, target, outsider)

	setLobbyTypeAction({ lobbyType: 'ffa' }, sender)

	assert.equal(lobby.lobbyType, 'ffa')
	assert.equal(lobby.teamState.getDeck(2), undefined)
	assert.equal(lobby.teamState.getHandLevels(2), undefined)
	assert.equal(lobby.teamState.getLives(2), 0)
	const players = lobby.getPlayers()
	for (const player of players) {
		assert.equal(player.team, null)
		assert.equal(player.isReadyLobby, false)
		assert.equal(player.isTeamLocked, false)
		assert.equal(player.firstReady, false)
		assert.equal(player.coopBlindActive, false)
		assert.equal(player.readyBlindRow, null)
		assert.equal(player.readyBlindKind, null)
		assert.equal(player.skipReadyBlindRow, null)
		assert.notEqual(player.nemesisPlayerId, player.id)
		if (player.nemesisPlayerId !== null) {
			const nemesis = players.find(
				(candidate) => candidate.id === player.nemesisPlayerId,
			)
			assert.ok(nemesis)
			assert.equal(nemesis.nemesisPlayerId, player.id)
		}
	}
	assert.equal(
		players.filter((player) => player.nemesisPlayerId === null).length,
		1,
	)

	const typeChanged = getLatestPayloadByAction(target, 'typeChanged')
	const targetPlayer = (typeChanged.players as Array<Record<string, unknown>>).find(
		(player) => player.playerId === target.id,
	)
	assert.ok(targetPlayer)
	assert.equal(targetPlayer.team, undefined)
	assert.equal(targetPlayer.isReadyLobby, false)
	assertNoEnvelopeByAction(target, 'snapshot')
})

test('setLobbyTypeAction reports invalid 1v1 and same-type switches without resetting state', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	target.team = 2
	target.isReadyLobby = true
	lobby.teamState.setLives(2, 4)
	clearSent(sender)

	setLobbyTypeAction({ lobbyType: '1v1' }, sender)

	assert.equal(lobby.lobbyType, 'teams')
	assert.equal(target.team, 2)
	assert.equal(target.isReadyLobby, true)
	assert.equal(lobby.teamState.getLives(2), 4)
	assertSystemError(sender, /2 players max/i)

	clearSent(sender)
	setLobbyTypeAction({ lobbyType: 'teams' }, sender)

	assertNoEnvelopeByAction(sender, 'snapshot')
	assertNoEnvelopeByAction(sender, 'typeChanged')
	assert.equal(lobby.teamState.getLives(2), 4)
})
