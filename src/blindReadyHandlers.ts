import type Client from './Client.js'
import type {
	ActionHandlerArgs,
	ActionReadyBlind,
	ActionStartBlind,
	BlindKind,
	BlindRow,
} from './actions.js'
import {
	blindReadySatisfied,
	hasDisconnectedMatchBlocker,
	hasDisconnectedSharedBlindBlocker,
	isBlindKindValidForRow,
	isPlayerReadyForPvpBlind,
	normalizeBlindKind,
	normalizeBlindRow,
} from './blindRules.js'
import { SPEEDRUN_REWARD_WINDOW_MS } from './constants.js'
import { pauseLobbyAnteTimerForControllerRelease } from './lobbyAnteTimerBroadcasts.js'
import { resetLobbyAnteTimer } from './lobbyAnteTimer.js'
import { broadcastLobbyMatchPlayerStates } from './lobbyPlayerState/broadcasts.js'
import {
	getLobbyActivePlayers,
	isPlayerExcludedFromActiveMatch,
} from './lobbyPlayerState/queries.js'
import {
	clearPendingBlindReadyState,
	markPlayerReadyForBlind,
	markPlayerFirstReadyForBlind,
	preparePlayerForStartedBlind,
} from './playerState.js'
import { sendMatchServerAction, sendSystemError } from './protocol/v2/index.js'
import { isCoopLobbyType, isDuelsLobbyType } from './lobbyTypes.js'
import {
	ensureDuelRound,
	hasDuelByeResult,
} from './lobbyDuelCoordinator.js'
import {
	getClientSharedSyncGroupId,
	lobbyUsesSharedSyncGroup,
} from './sharedSyncGroups.js'
import { startTeamCoopBlindIfReady } from './teamBlindFlowHandlers.js'

const resetPlayersForStartedBlind = (players: Client[]) => {
	for (const player of players) {
		preparePlayerForStartedBlind(player)
	}
}

const getReadyBlindStates = (players: Client[]) =>
	new Map(
		players.map((player) => [
			player.id,
			{
				blindRow: player.readyBlindRow,
				blindKind: player.readyBlindKind,
			},
		]),
	)

const setPvpReadyTimestamp = (
	player: Client,
	blindKind: BlindKind,
	now: number,
) => {
	player.pvpReadyAt = blindKind === 'pvp' ? now : null
}

const getActivePlayersById = (players: Client[]) =>
	new Map(players.map((player) => [player.id, player]))

const getReadyNemesis = (
	player: Client,
	activePlayersById: Map<string, Client>,
) => {
	const nemesisPlayerId = player.nemesisPlayerId
	if (!nemesisPlayerId) {
		return null
	}

	const nemesis = activePlayersById.get(nemesisPlayerId)
	return nemesis && isPlayerReadyForPvpBlind(nemesis) ? nemesis : null
}

const readyWithinSpeedrunWindow = (player: Client, nemesis: Client) => {
	if (player.pvpReadyAt == null || nemesis.pvpReadyAt == null) {
		return false
	}

	return (
		Math.abs(player.pvpReadyAt - nemesis.pvpReadyAt) <=
		SPEEDRUN_REWARD_WINDOW_MS
	)
}

const awardNemesisSpeedrunRewards = (activePlayers: Client[]) => {
	const activePlayersById = getActivePlayersById(activePlayers)

	for (const player of activePlayers) {
		if (player.firstReady || !isPlayerReadyForPvpBlind(player)) {
			continue
		}

		const nemesis = getReadyNemesis(player, activePlayersById)
		if (!nemesis || !readyWithinSpeedrunWindow(player, nemesis)) {
			continue
		}

		markPlayerFirstReadyForBlind(player)
		sendMatchServerAction(player, { action: 'speedrun' })
	}
}

