import assert from 'node:assert/strict'
import test from 'node:test'
import {
	PROTOCOL_V2_ACTION_ROUTE_ENTRIES,
	type ProtocolV2RouteDescriptor,
} from '../src/protocol/v2/routeDescriptors.js'
import { PROTOCOL_V2_INCOMING_ROUTE_ENTRIES } from '../src/protocol/v2/serverRoutes.js'
import {
	assertClientProtocolActionHandled,
	createLobbyMatch,
	createRecordedClient,
	getEnvelopesByAction,
	getOnlySentProtocolEnvelope,
	type RecordedClient,
} from './helpers.js'

type RouteInvocation = {
	client: RecordedClient
	payload: unknown
}

type PayloadRouteCase = {
	actionName: string
	valid: () => RouteInvocation
	invalid: () => RouteInvocation
}

type NoPayloadRouteCase = {
	actionName: string
	invoke: () => RouteInvocation
}

type LobbyRouteContext = ReturnType<typeof createLobbyMatch>

const bare = (payload: unknown): (() => RouteInvocation) => () => ({
	client: createRecordedClient(),
	payload,
})

const inLobby = (
	buildPayload: (context: LobbyRouteContext) => unknown,
): (() => RouteInvocation) => () => {
	const context = createLobbyMatch()
	return {
		client: context.sender,
		payload: buildPayload(context),
	}
}

const invalidProtocolErrors = (client: RecordedClient) =>
	getEnvelopesByAction(client, 'error')
		.map((envelope) => envelope.payload)
		.filter((payload) =>
			/invalid protocol_v2 payload/i.test(String(payload.message ?? '')),
		)

const invalidProtocolMessages = (client: RecordedClient) =>
	invalidProtocolErrors(client).map((payload) =>
		String(payload.message ?? ''),
	)

const assertDispatches = (
	actionName: string,
	invocation: RouteInvocation,
) =>
	assertClientProtocolActionHandled(
		actionName,
		invocation.payload,
		invocation.client,
	)

const assertRejectsProtocolPayload = (
	actionName: string,
	invocation: RouteInvocation,
) => {
	assertDispatches(actionName, invocation)
	const errors = invalidProtocolErrors(invocation.client)
	assert.equal(errors.length, 1)
	assert.equal(errors[0].display, 'log')
}

