import assert from 'node:assert/strict'
import test from 'node:test'
import type { LobbyPlayerWirePayload } from '../src/actions.js'
import { buildSavedGameState } from '../src/lobbyReconnect/savedState.js'
import { buildPlayersInfo } from '../src/lobbySnapshots/players.js'
import { createLobbyMatch } from './helpers.js'

const findSnapshotPlayer = (
	players: LobbyPlayerWirePayload[],
	playerId: string,
) => {
	const player = players.find((entry) => entry.id === playerId)
	assert.ok(player)
	return player
}

test('buildPlayersInfo preserves disconnected player metadata with disconnected display location', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	target.username = 'DisconnectedTarget'
	target.blindCol = 8
	target.location = 'loc_shop'
	target.modHash = 'mod-hash-a'
	target.isCached = false
	target.team = 2
	target.isTeamLocked = true
	target.isInMatch = true
	target.nemesisPlayerId = sender.id
	const savedState = buildSavedGameState(target)
	const timer = setTimeout(() => undefined, 120000)

	try {
		lobby.removePlayer(target.id)
		target.lobby = null
		lobby.setDisconnectedSlot(target.id, { timer, savedState })

		const disconnectedPlayer = findSnapshotPlayer(
			buildPlayersInfo(lobby),
			target.id,
		)

		assert.deepEqual(
			{
				id: disconnectedPlayer.id,
				username: disconnectedPlayer.username,
				blindCol: disconnectedPlayer.blindCol,
				location: disconnectedPlayer.location,
				modHash: disconnectedPlayer.modHash,
				isCached: disconnectedPlayer.isCached,
				isOwner: disconnectedPlayer.isOwner,
				team: disconnectedPlayer.team,
				isTeamLocked: disconnectedPlayer.isTeamLocked,
				isInMatch: disconnectedPlayer.isInMatch,
				isDisconnected: disconnectedPlayer.isDisconnected,
				nemesisPlayerId: disconnectedPlayer.nemesisPlayerId,
				hasLobbyReady: Object.hasOwn(disconnectedPlayer, 'isReadyLobby'),
			},
			{
				id: target.id,
				username: 'DisconnectedTarget',
				blindCol: 8,
				location: 'loc_disconnected',
				modHash: 'mod-hash-a',
				isCached: false,
				isOwner: false,
				team: 2,
				isTeamLocked: true,
				isInMatch: true,
				isDisconnected: true,
				nemesisPlayerId: sender.id,
				hasLobbyReady: false,
			},
		)
	} finally {
		clearTimeout(timer)
	}
})

test('buildPlayersInfo includes lobby ready state only for ready-gated lobbies', () => {
	const headToHead = createLobbyMatch('1v1', false)
	headToHead.target.isReadyLobby = true
	const headToHeadPlayer = findSnapshotPlayer(
		buildPlayersInfo(headToHead.lobby),
		headToHead.target.id,
	)

	assert.equal(headToHeadPlayer.isReadyLobby, true)

	const teams = createLobbyMatch('teams', false)
	teams.target.isReadyLobby = true
	const teamsPlayer = findSnapshotPlayer(
		buildPlayersInfo(teams.lobby),
		teams.target.id,
	)

	assert.equal(Object.hasOwn(teamsPlayer, 'isReadyLobby'), false)
})
