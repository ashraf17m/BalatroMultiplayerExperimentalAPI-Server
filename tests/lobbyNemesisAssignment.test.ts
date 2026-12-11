import assert from 'node:assert/strict'
import test from 'node:test'
import type Client from '../src/Client.js'
import Lobby from '../src/Lobby.js'
import type { LobbyType } from '../src/actions.js'
import { refreshLobbyNemesisAssignments } from '../src/lobbyNemesis.js'
import { createRecordedClient } from './helpers.js'

const createLobbyWithPlayers = (
	lobbyType: LobbyType,
	count: number,
): { lobby: Lobby; players: Client[] } => {
	const owner = createRecordedClient()
	const lobby = new Lobby(owner, 'attrition', lobbyType)
	const players: Client[] = [owner]

	for (let index = 1; index < count; index += 1) {
		const player = createRecordedClient()
		lobby.attachFreshClient(player)
		players.push(player)
	}

	lobby.isInGame = true
	for (const [index, player] of players.entries()) {
		player.id = `player-${index + 1}`
		player.isInMatch = true
		player.team = lobbyType === 'teams' ? Math.floor(index / 2) + 1 : null
	}

	return { lobby, players }
}

const refresh = (lobby: Lobby) =>
	refreshLobbyNemesisAssignments(
		lobby.code,
		lobby.lobbyType,
		lobby.getPlayerMap(),
		true,
	)

const assertReciprocalAssignments = (players: Client[]) => {
	for (const player of players) {
		const nemesisId = player.nemesisPlayerId
		if (nemesisId === null) {
			continue
		}

		const nemesis = players.find((candidate) => candidate.id === nemesisId)
		assert.ok(nemesis)
		assert.equal(nemesis.nemesisPlayerId, player.id)
	}
}

const assertNoSameTeamAssignments = (players: Client[]) => {
	for (const player of players) {
		const nemesis = players.find(
			(candidate) => candidate.id === player.nemesisPlayerId,
		)
		if (!nemesis) {
			continue
		}

		assert.notEqual(player.team, nemesis.team)
	}
}

test('refreshLobbyNemesisAssignments creates mutual pairs in even FFA lobbies', () => {
	const { lobby, players } = createLobbyWithPlayers('ffa', 8)

	refresh(lobby)

	assertReciprocalAssignments(players)
	assert.equal(
		players.filter((player) => player.nemesisPlayerId === null).length,
		0,
	)
})

test('refreshLobbyNemesisAssignments leaves one FFA player unpaired when the active count is odd', () => {
	const { lobby, players } = createLobbyWithPlayers('ffa', 7)

	refresh(lobby)

	assertReciprocalAssignments(players)
	assert.equal(
		players.filter((player) => player.nemesisPlayerId === null).length,
		1,
	)
})

test('refreshLobbyNemesisAssignments creates mutual cross-team pairs in balanced teams lobbies', () => {
	const { lobby, players } = createLobbyWithPlayers('teams', 8)

	refresh(lobby)

	assertReciprocalAssignments(players)
	assertNoSameTeamAssignments(players)
	assert.equal(
		players.filter((player) => player.nemesisPlayerId === null).length,
		0,
	)
})

test('refreshLobbyNemesisAssignments leaves unmatchable team players without nemeses', () => {
	const { lobby, players } = createLobbyWithPlayers('teams', 4)
	players[0].team = 1
	players[1].team = 1
	players[2].team = 1
	players[3].team = 2

	refresh(lobby)

	assertReciprocalAssignments(players)
	assertNoSameTeamAssignments(players)
	assert.equal(
		players.filter((player) => player.nemesisPlayerId === null).length,
		2,
	)
})

test('refreshLobbyNemesisAssignments clears old nemeses for eliminated players and rematches survivors', () => {
	const { lobby, players } = createLobbyWithPlayers('ffa', 4)

	refresh(lobby)
	players[0].isInMatch = false
	refresh(lobby)

	assert.equal(players[0].nemesisPlayerId, null)
	assertReciprocalAssignments(players)
	assert.equal(
		players
			.filter((player) => player.isInMatch)
			.filter((player) => player.nemesisPlayerId === null).length,
		1,
	)
	for (const player of players.filter((candidate) => candidate.isInMatch)) {
		assert.notEqual(player.nemesisPlayerId, players[0].id)
	}
})

test('refreshLobbyNemesisAssignments clears nemesis ids when no valid team pair exists', () => {
	const { lobby, players } = createLobbyWithPlayers('teams', 3)
	for (const player of players) {
		player.team = 1
		player.nemesisPlayerId = players.find((candidate) => candidate !== player)
			?.id ?? null
	}

	refresh(lobby)

	for (const player of players) {
		assert.equal(player.nemesisPlayerId, null)
	}
})

test('refreshLobbyNemesisAssignments preserves remaining reciprocal pairs when another player is eliminated', () => {
	const { lobby, players } = createLobbyWithPlayers('ffa', 4)
	players[0].nemesisPlayerId = players[1].id
	players[1].nemesisPlayerId = players[0].id
	players[2].nemesisPlayerId = players[3].id
	players[3].nemesisPlayerId = players[2].id

	players[0].isInMatch = false
	refresh(lobby)

	assert.equal(players[0].nemesisPlayerId, null)
	assert.equal(players[1].nemesisPlayerId, null)
	assert.equal(players[2].nemesisPlayerId, players[3].id)
	assert.equal(players[3].nemesisPlayerId, players[2].id)

	players[2].isInMatch = false
	refresh(lobby)

	assert.equal(players[1].nemesisPlayerId, players[3].id)
	assert.equal(players[3].nemesisPlayerId, players[1].id)
})
