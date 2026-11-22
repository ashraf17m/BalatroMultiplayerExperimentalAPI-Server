import assert from 'node:assert/strict'
import test from 'node:test'
import {
	assertEnvelopeCountByAction,
	clearSent,
	createLobbyMatch,
	dispatchClientProtocolAction,
	getSinglePayloadByAction,
} from './helpers.js'

test('co-op boss blind rejects later different reports for a finalized ante', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop')

	dispatchClientProtocolAction(
		'coopBossBlind',
		{ phase: 'result', ante: 2, bossKey: 'bl_ox' },
		sender,
	)

	assert.equal(lobby.teamState.getBossBlind(0, 2)?.bossKey, 'bl_ox')
	assert.equal(lobby.teamState.getBossBlind(0, 2)?.revision, 1)
	assert.equal(getSinglePayloadByAction(target, 'coopBossBlind').bossKey, 'bl_ox')

	clearSent(sender, target, outsider)

	dispatchClientProtocolAction(
		'coopBossBlind',
		{ phase: 'result', ante: 2, bossKey: 'bl_hook' },
		target,
	)

	assert.equal(lobby.teamState.getBossBlind(0, 2)?.bossKey, 'bl_ox')
	assert.equal(lobby.teamState.getBossBlind(0, 2)?.revision, 1)
	assert.deepEqual(getSinglePayloadByAction(target, 'coopBossBlind'), {
		phase: 'result',
		ante: 2,
		revision: 1,
		sourcePlayerId: sender.id,
		bossKey: 'bl_ox',
		isReroll: false,
	})
	assertEnvelopeCountByAction(sender, 'coopBossBlind', 0)
	assertEnvelopeCountByAction(outsider, 'coopBossBlind', 0)
})

test('co-op boss blind accepts only the reroll source result while a reroll is pending', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop')

	dispatchClientProtocolAction(
		'coopBossBlind',
		{ phase: 'result', ante: 2, bossKey: 'bl_ox' },
		sender,
	)
	clearSent(sender, target, outsider)

	dispatchClientProtocolAction('coopBossBlind', { phase: 'start', ante: 2 }, sender)
	assert.deepEqual(getSinglePayloadByAction(target, 'coopBossBlind'), {
		phase: 'start',
		ante: 2,
		revision: 2,
		sourcePlayerId: sender.id,
		isReroll: true,
	})
	clearSent(sender, target, outsider)

	dispatchClientProtocolAction(
		'coopBossBlind',
		{ phase: 'result', ante: 2, bossKey: 'bl_hook' },
		target,
	)

	assert.equal(lobby.teamState.getBossBlind(0, 2)?.bossKey, 'bl_ox')
	assert.equal(lobby.teamState.getBossBlind(0, 2)?.revision, 1)
	assertEnvelopeCountByAction(sender, 'coopBossBlind', 0)
	assertEnvelopeCountByAction(target, 'coopBossBlind', 0)
	assertEnvelopeCountByAction(outsider, 'coopBossBlind', 0)

	dispatchClientProtocolAction(
		'coopBossBlind',
		{ phase: 'result', ante: 2, bossKey: 'bl_wall' },
		sender,
	)

	assert.equal(lobby.teamState.getBossBlind(0, 2)?.bossKey, 'bl_wall')
	assert.equal(lobby.teamState.getBossBlind(0, 2)?.revision, 2)
	assert.deepEqual(getSinglePayloadByAction(target, 'coopBossBlind'), {
		phase: 'result',
		ante: 2,
		revision: 2,
		sourcePlayerId: sender.id,
		bossKey: 'bl_wall',
		isReroll: true,
	})
})
