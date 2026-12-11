import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import Lobby from '../src/Lobby.js'
import {
	MATCH_REPLAY_FORMAT_VERSION,
	MatchReplayRecorder,
	type MatchReplayParticipant,
} from '../src/matchReplayRecorder.js'
import { matchReplayCheckpointAction } from '../src/spectatorHandlers.js'
import { createRecordedClient } from './helpers.js'

const participants: MatchReplayParticipant[] = [
	{ id: 'player-a', username: 'A', team: 1, lives: 2 },
	{ id: 'player-b', username: 'B', team: 1, lives: 2 },
]
const action = (step: number, type = 'PLAY_HAND') =>
	JSON.stringify({ step, type, data: { cards: [1] } })
const actionV2 = (step: number, type = 'PLAY_HAND', payload: Record<string, unknown> = { cards: [1] }) =>
	JSON.stringify({
		format: 'mpe.action_replay',
		formatVersion: 2,
		matchId: 'LOBBY',
		sequence: step,
		eventId: `LOBBY:player-a:${step}`,
		actorId: 'player-a',
		source: 'local',
		type,
		payloadSchema: `mp.replay.${type}.v1`,
		payload,
		boundary: 'decision_accepted_then_settled',
	})
const settledV2 = (step: number, type = 'PLAY_HAND') =>
	JSON.stringify({
		format: 'mpe.action_replay',
		formatVersion: 2,
		matchId: 'LOBBY',
		sequence: step,
		eventId: `LOBBY:player-a:${step}`,
		type,
		settled: true,
	})
const checkpoint = (step: number) => JSON.stringify({ step, deck: [] })
const lobbyDirectory = (root: string, lobbyCode: string) =>
	join(root, createHash('sha256').update(lobbyCode).digest('hex').slice(0, 20))
const readManifest = (root: string, lobbyCode: string, id: string) =>
	JSON.parse(readFileSync(join(lobbyDirectory(root, lobbyCode), id, 'match.json'), 'utf8'))
const readEvents = (root: string, lobbyCode: string, id: string) =>
	readFileSync(join(lobbyDirectory(root, lobbyCode), id, 'events.jsonl'), 'utf8')
		.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))

const start = (recorder: MatchReplayRecorder, lobbyCode = 'LOBBY') => recorder.start({
	lobbyCode,
	gameMode: 'coop',
	lobbyType: 'coop',
	options: { team_card_sync: true },
	matchConfig: null,
	participants,
})

test('match journaling orders players, deduplicates retries, and records gaps and checkpoints', async () => {
	const root = join(process.cwd(), 'tests', '.tmp-match-replays', randomUUID())
	const recorder = new MatchReplayRecorder(root)
	try {
		const id = start(recorder)
		assert.ok(id)
		assert.equal(recorder.captureCheckpoint('player-a', {
			stepIndex: 0, position: 'initial', snapshotData: checkpoint(0),
		}), true)
		assert.equal(recorder.captureCheckpoint('player-b', {
			stepIndex: 0, position: 'initial', snapshotData: checkpoint(0),
		}), true)
		assert.equal(recorder.appendPlayerAction('player-a', { stepIndex: 1, actionData: action(1) }), true)
		assert.equal(recorder.appendPlayerAction('player-a', {
			stepIndex: 1, actionData: action(1, 'SHOULD_NOT_DUPLICATE'),
		}), true)
		assert.equal(recorder.appendPlayerAction('player-b', {
			stepIndex: 1, actionData: action(1, 'ENEMY_LOCATION'),
		}), true)
		recorder.recordEvent({
			actorId: 'player-b', scope: 'player', type: 'ENEMY_LOCATION', data: { location: 'Shop' },
		})
		assert.equal(recorder.appendPlayerAction('player-a', { stepIndex: 3, actionData: action(3) }), true)
		assert.equal(recorder.captureCheckpoint('player-a', {
			stepIndex: 3, position: 'before_action', snapshotData: checkpoint(3),
		}), true)
		assert.equal(recorder.finish('completed', { winnerIds: ['player-a'] }), true)
		await recorder.flush()

		const events = readEvents(root, 'LOBBY', id)
		assert.deepEqual(events.map((event) => event.sequence), [1, 2, 3, 4])
		assert.deepEqual(events.map((event) => event.type), [
			'PLAY_HAND', 'ENEMY_LOCATION', 'RECORDING_GAP', 'PLAY_HAND',
		])
		assert.equal(events.filter((event) => event.type === 'ENEMY_LOCATION').length, 1)
		assert.equal(events[2].actorId, 'player-a')
		assert.deepEqual(events[2].data, { expectedStep: 2, receivedStep: 3 })

		const manifest = readManifest(root, 'LOBBY', id)
		assert.equal(manifest.formatVersion, MATCH_REPLAY_FORMAT_VERSION)
		assert.equal(manifest.status, 'completed')
		assert.equal(manifest.eventCount, 4)
		assert.equal(manifest.participants.length, 2)
		assert.equal(manifest.checkpoints.length, 3)
		assert.deepEqual(manifest.gaps, [{ actorId: 'player-a', expectedStep: 2, receivedStep: 3 }])
		for (const saved of manifest.checkpoints) {
			assert.equal(JSON.parse(readFileSync(
				join(lobbyDirectory(root, 'LOBBY'), id, saved.path), 'utf8',
			)).step, saved.actorStep)
		}

		const nextId = start(recorder)
		assert.ok(nextId)
		assert.notEqual(nextId, id)
		recorder.finish('abandoned')
		await recorder.flush()
		assert.equal(existsSync(join(lobbyDirectory(root, 'LOBBY'), id)), false)
	} finally {
		await recorder.flush()
		rmSync(root, { recursive: true, force: true })
	}
})