const PAYLOAD_ROUTE_CASES: readonly PayloadRouteCase[] = [
	{
		actionName: 'username',
		valid: bare({ username: 'Tester', modHash: 'abc123', blindCol: 2 }),
		invalid: bare({ username: '', modHash: 'abc123' }),
	},
	{
		actionName: 'rejoinLobby',
		valid: bare({ code: 'ABC123', reconnectToken: 'token-1' }),
		invalid: bare({ code: '', reconnectToken: 'token-1' }),
	},
	{
		actionName: 'version',
		valid: bare({ version: '1.0.0' }),
		invalid: bare({ version: '' }),
	},
	{
		actionName: 'syncClient',
		valid: bare({ isCached: false }),
		invalid: bare({ isCached: 'false' }),
	},
	{
		actionName: 'createLobby',
		valid: bare({
			gameMode: 'attrition',
			lobbyType: 'teams',
			accessMode: 'public',
			options: { timer: 60, enabled: true, note: null },
		}),
		invalid: bare({ gameMode: 'attrition', lobbyType: 1 }),
	},
	{
		actionName: 'joinLobby',
		valid: bare({ code: 'ABC123' }),
		invalid: bare({ code: '' }),
	},
	{
		actionName: 'cancelLobbyJoinRequest',
		valid: bare({ requestId: 'request-1' }),
		invalid: bare({ requestId: '' }),
	},
	{
		actionName: 'respondToLobbyJoinRequest',
		valid: inLobby(() => ({ requestId: 'request-1', accepted: false, blocked: true })),
		invalid: inLobby(() => ({ requestId: '', accepted: true })),
	},
	{
		actionName: 'kickPlayer',
		valid: inLobby(({ target }) => ({ playerId: target.id })),
		invalid: inLobby(() => ({ playerId: '' })),
	},
	{
		actionName: 'makePlayerHost',
		valid: inLobby(({ target }) => ({ playerId: target.id })),
		invalid: inLobby(() => ({ playerId: '' })),
	},
	{
		actionName: 'setLobbyType',
		valid: inLobby(() => ({ lobbyType: 'teams' })),
		invalid: inLobby(() => ({ lobbyType: 1 })),
	},
	{
		actionName: 'setTeam',
		valid: inLobby(({ target }) => ({ team: 2, playerId: target.id })),
		invalid: inLobby(() => ({ team: '2' })),
	},
	{
		actionName: 'setTeamLock',
		valid: inLobby(({ target }) => ({ locked: true, playerId: target.id })),
		invalid: inLobby(() => ({ locked: 'true' })),
	},
	{
		actionName: 'readyBlind',
		valid: inLobby(() => ({
			blindRow: 'Boss',
			blindKind: 'pvp',
			handsLeft: 6,
			blindTarget: '300',
		})),
		invalid: inLobby(() => ({ blindRow: 'Boss', blindKind: 'pvp', handsLeft: '6' })),
	},
	{
		actionName: 'blindPreview',
		valid: inLobby(() => ({
			previewKey: 'ante:1|Small',
			targets: { Small: '200', Big: '300', Boss: '400' },
		})),
		invalid: inLobby(() => ({
			previewKey: 'ante:1|Small',
			targets: { Small: 'nope' },
		})),
	},
	{
		actionName: 'coopBossBlind',
		valid: inLobby(() => ({
			phase: 'result',
			ante: 2,
			bossKey: 'bl_ox',
		})),
		invalid: inLobby(() => ({ phase: 'done', ante: '2', bossKey: '' })),
	},
	{
		actionName: 'readySkipBlind',
		valid: inLobby(() => ({ blindRow: 'Small', ante: 1 })),
		invalid: inLobby(() => ({ blindRow: 'Small', ante: '1' })),
	},
	{
		actionName: 'playHand',
		valid: inLobby(() => ({
			score: '100',
			handsLeft: 1,
			blindTarget: '300',
		})),
		invalid: inLobby(() => ({
			score: 100,
			handsLeft: 1,
		})),
	},
	{
		actionName: 'saveCoopRun',
		valid: bare({
			runData: 'encoded-run',
			mpStateData: 'encoded-mp-state',
			ante: 2,
			blind: 'Small Blind',
			maxScore: '100',
			score: '75',
			handsLeft: 3,
		}),
		invalid: bare({
			runData: 'encoded-run',
			mpStateData: 'encoded-mp-state',
			score: 75,
		}),
	},
	{
		actionName: 'resumeCoopSave',
		valid: bare({
			save: {
				saveId: 'save-1',
				savedAt: 1,
				players: [{ name: 'Alice Example' }],
				snapshots: {
					'alice example': {
						runData: 'encoded-run',
						mpStateData: 'encoded-mp-state',
						score: '75',
						handsLeft: 3,
					},
				},
				ante: 2,
				blind: 'Small Blind',
				maxScore: '100',
			},
		}),
		invalid: bare({
			save: {
				saveId: '',
				savedAt: 1,
				players: [],
				snapshots: {},
			},
		}),
	},
	{
		actionName: 'lobbyOptions',
		valid: inLobby(() => ({
			options: { gamemode: 'attrition', lives: 2, enabled: true, note: null },
		})),
		invalid: inLobby(() => ({
			options: 'not-an-object',
		})),
	},
	{
		actionName: 'spectatorActionStream',
		valid: inLobby(() => ({
			actionData: '{"act":"play"}',
			stepIndex: 1,
		})),
		invalid: inLobby(() => ({
			actionData: '',
			stepIndex: 'invalid',
		})),
	},
	{
		actionName: 'matchReplayCheckpoint',
		valid: inLobby(() => ({
			stepIndex: 1,
			position: 'after_action',
			snapshotData: '{"step":1}',
		})),
		invalid: inLobby(() => ({
			stepIndex: 'invalid',
			position: 'invalid',
			snapshotData: '',
		})),
	},
	{
		actionName: 'spectatorWatchTarget',
		valid: inLobby(() => ({
			targetPlayerId: 'target-123',
		})),
		invalid: inLobby(() => ({
			targetPlayerId: '',
		})),
	},
	{
		actionName: 'spectatorSetRole',
		valid: inLobby(() => ({
			role: 'spectator',
		})),
		invalid: inLobby(() => ({
			role: 'invalid_role',
		})),
	},
	{
		actionName: 'spectatorProvideSnapshot',
		valid: inLobby(({ target, sender }) => ({
			spectatorPlayerId: sender.id,
			targetPlayerId: target.id,
			snapshotData: '{"state":"SHOP"}',
		})),
		invalid: inLobby(() => ({
			spectatorPlayerId: '',
			targetPlayerId: '',
			snapshotData: '',
		})),
	},
	{
		actionName: 'spectatorRequestSnapshot',
		valid: inLobby(({ target }) => ({
			targetPlayerId: target.id,
		})),
		invalid: inLobby(() => ({
			targetPlayerId: '',
		})),
	},
	{
		actionName: 'setAnte',
		valid: inLobby(() => ({ ante: 2 })),
		invalid: inLobby(() => ({ ante: '2' })),
	},
	{
		actionName: 'setLocation',
		valid: inLobby(() => ({ location: 'shop' })),
		invalid: inLobby(() => ({ location: '' })),
	},
	{
		actionName: 'setFurthestBlind',
		valid: inLobby(() => ({ furthestBlind: 3 })),
		invalid: inLobby(() => ({ furthestBlind: '3' })),
	},
	{
		actionName: 'skip',
		valid: inLobby(() => ({ skips: 1 })),
		invalid: inLobby(() => ({ skips: '1' })),
	},
	{
		actionName: 'startAnteTimer',
		valid: inLobby(() => ({ localTimer: true })),
		invalid: inLobby(() => ({ localTimer: 'true' })),
	},
	{
		actionName: 'pauseAnteTimer',
		valid: inLobby(() => ({ localTimer: false })),
		invalid: inLobby(() => ({ localTimer: 'false' })),
	},
	{
		actionName: 'syncMoney',
		valid: inLobby(() => ({ money: 12 })),
		invalid: inLobby(() => ({ money: '12' })),
	},
	{
		actionName: 'sendTeamMoney',
		valid: inLobby(({ target }) => ({
			targetPlayerId: target.id,
			amount: 1,
			money: 12,
		})),
		invalid: inLobby(({ target }) => ({
			targetPlayerId: target.id,
			amount: '1',
			money: 12,
		})),
	},
	{
		actionName: 'teamCardSync',
		valid: inLobby(() => ({
			cardKey: 'card-1',
			actionType: 'sync',
			cardData: 'encoded-card',
		})),
		invalid: inLobby(() => ({
			cardKey: 'card-1',
			actionType: 'unknown',
			cardData: 'encoded-card',
		})),
	},
	{
		actionName: 'teamHandLevelSync',
		valid: inLobby(() => ({ hand: 'High Card', level: '2' })),
		invalid: inLobby(() => ({ hand: 'High Card', level: 2 })),
	},
	{
		actionName: 'getEndGameJokers',
		valid: inLobby(({ target }) => ({ targetPlayerId: target.id })),
		invalid: inLobby(() => ({ targetPlayerId: 1 })),
	},
	{
		actionName: 'receiveEndGameJokers',
		valid: inLobby(({ sender, target }) => ({
			keys: 'encoded-jokers',
			sourcePlayerId: target.id,
			requesterPlayerId: sender.id,
		})),
		invalid: inLobby(() => ({ keys: 1 })),
	},
	{
		actionName: 'getNemesisDeck',
		valid: inLobby(({ target }) => ({ targetPlayerId: target.id })),
		invalid: inLobby(() => ({ targetPlayerId: 1 })),
	},
	{
		actionName: 'receiveNemesisDeck',
		valid: inLobby(({ sender, target }) => ({
			cards: 'encoded-deck',
			sourcePlayerId: target.id,
			requesterPlayerId: sender.id,
		})),
		invalid: inLobby(() => ({ cards: 1 })),
	},
	{
		actionName: 'getEndGameSummary',
		valid: inLobby(({ target }) => ({ targetPlayerId: target.id, fresh: true })),
		invalid: inLobby(() => ({ targetPlayerId: 1 })),
	},
	{
		actionName: 'receiveEndGameSummary',
		valid: inLobby(({ sender, target }) => ({
			summary: 'encoded-summary',
			sourcePlayerId: target.id,
			requesterPlayerId: sender.id,
		})),
		invalid: inLobby(() => ({ summary: 1 })),
	},
	{
		actionName: 'sendPhantom',
		valid: inLobby(({ target }) => ({ key: 'phantom-1', playerId: target.id })),
		invalid: inLobby(() => ({ key: '' })),
	},
	{
		actionName: 'removePhantom',
		valid: inLobby(({ target }) => ({ key: 'phantom-1', playerId: target.id })),
		invalid: inLobby(() => ({ key: '' })),
	},
	{
		actionName: 'eatPizza',
		valid: inLobby(() => ({ whole: 1 })),
		invalid: inLobby(() => ({ whole: '1' })),
	},
	{
		actionName: 'spentLastShop',
		valid: inLobby(() => ({ amount: 3 })),
		invalid: inLobby(() => ({ amount: '3' })),
	},
	{
		actionName: 'magnetResponse',
		valid: inLobby(() => ({ key: 'encoded-card' })),
		invalid: inLobby(() => ({ key: '' })),
	},
	{
		actionName: 'moddedAction',
		valid: inLobby(() => ({
			modId: 'example-mod',
			modAction: 'example-action',
			target: 'all',
		})),
		invalid: inLobby(() => ({
			modId: '',
			modAction: 'example-action',
		})),
	},
]

