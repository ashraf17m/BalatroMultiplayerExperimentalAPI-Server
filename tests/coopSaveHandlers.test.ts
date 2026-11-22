import assert from 'node:assert/strict'
import test from 'node:test'
import type { CoopSaveRecordWirePayload } from '../src/actions.js'
import Lobby from '../src/Lobby.js'
import {
	resumeCoopSaveAction,
	saveCoopRunAction,
	startCoopSavedRunAction,
} from '../src/coopSaveHandlers.js'
import { leaveLobbyAction } from '../src/lobbyModerationHandlers.js'
import {
	assertSystemError,
	clearSent,
	createRecordedClient,
} from './helpers.js'

test('committed co-op save records keep each participant score and hands left', () => {
	const host = createRecordedClient()
	host.username = 'Alice Example'
	const teammate = createRecordedClient()
	teammate.username = 'Bob Example'
	const lobby = new Lobby(host, 'coop', 'coop')
	lobby.attachFreshClient(teammate)
	lobby.isInGame = true
	host.isInMatch = true
	teammate.isInMatch = true

	saveCoopRunAction(
		{
			runData: 'host-run',
			mpStateData: 'host-mp',
			score: '101',
			handsLeft: 2,
		},
		host,
	)
	saveCoopRunAction(
		{
			runData: 'teammate-run',
			mpStateData: 'teammate-mp',
			score: '202',
			handsLeft: 1,
		},
		teammate,
	)

	const committedVote = teammate.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' &&
			envelope.action === 'vote' &&
			envelope.payload.committed === true,
	)
	assert.ok(committedVote)
	const save = committedVote.payload.save as CoopSaveRecordWirePayload
	assert.equal(save.snapshots['alice example'].score, '101')
	assert.equal(save.snapshots['alice example'].handsLeft, 2)
	assert.equal(save.snapshots['bob example'].score, '202')
	assert.equal(save.snapshots['bob example'].handsLeft, 1)
})

test('co-op save vote excludes spectators from required voters and rejects their snapshots', () => {
	const host = createRecordedClient()
	host.username = 'Alice Example'
	const teammate = createRecordedClient()
	teammate.username = 'Bob Example'
	const spectator = createRecordedClient()
	spectator.username = 'Carol Spectator'
	const lobby = new Lobby(host, 'coop', 'coop')
	lobby.attachFreshClient(teammate)
	lobby.attachFreshClient(spectator)
	lobby.isInGame = true
	host.isInMatch = true
	teammate.isInMatch = true
	spectator.isInMatch = false
	spectator.isSpectator = true

	saveCoopRunAction(
		{
			runData: 'host-run',
			mpStateData: 'host-mp',
			score: '101',
			handsLeft: 2,
		},
		host,
	)

	let voteStatus = teammate.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' && envelope.action === 'vote',
	)
	assert.ok(voteStatus)
	assert.equal(voteStatus.payload.voters, 1)
	assert.equal(voteStatus.payload.required, 2)
	assert.equal(voteStatus.payload.committed, false)
	clearSent(host, teammate, spectator)

	saveCoopRunAction(
		{
			runData: 'spectator-run',
			mpStateData: 'spectator-mp',
			score: '999',
			handsLeft: 9,
		},
		spectator,
	)
	assertSystemError(spectator, /not part of the active co-op save/)
	assert.equal(
		teammate.sentEnvelopes.some(
			(envelope) =>
				envelope.family === 'coopSave' && envelope.action === 'vote',
		),
		false,
	)
	clearSent(host, teammate, spectator)

	saveCoopRunAction(
		{
			runData: 'teammate-run',
			mpStateData: 'teammate-mp',
			score: '202',
			handsLeft: 1,
		},
		teammate,
	)

	const committedVote = teammate.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' &&
			envelope.action === 'vote' &&
			envelope.payload.committed === true,
	)
	assert.ok(committedVote)
	const save = committedVote.payload.save as CoopSaveRecordWirePayload
	assert.deepEqual(save.players, [
		{ name: 'Alice Example' },
		{ name: 'Bob Example' },
	])
	assert.equal(save.snapshots['carol spectator'], undefined)
	assert.equal(save.snapshots['alice example'].runData, 'host-run')
	assert.equal(save.snapshots['bob example'].runData, 'teammate-run')
})