test('match journaling rejects malformed data and spectator checkpoints without breaking recording', async () => {
	const root = join(process.cwd(), 'tests', '.tmp-match-replays', randomUUID())
	const recorder = new MatchReplayRecorder(root)
	try {
		const host = createRecordedClient()
		const spectator = createRecordedClient()
		const lobby = new Lobby(host, 'coop', 'coop', undefined, recorder)
		lobby.attachFreshClient(spectator)
		host.isInMatch = true
		spectator.isInMatch = true
		spectator.isSpectator = true
		const id = lobby.startMatchReplay()
		assert.ok(id)

		assert.equal(recorder.appendPlayerAction(host.id, { stepIndex: 1, actionData: action(2) }), false)
		assert.equal(recorder.appendPlayerAction(spectator.id, {
			stepIndex: 1, actionData: action(1),
		}), false)
		matchReplayCheckpointAction({ stepIndex: 0, position: 'initial', snapshotData: checkpoint(0) }, spectator)
		assert.equal(recorder.captureCheckpoint(host.id, {
			stepIndex: 0, position: 'initial', snapshotData: 'not-json',
		}), false)
		assert.equal(recorder.captureCheckpoint(host.id, {
			stepIndex: 1, position: 'before_action', snapshotData: checkpoint(2),
		}), false)
		assert.equal(recorder.captureCheckpoint(host.id, {
			stepIndex: 0, position: 'initial', snapshotData: checkpoint(0),
		}), true)
		assert.equal(recorder.appendPlayerAction(host.id, { stepIndex: 1, actionData: action(1) }), true)
		lobby.matchReplay.finish('completed')
		await lobby.matchReplay.flush()

		const manifest = readManifest(root, lobby.code, id)
		assert.equal(manifest.status, 'completed')
		assert.equal(manifest.eventCount, 1)
		assert.equal(manifest.checkpoints.length, 1)
		assert.equal(manifest.checkpoints[0].actorId, host.id)
	} finally {
		await recorder.flush()
		rmSync(root, { recursive: true, force: true })
	}
})

test('match journaling accepts v2 action envelopes, settlement markers, post-START_RUN initial checkpoints, and deduplicates server events', async () => {
	const root = join(process.cwd(), 'tests', '.tmp-match-replays-v2', randomUUID())
	const recorder = new MatchReplayRecorder(root)
	try {
		const id = start(recorder)
		assert.ok(id)

		assert.equal(recorder.appendPlayerAction('player-a', { stepIndex: 1, actionData: actionV2(1, 'START_RUN', { seed: 'SEED' }) }), true)
		assert.equal(recorder.appendPlayerAction('player-a', { stepIndex: 1, actionData: settledV2(1, 'START_RUN') }), true)
		assert.equal(recorder.captureCheckpoint('player-a', {
			stepIndex: 1, position: 'initial', snapshotData: checkpoint(1),
		}), true)
		assert.equal(recorder.appendPlayerAction('player-a', { stepIndex: 2, actionData: actionV2(2, 'TEAM_HAND_LEVEL_SYNC', { hand: 'Pair', level: '2' }) }), true)
		assert.equal(recorder.appendPlayerAction('player-a', { stepIndex: 3, actionData: actionV2(3, 'CASH_OUT', {}) }), true)
		assert.equal(recorder.captureCheckpoint('player-a', {
			stepIndex: 3, position: 'after_action', snapshotData: checkpoint(3),
		}), true)
		assert.equal(recorder.finish('completed'), true)
		await recorder.flush()

		const events = readEvents(root, 'LOBBY', id)
		assert.deepEqual(events.map((event) => event.type), ['START_RUN', 'CASH_OUT'])
		assert.deepEqual(events.map((event) => event.matchSeq), [1, 3])
		const manifest = readManifest(root, 'LOBBY', id)
		assert.equal(manifest.checkpoints.length, 2)
		assert.equal(manifest.checkpoints[0].position, 'initial')
		assert.equal(manifest.checkpoints[0].actorStep, 1)
		assert.equal(manifest.checkpoints[1].position, 'after_action')
		assert.equal(manifest.checkpoints[1].actorStep, 3)
	} finally {
		await recorder.flush()
		rmSync(root, { recursive: true, force: true })
	}
})
