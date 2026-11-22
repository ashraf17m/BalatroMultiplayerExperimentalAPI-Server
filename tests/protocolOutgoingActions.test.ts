import assert from 'node:assert/strict'
import test from 'node:test'
import type { ActionServerToClient } from '../src/actions.js'
import {
	PROTOCOL_V2_ACTION_ROUTE_ENTRIES,
	findProtocolV2DescriptorForAction,
} from '../src/protocol/v2/routeDescriptors.js'
import type { LegacyOnlyServerAction } from '../src/protocol/v2/serverSend.js'
import { sendServerAction } from '../src/protocol/v2/serverSend.js'
import {
	assertOnlyLegacyActions,
	createRecordedClient,
	getOnlySentProtocolEnvelope,
} from './helpers.js'

const player = {
	id: 'player-1',
	username: 'Alice',
	blindCol: 1,
	nemesisPlayerId: 'player-2',
	location: 'shop',
	modHash: 'mod-hash',
	isCached: false,
	isReadyLobby: true,
	isOwner: true,
	team: 1,
	isTeamLocked: false,
	isInMatch: true,
	isDisconnected: false,
}

const SERVER_ACTION_CASES: readonly ActionServerToClient[] = [
	{ action: 'connected' },
	{ action: 'error', message: 'Something failed' },
	{ action: 'version' },
	{
		action: 'joinedLobby',
		code: 'ABC123',
		type: 'attrition',
		lobbyType: 'teams',
		reconnectToken: 'token-1',
		playerId: 'player-1',
		options: { gamemode: 'attrition', timer: 60, enabled: true, note: null },
		players: [player],
		isHost: true,
		isInGame: false,
	},
	{
		action: 'lobbyList',
		lobbies: [
			{
				code: 'ABC123',
				ownerUsername: 'Alice',
				playerCount: 1,
				maxPlayers: 8,
				gameMode: 'attrition',
				lobbyType: 'teams',
				accessMode: 'public',
				ruleset: 'ruleset_mp_standard_ranked',
				isInGame: false,
			},
		],
	},
	{
		action: 'lobbyJoinRequestReceived',
		request: {
			requestId: 'request-1',
			playerId: 'player-2',
			username: 'Bob',
			blindCol: 2,
			modHash: 'mod-hash',
			isCached: false,
			expiresAt: 1_700_000_010_000,
			expiresInMs: 10_000,
		},
	},
	{
		action: 'lobbyJoinRequestPending',
		code: 'ABC123',
		requestId: 'request-1',
		expiresAt: 1_700_000_010_000,
		expiresInMs: 10_000,
	},
	{
		action: 'lobbyJoinRequestRejected',
		code: 'ABC123',
		message: 'Join request denied.',
		requestId: 'request-1',
		reason: 'denied',
	},
	{
		action: 'lobbyJoinRequestClosed',
		code: 'ABC123',
		requestId: 'request-1',
		reason: 'expired',
	},
	{
		action: 'rejoinedLobby',
		code: 'ABC123',
		type: 'attrition',
		lobbyType: 'teams',
		reconnectToken: 'token-1',
		playerId: 'player-1',
		options: { gamemode: 'attrition' },
		players: [player],
		isHost: true,
		isInGame: true,
	},
	{
		action: 'lobbyInfo',
		lobbyType: 'teams',
		players: [player],
		isHost: true,
		isInGame: true,
	},
	{ action: 'lobbyOptions', options: { gamemode: 'attrition', timer: 60 } },
	{ action: 'lobbyPlayerJoined', player },
	{ action: 'lobbyPlayerUpdated', player },
	{
		action: 'lobbyPlayerLeft',
		playerId: 'player-2',
		ownerPlayerId: 'player-1',
		isHost: true,
		assignments: [{ playerId: 'player-1', nemesisPlayerId: undefined }],
	},
	{
		action: 'lobbyTypeChanged',
		lobbyType: 'ffa',
		players: [
			{
				playerId: 'player-1',
				team: undefined,
				isTeamLocked: false,
				isReadyLobby: false,
				nemesisPlayerId: 'player-2',
			},
		],
	},
	{ action: 'lobbyPlayerTeam', playerId: 'player-1', team: 2 },
	{
		action: 'lobbyNemesisAssignments',
		assignments: [{ playerId: 'player-1', nemesisPlayerId: 'player-2' }],
	},
	{ action: 'kickedFromLobby', message: 'Removed by host' },
	{
		action: 'coopSaveVote',
		voters: 1,
		required: 2,
		committed: false,
		saveId: 'save-1',
	},
	{
		action: 'startCoopSave',
		saveId: 'save-1',
		runData: 'encoded-run',
		mpStateData: 'encoded-mp-state',
		options: { gamemode: 'gamemode_mp_coop', max_players: 2 },
	},
	{
		action: 'enemyDisconnected',
		playerId: 'player-2',
		username: 'Bob',
		timeout: 30,
	},
	{ action: 'enemyReconnected', playerId: 'player-2', username: 'Bob' },
	{ action: 'startGame', deck: 'b_red', stake: 1, seed: 'TESTSEED' },
	{
		action: 'startBlind',
		blindRow: 'Boss',
		blindKind: 'pvp',
		duelRole: 'pair',
		blindTarget: '300',
	},
	{ action: 'endPvP', lost: true, pvpTimerLost: true },
	{ action: 'endCoopBlind', lost: false },
	{
		action: 'enemyInfo',
		playerId: 'player-2',
		username: 'Bob',
		score: '100',
		handsLeft: 2,
		skips: 1,
		lives: 3,
		team: 1,
		teamLives: 6,
	},
	{ action: 'playerInfo', lives: 3 },
	{
		action: 'enemyLocation',
		playerId: 'player-2',
		username: 'Bob',
		location: 'blind_select',
	},
	{
		action: 'coopBlindPreview',
		previewKey: 'ante:1|Small',
		targets: { Small: '300', Big: '450' },
	},
	{
		action: 'coopBossBlind',
		phase: 'result',
		ante: 2,
		revision: 1,
		sourcePlayerId: 'player-1',
		bossKey: 'bl_ox',
		isReroll: true,
	},
	{ action: 'startAnteTimer', time: 60 },
	{ action: 'pauseAnteTimer', time: 12 },
	{ action: 'speedrun' },
	{ action: 'moneyUpdate', money: 12, delta: 3, sourcePlayerId: 'player-2' },
	{ action: 'teamSkipBlind', blindRow: 'Small', ante: 1 },
	{
		action: 'teamCardSync',
		playerId: 'player-1',
		username: 'Alice',
		cardKey: 'card-1',
		actionType: 'sync',
		cardData: 'encoded-card',
	},
	{
		action: 'teamHandLevelSync',
		playerId: 'player-1',
		username: 'Alice',
		hand: 'High Card',
		level: '2',
	},
	{ action: 'winGame' },
	{ action: 'aloneGame' },
	{ action: 'loseGame' },
	{ action: 'matchEnded' },
	{ action: 'getEndGameJokers', requesterPlayerId: 'player-1' },
	{
		action: 'receiveEndGameJokers',
		keys: 'encoded-jokers',
		sourcePlayerId: 'player-2',
		requesterPlayerId: 'player-1',
	},
	{ action: 'getNemesisDeck', requesterPlayerId: 'player-1' },
	{
		action: 'receiveNemesisDeck',
		cards: 'encoded-deck',
		sourcePlayerId: 'player-2',
		requesterPlayerId: 'player-1',
	},
	{ action: 'getEndGameSummary', requesterPlayerId: 'player-1' },
	{
		action: 'receiveEndGameSummary',
		summary: 'encoded-summary',
		sourcePlayerId: 'player-2',
		requesterPlayerId: 'player-1',
	},
	{ action: 'sendPhantom', key: 'phantom-1', playerId: 'player-2' },
	{ action: 'removePhantom', key: 'phantom-1', playerId: 'player-2' },
	{ action: 'asteroid', playerId: 'player-2' },
	{ action: 'letsGoGamblingNemesis', playerId: 'player-2' },
	{ action: 'eatPizza', whole: 1, playerId: 'player-2' },
	{ action: 'soldJoker', playerId: 'player-2' },
	{ action: 'spentLastShop', amount: 5, playerId: 'player-2' },
	{ action: 'magnet' },
	{ action: 'magnetResponse', key: 'encoded-card' },
	{
		action: 'moddedAction',
		modId: 'example-mod',
		modAction: 'example-action',
		fromPlayerId: 'player-1',
		target: 'all',
		extra: 'payload',
	},
	{ action: 'jimboAppear', pos: 1, text: 'Hello' },
	{ action: 'jimboTalk', text: 'Message' },
	{ action: 'jimboMove', pos: 2 },
	{ action: 'jimboRemove' },
	{
		action: 'spectatorActionStream',
		playerId: 'player-1',
		actionData: '{"act":"play"}',
		stepIndex: 1,
	},
	{
		action: 'spectatorHistory',
		targetPlayerId: 'player-1',
		seed: 'TESTSEED',
		stake: 1,
		back: 'Red Deck',
		challenge: '',
		sleeve: '',
		cocktail: '',
	},
	{
		action: 'spectatorRequestSnapshot',
		spectatorPlayerId: 'spectator-1',
	},
	{
		action: 'spectatorReceiveSnapshot',
		targetPlayerId: 'player-1',
		snapshotData: '{"state":"SHOP"}',
	},
]

