import assert from 'node:assert/strict'
import test from 'node:test'
import { sendTeamMoneyAction, syncMoneyAction } from '../src/teamMoneyHandlers.js'
import {
	assertClientProtocolActionHandled,
	assertClientProtocolPayloadRejected,
	assertNoEnvelopeByAction,
	assertSinglePayloadEquals,
	assertSystemError,
	createLobbyMatch,
	createRecordedClient,
	type RecordedClient,
} from './helpers.js'

const assertTeamMoneyRejected = (
	sender: RecordedClient,
	target: RecordedClient,
	expectedSenderMoney: number,
	expectedTargetMoney: number,
	errorPattern: RegExp,
) => {
	assert.equal(sender.reportedMoney, expectedSenderMoney)
	assert.equal(target.reportedMoney, expectedTargetMoney)
	assertNoEnvelopeByAction(sender, 'moneyUpdate')
	assertNoEnvelopeByAction(target, 'moneyUpdate')
	assertSystemError(sender, errorPattern)
}

test('syncMoneyAction stores the client-reported finite whole-dollar balance', () => {
	const client = createRecordedClient()

	syncMoneyAction({ money: 12.9 }, client)

	assert.equal(client.reportedMoney, 12)
})

test('team_money_sync option disables reported money updates in teams lobbies', () => {
	const { lobby, sender } = createLobbyMatch()
	lobby.options.team_money_sync = false
	sender.reportedMoney = 4

	syncMoneyAction({ money: 12.9 }, sender)

	assert.equal(sender.reportedMoney, 4)
})

test('team_money_sync option disables reported money updates in co-op lobbies', () => {
	const { lobby, sender } = createLobbyMatch('coop')
	lobby.gameMode = 'coop'
	lobby.options.team_money_sync = false
	sender.reportedMoney = 4

	syncMoneyAction({ money: 12.9 }, sender)

	assert.equal(sender.reportedMoney, 4)
})

test('sendTeamMoneyAction routes transfer deltas and tracks both balances', () => {
	const { sender, target } = createLobbyMatch()
	sender.reportedMoney = 0
	target.reportedMoney = 2

	sendTeamMoneyAction(
		{ targetPlayerId: target.id, amount: 8, money: 9 },
		sender,
	)

	assert.equal(sender.reportedMoney, 1)
	assert.equal(target.reportedMoney, 10)

	assertSinglePayloadEquals(sender, 'moneyUpdate', {
		delta: -8,
		sourcePlayerId: target.id,
	})
	assertSinglePayloadEquals(target, 'moneyUpdate', {
		delta: 8,
		sourcePlayerId: sender.id,
	})
})

test('sendTeamMoneyAction routes co-op transfers through the global shared-money group', () => {
	const { lobby, sender, target } = createLobbyMatch('coop')
	lobby.gameMode = 'coop'
	sender.team = 1
	target.team = 2
	sender.reportedMoney = 0
	target.reportedMoney = 2

	sendTeamMoneyAction(
		{ targetPlayerId: target.id, amount: 8, money: 9 },
		sender,
	)

	assert.equal(sender.reportedMoney, 1)
	assert.equal(target.reportedMoney, 10)

	assertSinglePayloadEquals(sender, 'moneyUpdate', {
		delta: -8,
		sourcePlayerId: target.id,
	})
	assertSinglePayloadEquals(target, 'moneyUpdate', {
		delta: 8,
		sourcePlayerId: sender.id,
	})
})

test('sendTeamMoneyAction rejects transfers above the reported client balance', () => {
	for (const reportedMoney of [-10, 0, 4.9]) {
		const { sender, target } = createLobbyMatch()
		sender.reportedMoney = 99
		target.reportedMoney = 7

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount: 5, money: reportedMoney },
			sender,
		)

		assertTeamMoneyRejected(sender, target, Math.floor(reportedMoney), 7, /enough money/i)
	}
})

test('sendTeamMoneyAction rejects non-teammate transfers before mutating money', () => {
	const { sender, target } = createLobbyMatch()
	sender.team = 1
	target.team = 2
	sender.reportedMoney = 20
	target.reportedMoney = 1

	sendTeamMoneyAction(
		{ targetPlayerId: target.id, amount: 5, money: 20 },
		sender,
	)

	assertTeamMoneyRejected(sender, target, 20, 1, /teammates/i)
})

