import assert from 'node:assert/strict'
import test from 'node:test'
import {
	buildLobbyAnteTimerAction,
	normalizeLobbyAnteValue,
	normalizeLobbyAnteTimerValue,
} from '../src/lobbyAnteTimer.js'
import { returnToLobbyAction } from '../src/matchExitHandlers.js'
import {
	disconnectFromLobbyAction,
	leaveLobbyAction,
} from '../src/lobbyModerationHandlers.js'
import {
	pauseAnteTimerAction,
	startAnteTimerAction,
} from '../src/matchAnteTimerHandlers.js'
import { unreadyBlindAction } from '../src/blindReadyHandlers.js'
import { setAnteAction, skipAction } from '../src/matchStateHandlers.js'
import {
	assertEnvelopeCountByAction,
	assertHasEnvelopeByAction,
	assertNoEnvelopeByAction,
	assertSinglePayloadIncludes,
	clearSent,
	createLobbyMatch,
	withMutedConsoleLog,
} from './helpers.js'

test('returnToLobbyAction removes an active player from match state and broadcasts lobby state', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('ffa', true)
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	sender.firstReady = true
	sender.coopBlindActive = true
	sender.score = { toString: () => '99' } as never
	sender.handsLeft = 3
	sender.lives = 2
	clearSent(target, outsider)

	returnToLobbyAction(sender)

	assert.equal(sender.isInMatch, false)
	assert.equal(sender.isReady, false)
	assert.equal(sender.readyBlindRow, null)
	assert.equal(sender.readyBlindKind, null)
	assert.equal(sender.firstReady, false)
	assert.equal(sender.coopBlindActive, false)
	assert.equal(sender.score.toString(), '0')
	assert.equal(sender.handsLeft, 0)
	assert.equal(sender.lives, 0)
	assert.equal(sender.location, 'Returned to Lobby')
	assertHasEnvelopeByAction(target, 'snapshot')
	assertHasEnvelopeByAction(outsider, 'snapshot')
	assert.equal(lobby.isInGame, true)
})

test('returnToLobbyAction abandons a head-to-head match when only one active player remains', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', true)
	outsider.isInMatch = false
	clearSent(sender, target)

	returnToLobbyAction(sender)

	assert.equal(lobby.isInGame, false)
	assert.equal(sender.isInMatch, false)
	assert.equal(target.isInMatch, false)
	assertEnvelopeCountByAction(target, 'alone', 1)
	assertNoEnvelopeByAction(target, 'win')
	assertNoEnvelopeByAction(sender, 'alone')
	assertNoEnvelopeByAction(sender, 'win')
})

test('returnToLobbyAction on a non-match lobby member updates location without corrupting match state', () => {
	const { lobby, sender, target } = createLobbyMatch('ffa', true)
	sender.isInMatch = false
	clearSent(target)

	returnToLobbyAction(sender)

	assert.equal(sender.isInMatch, false)
	assert.equal(sender.location, 'Returned to Lobby')
	assert.equal(lobby.isInGame, true)
	assertHasEnvelopeByAction(target, 'snapshot')
})

test('ante timer normalizes values and builds running/paused actions', () => {
	const { lobby } = createLobbyMatch('teams', true)

	assert.equal(normalizeLobbyAnteTimerValue(-3), 0)
	assert.equal(normalizeLobbyAnteTimerValue(12.9), 12)
	assert.equal(normalizeLobbyAnteValue(-3), -3)
	assert.equal(normalizeLobbyAnteValue(12.9), 12)

	lobby.anteTimer.setRunning(19.8)
	const runningTimerAction = buildLobbyAnteTimerAction(lobby)
	assert.equal(runningTimerAction.action, 'startAnteTimer')
	assert.equal(runningTimerAction.time, 19)
	assert.equal(typeof runningTimerAction.serverNow, 'number')
	assert.equal(typeof runningTimerAction.deadlineAt, 'number')
	assert.equal(runningTimerAction.timerGeneration, lobby.anteTimer.generation)
	lobby.anteTimer.setPaused(7.4)
	const pausedTimerAction = buildLobbyAnteTimerAction(lobby)
	assert.equal(pausedTimerAction.action, 'pauseAnteTimer')
	assert.equal(pausedTimerAction.time, 7)
	assert.equal(typeof pausedTimerAction.serverNow, 'number')
	assert.equal(pausedTimerAction.deadlineAt, undefined)
	assert.equal(pausedTimerAction.timerGeneration, lobby.anteTimer.generation)
	assert.deepEqual(buildLobbyAnteTimerAction(lobby, { includeTime: false }), {
		action: 'pauseAnteTimer',
	})
})

test('startAnteTimerAction in group lobbies requires ready PvP context and broadcasts to active match players', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	sender.ante = -2
	lobby.options.timer_base_seconds = 25
	clearSent(sender, target, outsider)

	startAnteTimerAction(sender)
	assert.equal(lobby.anteTimer.started, false)
	assertNoEnvelopeByAction(target, 'startAnteTimer')

	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, true)
	assert.equal(lobby.anteTimer.controllerId, sender.id)
	assert.equal(lobby.anteTimer.controllerAnte, -2)
	for (const player of [sender, target, outsider]) {
		assertSinglePayloadIncludes(player, 'startAnteTimer', { time: 25 })
	}
})