const NO_PAYLOAD_ROUTE_CASES: readonly NoPayloadRouteCase[] = [
	{
		actionName: 'leaveLobby',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'requestLobbyList',
		invoke: bare({ ignored: true }),
	},
	{
		actionName: 'readyLobby',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'unreadyLobby',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'returnToLobby',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'startGame',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'unreadyBlind',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'unreadySkipBlind',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'failRound',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'newRound',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'failTimer',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'failPvPTimer',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'letsGoGamblingNemesis',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'asteroid',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'soldJoker',
		invoke: inLobby(() => ({ ignored: true })),
	},
	{
		actionName: 'magnet',
		invoke: inLobby(() => ({ ignored: true })),
	},
]

const clientRouteEntries = () =>
	PROTOCOL_V2_ACTION_ROUTE_ENTRIES.filter(
		(entry): entry is typeof entry & {
			protocol: ProtocolV2RouteDescriptor
		} => entry.protocol.direction === 'client_to_server',
	)

const routeActionNameByKey = () =>
	new Map(
		clientRouteEntries().map((entry) => [
			`${entry.protocol.family}:${entry.protocol.action}:${entry.protocol.schemaId}`,
			entry.actionName,
		]),
	)

const incomingPayloadModesByAction = () => {
	const actionNameByKey = routeActionNameByKey()
	return new Map(
		PROTOCOL_V2_INCOMING_ROUTE_ENTRIES.map((entry) => {
			const actionName = actionNameByKey.get(
				`${entry.family}:${entry.action}:${entry.schemaId}`,
			)
			assert.ok(actionName)
			return [actionName, entry.payloadMode]
		}),
	)
}