test('co-op save vote can be canceled by the same participant', () => {
	const host = createRecordedClient()
	host.username = 'Alice Example'
	const teammate = createRecordedClient()
	teammate.username = 'Bob Example'
	const lobby = new Lobby(host, 'coop', 'coop')
	lobby.attachFreshClient(teammate)
	lobby.isInGame = true
	host.isInMatch = true
	teammate.isInMatch = true

	saveCoopRunAction(
		{
			runData: 'host-run',
			mpStateData: 'host-mp',
			score: '101',
			handsLeft: 2,
		},
		host,
	)

	let voteStatus = teammate.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' && envelope.action === 'vote',
	)
	assert.ok(voteStatus)
	assert.equal(voteStatus.payload.voters, 1)
	assert.equal(voteStatus.payload.required, 2)
	assert.equal(voteStatus.payload.committed, false)
	clearSent(host, teammate)

	saveCoopRunAction({ cancel: true }, host)

	voteStatus = teammate.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' && envelope.action === 'vote',
	)
	assert.ok(voteStatus)
	assert.equal(voteStatus.payload.voters, 0)
	assert.equal(voteStatus.payload.required, 2)
	assert.equal(voteStatus.payload.committed, false)
	clearSent(host, teammate)

	saveCoopRunAction(
		{
			runData: 'teammate-run',
			mpStateData: 'teammate-mp',
			score: '202',
			handsLeft: 1,
		},
		teammate,
	)

	voteStatus = host.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' && envelope.action === 'vote',
	)
	assert.ok(voteStatus)
	assert.equal(voteStatus.payload.voters, 1)
	assert.equal(voteStatus.payload.required, 2)
	assert.equal(voteStatus.payload.committed, false)
	assert.equal(voteStatus.payload.save, undefined)
})

test('co-op save vote state is cleared when a participant leaves', () => {
	const host = createRecordedClient()
	host.username = 'Alice Example'
	const teammate = createRecordedClient()
	teammate.username = 'Bob Example'
	const third = createRecordedClient()
	third.username = 'Carol Example'
	const lobby = new Lobby(host, 'coop', 'coop')
	lobby.attachFreshClient(teammate)
	lobby.attachFreshClient(third)
	lobby.isInGame = true
	host.isInMatch = true
	teammate.isInMatch = true
	third.isInMatch = true

	saveCoopRunAction(
		{
			runData: 'host-run',
			mpStateData: 'host-mp',
			score: '101',
			handsLeft: 2,
		},
		host,
	)
	clearSent(host, teammate)

	leaveLobbyAction(host)
	clearSent(teammate, third)

	saveCoopRunAction(
		{
			runData: 'teammate-run',
			mpStateData: 'teammate-mp',
			score: '202',
			handsLeft: 1,
		},
		teammate,
	)
	saveCoopRunAction(
		{
			runData: 'third-run',
			mpStateData: 'third-mp',
			score: '303',
			handsLeft: 3,
		},
		third,
	)

	const committedVote = third.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' &&
			envelope.action === 'vote' &&
			envelope.payload.committed === true,
	)
	assert.ok(committedVote)
	const save = committedVote.payload.save as CoopSaveRecordWirePayload
	assert.deepEqual(save.players, [{ name: 'Bob Example' }, { name: 'Carol Example' }])
	assert.equal(save.snapshots['alice example'], undefined)
	assert.equal(save.snapshots['bob example'].runData, 'teammate-run')
	assert.equal(save.snapshots['carol example'].runData, 'third-run')
})

