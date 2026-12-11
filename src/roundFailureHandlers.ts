import type Client from './Client.js'
import type { LifeLossReason } from './actionServerMatch.js'
import { loseClientLife } from './clientState.js'
import type Lobby from './Lobby.js'
import {
	buildLobbyAnteTimerAction,
	lobbyHasLocalAnteTimerModifier,
	lobbyHasPvpTimerModifier,
} from './lobbyAnteTimer.js'
import { isPlayerReadyForPvpBlind } from './blindRules.js'
import {
	didDuelByeBeatBlindTarget,
	hasDuelByeResult,
	isDuelByePlayer,
	markDuelByeResult,
} from './lobbyDuelCoordinator.js'
import { broadcastLobbyMatchAndSpectatorsAction } from './lobbyBroadcasts.js'
import { broadcastLobbyPlayerState } from './lobbyPlayerState/broadcasts.js'
import { loseLobbyTeamLife } from './lobbyPlayerState/lives.js'
import { getLobbyActivePlayers } from './lobbyPlayerState/queries.js'
import {
	resolveSoloEliminations,
	resolveSurvivalGameOver,
	resolveTeamsGameOver,
} from './matchGameOver.js'
import { clearPlayerActiveBlindState, clearPlayerFirstReadyState } from './playerState.js'
import { traceRuntimeEvent } from './runtimeTrace.js'
import { reconcileActiveMatchState } from './matchResolution.js'
import { handleTeamCoopBlindRoundFailure } from './teamBlindFlowHandlers.js'
import { sendMatchServerAction } from './protocol/v2/index.js'
import { isCoopLobbyType, isHeadToHeadLobbyType } from './lobbyTypes.js'

type ActiveRoundFailureLobby = NonNullable<Client['lobby']>

const getActiveRoundFailureLobby = (
	client: Client,
): ActiveRoundFailureLobby | null => {
	const lobby = client.lobby
	if (!lobby || !client.isInMatch) {
		return null
	}

	return lobby
}

const loseTeamLifeAndResolveGameOver = (
	lobby: Lobby,
	teamId: number,
	reason: LifeLossReason,
) => {
	const remainingLives = loseLobbyTeamLife(lobby, teamId, reason)
	if (remainingLives <= 0) {
		resolveTeamsGameOver(lobby, teamId)
	}
	return remainingLives
}

const resolveTeamRoundFailure = (
	lobby: ActiveRoundFailureLobby,
	client: Client,
) => {
	loseTeamLifeAndResolveGameOver(
		lobby,
		client.team ?? 1,
		'round_failed_death_on_round_loss',
	)
}

const resolveTeamLocalTimeout = (
	lobby: ActiveRoundFailureLobby,
	client: Client,
	reason: 'speedlatro_client_timeout' | 'ante_timer_expired',
	traceEvent: 'speedlatro.timeout_accepted' | 'ante_timer.local_timeout_accepted',
) => {
	const teamId = client.team ?? 1
	const remainingLives = loseTeamLifeAndResolveGameOver(
		lobby,
		teamId,
		reason,
	)
	traceRuntimeEvent(traceEvent, {
		lobbyCode: lobby.code,
		lobbyType: lobby.lobbyType,
		playerId: client.id,
		remainingLives,
		teamId,
	})
}

const resolveTeamTimerFailure = (
	lobby: Lobby,
	teamId: number,
	forgivenessLimit: number,
) => {
	if (lobby.anteTimer.consumeTeamForgiveness(teamId, forgivenessLimit)) {
		return
	}

	loseTeamLifeAndResolveGameOver(
		lobby,
		teamId,
		'ante_timer_expired',
	)
}

const resolveSoloTimerFailure = (
	lobby: Lobby,
	player: ReturnType<typeof getLobbyActivePlayers>[number],
	forgivenessLimit: number,
) => {
	if (lobby.anteTimer.consumePlayerForgiveness(player.id, forgivenessLimit)) {
		return
	}

	loseClientLife(player, 'ante_timer_expired')
}

const normalizeTimerForgivenessLimit = (value: number | undefined) =>
	Math.max(0, value ?? 0)

