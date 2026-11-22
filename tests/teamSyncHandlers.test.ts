import assert from 'node:assert/strict'
import test from 'node:test'
import {
	MAX_HAND_KEY_LENGTH,
	MAX_TEAM_CARD_DATA_LENGTH,
	MAX_TEAM_CARD_KEY_LENGTH,
} from '../src/protocol/v2/serverRoutes/limits.js'
import {
	syncTeamDeckForClient,
	syncTeamHandLevelsForClient,
	teamCardSyncAction,
	teamHandLevelSyncAction,
} from '../src/teamCardSyncHandlers.js'
import { GLOBAL_COOP_SYNC_GROUP_ID } from '../src/sharedSyncGroups.js'
import {
	assertClientProtocolActionHandled,
	assertClientProtocolPayloadRejected,
	assertEnvelopeCountByAction,
	assertNoEnvelopeByAction,
	assertPayloadAtEquals,
	assertSinglePayloadEquals,
	clearSent,
	createLobbyMatch,
} from './helpers.js'

test('teamCardSyncAction stores shared deck state and forwards to active match players', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch()
	sender.username = 'Sender'

	teamCardSyncAction(
		{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
		sender,
	)

	assert.equal(
		lobby.teamState.getDeck(1)?.get('card-1'),
		'encoded-card',
	)
	assert.equal(lobby.teamState.getDeck(2), undefined)
	assertSinglePayloadEquals(target, 'teamCard', {
		playerId: sender.id,
		username: 'Sender',
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})
	assertNoEnvelopeByAction(sender, 'teamCard')
	assertNoEnvelopeByAction(outsider, 'teamCard')
})

test('teamCardSyncAction and hand levels use one shared group for co-op lobbies', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop')
	lobby.gameMode = 'coop'
	lobby.options.team_card_sync = true
	lobby.options.team_hand_level_sync = true
	sender.username = 'Sender'

	teamCardSyncAction(
		{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
		sender,
	)

	assert.equal(
		lobby.teamState.getDeck(GLOBAL_COOP_SYNC_GROUP_ID)?.get('card-1'),
		'encoded-card',
	)
	assertSinglePayloadEquals(target, 'teamCard', {
		playerId: sender.id,
		username: 'Sender',
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})
	assertSinglePayloadEquals(outsider, 'teamCard', {
		playerId: sender.id,
		username: 'Sender',
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})

	clearSent(target)
	syncTeamDeckForClient(target)

	assertSinglePayloadEquals(target, 'teamCard', {
		playerId: 'SERVER',
		username: 'SERVER',
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})

	clearSent(target, outsider)
	teamHandLevelSyncAction({ hand: 'Flush', level: '2' }, sender)

	assert.equal(
		lobby.teamState
			.getHandLevels(GLOBAL_COOP_SYNC_GROUP_ID)
			?.get('Flush'),
		'2',
	)
	assertSinglePayloadEquals(target, 'teamHandLevel', {
		playerId: sender.id,
		username: 'Sender',
		hand: 'Flush',
		level: '2',
	})
	assertSinglePayloadEquals(outsider, 'teamHandLevel', {
		playerId: sender.id,
		username: 'Sender',
		hand: 'Flush',
		level: '2',
	})

	clearSent(target)
	syncTeamHandLevelsForClient(target)

	assertSinglePayloadEquals(target, 'teamHandLevel', {
		playerId: 'SERVER',
		username: 'SERVER',
		hand: 'Flush',
		level: '2',
	})
})

test('teamCardSyncAction records removed cards and replays cached deck state', () => {
	const { lobby, sender, target } = createLobbyMatch()

	teamCardSyncAction(
		{ cardKey: 'removed-card', actionType: 'removed' },
		sender,
	)

	assert.equal(
		lobby.teamState.getDeck(1)?.get('removed-card'),
		null,
	)
	assertSinglePayloadEquals(target, 'teamCard', {
		playerId: sender.id,
		username: sender.username,
		cardKey: 'removed-card',
		actionType: 'removed',
		cardData: undefined,
	})

	const rejoiningClient = target
	clearSent(rejoiningClient)
	syncTeamDeckForClient(rejoiningClient)

	assertSinglePayloadEquals(rejoiningClient, 'teamCard', {
		playerId: 'SERVER',
		username: 'SERVER',
		cardKey: 'removed-card',
		actionType: 'removed',
		cardData: undefined,
	})
})