const LEGACY_ONLY_ACTION_CASES: readonly LegacyOnlyServerAction[] = [
	{ action: 'keepAlive' },
	{ action: 'keepAliveAck' },
]

const payloadWithoutAction = (action: ActionServerToClient) => {
	const { action: _action, ...payload } = action as Record<string, unknown> & {
		action: string
	}
	return payload
}

const serverDescriptorEntries = () =>
	PROTOCOL_V2_ACTION_ROUTE_ENTRIES.filter(
		(entry) => entry.protocol.direction === 'server_to_client',
	)

test('outgoing protocol v2 cases cover every server-to-client descriptor', () => {
	const descriptorEntries = serverDescriptorEntries()
	const actionNames = new Set<string>(
		SERVER_ACTION_CASES.map((action) => action.action),
	)

	assert.equal(descriptorEntries.length, 67)
	assert.equal(actionNames.size, 67)

	for (const entry of descriptorEntries) {
		assert.ok(
			actionNames.has(entry.actionName),
			`Missing outgoing protocol test action for ${entry.actionName}`,
		)
	}
})

test('server-to-client actions send the expected protocol v2 envelope', async (t) => {
	for (const action of SERVER_ACTION_CASES) {
		await t.test(action.action, () => {
			const client = createRecordedClient()
			const descriptor = findProtocolV2DescriptorForAction(
				action.action as never,
				'server_to_client',
			)

			assert.ok(descriptor)

			sendServerAction(client, action)

			assert.deepEqual(getOnlySentProtocolEnvelope(client), {
				version: 2,
				family: descriptor.family,
				action: descriptor.action,
				schemaId: descriptor.schemaId,
				payload: payloadWithoutAction(action),
			})
		})
	}
})

test('legacy utility actions stay on the legacy sendAction path', async (t) => {
	for (const action of LEGACY_ONLY_ACTION_CASES) {
		await t.test(action.action, () => {
			const client = createRecordedClient()

			assert.equal(
				findProtocolV2DescriptorForAction(
					action.action as never,
					'server_to_client',
				),
				null,
			)

			sendServerAction(client, action)

			assertOnlyLegacyActions(client, [action])
		})
	}
})
