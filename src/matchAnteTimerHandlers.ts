import type Client from './Client.js'
import type {
	ActionPauseAnteTimer,
	ActionStartAnteTimer,
} from './actionServerMatch.js'
import { isPlayerReadyForPvpBlind } from './blindRules.js'
import {
	buildLobbyAnteTimerAction,
	getLobbyAnteTimerStartTime,
	lobbyHasLocalTimerModifier,
} from './lobbyAnteTimer.js'
import { broadcastLobbyMatchAndSpectatorsAction } from './lobbyBroadcasts.js'
import { getEnemies } from './lobbyPlayerState/queries.js'
import { isHeadToHeadLobbyType } from './lobbyTypes.js'
import { expireLobbyAnteTimer } from './roundFailureHandlers.js'
import { traceRuntimeEvent } from './runtimeTrace.js'

type AnteTimerMatchAction = ActionStartAnteTimer | ActionPauseAnteTimer
type AnteTimerIntent = {
	localTimer?: boolean
}

const isHostOnlyTimer = (lobby: NonNullable<Client['lobby']>) =>
	lobby.options.timer_ownership === 'host'

const isLobbyTimerOwner = (client: Client) =>
	!!client.lobby && client.id === client.lobby.ownerId

const sendAnteTimerAction = (
	lobby: NonNullable<Client['lobby']>,
	action: AnteTimerMatchAction,
) => {
	broadcastLobbyMatchAndSpectatorsAction(lobby, action)
}

const relayLocalTimerAction = (
	client: Client,
	lobby: NonNullable<Client['lobby']>,
	enemies: Client[],
	action: AnteTimerMatchAction,
) => {
	broadcastLobbyMatchAndSpectatorsAction(lobby, action, {
		excludedPlayerId: client.id,
	})
	traceRuntimeEvent(`ante_timer.local_relay_${action.action}`, {
		...buildLobbyTimerTraceFields(client, lobby),
		enemyCount: enemies.length,
	})
	return true
}

const scheduleAnteTimerExpiry = (lobby: NonNullable<Client['lobby']>) => {
	lobby.anteTimer.scheduleExpiryTimer((generation) => {
		expireLobbyAnteTimer(lobby, generation)
	})
}

const isClientReadyForAnteTimer = (client: Client) => {
	return !!(
		client.lobby &&
		client.lobby.options.timer === true &&
		client.isInMatch &&
		isPlayerReadyForPvpBlind(client)
	)
}

const setGroupAnteTimerController = (client: Client) => {
	const lobby = client.lobby
	if (!lobby) {
		return false
	}

	lobby.anteTimer.controllerId = client.id
	lobby.anteTimer.controllerAnte = client.ante
	return true
}

const isCurrentGroupAnteTimerController = (client: Client) => {
	const lobby = client.lobby
	if (!lobby || lobby.anteTimer.controllerId !== client.id) {
		return false
	}

	return lobby.anteTimer.controllerAnte === client.ante
}

const canClientStartGroupAnteTimer = (client: Client) => {
	if (!isClientReadyForAnteTimer(client)) {
		return false
	}

	const lobby = client.lobby
	if (lobby && isHostOnlyTimer(lobby) && !isLobbyTimerOwner(client)) {
		return false
	}

	if (lobby?.anteTimer.controllerId) {
		return isCurrentGroupAnteTimerController(client)
	}

	return setGroupAnteTimerController(client)
}

const canClientPauseGroupAnteTimer = (client: Client) => {
	const lobby = client.lobby
	if (!lobby) {
		return false
	}

	if (isHostOnlyTimer(lobby) && !isLobbyTimerOwner(client)) {
		return false
	}

	if (!lobby.anteTimer.controllerId) {
		return isClientReadyForAnteTimer(client)
			? setGroupAnteTimerController(client)
			: false
	}

	return isCurrentGroupAnteTimerController(client)
}

const buildLobbyTimerTraceFields = (
	client: Client,
	lobby: NonNullable<Client['lobby']>,
) => ({
	lobbyCode: lobby.code,
	lobbyType: lobby.lobbyType,
	playerId: client.id,
})

const buildAnteTimerTraceFields = (
	client: Client,
	lobby: NonNullable<Client['lobby']>,
	time: number,
) => ({
	ante: client.ante,
	controllerId: lobby.anteTimer.controllerId,
	generation: lobby.anteTimer.generation,
	...buildLobbyTimerTraceFields(client, lobby),
	time,
})

const handleAnteTimerAction = (
	client: Client,
	intent: AnteTimerIntent,
	mode: 'start' | 'pause',
) => {
	const lobby = client.lobby
	const isStart = mode === 'start'
	if (!lobby || lobby.options.timer !== true) {
		traceRuntimeEvent(isStart ? 'ante_timer.start_ignored' : 'ante_timer.pause_ignored', {
			playerId: client.id,
			reason: lobby ? 'timer_disabled' : 'no_lobby',
		})
		return
	}

	const actionName = isStart ? 'startAnteTimer' : 'pauseAnteTimer'
	if (
		intent.localTimer === true &&
		lobbyHasLocalTimerModifier(lobby) &&
		relayLocalTimerAction(client, lobby, getEnemies(client)[1], { action: actionName })
	) {
		return
	}

	if (!isHeadToHeadLobbyType(lobby.lobbyType)) {
		const allowed = isStart
			? canClientStartGroupAnteTimer(client)
			: canClientPauseGroupAnteTimer(client)
		if (!allowed) {
			traceRuntimeEvent(isStart ? 'ante_timer.start_ignored' : 'ante_timer.pause_ignored', {
				...buildLobbyTimerTraceFields(client, lobby),
				reason:
					isHostOnlyTimer(lobby) && !isLobbyTimerOwner(client)
						? 'timer_not_host'
						: isStart
							? 'not_ready_or_not_controller'
							: 'not_controller',
			})
			return
		}
	} else if (!isClientReadyForAnteTimer(client)) {
		traceRuntimeEvent(isStart ? 'ante_timer.start_ignored' : 'ante_timer.pause_ignored', {
			...buildLobbyTimerTraceFields(client, lobby),
			reason: 'not_ready_for_pvp',
		})
		return
	}

	const normalizedTime = isStart
		? lobby.anteTimer.setRunning(
				lobby.anteTimer.lockedForAnte
					? undefined
					: getLobbyAnteTimerStartTime(lobby, client),
			)
		: lobby.anteTimer.setPaused()
	const action = buildLobbyAnteTimerAction(lobby)

	traceRuntimeEvent(
		isStart ? 'ante_timer.started' : 'ante_timer.paused',
		buildAnteTimerTraceFields(client, lobby, normalizedTime),
	)
	sendAnteTimerAction(lobby, action)
	if (isStart) {
		scheduleAnteTimerExpiry(lobby)
	}
}

export const startAnteTimerAction = (
	client: Client,
	intent: AnteTimerIntent = {},
) => handleAnteTimerAction(client, intent, 'start')

export const pauseAnteTimerAction = (
	client: Client,
	intent: AnteTimerIntent = {},
) => handleAnteTimerAction(client, intent, 'pause')