const buildStartBlindAction = (
	lobby: NonNullable<Client['lobby']>,
	player: Client,
	readyBlindStates: Map<
		string,
		{ blindRow: BlindRow | null; blindKind: BlindKind | null }
	>,
): ActionStartBlind => {
	const readyBlind = readyBlindStates.get(player.id)
	const action: ActionStartBlind = { action: 'startBlind' }

	if (readyBlind?.blindRow) {
		action.blindRow = readyBlind.blindRow
	}
	if (readyBlind?.blindKind) {
		action.blindKind = readyBlind.blindKind
	}
	if (isDuelsLobbyType(lobby.lobbyType)) {
		action.duelRole = lobby.duelState.isBye(player.id) ? 'bye' : 'pair'
	}

	return action
}

const pauseAnteTimerForUnreadyController = (client: Client) => {
	const lobby = client.lobby
	if (
		!lobby ||
		lobby.anteTimer.controllerId !== client.id
	) {
		return
	}

	pauseLobbyAnteTimerForControllerRelease(lobby, client.id)
}

const broadcastGlobalBlindStart = (
	lobby: Client['lobby'],
	{ syncDuelAndSpeedrun = true } = {},
) => {
	if (!lobby) {
		return false
	}

	const activePlayers = getLobbyActivePlayers(lobby)
	if (activePlayers.length === 0) {
		return false
	}

	if (syncDuelAndSpeedrun) {
		ensureDuelRound(lobby)
	}
	const readyBlindStates = getReadyBlindStates(activePlayers)
	resetLobbyAnteTimer(lobby)

	if (syncDuelAndSpeedrun) {
		awardNemesisSpeedrunRewards(activePlayers)
	}

	resetPlayersForStartedBlind(activePlayers)
	lobby.teamState.clearBlindTargets()
	lobby.teamState.clearLifeBlockers()
	lobby.teamState.clearResolvedCoopTeams()

	for (const player of activePlayers) {
		sendMatchServerAction(
			player,
			buildStartBlindAction(lobby, player, readyBlindStates),
		)
	}
	broadcastLobbyMatchPlayerStates(lobby, activePlayers)

	return true
}

const tryStartPendingPvpBlindIfReady = (
	lobby: Client['lobby'],
): boolean => {
	if (!lobby || hasDisconnectedMatchBlocker(lobby)) {
		return false
	}
	if (isCoopLobbyType(lobby.lobbyType)) {
		return false
	}

	const activePlayers = getLobbyActivePlayers(lobby)
	if (activePlayers.length === 0) {
		return false
	}

	const readyStarter = activePlayers.find(
		isPlayerReadyForPvpBlind,
	)
	if (!readyStarter || !readyStarter.readyBlindRow) {
		return false
	}

	if (
		!blindReadySatisfied(lobby, readyStarter, readyStarter.readyBlindRow, 'pvp')
	) {
		return false
	}

	return broadcastGlobalBlindStart(lobby)
}

const isPendingGroupedBlindStarter = (player: Client) =>
	player.isReady &&
	player.readyBlindKind != null &&
	player.readyBlindKind !== 'pvp' &&
	player.readyBlindRow != null

const hasDisconnectedGroupedBlindBlocker = (
	lobby: NonNullable<Client['lobby']>,
	player: Client,
) => {
	if (!lobbyUsesSharedSyncGroup(lobby)) {
		return false
	}

	return hasDisconnectedSharedBlindBlocker(lobby, player)
}