test('startAnteTimerAction uses server lobby options and tracked skip increments', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', true)
	outsider.isInMatch = false
	lobby.options.timer_base_seconds = 30
	lobby.options.timer_increment_seconds = 10

	skipAction({ skips: 2 }, sender)
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	clearSent(sender, target)

	startAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, true)
	assertSinglePayloadIncludes(sender, 'startAnteTimer', { time: 50 })
	assertSinglePayloadIncludes(target, 'startAnteTimer', { time: 50 })
})

test('startAnteTimerAction schedules server-owned expiry for unready players', async () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', true)
	outsider.isInMatch = false
	lobby.options.timer_base_seconds = 0
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	sender.lives = 4
	target.lives = 4
	clearSent(sender, target)

	startAnteTimerAction(sender)
	await new Promise((resolve) => setTimeout(resolve, 10))

	assert.equal(sender.lives, 4)
	assert.equal(target.lives, 3)
	assertSinglePayloadIncludes(sender, 'pauseAnteTimer', { time: 0 })
	assertSinglePayloadIncludes(target, 'playerInfo', {
		lives: 3,
		lifeLossReason: 'ante_timer_expired',
		previousLives: 4,
	})
})

test('ante timer actions are ignored when the lobby timer option is disabled', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	lobby.options.timer = false
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	clearSent(sender, target, outsider)

	startAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.lockedForAnte, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	for (const player of [sender, target, outsider]) {
		assertNoEnvelopeByAction(player, 'startAnteTimer')
	}

	lobby.anteTimer.controllerId = sender.id
	lobby.anteTimer.controllerAnte = sender.ante
	lobby.anteTimer.setRunning(20)
	pauseAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, true)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertNoEnvelopeByAction(target, 'pauseAnteTimer')
	assertNoEnvelopeByAction(outsider, 'pauseAnteTimer')
})

test('local timer modifiers relay ante timer actions without starting the server-owned timer', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', true)
	outsider.isInMatch = false
	lobby.options.modifier_layers = 'pressure_timer'
	clearSent(sender, target, outsider)

	startAnteTimerAction(sender, { localTimer: true })

	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assertNoEnvelopeByAction(sender, 'startAnteTimer')
	assertNoEnvelopeByAction(outsider, 'startAnteTimer')
	const startPayload = assertSinglePayloadIncludes(target, 'startAnteTimer', {})
	assert.equal(startPayload.time, undefined)

	clearSent(sender, target, outsider)
	pauseAnteTimerAction(sender, { localTimer: true })

	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertNoEnvelopeByAction(outsider, 'pauseAnteTimer')
	const pausePayload = assertSinglePayloadIncludes(target, 'pauseAnteTimer', {})
	assert.equal(pausePayload.time, undefined)
})

test('pvp timer modifier does not relay unless the client reports a local timer context', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', true)
	outsider.isInMatch = false
	lobby.options.modifier_layers = 'pvp_timer'
	lobby.options.timer_base_seconds = 31
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	clearSent(sender, target, outsider)

	startAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, true)
	assertSinglePayloadIncludes(sender, 'startAnteTimer', { time: 31 })
	assertSinglePayloadIncludes(target, 'startAnteTimer', { time: 31 })
})

test('pauseAnteTimerAction lets only the active group controller pause after the first lock', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer_base_seconds = 40
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	pauseAnteTimerAction(target)
	assert.equal(lobby.anteTimer.started, true)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')

	pauseAnteTimerAction(sender)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, sender.id)
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 40 })
})

test('group ante timer controller cannot pause after moving to a different ante', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.ante = 2
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	sender.ante = 3
	pauseAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, true)
	assert.equal(lobby.anteTimer.controllerId, sender.id)
	assert.equal(lobby.anteTimer.controllerAnte, 2)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertNoEnvelopeByAction(target, 'pauseAnteTimer')
})

test('group ante timer cannot be re-owned by another ready player after lock', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	target.isReady = true
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	startAnteTimerAction(target)
	pauseAnteTimerAction(target)

	assert.equal(lobby.anteTimer.started, true)
	assert.equal(lobby.anteTimer.controllerId, sender.id)
	assert.equal(lobby.anteTimer.controllerAnte, sender.ante)
	assertNoEnvelopeByAction(sender, 'startAnteTimer')
	assertNoEnvelopeByAction(target, 'startAnteTimer')
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertNoEnvelopeByAction(target, 'pauseAnteTimer')
})

test('unreadying the active group timer controller pauses and releases the timer', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer_base_seconds = 40
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	target.isReady = true
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	unreadyBlindAction(sender)

	assert.equal(sender.isReady, false)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assert.equal(lobby.anteTimer.controllerAnte, null)
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 40 })

	clearSent(sender, target)
	startAnteTimerAction(target)

	assert.equal(lobby.anteTimer.started, true)
	assert.equal(lobby.anteTimer.controllerId, target.id)
	assertSinglePayloadIncludes(sender, 'startAnteTimer', { time: 40 })
})