const resolveClientReportedLocalTimeout = (
	lobby: ActiveRoundFailureLobby,
	client: Client,
) => {
	const isSpeedlatro = lobby.options.ruleset === 'ruleset_mp_speedlatro'
	const isLocalAnteTimer =
		lobby.options.timer === true && lobbyHasLocalAnteTimerModifier(lobby)
	if (!isSpeedlatro && !isLocalAnteTimer) {
		traceRuntimeEvent('speedlatro.timeout_ignored', {
			lobbyCode: lobby.code,
			playerId: client.id,
			reason: 'ruleset_not_speedlatro',
		})
		return
	}
	if (isPlayerReadyForPvpBlind(client) || client.coopBlindActive) {
		traceRuntimeEvent('speedlatro.timeout_ignored', {
			lobbyCode: lobby.code,
			playerId: client.id,
			reason: client.coopBlindActive ? 'coop_blind_active' : 'ready_for_pvp',
		})
		return
	}

	const reason = isSpeedlatro
		? 'speedlatro_client_timeout'
		: 'ante_timer_expired'
	const traceEvent = isSpeedlatro
		? 'speedlatro.timeout_accepted'
		: 'ante_timer.local_timeout_accepted'

	if (lobby.gameMode !== 'survival' && lobby.lobbyType === 'teams') {
		resolveTeamLocalTimeout(lobby, client, reason, traceEvent)
		return
	}

	loseClientLife(client, reason)
	traceRuntimeEvent(traceEvent, {
		lobbyCode: lobby.code,
		lobbyType: lobby.lobbyType,
		playerId: client.id,
		remainingLives: client.lives,
	})
	if (lobby.gameMode === 'survival') {
		resolveSurvivalGameOver(lobby)
	} else {
		resolveSoloEliminations(lobby)
	}
}

export const expireLobbyAnteTimer = (
	lobby: Lobby,
	expectedGeneration?: number,
) => {
	if (expectedGeneration !== undefined && lobby.anteTimer.generation !== expectedGeneration) {
		traceRuntimeEvent('ante_timer.expire_ignored', {
			expectedGeneration,
			generation: lobby.anteTimer.generation,
			lobbyCode: lobby.code,
			reason: 'stale_generation',
		})
		return false
	}
	if (!lobby.isInGame || lobby.options.timer !== true) {
		traceRuntimeEvent('ante_timer.expire_ignored', {
			lobbyCode: lobby.code,
			reason: !lobby.isInGame ? 'lobby_not_in_game' : 'timer_disabled',
		})
		return false
	}

	const timerState = lobby.anteTimer.getEffectiveState()
	if (!timerState.timerStarted || timerState.time > 0) {
		traceRuntimeEvent('ante_timer.expire_ignored', {
			lobbyCode: lobby.code,
			reason: timerState.timerStarted ? 'time_remaining' : 'not_started',
			time: timerState.time,
		})
		return false
	}

	lobby.anteTimer.setPaused(0)
	broadcastLobbyMatchAndSpectatorsAction(lobby, buildLobbyAnteTimerAction(lobby))

	const expiredPlayers = getLobbyActivePlayers(lobby).filter(
		(player) => !isPlayerReadyForPvpBlind(player),
	)
	if (expiredPlayers.length === 0) {
		traceRuntimeEvent('ante_timer.expired', {
			expiredPlayers: 0,
			lobbyCode: lobby.code,
			lobbyType: lobby.lobbyType,
		})
		return true
	}

	const forgivenessLimit = normalizeTimerForgivenessLimit(
		lobby.options.timer_forgiveness,
	)
	if (lobby.gameMode !== 'survival' && lobby.lobbyType === 'teams') {
		const expiredTeamIds = new Set(
			expiredPlayers.map((player) => player.team ?? 1),
		)
		for (const teamId of expiredTeamIds) {
			resolveTeamTimerFailure(lobby, teamId, forgivenessLimit)
		}
		traceRuntimeEvent('ante_timer.expired', {
			expiredPlayers: expiredPlayers.length,
			expiredTeams: expiredTeamIds.size,
			lobbyCode: lobby.code,
			lobbyType: lobby.lobbyType,
		})
		return true
	}

	for (const player of expiredPlayers) {
		resolveSoloTimerFailure(lobby, player, forgivenessLimit)
	}
	if (lobby.gameMode === 'survival') {
		resolveSurvivalGameOver(lobby)
	} else {
		resolveSoloEliminations(lobby)
	}
	traceRuntimeEvent('ante_timer.expired', {
		expiredPlayers: expiredPlayers.length,
		lobbyCode: lobby.code,
		lobbyType: lobby.lobbyType,
	})
	return true
}

