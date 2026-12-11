import test from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import Lobby from '../src/Lobby.js'
import { MatchReplayRecorder } from '../src/matchReplayRecorder.js'
import {
	spectatorActionStreamAction,
	spectatorProvideSnapshotAction,
	spectatorRequestSnapshotAction,
	spectatorSetRoleAction,
	spectatorWatchTargetAction,
} from '../src/spectatorHandlers.js'
import { moddedAction } from '../src/headToHeadHandlers.js'
import { finalizeMatchResults } from '../src/matchGameOver.js'
import { buildSavedGameState } from '../src/lobbyReconnect/savedState.js'
import { restoreSavedGameState } from '../src/lobbyReconnect/savedState.js'
import { leaveLobbyClient } from '../src/lobbyDeparture.js'
import { removeLobbyByCode } from '../src/lobbyRegistry.js'
import {
	assertEnvelopeCountByAction,
	assertNoEnvelopeByAction,
	assertNoSent,
	assertSinglePayloadIncludes,
	clearSent,
	createRecordedClient,
	getEnvelopesByAction,
} from './helpers.js'

type RecordedClient = ReturnType<typeof createRecordedClient>

const createSpectatorMatch = () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	const spectator = createRecordedClient()
	const lobby = new Lobby(host, 'attrition', 'ffa')
	lobby.attachFreshClient(guest)
	lobby.attachFreshClient(spectator)

	lobby.isInGame = true
	host.isInMatch = true
	guest.isInMatch = true
	spectator.role = 'spectator'
	spectator.isSpectator = true

	lobby.matchStartConfig = {
		seed: 'SEED123',
		stake: 1,
		back: 'Red Deck',
		challenge: '',
		sleeve: 'sleeve_casl_none',
		cocktail: '',
	}

	clearSent(host, guest, spectator)
	return { lobby, host, guest, spectator }
}

test('spectatorSetRole makes a player a spectator and broadcasts the update', () => {
	const lobby = new Lobby(createRecordedClient(), 'attrition', 'ffa')
	const client = createRecordedClient()
	lobby.attachFreshClient(client)
	client.isReadyLobby = true
	clearSent(client, ...lobby.getPlayers())

	spectatorSetRoleAction({ role: 'spectator' }, client)

	if (!client.isSpectator || client.role !== 'spectator') {
		throw new Error('client should be marked as spectator')
	}
	if (client.isReadyLobby) {
		throw new Error('spectator should be unreadied')
	}
	for (const player of lobby.getPlayers()) {
		const envelopes = getEnvelopesByAction(player, 'playerUpdated')
		if (envelopes.length !== 1) {
			throw new Error('expected exactly one playerUpdated broadcast')
		}
		if (envelopes[0]?.payload.player?.id !== client.id) {
			throw new Error('playerUpdated broadcast should describe the role changer')
		}
	}
})

test('spectatorSetRole is rejected while a match is in progress', () => {
	const lobby = new Lobby(createRecordedClient(), 'attrition', 'ffa')
	const client = createRecordedClient()
	lobby.attachFreshClient(client)
	lobby.isInGame = true
	client.isInMatch = true
	clearSent(client)

	spectatorSetRoleAction({ role: 'spectator' }, client)

	if (client.isSpectator) {
		throw new Error('role change must be ignored mid-match')
	}
	assertNoSent(client)
})

test('spectatorSetRole allows an eliminated player to become a spectator during an active match', () => {
	const host = createRecordedClient()
	const client = createRecordedClient()
	const lobby = new Lobby(host, 'attrition', 'ffa')
	lobby.attachFreshClient(client)
	lobby.isInGame = true
	host.isInMatch = true
	client.isInMatch = false
	client.lives = 0
	clearSent(client, host)

	spectatorSetRoleAction({ role: 'spectator' }, client)

	if (!client.isSpectator || client.role !== 'spectator') {
		throw new Error('eliminated client should become a spectator')
	}
	const envelopes = getEnvelopesByAction(host, 'playerUpdated')
	if (envelopes.length !== 1 || envelopes[0]?.payload.player?.role !== 'spectator') {
		throw new Error('expected playerUpdated broadcast with spectator role')
	}

	// Watching an alive player now requests snapshot and sends history
	spectatorWatchTargetAction({ targetPlayerId: host.id }, client)
	if (lobby.spectatorTargets.get(client.id) !== host.id) {
		throw new Error('eliminated spectator should watch host')
	}
	assertSinglePayloadIncludes(host, 'spectatorRequestSnapshot', {
		spectatorPlayerId: client.id,
	})
})

