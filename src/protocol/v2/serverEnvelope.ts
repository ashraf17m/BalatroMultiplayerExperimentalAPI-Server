import type { ActionServerToClient } from '../../actions.js'
import {
	type PreparedProtocolV2Frame,
	prepareProtocolV2Frame,
	sendPreparedProtocolV2Envelope,
} from '../../socket/socketSend.js'
import {
	type ProtocolV2Envelope,
	createProtocolV2Envelope,
} from './messages/index.js'
import { findProtocolV2DescriptorForAction } from './routeDescriptors.js'

type ProtocolV2CapableClient = {
	sendAction: (action: ActionServerToClient) => void
	sendProtocolV2: (envelope: ProtocolV2Envelope) => void
}

const UTILITY_SERVER_ACTIONS = new Set(['keepAlive', 'keepAliveAck'])

export const buildProtocolV2EnvelopeFromAction = (
	action: ActionServerToClient,
): ProtocolV2Envelope | null => {
	const descriptor = findProtocolV2DescriptorForAction(
		action.action,
		'server_to_client',
	)
	if (!descriptor) {
		return null
	}

	const { action: _actionName, ...payload } = action as Record<
		string,
		unknown
	> & {
		action: string
	}

	return createProtocolV2Envelope(
		{
			version: 2,
			...descriptor,
		},
		payload,
	)
}

export const sendProtocolV2EnvelopeAction = (
	client: ProtocolV2CapableClient,
	action: ActionServerToClient,
) => {
	const envelope = buildProtocolV2EnvelopeFromAction(action)
	if (!envelope) {
		throw new Error(
			`Missing protocol v2 descriptor for server action "${action.action}"`,
		)
	}

	client.sendProtocolV2(envelope)
}

export const sendProtocolV2EnvelopeOrUtilityAction = (
	client: ProtocolV2CapableClient,
	action: ActionServerToClient,
) => {
	if (isUtilityServerAction(action.action)) {
		client.sendAction(action)
		return
	}

	sendProtocolV2EnvelopeAction(client, action)
}

export const broadcastProtocolV2Action = <TClient extends ProtocolV2CapableClient>(
	clients: Iterable<TClient>,
	action: ActionServerToClient,
	predicate?: (client: TClient) => boolean,
) => {
	if (isUtilityServerAction(action.action)) {
		for (const client of clients) {
			if (!predicate || predicate(client)) {
				client.sendAction(action)
			}
		}
		return
	}

	let preparedFrame: PreparedProtocolV2Frame | null = null
	for (const client of clients) {
		if (predicate && !predicate(client)) {
			continue
		}
		if (!preparedFrame) {
			const envelope = buildProtocolV2EnvelopeFromAction(action)
			if (!envelope) {
				throw new Error(
					`Missing protocol v2 descriptor for server action "${action.action}"`,
				)
			}
			preparedFrame = prepareProtocolV2Frame(envelope)
		}
		sendPreparedProtocolV2Envelope(client.sendProtocolV2, preparedFrame)
	}
}

export const isUtilityServerAction = (action: string) =>
	UTILITY_SERVER_ACTIONS.has(action)
