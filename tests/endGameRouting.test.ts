import assert from 'node:assert/strict'
import test from 'node:test'
import {
	getNemesisDeckAction,
	receiveNemesisDeckAction,
} from '../src/endGame/deck.js'
import {
	getEndGameJokersAction,
	receiveEndGameJokersAction,
} from '../src/endGame/jokers.js'
import {
	getEndGameSummaryAction,
	receiveEndGameSummaryAction,
} from '../src/endGame/summary.js'
import { startGameAction } from '../src/gameFlowHandlers.js'
import {
	createLobbyMatch,
	createRecordedClient,
	assertSinglePayloadEquals,
	assertNoSent,
	type RecordedClient,
} from './helpers.js'

type SnapshotRoutingCase = {
	name: string
	requestAction: string
	responseAction: string
	snapshotField: 'jokers' | 'deck' | 'summary'
	responseField: 'keys' | 'cards' | 'summary'
	snapshotValue: string
	request: (
		targetPlayerId: string | undefined,
		client: RecordedClient,
		options?: { fresh?: boolean },
	) => void
	receive: (
		args: {
			snapshot: string
			sourcePlayerId?: string
			requesterPlayerId?: string
		},
		client: RecordedClient,
	) => void
}

const SNAPSHOT_CASES: readonly SnapshotRoutingCase[] = [
	{
		name: 'end-game jokers',
		requestAction: 'getEndGameJokers',
		responseAction: 'receiveEndGameJokers',
		snapshotField: 'jokers',
		responseField: 'keys',
		snapshotValue: 'encoded-jokers',
		request: (targetPlayerId, client) => {
			getEndGameJokersAction({ targetPlayerId }, client)
		},
		receive: ({ snapshot, sourcePlayerId, requesterPlayerId }, client) => {
			receiveEndGameJokersAction(
				{
					keys: snapshot,
					sourcePlayerId,
					requesterPlayerId,
				},
				client,
			)
		},
	},
	{
		name: 'nemesis deck',
		requestAction: 'getNemesisDeck',
		responseAction: 'receiveNemesisDeck',
		snapshotField: 'deck',
		responseField: 'cards',
		snapshotValue: 'encoded-deck',
		request: (targetPlayerId, client) => {
			getNemesisDeckAction({ targetPlayerId }, client)
		},
		receive: ({ snapshot, sourcePlayerId, requesterPlayerId }, client) => {
			receiveNemesisDeckAction(
				{
					cards: snapshot,
					sourcePlayerId,
					requesterPlayerId,
				},
				client,
			)
		},
	},
	{
		name: 'end-game summary',
		requestAction: 'getEndGameSummary',
		responseAction: 'receiveEndGameSummary',
		snapshotField: 'summary',
		responseField: 'summary',
		snapshotValue: 'encoded-summary',
		request: (targetPlayerId, client, options) => {
			getEndGameSummaryAction({ targetPlayerId, fresh: options?.fresh }, client)
		},
		receive: ({ snapshot, sourcePlayerId, requesterPlayerId }, client) => {
			receiveEndGameSummaryAction(
				{
					summary: snapshot,
					sourcePlayerId,
					requesterPlayerId,
				},
				client,
			)
		},
	},
]