test('spectatorSetRole back to player removes spectator bookkeeping', () => {
	const { lobby, host, spectator } = createSpectatorMatch()
	lobby.spectatorTargets.set(spectator.id, host.id)
	// Role changes are only allowed between matches.
	lobby.isInGame = false

	spectatorSetRoleAction({ role: 'player' }, spectator)

	if (spectator.isSpectator) {
		throw new Error('client should be a player again')
	}
	if (lobby.spectatorTargets.has(spectator.id)) {
		throw new Error('watch mapping should be removed')
	}
})

test('spectatorWatchTarget requires the sender to be a spectator', () => {
	const { lobby, host, guest } = createSpectatorMatch()

	spectatorWatchTargetAction({ targetPlayerId: guest.id }, host)

	if (lobby.spectatorTargets.has(host.id)) {
		throw new Error('players must not register watch targets')
	}
	assertNoSent(host, guest)
})

test('spectatorWatchTarget validates the target and drops stale mappings', () => {
	const { lobby, host, spectator } = createSpectatorMatch()
	lobby.spectatorTargets.set(spectator.id, host.id)

	spectatorWatchTargetAction({ targetPlayerId: 'missing-player' }, spectator)

	if (lobby.spectatorTargets.has(spectator.id)) {
		throw new Error('stale watch mapping should be dropped')
	}
	assertNoSent(spectator)
})

test('spectatorWatchTarget sends snapshot request and history for a valid target', () => {
	const { lobby, host, spectator } = createSpectatorMatch()

	spectatorWatchTargetAction({ targetPlayerId: host.id }, spectator)

	if (lobby.spectatorTargets.get(spectator.id) !== host.id) {
		throw new Error('watch mapping should be recorded')
	}
	assertSinglePayloadIncludes(host, 'spectatorRequestSnapshot', {
		spectatorPlayerId: spectator.id,
	})
	assertSinglePayloadIncludes(spectator, 'spectatorHistory', {
		targetPlayerId: host.id,
		seed: 'SEED123',
	})
	assertEnvelopeCountByAction(spectator, 'spectatorHistory', 1)
})

test('spectatorRequestSnapshot only works for the watched target', () => {
	const { lobby, host, guest, spectator } = createSpectatorMatch()
	lobby.spectatorTargets.set(spectator.id, host.id)
	clearSent(host, guest, spectator)

	spectatorRequestSnapshotAction({ targetPlayerId: guest.id }, spectator)
	assertNoSent(guest, spectator)

	spectatorRequestSnapshotAction({ targetPlayerId: host.id }, spectator)
	assertSinglePayloadIncludes(host, 'spectatorRequestSnapshot', {
		spectatorPlayerId: spectator.id,
	})
})

test('spectatorRequestSnapshot is rate limited per spectator', () => {
	const { lobby, host, spectator } = createSpectatorMatch()
	lobby.spectatorTargets.set(spectator.id, host.id)

	spectatorRequestSnapshotAction({ targetPlayerId: host.id }, spectator)
	assertSinglePayloadIncludes(host, 'spectatorRequestSnapshot', {
		spectatorPlayerId: spectator.id,
	})

	clearSent(host, spectator)
	spectatorRequestSnapshotAction({ targetPlayerId: host.id }, spectator)
	assertNoSent(host)

	// After the cooldown window passes, requests relay again.
	lobby.spectatorSnapshotRequestAt.set(spectator.id, Date.now() - 2000)
	spectatorRequestSnapshotAction({ targetPlayerId: host.id }, spectator)
	assertSinglePayloadIncludes(host, 'spectatorRequestSnapshot', {
		spectatorPlayerId: spectator.id,
	})
})