const tryStartPendingGroupedBlindIfReady = (
	lobby: Client['lobby'],
): boolean => {
	if (!lobby) {
		return false
	}

	if (!lobbyUsesSharedSyncGroup(lobby)) {
		return false
	}

	let started = false
	const checkedGroups = new Set<string>()
	for (const readyStarter of getLobbyActivePlayers(lobby)) {
		if (
			!isPendingGroupedBlindStarter(readyStarter) ||
			!readyStarter.readyBlindRow ||
			!readyStarter.readyBlindKind
		) {
			continue
		}

		const groupId = getClientSharedSyncGroupId(readyStarter)
		const groupKey = `${groupId}:${readyStarter.readyBlindRow}:${readyStarter.readyBlindKind}`
		if (checkedGroups.has(groupKey)) {
			continue
		}
		checkedGroups.add(groupKey)

		if (
			hasDisconnectedGroupedBlindBlocker(lobby, readyStarter) ||
			!blindReadySatisfied(
				lobby,
				readyStarter,
				readyStarter.readyBlindRow,
				readyStarter.readyBlindKind,
			)
		) {
			continue
		}

		if (startTeamCoopBlindIfReady(readyStarter, readyStarter.readyBlindKind)) {
			started = true
		}
	}

	return started
}

export const tryStartPendingBlindIfReady = (
	lobby: Client['lobby'],
): boolean => {
	return (
		tryStartPendingPvpBlindIfReady(lobby) ||
		tryStartPendingGroupedBlindIfReady(lobby)
	)
}

export const readyBlindAction = (
	{
		blindRow,
		blindKind,
		handsLeft,
		blindTarget,
	}: ActionHandlerArgs<ActionReadyBlind>,
	client: Client,
) => {
	const lobby = client.lobby
	if (!lobby) return
	if (!client.isInMatch) return
	if (hasDuelByeResult(lobby, client)) return
	const normalizedBlindRow = normalizeBlindRow(blindRow)
	const normalizedBlindKind = normalizeBlindKind(blindKind)
	if (
		!normalizedBlindRow ||
		!normalizedBlindKind ||
		!isBlindKindValidForRow(normalizedBlindRow, normalizedBlindKind)
	) {
		sendSystemError(client, 'Invalid blind ready target.')
		return
	}
	if (isCoopLobbyType(lobby.lobbyType) && normalizedBlindKind === 'pvp') {
		sendSystemError(client, 'PvP blinds are not available in co-op.')
		return
	}

	markPlayerReadyForBlind(client, {
		row: normalizedBlindRow,
		kind: normalizedBlindKind,
		handsLeft,
		blindTarget,
	})
	setPvpReadyTimestamp(client, normalizedBlindKind, Date.now())
	lobby.matchReplay.recordEvent({
		actorId: client.id,
		scope: 'player',
		type: 'BLIND_READY',
		data: { blindRow: normalizedBlindRow, blindKind: normalizedBlindKind },
	})
	ensureDuelRound(lobby)

	const allReady = blindReadySatisfied(
		lobby,
		client,
		normalizedBlindRow,
		normalizedBlindKind,
	)
	if (normalizedBlindKind === 'pvp') {
		awardNemesisSpeedrunRewards(getLobbyActivePlayers(lobby))
	}

	if (!allReady) {
		return
	}

	if (
		normalizedBlindKind !== 'pvp' &&
		hasDisconnectedGroupedBlindBlocker(lobby, client)
	) {
		return
	}

	if (startTeamCoopBlindIfReady(client, normalizedBlindKind)) {
		return
	}

	if (
		(normalizedBlindKind === 'pvp' || isDuelsLobbyType(lobby.lobbyType)) &&
		hasDisconnectedMatchBlocker(lobby)
	) {
		return
	}

	broadcastGlobalBlindStart(lobby, { syncDuelAndSpeedrun: normalizedBlindKind !== 'pvp' })
}

export const unreadyBlindAction = (client: Client) => {
	const lobby = client.lobby
	if (lobby && isPlayerExcludedFromActiveMatch(lobby, client)) {
		return
	}
	pauseAnteTimerForUnreadyController(client)
	clearPendingBlindReadyState(client)
	if (lobby && client.isInMatch) {
		lobby.matchReplay.recordEvent({
			actorId: client.id,
			scope: 'player',
			type: 'BLIND_UNREADY',
			data: {},
		})
	}
}