export const failRoundAction = (client: Client) => {
	const lobby = getActiveRoundFailureLobby(client)
	if (!lobby) return

	if (isDuelByePlayer(lobby, client)) {
		if (didDuelByeBeatBlindTarget(lobby, client)) {
			markDuelByeResult(lobby, client, true)
		} else if (!hasDuelByeResult(lobby, client)) {
			markDuelByeResult(lobby, client, false)
		}
		reconcileActiveMatchState(lobby)
		return
	}

	if (handleTeamCoopBlindRoundFailure(client)) {
		return
	}
	if (isCoopLobbyType(lobby.lobbyType)) {
		traceRuntimeEvent('coop.fail_round_ignored', {
			lobbyCode: lobby.code,
			playerId: client.id,
			reason: 'not_active_coop_blind',
		})
		return
	}

	if (lobby.gameMode === 'survival') {
		if (lobby.options.death_on_round_loss) {
			loseClientLife(client, 'round_failed_death_on_round_loss')
		}
		resolveSurvivalGameOver(lobby)
		return
	}

	if (lobby.lobbyType === 'teams') {
		if (lobby.options.death_on_round_loss) {
			resolveTeamRoundFailure(lobby, client)
		}
		return
	}

	if (lobby.options.death_on_round_loss) {
		loseClientLife(client, 'round_failed_death_on_round_loss')
	}
	resolveSoloEliminations(lobby)
}

export const failTimerAction = (client: Client) => {
	const lobby = getActiveRoundFailureLobby(client)
	if (!lobby) return
	if (expireLobbyAnteTimer(lobby)) {
		return
	}
	resolveClientReportedLocalTimeout(lobby, client)
}

const getHeadToHeadPvPTimerOpponent = (
	lobby: ActiveRoundFailureLobby,
	client: Client,
) => {
	if (!lobby.isInGame || !isHeadToHeadLobbyType(lobby.lobbyType)) {
		return null
	}

	const activePlayers = getLobbyActivePlayers(lobby)
	if (activePlayers.length !== 2) {
		return null
	}

	const opponent = activePlayers.find((player) => player.id !== client.id)
	if (!opponent) {
		return null
	}

	const bothPlayersAreInActivePvpBlind = [client, opponent].every(
		(player) =>
			player.activeBlindStarted &&
			!player.coopBlindActive &&
			player.activeBlindKind === 'pvp',
	)
	return bothPlayersAreInActivePvpBlind ? opponent : null
}

const isActiveGroupPvpTimerTimeout = (
	lobby: ActiveRoundFailureLobby,
	client: Client,
) =>
	lobby.isInGame &&
	!isHeadToHeadLobbyType(lobby.lobbyType) &&
	lobby.options.timer === true &&
	lobbyHasPvpTimerModifier(lobby) &&
	client.activeBlindStarted &&
	!client.coopBlindActive &&
	client.activeBlindKind === 'pvp' &&
	!client.pvpTimedOut &&
	!isDuelByePlayer(lobby, client)

export const failPvPTimerAction = (client: Client) => {
	const lobby = getActiveRoundFailureLobby(client)
	if (!lobby) return

	const opponent = getHeadToHeadPvPTimerOpponent(lobby, client)
	if (opponent) {
		const previousLives = client.lives
		loseClientLife(client, 'pvp_result')
		if (client.lives === previousLives) {
			traceRuntimeEvent('pvp_timer.fail_ignored', {
				lobbyCode: lobby.code,
				playerId: client.id,
				reason: 'life_loss_blocked',
			})
			return
		}

		if (resolveSoloEliminations(lobby, { deferDuelPairing: true })) {
			return
		}

		for (const player of [client, opponent]) {
			clearPlayerFirstReadyState(player)
			clearPlayerActiveBlindState(player)
		}

		sendMatchServerAction(opponent, {
			action: 'endPvP',
			lost: false,
			pvpTimerLost: true,
		})
		sendMatchServerAction(client, {
			action: 'endPvP',
			lost: true,
			pvpTimerLost: true,
		})
		return
	}

	if (!isActiveGroupPvpTimerTimeout(lobby, client)) {
		traceRuntimeEvent('pvp_timer.fail_ignored', {
			lobbyCode: lobby.code,
			lobbyType: lobby.lobbyType,
			playerId: client.id,
			reason: 'not_active_head_to_head_pvp_blind',
		})
		return
	}

	client.pvpTimedOut = true
	client.handsLeft = 0
	broadcastLobbyPlayerState(lobby, client)
	reconcileActiveMatchState(lobby)
}