test('starting a restored co-op save marks participants as active co-op blind players', () => {
	const host = createRecordedClient()
	host.username = 'Alice Example'
	const teammate = createRecordedClient()
	teammate.username = 'Bob Example'
	const save: CoopSaveRecordWirePayload = {
		saveId: 'restored-coop-save-test',
		savedAt: Date.now(),
		players: [{ name: host.username }, { name: teammate.username }],
		snapshots: {
			'alice example': {
				runData: 'host-run',
				mpStateData: 'host-mp',
				score: '750',
				handsLeft: 2,
			},
			'bob example': {
				runData: 'teammate-run',
				mpStateData: 'teammate-mp',
				score: '450',
				handsLeft: 3,
			},
		},
		options: {
			gamemode: 'gamemode_mp_coop',
			max_players: 2,
		},
	}

	resumeCoopSaveAction({ save }, host)
	const lobby = host.lobby
	assert.ok(lobby)
	assert.equal(host.lives, 1)
	resumeCoopSaveAction({ save }, teammate)
	assert.equal(teammate.lobby, lobby)
	assert.equal(teammate.lives, 1)
	clearSent(host, teammate)

	assert.equal(startCoopSavedRunAction(lobby, host), true)

	assert.equal(lobby.isInGame, true)
	for (const player of [host, teammate]) {
		assert.equal(player.isInMatch, true)
		assert.equal(player.isReady, false)
		assert.equal(player.coopBlindActive, true)
		assert.equal(player.activeBlindStarted, true)
		assert.equal(player.lives, 1)
		assert.equal(
			player.sentEnvelopes.filter(
				(envelope) =>
					envelope.family === 'coopSave' && envelope.action === 'start',
			).length,
			1,
		)
	}
	assert.equal(host.score.toString(), '750')
	assert.equal(host.handsLeft, 2)
	assert.equal(teammate.score.toString(), '450')
	assert.equal(teammate.handsLeft, 3)

	const hostPlayerInfo = host.sentEnvelopes.find(
		(envelope) =>
			envelope.family === 'match' && envelope.action === 'playerInfo',
	)
	assert.ok(hostPlayerInfo)
	assert.equal(hostPlayerInfo.payload.lives, 1)

	const teammatePlayerInfo = teammate.sentEnvelopes.find(
		(envelope) =>
			envelope.family === 'match' && envelope.action === 'playerInfo',
	)
	assert.ok(teammatePlayerInfo)
	assert.equal(teammatePlayerInfo.payload.lives, 1)

	const hostEnemyInfo = host.sentEnvelopes.find(
		(envelope) =>
			envelope.family === 'match' &&
			envelope.action === 'enemyInfo' &&
			envelope.payload.playerId === teammate.id,
	)
	assert.ok(hostEnemyInfo)
	assert.equal(hostEnemyInfo.payload.score, '450')
	assert.equal(hostEnemyInfo.payload.handsLeft, 3)
	assert.equal(hostEnemyInfo.payload.lives, 1)

	const teammateEnemyInfo = teammate.sentEnvelopes.find(
		(envelope) =>
			envelope.family === 'match' &&
			envelope.action === 'enemyInfo' &&
			envelope.payload.playerId === host.id,
	)
	assert.ok(teammateEnemyInfo)
	assert.equal(teammateEnemyInfo.payload.score, '750')
	assert.equal(teammateEnemyInfo.payload.handsLeft, 2)
	assert.equal(teammateEnemyInfo.payload.lives, 1)
})

test('saving a restored co-op run replaces the original save identity', () => {
	const host = createRecordedClient()
	host.username = 'Alice Example'
	const teammate = createRecordedClient()
	teammate.username = 'Bob Example'
	const save: CoopSaveRecordWirePayload = {
		saveId: 'existing-coop-save-id',
		savedAt: Date.now(),
		players: [{ name: host.username }, { name: teammate.username }],
		snapshots: {
			'alice example': {
				runData: 'host-run',
				mpStateData: 'host-mp',
				score: '750',
				handsLeft: 2,
			},
			'bob example': {
				runData: 'teammate-run',
				mpStateData: 'teammate-mp',
				score: '450',
				handsLeft: 3,
			},
		},
		options: {
			gamemode: 'gamemode_mp_coop',
			max_players: 2,
		},
	}

	resumeCoopSaveAction({ save }, host)
	const lobby = host.lobby
	assert.ok(lobby)
	resumeCoopSaveAction({ save }, teammate)
	assert.equal(teammate.lobby, lobby)
	clearSent(host, teammate)

	assert.equal(startCoopSavedRunAction(lobby, host), true)
	clearSent(host, teammate)

	saveCoopRunAction(
		{
			runData: 'host-run-updated',
			mpStateData: 'host-mp-updated',
			score: '900',
			handsLeft: 1,
		},
		host,
	)
	saveCoopRunAction(
		{
			runData: 'teammate-run-updated',
			mpStateData: 'teammate-mp-updated',
			score: '650',
			handsLeft: 0,
		},
		teammate,
	)

	const committedVote = teammate.sentEnvelopes.findLast(
		(envelope) =>
			envelope.family === 'coopSave' &&
			envelope.action === 'vote' &&
			envelope.payload.committed === true,
	)
	assert.ok(committedVote)
	const committedSave = committedVote.payload.save as CoopSaveRecordWirePayload
	assert.equal(committedSave.saveId, 'existing-coop-save-id')
	assert.equal(committedSave.snapshots['alice example'].runData, 'host-run-updated')
	assert.equal(committedSave.snapshots['bob example'].runData, 'teammate-run-updated')
})
