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

test('match journaling orders players, deduplicates retries, and records gaps and checkpoints', () => {
	const root = join(process.cwd(), 'tests', '.tmp-match-replays', randomUUID())
	try {
		const recorder = new MatchReplayRecorder(root)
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
		assert.equal(existsSync(join(lobbyDirectory(root, 'LOBBY'), id)), false)
		recorder.finish('abandoned')
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})

test('match journaling rejects malformed data and spectator checkpoints without breaking recording', () => {
	const root = join(process.cwd(), 'tests', '.tmp-match-replays', randomUUID())
	try {
		const recorder = new MatchReplayRecorder(root)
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

		const manifest = readManifest(root, lobby.code, id)
		assert.equal(manifest.status, 'completed')
		assert.equal(manifest.eventCount, 1)
		assert.equal(manifest.checkpoints.length, 1)
		assert.equal(manifest.checkpoints[0].actorId, host.id)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})