test('spectatorProvideSnapshot requires the provider to be the watched target', () => {
	const { lobby, host, guest, spectator } = createSpectatorMatch()
	lobby.spectatorTargets.set(spectator.id, host.id)
	clearSent(host, guest, spectator)

	spectatorProvideSnapshotAction(
		{
			spectatorPlayerId: spectator.id,
			targetPlayerId: guest.id,
			snapshotData: '{"state":"SHOP"}',
		},
		guest,
	)
	assertNoSent(spectator)

	spectatorProvideSnapshotAction(
		{
			spectatorPlayerId: spectator.id,
			targetPlayerId: host.id,
			snapshotData: '{"state":"SHOP"}',
		},
		host,
	)
	assertSinglePayloadIncludes(spectator, 'spectatorReceiveSnapshot', {
		targetPlayerId: host.id,
	})
})

test('spectatorActionStream only accepts active players and relays to their spectators', async () => {
	const root = join(process.cwd(), 'tests', '.tmp-spec-stream', randomUUID())
	const { lobby, host, spectator } = createSpectatorMatch()
	try {
		lobby.matchReplay = new MatchReplayRecorder(root)
		lobby.matchReplay.start({
			lobbyCode: lobby.code,
			gameMode: 'attrition',
			lobbyType: 'ffa',
			options: {},
			matchConfig: null,
			participants: [{ id: host.id, username: 'host', team: null, lives: 2 }],
		})
		lobby.spectatorTargets.set(spectator.id, host.id)
		clearSent(host, spectator)

		spectatorActionStreamAction({ actionData: '{}', stepIndex: 1 }, spectator)
		assertNoSent(spectator)

		const envelope = JSON.stringify({
			format: 'mpe.action_replay',
			formatVersion: 2,
			sequence: 1,
			type: 'PLAY_HAND',
			payload: { cards: [1] },
		})
		spectatorActionStreamAction({ actionData: envelope, stepIndex: 1 }, host)
		assertSinglePayloadIncludes(spectator, 'spectatorActionStream', {
			playerId: host.id,
			stepIndex: 1,
			matchSeq: 1,
		})
		clearSent(spectator)

		// Settlement markers relay to spectators without bumping matchSeq.
		const settlement = JSON.stringify({
			format: 'mpe.action_replay',
			formatVersion: 2,
			sequence: 1,
			type: 'PLAY_HAND',
			settled: true,
		})
		spectatorActionStreamAction({ actionData: settlement, stepIndex: 1 }, host)
		const streamEnvelopes = getEnvelopesByAction(spectator, 'spectatorActionStream')
		if (streamEnvelopes.length !== 1 || streamEnvelopes[0]?.payload.matchSeq !== undefined) {
			throw new Error('settlement marker should relay without allocating a new matchSeq')
		}
		assertNoSent(host)
	} finally {
		await lobby.matchReplay.flush()
		rmSync(root, { recursive: true, force: true })
	}
})

test('spectator role survives a reconnect save/restore roundtrip', () => {
	const spectator = createRecordedClient()
	spectator.role = 'spectator'
	spectator.isSpectator = true

	const saved = buildSavedGameState(spectator)
	const reconnected = createRecordedClient()
	restoreSavedGameState(reconnected, saved)

	if (!reconnected.isSpectator || reconnected.role !== 'spectator') {
		throw new Error('spectator role should be restored on reconnect')
	}
})

test('leaving the lobby removes spectator bookkeeping and watch mappings', () => {
	const { lobby, host, spectator } = createSpectatorMatch()
	lobby.spectatorTargets.set(spectator.id, host.id)

	leaveLobbyClient(lobby, spectator, removeLobbyByCode)

	if (lobby.spectatorTargets.has(spectator.id)) {
		throw new Error('spectator mapping should be removed on leave')
	}
})

const createHeadToHeadWithSpectator = () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	const spectator = createRecordedClient()
	const lobby = new Lobby(host, 'attrition', '1v1')
	lobby.attachFreshClient(guest)
	lobby.attachFreshClient(spectator)
	lobby.isInGame = true
	host.isInMatch = true
	guest.isInMatch = true
	spectator.isSpectator = true
	clearSent(host, guest, spectator)
	return { lobby, host, guest, spectator }
}