test('teamCardSyncAction does not revive removed card ids from stale syncs', () => {
	const { lobby, sender, target } = createLobbyMatch()

	teamCardSyncAction(
		{ cardKey: 'removed-card', actionType: 'removed' },
		sender,
	)
	clearSent(target)

	teamCardSyncAction(
		{
			cardKey: 'removed-card',
			actionType: 'sync',
			cardData: 'late-card-state',
		},
		sender,
	)

	assert.equal(
		lobby.teamState.getDeck(1)?.get('removed-card'),
		null,
	)
	assertNoEnvelopeByAction(target, 'teamCard')
})

test('teamCardSyncAction relays shared deck state in non-teams lobbies', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('ffa')
	lobby.options.team_card_sync = true

	teamCardSyncAction(
		{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
		sender,
	)

	assert.equal(
		lobby.teamState
			.getDeck(GLOBAL_COOP_SYNC_GROUP_ID)
			?.get('card-1'),
		'encoded-card',
	)
	assertSinglePayloadEquals(target, 'teamCard', {
		playerId: sender.id,
		username: sender.username,
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})
	assertSinglePayloadEquals(outsider, 'teamCard', {
		playerId: sender.id,
		username: sender.username,
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})
})

test('teamCardSyncAction ignores invalid runtime contexts and sync payloads', async (t) => {
	await t.test('not in game lobby', () => {
		const { lobby, sender, target } = createLobbyMatch('teams', false)

		teamCardSyncAction(
			{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
			sender,
		)

		assert.equal(lobby.teamState.getDeck(GLOBAL_COOP_SYNC_GROUP_ID), undefined)
		assertNoEnvelopeByAction(target, 'teamCard')
	})

	await t.test('sender not in match', () => {
		const { lobby, sender, target } = createLobbyMatch()
		sender.isInMatch = false

		teamCardSyncAction(
			{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
			sender,
		)

		assert.equal(lobby.teamState.getDeck(GLOBAL_COOP_SYNC_GROUP_ID), undefined)
		assertNoEnvelopeByAction(target, 'teamCard')
	})

	await t.test('sync action without card data', () => {
		const { lobby, sender, target } = createLobbyMatch()

		teamCardSyncAction({ cardKey: 'card-1', actionType: 'sync' }, sender)

		assert.equal(
			lobby.teamState.getDeck(1)?.get('card-1'),
			undefined,
		)
		assertNoEnvelopeByAction(target, 'teamCard')
	})
})

test('team sync lobby options disable relays and cached replay', () => {
	const { lobby, sender, target } = createLobbyMatch()

	lobby.options.team_card_sync = false
	teamCardSyncAction(
		{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
		sender,
	)
	assert.equal(lobby.teamState.getDeck(GLOBAL_COOP_SYNC_GROUP_ID), undefined)
	assertNoEnvelopeByAction(target, 'teamCard')

	lobby.teamState.ensureDeck(1).set('cached-card', 'encoded-card')
	syncTeamDeckForClient(target)
	assertNoEnvelopeByAction(target, 'teamCard')

	lobby.options.team_hand_level_sync = false
	teamHandLevelSyncAction({ hand: 'Flush', level: '2' }, sender)
	assert.equal(lobby.teamState.getHandLevels(1), undefined)
	assertNoEnvelopeByAction(target, 'teamHandLevel')

	lobby.teamState.ensureHandLevels(1).set('Straight', '3')
	syncTeamHandLevelsForClient(target)
	assertNoEnvelopeByAction(target, 'teamHandLevel')
})

test('teamHandLevelSyncAction stores latest reported hand levels and replays cached levels', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch()
	sender.username = 'Sender'

	teamHandLevelSyncAction({ hand: 'Flush', level: '2' }, sender)
	teamHandLevelSyncAction({ hand: 'Flush', level: '1' }, sender)
	teamHandLevelSyncAction({ hand: 'Flush', level: '-2' }, sender)
	teamHandLevelSyncAction({ hand: 'Flush', level: '-2' }, sender)
	teamHandLevelSyncAction({ hand: '', level: '9' }, sender)
	teamHandLevelSyncAction({ hand: 'Straight', level: '0' }, sender)

	assert.equal(lobby.teamState.getHandLevels(1)?.get('Flush'), '-2')
	assert.equal(lobby.teamState.getHandLevels(1)?.get('Straight'), '0')
	assertEnvelopeCountByAction(target, 'teamHandLevel', 4)
	assertNoEnvelopeByAction(outsider, 'teamHandLevel')
	assertPayloadAtEquals(target, 'teamHandLevel', 1, {
		playerId: sender.id,
		username: 'Sender',
		hand: 'Flush',
		level: '1',
	})
	assertPayloadAtEquals(target, 'teamHandLevel', 2, {
		playerId: sender.id,
		username: 'Sender',
		hand: 'Flush',
		level: '-2',
	})

	clearSent(target)
	syncTeamHandLevelsForClient(target)

	assertEnvelopeCountByAction(target, 'teamHandLevel', 2)
	assertPayloadAtEquals(target, 'teamHandLevel', 0, {
		playerId: 'SERVER',
		username: 'SERVER',
		hand: 'Flush',
		level: '-2',
	})
	assertPayloadAtEquals(target, 'teamHandLevel', 1, {
		playerId: 'SERVER',
		username: 'SERVER',
		hand: 'Straight',
		level: '0',
	})
})

test('protocol v2 teamCard route rejects malformed payloads and accepts valid syncs', () => {
	const { lobby, sender, target } = createLobbyMatch()

	assertClientProtocolPayloadRejected(
		'teamCardSync',
		{ cardKey: 'card-1', actionType: 'sync' },
		sender,
	)

	assert.equal(lobby.teamState.getDeck(GLOBAL_COOP_SYNC_GROUP_ID), undefined)
	assertNoEnvelopeByAction(target, 'teamCard')

	assertClientProtocolActionHandled(
		'teamCardSync',
		{ cardKey: 'card-1', actionType: 'sync', cardData: 'encoded-card' },
		sender,
	)

	assert.equal(
		lobby.teamState.getDeck(1)?.get('card-1'),
		'encoded-card',
	)
	assertSinglePayloadEquals(target, 'teamCard', {
		playerId: sender.id,
		username: sender.username,
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	})
})

test('protocol v2 teamCard route rejects oversized card keys and payloads', () => {
	for (const payload of [
		{
			cardKey: 'k'.repeat(MAX_TEAM_CARD_KEY_LENGTH + 1),
			actionType: 'sync',
			cardData: 'encoded-card',
		},
		{
			cardKey: 'card-1',
			actionType: 'sync',
			cardData: 'x'.repeat(MAX_TEAM_CARD_DATA_LENGTH + 1),
		},
	]) {
		const { lobby, sender, target } = createLobbyMatch()

		assertClientProtocolPayloadRejected(
			'teamCardSync',
			payload,
			sender,
		)

		assert.equal(lobby.teamState.getDeck(GLOBAL_COOP_SYNC_GROUP_ID), undefined)
		assertNoEnvelopeByAction(target, 'teamCard')
	}
})

test('protocol v2 teamHandLevel route rejects malformed payloads and accepts serialized reported levels', () => {
	const { lobby, sender, target } = createLobbyMatch()

	assertClientProtocolPayloadRejected(
		'teamHandLevelSync',
		{ hand: 'Flush', level: 0 },
		sender,
	)

	assert.equal(lobby.teamState.getHandLevels(1), undefined)
	assertNoEnvelopeByAction(target, 'teamHandLevel')

	assertClientProtocolActionHandled(
		'teamHandLevelSync',
		{ hand: 'Flush', level: '-3.8' },
		sender,
	)

	assert.equal(lobby.teamState.getHandLevels(1)?.get('Flush'), '-3.8')
	assertSinglePayloadEquals(target, 'teamHandLevel', {
		playerId: sender.id,
		username: sender.username,
		hand: 'Flush',
		level: '-3.8',
	})
})

test('protocol v2 teamHandLevel route rejects oversized hand keys', () => {
	const { lobby, sender, target } = createLobbyMatch()

	assertClientProtocolPayloadRejected(
		'teamHandLevelSync',
		{ hand: 'h'.repeat(MAX_HAND_KEY_LENGTH + 1), level: '3' },
		sender,
	)

	assert.equal(lobby.teamState.getHandLevels(1), undefined)
	assertNoEnvelopeByAction(target, 'teamHandLevel')
})