test('unreadying a non-controller does not pause the group ante timer', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	target.isReady = true
	target.readyBlindRow = 'Boss'
	target.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	unreadyBlindAction(target)

	assert.equal(target.isReady, false)
	assert.equal(lobby.anteTimer.started, true)
	assert.equal(lobby.anteTimer.controllerId, sender.id)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertNoEnvelopeByAction(target, 'pauseAnteTimer')
})

test('returnToLobbyAction pauses and releases the active group timer controller', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer_base_seconds = 40
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	returnToLobbyAction(sender)

	assert.equal(sender.isInMatch, false)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assert.equal(lobby.anteTimer.controllerAnte, null)
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 40 })
})

test('leaveLobbyAction pauses and releases the active group timer controller', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer_base_seconds = 40
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	leaveLobbyAction(sender)

	assert.equal(sender.lobby, null)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assert.equal(lobby.anteTimer.controllerAnte, null)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 40 })
})

test('disconnectFromLobbyAction pauses and releases the active group timer controller', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer_base_seconds = 40
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	startAnteTimerAction(sender)
	clearSent(sender, target)

	withMutedConsoleLog(() => disconnectFromLobbyAction(sender))
	const disconnectedSlot = lobby.getDisconnectedSlot(sender.id)
	if (disconnectedSlot) {
		clearTimeout(disconnectedSlot.timer)
	}

	assert.equal(sender.lobby, null)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assert.equal(lobby.anteTimer.controllerAnte, null)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 40 })
})

test('head-to-head ante timer broadcasts server state to sender and enemies', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', true)
	outsider.isInMatch = false
	lobby.options.timer_base_seconds = 31
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = 'pvp'
	clearSent(sender, target)

	startAnteTimerAction(sender)
	assert.equal(lobby.anteTimer.started, true)
	assertSinglePayloadIncludes(sender, 'startAnteTimer', { time: 31 })
	assertSinglePayloadIncludes(target, 'startAnteTimer', { time: 31 })

	clearSent(sender, target)
	pauseAnteTimerAction(sender)
	assert.equal(lobby.anteTimer.started, false)
	assertSinglePayloadIncludes(sender, 'pauseAnteTimer', { time: 31 })
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 31 })
})

test('head-to-head ante timer ignores non-PvP ready states without mutating timer state', () => {
	const { lobby, sender, target } = createLobbyMatch('1v1', true)
	sender.isReady = true
	sender.readyBlindRow = 'Boss'
	sender.readyBlindKind = null
	clearSent(sender, target)

	startAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.lockedForAnte, false)
	assertNoEnvelopeByAction(sender, 'startAnteTimer')
	assertNoEnvelopeByAction(target, 'startAnteTimer')

	lobby.anteTimer.setRunning(20)
	pauseAnteTimerAction(sender)

	assert.equal(lobby.anteTimer.started, true)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
	assertNoEnvelopeByAction(target, 'pauseAnteTimer')
})

test('setAnteAction resets and broadcasts timer state only for the current timer controller', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer = true
	lobby.options.timer_base_seconds = 90
	lobby.anteTimer.controllerId = sender.id
	lobby.anteTimer.controllerAnte = sender.ante
	lobby.anteTimer.setRunning(30)
	clearSent(sender, target)

	setAnteAction({ ante: sender.ante + 1 }, target)
	assert.equal(lobby.anteTimer.started, true)
	assertNoEnvelopeByAction(target, 'pauseAnteTimer')

	setAnteAction({ ante: sender.ante + 1 }, sender)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 90 })
})

test('setAnteAction preserves negative ante values and ignores active lobby spectators', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.options.timer = true
	lobby.options.timer_base_seconds = 90
	lobby.anteTimer.controllerId = sender.id
	lobby.anteTimer.controllerAnte = sender.ante
	lobby.anteTimer.setRunning(30)
	clearSent(sender, target)

	setAnteAction({ ante: -3 }, sender)

	assert.equal(sender.ante, -3)
	assert.equal(lobby.anteTimer.started, false)
	assert.equal(lobby.anteTimer.controllerId, null)
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 90 })

	lobby.anteTimer.controllerId = sender.id
	lobby.anteTimer.controllerAnte = sender.ante
	lobby.anteTimer.setRunning(30)
	clearSent(sender, target)
	setAnteAction({ ante: 4.9 }, sender)

	assert.equal(sender.ante, 4)
	assert.equal(lobby.anteTimer.started, false)
	assertSinglePayloadIncludes(target, 'pauseAnteTimer', { time: 90 })

	target.isInMatch = false
	target.ante = 2
	lobby.anteTimer.controllerId = target.id
	lobby.anteTimer.controllerAnte = target.ante
	lobby.anteTimer.setRunning(30)
	clearSent(sender, target)

	setAnteAction({ ante: 5 }, target)

	assert.equal(target.ante, 2)
	assert.equal(lobby.anteTimer.started, true)
	assertNoEnvelopeByAction(sender, 'pauseAnteTimer')
})
