import type Client from './Client.js'
import type {
	ActionAsteroid,
	ActionEatPizza,
	ActionHandlerArgs,
	ActionMagnet,
	ActionLetsGoGamblingNemesis,
	ActionMagnetResponse,
	ActionRemovePhantom,
	ActionSendPhantom,
	ActionSoldJoker,
	ActionSpentLastShop,
} from './actions.js'
import { getEnemies } from './lobbyPlayerState/queries.js'
import {
	broadcastProtocolV2Action,
	sendFeatureServerAction,
} from './protocol/v2/index.js'

type RelayedFeatureAction =
	| ActionSendPhantom
	| ActionRemovePhantom
	| ActionAsteroid
	| ActionLetsGoGamblingNemesis
	| ActionEatPizza
	| ActionMagnet
	| ActionMagnetResponse
	| ActionSoldJoker
	| ActionSpentLastShop

const recordRelayEvent = (
	client: Client,
	type: string,
	data: Record<string, unknown>,
) => {
	const lobby = client.lobby
	if (!lobby || !lobby.isInGame || !client.isInMatch) return
	lobby.matchReplay.recordEvent({
		actorId: client.id,
		scope: 'player',
		type,
		data,
	})
}

const relayToEnemies = (
	client: Client,
	replayType: string,
	createAction: (playerId: string) => RelayedFeatureAction,
	replayData: Record<string, unknown> = {},
) => {
	const [, enemies] = getEnemies(client)
	recordRelayEvent(client, replayType, replayData)

	broadcastProtocolV2Action(enemies, createAction(client.id))
}

const relayToNemesis = (
	client: Client,
	replayType: string,
	createAction: (playerId: string) => RelayedFeatureAction,
	replayData: Record<string, unknown> = {},
) => {
	const [, enemies] = getEnemies(client)
	const nemesis = enemies.find((enemy) => enemy.id === client.nemesisPlayerId)

	if (!nemesis) return

	recordRelayEvent(client, replayType, {
		...replayData,
		targetPlayerId: nemesis.id,
	})
	sendFeatureServerAction(nemesis, createAction(client.id))
}

export const sendPhantomAction = (
	{ key }: ActionHandlerArgs<ActionSendPhantom>,
	client: Client,
) => {
	relayToNemesis(
		client,
		'PHANTOM_ADD',
		(playerId) => ({
			action: 'sendPhantom',
			key,
			playerId,
		}),
		{ key },
	)
}

export const removePhantomAction = (
	{ key }: ActionHandlerArgs<ActionRemovePhantom>,
	client: Client,
) => {
	relayToEnemies(
		client,
		'PHANTOM_REMOVE',
		(playerId) => ({
			action: 'removePhantom',
			key,
			playerId,
		}),
		{ key },
	)
}

export const asteroidAction = (client: Client) => {
	relayToNemesis(client, 'ASTEROID', (playerId) => ({
		action: 'asteroid',
		playerId,
	}))
}

export const letsGoGamblingNemesisAction = (client: Client) => {
	relayToNemesis(client, 'LETS_GO_GAMBLING', (playerId) => ({
		action: 'letsGoGamblingNemesis',
		playerId,
	}))
}

export const eatPizzaAction = (
	{ whole }: ActionHandlerArgs<ActionEatPizza>,
	client: Client,
) => {
	relayToNemesis(
		client,
		'EAT_PIZZA',
		(playerId) => ({
			action: 'eatPizza',
			whole,
			playerId,
		}),
		{ whole },
	)
}

export const soldJokerAction = (client: Client) => {
	relayToEnemies(client, 'SOLD_JOKER', (playerId) => ({
		action: 'soldJoker',
		playerId,
	}))
}

export const spentLastShopAction = (
	{ amount }: ActionHandlerArgs<ActionSpentLastShop>,
	client: Client,
) => {
	relayToEnemies(
		client,
		'SPENT_LAST_SHOP',
		(playerId) => ({
			action: 'spentLastShop',
			amount,
			playerId,
		}),
		{ amount },
	)
}

export const magnetAction = (client: Client) => {
	relayToNemesis(client, 'MAGNET_REQUEST', () => ({ action: 'magnet' }))
}

export const magnetResponseAction = (
	{ key }: ActionHandlerArgs<ActionMagnetResponse>,
	client: Client,
) => {
	relayToEnemies(
		client,
		'MAGNET_RESPONSE',
		() => ({ action: 'magnetResponse', key }),
		{ key },
	)
}
