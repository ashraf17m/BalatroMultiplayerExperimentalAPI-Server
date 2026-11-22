import assert from 'node:assert/strict'
import test from 'node:test'
import { InsaneInt } from '../src/InsaneInt.js'
import { sumScoreValues } from '../src/blindScoring.js'
import {
	handleTeamCoopBlindPlayHand,
	startTeamCoopBlindIfReady,
} from '../src/teamBlindFlowHandlers.js'
import {
	clearSent,
	createLobbyMatch,
} from './helpers.js'

// Regression: comparisons must be value-true regardless of representation.
// Raw sums below 1e7 (e.g. "8900099") previously compared less-than ANY
// normalized averaged target (e.g. "8.900099e6"), failing winnable blinds.
test('InsaneInt ordering is representation-independent', () => {
	const raw = InsaneInt.fromString('8900099')
	const normalized = InsaneInt.fromString('8.900099e6')
	assert.equal(raw.lessThan(normalized), false)
	assert.equal(raw.greaterThan(normalized), false)
	assert.equal(raw.equalTo(normalized), true)

	assert.equal(InsaneInt.fromString('100').equalTo(InsaneInt.fromString('1e2')), true)
	assert.equal(InsaneInt.fromString('500').greaterThan(InsaneInt.fromString('3e2')), true)
	assert.equal(InsaneInt.fromString('0e5').equalTo(InsaneInt.fromString('0')), true)
	assert.equal(InsaneInt.fromString('-5').greaterThan(InsaneInt.fromString('-10')), true)
	assert.equal(InsaneInt.fromString('300').lessThan(InsaneInt.fromString('299')), false)
})

test('coop blind records a win when the summed score beats an averaged target', () => {
	const { lobby, sender, target } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	sender.readyBlindTarget = '4000000'
	target.readyBlindTarget = '6000000'
	for (const p of [sender, target]) {
		p.readyBlindRow = 'Small'
		p.readyBlindKind = 'small'
		p.isReady = true
		p.readyBlindHandsLeft = 4
		p.coopBlindActive = true
		p.handsLeft = 0
	}
	clearSent(sender, target)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small'), true)
	const stored = lobby.teamState.getBlindTarget(0)
	assert.ok(stored)

	// 4.4M + 4.5M = 8.9M beats the ~5M average while staying below 1e7
	sender.score = InsaneInt.fromString('4400000')
	target.score = InsaneInt.fromString('4500099')
	assert.equal(
		sumScoreValues([sender.score, target.score]).lessThan(stored),
		false,
	)
	assert.equal(handleTeamCoopBlindPlayHand('5000000', sender), true)
	assert.equal(lobby.teamState.getResolvedCoopTeamLost(0), false)
})
