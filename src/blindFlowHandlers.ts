import type Client from './Client.js'
import { parseFiniteInsaneInt } from './InsaneInt.js'
import type { ActionHandlerArgs, ActionPlayHand } from './actions.js'
import {
	didDuelByeBeatBlindTarget,
	hasDuelByeResult,
	isDuelByePlayer,
	markDuelByeResult,
	setDuelByeBlindTarget,
} from './lobbyDuelCoordinator.js'
import { broadcastLobbyPlayerState } from './lobbyPlayerState/broadcasts.js'
import { reconcileActiveMatchState } from './matchResolution.js'
import { sendSystemError } from './protocol/v2/index.js'
import { handleTeamCoopBlindPlayHand } from './teamBlindFlowHandlers.js'

const normalizeHandsLeft = (handsLeft: number) =>
	Math.max(0, Math.floor(handsLeft))

export const playHandAction = (
	{ handsLeft, score, blindTarget }: ActionHandlerArgs<ActionPlayHand>,
	client: Client,
) => {
	const lobby = client.lobby

	if (lobby === null) {
		sendSystemError(client, 'You are not in an active match.')
		return
	}

	if (!lobby.isInGame || !client.isInMatch || client.pvpTimedOut) {
		return
	}

	if (isDuelByePlayer(lobby, client) && hasDuelByeResult(lobby, client)) {
		return
	}

	const parsedScore = parseFiniteInsaneInt(String(score))
	if (!parsedScore) {
		sendSystemError(client, 'Invalid score.')
		return
	}

	const parsedBlindTarget = typeof blindTarget === 'string'
		? parseFiniteInsaneInt(blindTarget)
		: null
	if (blindTarget !== undefined && !parsedBlindTarget) {
		sendSystemError(client, 'Invalid blind target.')
		return
	}

	client.score = parsedScore
	client.handsLeft = normalizeHandsLeft(handsLeft)
	if (parsedBlindTarget) {
		setDuelByeBlindTarget(lobby, client, parsedBlindTarget)
	}
	if (isDuelByePlayer(lobby, client)) {
		if (didDuelByeBeatBlindTarget(lobby, client)) {
			markDuelByeResult(lobby, client, true)
		} else if (parsedBlindTarget && client.handsLeft <= 0) {
			markDuelByeResult(lobby, client, false)
		}
	}

	lobby.matchReplay.recordEvent({
		actorId: client.id,
		scope: 'player',
		type: 'PLAYER_ROUND_UPDATE',
		data: {
			score: parsedScore.toString(),
			handsLeft: client.handsLeft,
			blindTarget: parsedBlindTarget?.toString(),
		},
	})
	broadcastLobbyPlayerState(lobby, client)

	if (handleTeamCoopBlindPlayHand(parsedBlindTarget, client)) {
		return
	}

	reconcileActiveMatchState(lobby)
}