test('head-to-head modded relays keep working when a spectator is present', () => {
	const { host, guest, spectator } = createHeadToHeadWithSpectator()

	moddedAction({ modAction: 'test' } as never, host)

	assertEnvelopeCountByAction(guest, 'moddedAction', 1)
	assertNoEnvelopeByAction(spectator, 'moddedAction')
})

test('head-to-head modded relays stop when a player leaves the match', () => {
	const { host, guest } = createHeadToHeadWithSpectator()
	guest.isInMatch = false

	moddedAction({ modAction: 'test' } as never, host)

	assertNoEnvelopeByAction(guest, 'moddedAction')
})

test('match end notifies spectators with matchEnded', () => {
	const { lobby, host, guest, spectator } = createSpectatorMatch()
	const players = [host, guest]

	finalizeMatchResults(lobby, players, { winners: [host], losers: [guest] })

	assertEnvelopeCountByAction(spectator, 'spectatorEnd', 1)
	assertNoEnvelopeByAction(spectator, 'win')
	assertNoEnvelopeByAction(spectator, 'lose')
	assertEnvelopeCountByAction(host, 'win', 1)
})

test('spectatorActionStream stamps a monotone match-wide sequence across seats', async () => {
	const root = join(process.cwd(), 'tests', '.tmp-match-seq', randomUUID())
	const { lobby, host, guest, spectator } = createSpectatorMatch()
	try {
		const watcherB = createRecordedClient()
		lobby.attachFreshClient(watcherB)
		watcherB.role = 'spectator'
		watcherB.isSpectator = true
		lobby.matchReplay = new MatchReplayRecorder(root)
		const recordingId = lobby.matchReplay.start({
			lobbyCode: lobby.code,
			gameMode: 'attrition',
			lobbyType: 'ffa',
			options: {},
			matchConfig: null,
			participants: [
				{ id: host.id, username: 'host', team: null, lives: 2 },
				{ id: guest.id, username: 'guest', team: null, lives: 2 },
			],
		})
		if (!recordingId) throw new Error('recording should start')
		lobby.spectatorTargets.set(spectator.id, host.id)
		lobby.spectatorTargets.set(watcherB.id, guest.id)
		clearSent(host, guest, spectator, watcherB)

		const stream = (client: RecordedClient, step: number) =>
			spectatorActionStreamAction({
				actionData: JSON.stringify({ step, type: 'PLAY_HAND', data: { cards: [1] } }),
				stepIndex: step,
			}, client)

		// Interleave two seats: the stamp must be match-wide, not per-player.
		stream(host, 1)
		stream(guest, 1)
		stream(host, 2)
		stream(guest, 2)
		stream(host, 3)

		const seqsA = getEnvelopesByAction(spectator, 'spectatorActionStream')
			.map((envelope) => envelope.payload.matchSeq)
		const seqsB = getEnvelopesByAction(watcherB, 'spectatorActionStream')
			.map((envelope) => envelope.payload.matchSeq)
		if (JSON.stringify(seqsA) !== JSON.stringify([1, 3, 5])) {
			throw new Error(`host watcher should see stamps 1,3,5 — got ${JSON.stringify(seqsA)}`)
		}
		if (JSON.stringify(seqsB) !== JSON.stringify([2, 4])) {
			throw new Error(`guest watcher should see stamps 2,4 — got ${JSON.stringify(seqsB)}`)
		}

		// The journal carries the identical stamps: one acceptance, one ordering.
		await lobby.matchReplay.flush()
		const lobbyDirectory = join(
			root,
			createHash('sha256').update(lobby.code).digest('hex').slice(0, 20),
		)
		const events = readFileSync(join(lobbyDirectory, recordingId, 'events.jsonl'), 'utf8')
			.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
		if (JSON.stringify(events.map((event) => event.matchSeq)) !== JSON.stringify([1, 2, 3, 4, 5])) {
			throw new Error('journal entries must carry the same matchSeq as the wire relay')
		}
	} finally {
		await lobby.matchReplay.flush()
		rmSync(root, { recursive: true, force: true })
	}
})