test('incoming protocol v2 route table covers every client-to-server descriptor', () => {
	const routeEntries = clientRouteEntries()
	const coveredActionNames = [
		...PAYLOAD_ROUTE_CASES.map((route) => route.actionName),
		...NO_PAYLOAD_ROUTE_CASES.map((route) => route.actionName),
	]
	const uniqueCoveredActionNames = new Set(coveredActionNames)

	assert.equal(routeEntries.length, 65)
	assert.equal(PROTOCOL_V2_INCOMING_ROUTE_ENTRIES.length, routeEntries.length)
	assert.equal(uniqueCoveredActionNames.size, routeEntries.length)

	for (const entry of routeEntries) {
		assert.ok(
			uniqueCoveredActionNames.has(entry.actionName),
			`Missing protocol route test case for ${entry.actionName}`,
		)
	}
})

test('incoming protocol v2 route payload modes match route test categories', () => {
	const payloadModes = incomingPayloadModesByAction()
	const noPayloadActions = new Set(
		NO_PAYLOAD_ROUTE_CASES.map((route) => route.actionName),
	)
	const payloadActions = new Set(
		PAYLOAD_ROUTE_CASES.map((route) => route.actionName),
	)

	for (const [actionName, payloadMode] of payloadModes) {
		if (noPayloadActions.has(actionName)) {
			assert.equal(payloadMode, 'none', `${actionName} should be no-payload`)
			continue
		}

		assert.ok(payloadActions.has(actionName), `${actionName} has no test case`)
		assert.equal(
			payloadMode,
			'validated',
			`${actionName} should be validated-payload`,
		)
	}
})

