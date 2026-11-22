import test from 'node:test'
import Lobby from '../src/Lobby.js'
import {
	asteroidAction,
	eatPizzaAction,
	letsGoGamblingNemesisAction,
	magnetAction,
	magnetResponseAction,
	removePhantomAction,
	sendPhantomAction,
	soldJokerAction,
	spentLastShopAction,
} from '../src/relayHandlers.js'
import { moddedAction } from '../src/headToHeadHandlers.js'
import {
	assertClientProtocolPayloadRejected,
	assertEnvelopeCountByAction,
	assertNoEnvelopeByAction,
	assertNoSent,
	assertSinglePayloadIncludes,
	clearSent,
	createLobbyMatch,
	createRecordedClient,
	dispatchClientProtocolAction,
} from './helpers.js'

const createHeadToHeadMatch = () => {
	const host = createRecordedClient()
	const guest = createRecordedClient()
	const lobby = new Lobby(host, 'attrition', '1v1')
	lobby.attachFreshClient(guest)
	lobby.isInGame = true
	host.isInMatch = true
	guest.isInMatch = true
	clearSent(host, guest)
	return { lobby, host, guest }
}

const createClearedFfaMatch = () => {
	const match = createLobbyMatch('ffa', true)
	clearSent(match.sender, match.target, match.outsider)
	return match
}

test('basic feature relay actions forward only to active enemies with sender identity', () => {
	const { sender, target, outsider } = createClearedFfaMatch()

	removePhantomAction({ key: 'phantom-key' }, sender)
	soldJokerAction(sender)
	spentLastShopAction({ amount: 4 }, sender)

	for (const enemy of [target, outsider]) {
		assertSinglePayloadIncludes(enemy, 'removePhantom', { key: 'phantom-key' })
		assertSinglePayloadIncludes(enemy, 'soldJoker', { playerId: sender.id })
		assertSinglePayloadIncludes(enemy, 'spentLastShop', { amount: 4 })
	}
	assertNoSent(sender)
})

test('nemesis feature actions target only the assigned nemesis in FFA', () => {
	const { sender, target, outsider } = createClearedFfaMatch()
	sender.nemesisPlayerId = target.id

	sendPhantomAction({ key: 'phantom-key' }, sender)
	asteroidAction(sender)
	letsGoGamblingNemesisAction(sender)
	eatPizzaAction({ whole: 1 }, sender)
	magnetAction(sender)

	assertSinglePayloadIncludes(target, 'sendPhantom', {
		key: 'phantom-key',
		playerId: sender.id,
	})
	assertSinglePayloadIncludes(target, 'asteroid', { playerId: sender.id })
	assertSinglePayloadIncludes(target, 'letsGoGamblingNemesis', {
		playerId: sender.id,
	})
	assertSinglePayloadIncludes(target, 'eatPizza', {
		whole: 1,
		playerId: sender.id,
	})
	assertEnvelopeCountByAction(target, 'magnet', 1)
	assertNoEnvelopeByAction(outsider, 'sendPhantom')
	assertNoEnvelopeByAction(outsider, 'asteroid')
	assertNoEnvelopeByAction(outsider, 'letsGoGamblingNemesis')
	assertNoEnvelopeByAction(outsider, 'eatPizza')
	assertNoEnvelopeByAction(outsider, 'magnet')
	assertNoSent(sender)
})

test('nemesis feature actions ignore missing or inactive nemesis targets', () => {
	const { sender, target, outsider } = createClearedFfaMatch()
	sender.nemesisPlayerId = outsider.id
	outsider.isInMatch = false

	asteroidAction(sender)
	letsGoGamblingNemesisAction(sender)
	eatPizzaAction({ whole: 1 }, sender)
	magnetAction(sender)
	sendPhantomAction({ key: 'phantom-key' }, sender)

	assertNoSent(sender, target, outsider)
})

test('feature relays do not route from clients without a live enemy set', () => {
	const sender = createRecordedClient()
	const enemy = createRecordedClient()

	sendPhantomAction({ key: 'missing-lobby' }, sender)
	asteroidAction(sender)
	magnetAction(sender)
	magnetResponseAction({ key: 'no-target' }, sender)

	assertNoSent(sender, enemy)
})

test('feature relays ignore lobby spectators while a match is active', () => {
	const { sender, target, outsider } = createClearedFfaMatch()
	outsider.isInMatch = false

	sendPhantomAction({ key: 'active-only' }, sender)

	assertNoEnvelopeByAction(target, 'sendPhantom')
	assertNoSent(sender, outsider)
})

test('magnetAction does not fall back to the first active enemy without a nemesis', () => {
	const { sender, target, outsider } = createClearedFfaMatch()

	magnetAction(sender)

	assertNoEnvelopeByAction(target, 'magnet')
	assertNoEnvelopeByAction(outsider, 'magnet')
})

test('magnetResponseAction relays the response key to all active enemies', () => {
	const { sender, target, outsider } = createClearedFfaMatch()

	magnetResponseAction({ key: 'j_magnet' }, sender)

	for (const enemy of [target, outsider]) {
		assertSinglePayloadIncludes(enemy, 'magnetResponse', { key: 'j_magnet' })
	}
})

test('moddedAction routes head-to-head payloads to the opponent by default', () => {
	const { host, guest } = createHeadToHeadMatch()

	moddedAction({ mod: 'example', payload: 'payload' }, host)

	assertNoEnvelopeByAction(host, 'moddedAction')
	assertSinglePayloadIncludes(guest, 'moddedAction', {
		fromPlayerId: host.id,
		mod: 'example',
		payload: 'payload',
	})
})

test('moddedAction can broadcast in a valid head-to-head lobby and ignores invalid lobby shapes', () => {
	const { host, guest } = createHeadToHeadMatch()
	moddedAction({ target: 'all', kind: 'notice' }, host)

	assertSinglePayloadIncludes(host, 'moddedAction', { fromPlayerId: host.id })
	assertSinglePayloadIncludes(guest, 'moddedAction', { kind: 'notice' })

	const invalid = createLobbyMatch('ffa', true)
	clearSent(invalid.target)
	moddedAction({ target: 'all', kind: 'invalid' }, invalid.sender)
	assertNoSent(invalid.target)
})

test('protocol v2 moddedAction preserves custom compatibility fields through relay', () => {
	const { host, guest } = createHeadToHeadMatch()

	dispatchClientProtocolAction(
		'moddedAction',
		{
			modId: 'compat-mod',
			modAction: 'sync-state',
			target: 'all',
			customScore: 'e1e20',
			enabled: true,
		},
		host,
	)

	for (const client of [host, guest]) {
		assertSinglePayloadIncludes(client, 'moddedAction', {
			fromPlayerId: host.id,
			modId: 'compat-mod',
			modAction: 'sync-state',
			customScore: 'e1e20',
			enabled: true,
		})
	}
})

test('protocol v2 moddedAction rejects invalid relay targets before dispatch', () => {
	const { host, guest } = createHeadToHeadMatch()

	assertClientProtocolPayloadRejected('moddedAction', {
		modId: 'compat-mod',
		modAction: 'sync-state',
		target: 'everyone',
	}, host)

	assertNoEnvelopeByAction(guest, 'moddedAction')
})