test('sendTeamMoneyAction rejects invalid lobby and match contexts', async (t) => {
	await t.test('non-teams lobby', () => {
		const { sender, target } = createLobbyMatch('ffa')

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount: 5, money: 20 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 0, 0, /teams or co-op lobbies/i)
	})

	await t.test('team money disabled', () => {
		const { lobby, sender, target } = createLobbyMatch()
		lobby.options.team_money_sync = false

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount: 5, money: 20 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 0, 0, /disabled/i)
	})

	await t.test('not in game lobby', () => {
		const { sender, target } = createLobbyMatch('teams', false)

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount: 5, money: 20 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 0, 0, /during a run/i)
	})

	await t.test('sender not in match', () => {
		const { sender, target } = createLobbyMatch()
		sender.isInMatch = false

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount: 5, money: 20 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 0, 0, /not in the current match/i)
	})

	await t.test('target not found', () => {
		const { sender, target } = createLobbyMatch()

		sendTeamMoneyAction(
			{ targetPlayerId: 'missing-player', amount: 5, money: 20 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 0, 0, /teammate not found/i)
	})

	await t.test('target not in match', () => {
		const { sender, target } = createLobbyMatch()
		target.isInMatch = false

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount: 5, money: 20 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 0, 0, /not in the current match/i)
	})

	await t.test('self target', () => {
		const { sender } = createLobbyMatch()

		sendTeamMoneyAction(
			{ targetPlayerId: sender.id, amount: 5, money: 20 },
			sender,
		)

		assert.equal(sender.reportedMoney, 0)
		assertSystemError(sender, /to yourself/i)
	})
})

test('sendTeamMoneyAction rejects invalid amount shapes without transferring funds', () => {
	for (const amount of [0, -1, 1.5]) {
		const { sender, target } = createLobbyMatch()
		sender.reportedMoney = 99
		target.reportedMoney = 7

		sendTeamMoneyAction(
			{ targetPlayerId: target.id, amount, money: 12.9 },
			sender,
		)

		assertTeamMoneyRejected(sender, target, 12, 7, /whole-dollar/i)
	}
})

test('syncMoneyAction stores the route-validated reported balance', () => {
	for (const [money, expected] of [[20, 20], [12.9, 12], [0, 0]] as const) {
		const client = createRecordedClient()

		syncMoneyAction({ money }, client)

		assert.equal(client.reportedMoney, expected)
	}
})

test('protocol v2 sendTeamMoney route rejects malformed payloads', () => {
	const { sender, target } = createLobbyMatch()
	sender.reportedMoney = 20
	target.reportedMoney = 0

	assertClientProtocolActionHandled(
		'sendTeamMoney',
		{
			targetPlayerId: target.id,
			amount: '5',
			money: 20,
		},
		sender,
	)

	assertTeamMoneyRejected(sender, target, 20, 0, /invalid protocol_v2 payload/i)
})

test('protocol v2 sendTeamMoney route accepts valid payloads', () => {
	const { sender, target } = createLobbyMatch()
	assertClientProtocolActionHandled(
		'sendTeamMoney',
		{
			targetPlayerId: target.id,
			amount: 3,
			money: 4,
		},
		sender,
	)

	assert.equal(sender.reportedMoney, 1)
	assert.equal(target.reportedMoney, 3)
	assertSinglePayloadEquals(sender, 'moneyUpdate', {
		delta: -3,
		sourcePlayerId: target.id,
	})
	assertSinglePayloadEquals(target, 'moneyUpdate', {
		delta: 3,
		sourcePlayerId: sender.id,
	})
})

test('protocol v2 syncMoney route rejects non-finite payloads and accepts finite balances', () => {
	const client = createRecordedClient()

	assertClientProtocolPayloadRejected(
		'syncMoney',
		{ money: Number.POSITIVE_INFINITY },
		client,
	)

	assert.equal(client.reportedMoney, 0)

	assertClientProtocolActionHandled('syncMoney', { money: 6.8 }, client)

	assert.equal(client.reportedMoney, 6)
})