for (const routingCase of SNAPSHOT_CASES) {
	test(`${routingCase.name} request relays to explicit target when cache is empty`, () => {
		const { sender, target, outsider } = createLobbyMatch()

		routingCase.request(target.id, sender)

		assertSinglePayloadEquals(target, routingCase.requestAction, {
			requesterPlayerId: sender.id,
		})
		assertNoSent(sender, outsider)
	})

	test(`${routingCase.name} request broadcasts to active enemies when no target is supplied`, () => {
		const { sender, target, outsider } = createLobbyMatch()

		routingCase.request(undefined, sender)

		assertSinglePayloadEquals(target, routingCase.requestAction, {
			requesterPlayerId: sender.id,
		})
		assertSinglePayloadEquals(outsider, routingCase.requestAction, {
			requesterPlayerId: sender.id,
		})
		assertNoSent(sender)
	})

	test(`${routingCase.name} request returns cached snapshot without relaying to target`, () => {
		const { lobby, sender, target } = createLobbyMatch()
		lobby.storeEndGameSnapshot(target.id, {
			[routingCase.snapshotField]: routingCase.snapshotValue,
		})

		routingCase.request(target.id, sender)

		assertSinglePayloadEquals(sender, routingCase.responseAction, {
			[routingCase.responseField]: routingCase.snapshotValue,
			sourcePlayerId: target.id,
		})
		assertNoSent(target)
	})

	if (routingCase.snapshotField === 'summary') {
		test(`${routingCase.name} fresh request returns cache and still relays to target`, () => {
			const { lobby, sender, target } = createLobbyMatch()
			lobby.storeEndGameSnapshot(target.id, {
				[routingCase.snapshotField]: routingCase.snapshotValue,
			})

			routingCase.request(target.id, sender, { fresh: true })

			assertSinglePayloadEquals(sender, routingCase.responseAction, {
				[routingCase.responseField]: routingCase.snapshotValue,
				sourcePlayerId: target.id,
			})
			assertSinglePayloadEquals(target, routingCase.requestAction, {
				requesterPlayerId: sender.id,
			})
		})
	}

	test(`${routingCase.name} request can return cached snapshot for disconnected target ids`, () => {
		const { lobby, sender, target } = createLobbyMatch()
		const disconnectedTargetId = 'disconnected-target'
		lobby.storeEndGameSnapshot(disconnectedTargetId, {
			[routingCase.snapshotField]: routingCase.snapshotValue,
		})

		routingCase.request(disconnectedTargetId, sender)

		assertSinglePayloadEquals(sender, routingCase.responseAction, {
			[routingCase.responseField]: routingCase.snapshotValue,
			sourcePlayerId: disconnectedTargetId,
		})
		assertNoSent(target)
	})

	test(`${routingCase.name} request to missing uncached target is blocked without forwarding`, () => {
		const { sender, target, outsider } = createLobbyMatch()

		routingCase.request('missing-target', sender)

		assertNoSent(sender, target, outsider)
	})

	test(`${routingCase.name} request without lobby is ignored without outbound traffic`, () => {
		const client = createRecordedClient()

		routingCase.request('missing-target', client)

		assertNoSent(client)
	})

	test(`${routingCase.name} response stores under real client id and forwards to requester`, () => {
		const { lobby, sender, target } = createLobbyMatch()

		routingCase.receive(
			{
				snapshot: routingCase.snapshotValue,
				sourcePlayerId: 'forged-source',
				requesterPlayerId: sender.id,
			},
			target,
		)

		assert.deepEqual(lobby.getEndGameSnapshot(target.id), {
			[routingCase.snapshotField]: routingCase.snapshotValue,
		})
		assert.equal(lobby.getEndGameSnapshot('forged-source'), undefined)
		assertSinglePayloadEquals(sender, routingCase.responseAction, {
			[routingCase.responseField]: routingCase.snapshotValue,
			sourcePlayerId: target.id,
		})
		assertNoSent(target)
	})

	test(`${routingCase.name} response with stale requester still stores authoritative snapshot`, () => {
		const { lobby, target } = createLobbyMatch()

		routingCase.receive(
			{
				snapshot: routingCase.snapshotValue,
				requesterPlayerId: 'missing-requester',
			},
			target,
		)

		assert.deepEqual(lobby.getEndGameSnapshot(target.id), {
			[routingCase.snapshotField]: routingCase.snapshotValue,
		})
		assertNoSent(target)
	})

	test(`${routingCase.name} response without requester stores and broadcasts final snapshot`, () => {
		const { lobby, sender, target, outsider } = createLobbyMatch()

		routingCase.receive({ snapshot: routingCase.snapshotValue }, target)

		assert.deepEqual(lobby.getEndGameSnapshot(target.id), {
			[routingCase.snapshotField]: routingCase.snapshotValue,
		})
		assertSinglePayloadEquals(sender, routingCase.responseAction, {
			[routingCase.responseField]: routingCase.snapshotValue,
			sourcePlayerId: target.id,
		})
		assertSinglePayloadEquals(outsider, routingCase.responseAction, {
			[routingCase.responseField]: routingCase.snapshotValue,
			sourcePlayerId: target.id,
		})
		assertNoSent(target)
	})

	test(`${routingCase.name} response without lobby is ignored without outbound traffic`, () => {
		const client = createRecordedClient()

		routingCase.receive({ snapshot: routingCase.snapshotValue }, client)

		assertNoSent(client)
	})
}

test('end-game snapshots keep joker, deck, and summary payloads for the same player', () => {
	const { lobby, sender, target } = createLobbyMatch()

	receiveEndGameJokersAction(
		{
			keys: 'encoded-jokers',
			requesterPlayerId: sender.id,
		},
		target,
	)
	receiveNemesisDeckAction(
		{
			cards: 'encoded-deck',
			requesterPlayerId: sender.id,
		},
		target,
	)
	receiveEndGameSummaryAction(
		{
			summary: 'encoded-summary',
			requesterPlayerId: sender.id,
		},
		target,
	)

	assert.deepEqual(lobby.getEndGameSnapshot(target.id), {
		jokers: 'encoded-jokers',
		deck: 'encoded-deck',
		summary: 'encoded-summary',
	})
})

test('starting a new match clears stale end-game snapshots', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	lobby.storeEndGameSnapshot(target.id, {
		jokers: 'old-jokers',
		deck: 'old-deck',
		summary: 'old-summary',
	})

	startGameAction(sender)

	assert.equal(lobby.getEndGameSnapshot(target.id), undefined)
})

test('spectator and eliminated clients query active participants cleanly while skipping spectators', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch()
	const spectator = createRecordedClient()
	const spectatorTwo = createRecordedClient()
	lobby.attachFreshClient(spectator)
	lobby.attachFreshClient(spectatorTwo)
	spectator.isSpectator = true
	spectator.role = 'spectator'
	spectator.isInMatch = false
	spectatorTwo.isSpectator = true
	spectatorTwo.role = 'spectator'
	spectatorTwo.isInMatch = false
	// Eliminated player no longer in active match while lobby is still running
	sender.isInMatch = false

	getEndGameSummaryAction({}, spectator)
	assertSinglePayloadEquals(target, 'getEndGameSummary', {
		requesterPlayerId: spectator.id,
	})
	assertSinglePayloadEquals(outsider, 'getEndGameSummary', {
		requesterPlayerId: spectator.id,
	})
	assertNoSent(spectator, spectatorTwo)

	getEndGameJokersAction({ targetPlayerId: spectatorTwo.id }, spectator)
	assertNoSent(spectatorTwo)

	getEndGameJokersAction({}, sender)
	assertSinglePayloadEquals(target, 'getEndGameJokers', {
		requesterPlayerId: sender.id,
	})
	assertSinglePayloadEquals(outsider, 'getEndGameJokers', {
		requesterPlayerId: sender.id,
	})

	lobby.isInGame = false
	getNemesisDeckAction({}, target)
	assertSinglePayloadEquals(sender, 'getNemesisDeck', {
		requesterPlayerId: target.id,
	})
	assertSinglePayloadEquals(outsider, 'getNemesisDeck', {
		requesterPlayerId: target.id,
	})
	assertNoSent(spectator, spectatorTwo)
})
