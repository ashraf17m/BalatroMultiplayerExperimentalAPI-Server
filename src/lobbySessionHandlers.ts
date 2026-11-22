import type Client from './Client.js'
import type { ActionHandlerArgs, ActionUsername } from './actions.js'
import { broadcastLobbyPlayerUpdated } from './lobbyBroadcasts.js'
import { lobbyRequiresReady } from './lobbyRules.js'
import { recordPlayerName } from './playerDirectory.js'
import { sendUtilityServerAction } from './protocol/v2/serverSend.js'

export const usernameAction = (
	{ username, blindCol, blindTargetScale, modHash }: ActionHandlerArgs<ActionUsername>,
	client: Client,
) => {
	client.username = username
	recordPlayerName(client, username)
	client.blindCol =
		blindCol === undefined
			? 1
			: Math.max(1, Math.min(25, Math.floor(blindCol)))
	client.blindTargetScale =
		blindTargetScale === undefined
			? client.blindTargetScale
			: Math.max(0, blindTargetScale)
	client.modHash = modHash

	if (client.lobby) {
		broadcastLobbyPlayerUpdated(client.lobby, client)
	}
}

export const readyLobbyAction = (client: Client) => {
	if (!client.lobby || !lobbyRequiresReady(client.lobby)) {
		return
	}

	if (client.isSpectator) {
		return
	}

	client.isReadyLobby = true
	broadcastLobbyPlayerUpdated(client.lobby, client)
}

export const unreadyLobbyAction = (client: Client) => {
	if (!client.lobby || !lobbyRequiresReady(client.lobby)) {
		return
	}

	client.isReadyLobby = false
	broadcastLobbyPlayerUpdated(client.lobby, client)
}

export const keepAliveAction = (client: Client) => {
	sendUtilityServerAction(client, { action: 'keepAliveAck' })
}