test('incoming protocol v2 payload routes reject malformed payloads before handlers run', async (t) => {
	for (const routeCase of PAYLOAD_ROUTE_CASES) {
		await t.test(routeCase.actionName, () => {
			const invocation = routeCase.invalid()

			assertDispatches(routeCase.actionName, invocation)

			const invalidMessages = invalidProtocolMessages(invocation.client)
			assert.equal(invalidMessages.length, 1)
			getOnlySentProtocolEnvelope(invocation.client)
		})
	}
})

test('incoming protocol v2 payload routes accept valid payload shapes', async (t) => {
	for (const routeCase of PAYLOAD_ROUTE_CASES) {
		await t.test(routeCase.actionName, () => {
			const invocation = routeCase.valid()

			assertDispatches(routeCase.actionName, invocation)

			assert.deepEqual(invalidProtocolMessages(invocation.client), [])
		})
	}
})

test('incoming protocol v2 accepts co-op save cancel payload', () => {
	const invocation = bare({ cancel: true })()

	assertDispatches('saveCoopRun', invocation)

	assert.deepEqual(invalidProtocolMessages(invocation.client), [])
})

test('incoming protocol v2 accepts finite modded gameplay numbers without malformed-payload errors', () => {
	const { sender, target } = createLobbyMatch()

	const gameplayPayloads: readonly [actionName: string, payload: unknown][] = [
		['playHand', { score: 'e1e20', handsLeft: -2, blindTarget: 'e1e30' }],
		['setAnte', { ante: -3.8 }],
		['setFurthestBlind', { furthestBlind: -1 }],
		['skip', { skips: -4 }],
		['syncMoney', { money: -12 }],
		[
			'sendTeamMoney',
			{ targetPlayerId: target.id, amount: 1, money: -12 },
		],
	]

	for (const [actionName, payload] of gameplayPayloads) {
		assertDispatches(actionName, { client: sender, payload })
	}

	assert.deepEqual(invalidProtocolMessages(sender), [])
})

test('incoming protocol v2 rejects malformed score strings and fractional team ids', () => {
	const scoreContext = createLobbyMatch()
	const blankScoreContext = createLobbyMatch()
	const malformedBlindTargetContext = createLobbyMatch()
	const blankBlindTargetContext = createLobbyMatch()
	const teamContext = createLobbyMatch()

	assertRejectsProtocolPayload('playHand', {
		client: scoreContext.sender,
		payload: { score: 'not-a-score', handsLeft: 1 },
	})
	assertRejectsProtocolPayload('playHand', {
		client: blankScoreContext.sender,
		payload: { score: '   ', handsLeft: 1 },
	})
	assertRejectsProtocolPayload('playHand', {
		client: malformedBlindTargetContext.sender,
		payload: { score: '100', handsLeft: 1, blindTarget: 'not-a-number' },
	})
	assertRejectsProtocolPayload('playHand', {
		client: blankBlindTargetContext.sender,
		payload: { score: '100', handsLeft: 1, blindTarget: '   ' },
	})
	assertRejectsProtocolPayload('setTeam', {
		client: teamContext.sender,
		payload: { team: 1.5, playerId: teamContext.target.id },
	})
})

test('incoming protocol v2 accepts Lua empty-table payloads for optional payload routes only', () => {
	const optionalContext = createLobbyMatch()
	const requiredContext = createLobbyMatch()

	for (const actionName of [
		'getEndGameJokers',
		'getNemesisDeck',
		'getEndGameSummary',
	]) {
		assertDispatches(actionName, {
			client: optionalContext.sender,
			payload: [],
		})
	}

	assert.deepEqual(invalidProtocolMessages(optionalContext.sender), [])
	assertRejectsProtocolPayload('playHand', {
		client: requiredContext.sender,
		payload: [],
	})
})

test('incoming protocol v2 no-payload routes dispatch without false malformed-payload errors', async (t) => {
	for (const routeCase of NO_PAYLOAD_ROUTE_CASES) {
		await t.test(routeCase.actionName, () => {
			const invocation = routeCase.invoke()

			assertDispatches(routeCase.actionName, invocation)

			assert.deepEqual(invalidProtocolMessages(invocation.client), [])
		})
	}
})
