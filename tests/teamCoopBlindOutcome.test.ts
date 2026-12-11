import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { InsaneInt } from '../src/InsaneInt.js'
import { readyBlindAction } from '../src/blindReadyHandlers.js'
import {
	blindPreviewAction,
	handleTeamCoopBlindPlayHand,
	startTeamCoopBlindIfReady,
} from '../src/teamBlindFlowHandlers.js'
import { failRoundAction } from '../src/roundFailureHandlers.js'
import { rejoinLobbyAction } from '../src/lobbyEntryHandlers.js'
import { disconnectFromLobbyAction } from '../src/lobbyModerationHandlers.js'
import { RECONNECT_GRACE_PERIOD } from '../src/lobbyReconnect/shared.js'
import {
	assertEnvelopeCountByAction,
	assertNoEnvelopeByAction,
	assertSinglePayloadIncludes,
	clearReservedReconnectSlot,
	clearSent,
	createRecordedClient,
	createLobbyMatch,
	setTeamLivesForTest,
	withMutedConsoleLog,
} from './helpers.js'

test('startTeamCoopBlindIfReady starts only the caller team and resets team blind state', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	sender.score = InsaneInt.fromString('50')
	target.handsLeft = 0
	sender.readyBlindHandsLeft = 6
	target.readyBlindHandsLeft = 7
	lobby.teamState.setBlindTarget(1, InsaneInt.fromString('100'))
	lobby.teamState.addResolvedCoopTeam(1)
	clearSent(sender, target, outsider)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small'), true)

	for (const teammate of [sender, target]) {
		assert.equal(teammate.coopBlindActive, true)
		assert.equal(teammate.score.toString(), '0')
		assertEnvelopeCountByAction(teammate, 'startBlind', 1)
	}
	assert.equal(sender.handsLeft, 6)
	assert.equal(target.handsLeft, 7)
	assertSinglePayloadIncludes(sender, 'enemyInfo', {
		playerId: target.id,
		handsLeft: 7,
		score: '0',
	})
	assertSinglePayloadIncludes(target, 'enemyInfo', {
		playerId: sender.id,
		handsLeft: 6,
		score: '0',
	})
	assert.equal(outsider.coopBlindActive, false)
	assertNoEnvelopeByAction(outsider, 'startBlind')
	assert.equal(lobby.teamState.getBlindTarget(1), undefined)
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), false)
})

test('handleTeamCoopBlindPlayHand stores target and waits for more teammate hands before resolving', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.coopBlindActive = true
	target.coopBlindActive = true
	sender.score = InsaneInt.fromString('10')
	target.score = InsaneInt.fromString('5')
	sender.handsLeft = 0
	target.handsLeft = 1
	clearSent(sender, target)

	assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)

	assert.equal(lobby.teamState.getBlindTarget(1)?.toString(), '100')
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), false)
	assertNoEnvelopeByAction(sender, 'endPvp')
	assertNoEnvelopeByAction(target, 'endPvp')
})

test('startTeamCoopBlindIfReady stores ready blind target before the first hand report', () => {
	const { lobby, sender, target } = createLobbyMatch('coop', true)
	clearSent(sender, target)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small', '100'), true)
	assert.equal(lobby.teamState.getBlindTarget(0)?.toString(), '100')

	sender.score = InsaneInt.fromString('125')
	sender.handsLeft = 3
	target.score = InsaneInt.fromString('0')
	target.handsLeft = 4
	clearSent(sender, target)

	assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)

	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
	assert.equal(lobby.teamState.getBlindTarget(0), undefined)
	for (const player of [sender, target]) {
		assert.equal(player.coopBlindActive, false)
		assertSinglePayloadIncludes(player, 'endCoopBlind', { lost: false })
	}
})

test('startTeamCoopBlindIfReady averages global coop deck-scaled ready targets', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	outsider.isInMatch = false
	sender.readyBlindTarget = '200'
	target.readyBlindTarget = '400'
	clearSent(sender, target, outsider)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small'), true)

	assert.equal(lobby.teamState.getBlindTarget(0)?.toString(), '300')
	for (const player of [sender, target]) {
		assertSinglePayloadIncludes(player, 'startBlind', {
			blindTarget: '300',
		})
	}
	assertNoEnvelopeByAction(outsider, 'startBlind')
})

test('startTeamCoopBlindIfReady does not scale team blind targets by teammate count', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	sender.readyBlindTarget = '100'
	target.readyBlindTarget = '100'
	outsider.readyBlindTarget = '999'
	clearSent(sender, target, outsider)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small'), true)

	assert.equal(lobby.teamState.getBlindTarget(1)?.toString(), '100')
	for (const player of [sender, target]) {
		assertSinglePayloadIncludes(player, 'startBlind', {
			blindTarget: '100',
		})
	}
	assertNoEnvelopeByAction(outsider, 'startBlind')
})

test('handleTeamCoopBlindPlayHand compares raw team totals with scientific averaged targets', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	outsider.isInMatch = false
	sender.readyBlindTarget = '5000000'
	target.readyBlindTarget = '5000000'
	clearSent(sender, target, outsider)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small'), true)
	assert.ok(lobby.teamState.getBlindTarget(0)?.equalTo(InsaneInt.fromString('5e6')))

	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		player.score = InsaneInt.fromString('4800000')
	}
	clearSent(sender, target, outsider)

	assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)

	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
	for (const player of [sender, target]) {
		assertSinglePayloadIncludes(player, 'endCoopBlind', { lost: false })
	}
})

test('startTeamCoopBlindIfReady keeps identical large targets exact so an exact-boundary team total wins', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	const extras = [
		createRecordedClient(),
		createRecordedClient(),
		createRecordedClient(),
	]
	for (const player of extras) {
		lobby.attachFreshClient(player)
		player.isInMatch = true
	}
	const players = [sender, target, outsider, ...extras]
	for (const player of players) {
		player.readyBlindTarget = '10000014'
	}
	clearSent(...players)

	assert.equal(startTeamCoopBlindIfReady(sender, 'small'), true)

	const blindTarget = lobby.teamState.getBlindTarget(0)
	assert.ok(blindTarget?.equalTo(InsaneInt.fromString('10000014')))
	assert.equal(blindTarget?.greaterThan(InsaneInt.fromString('10000014')), false)

	for (const player of players) {
		player.coopBlindActive = true
		player.handsLeft = 0
		player.score = InsaneInt.fromString('0')
	}
	sender.score = InsaneInt.fromString('10000014')
	clearSent(...players)

	assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)

	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
	for (const player of players) {
		assertSinglePayloadIncludes(player, 'endCoopBlind', { lost: false })
	}
})

test('blindPreviewAction broadcasts aggregate shared co-op preview targets', () => {
	const { sender, target, outsider } = createLobbyMatch('coop', true)
	outsider.isInMatch = false
	clearSent(sender, target, outsider)

	blindPreviewAction(
		{
			previewKey: 'ante:1|Small',
			targets: { Small: '200', Big: '300' },
		},
		sender,
	)

	assertSinglePayloadIncludes(sender, 'coopBlindPreview', {
		previewKey: 'ante:1|Small',
		targets: {},
	})
	assertSinglePayloadIncludes(target, 'coopBlindPreview', {
		previewKey: 'ante:1|Small',
		targets: {},
	})
	assertNoEnvelopeByAction(outsider, 'coopBlindPreview')
	clearSent(sender, target, outsider)

	blindPreviewAction(
		{
			previewKey: 'ante:1|Small',
			targets: { Small: '400', Big: '500' },
		},
		target,
	)

	for (const player of [sender, target]) {
		assertSinglePayloadIncludes(player, 'coopBlindPreview', {
			previewKey: 'ante:1|Small',
			targets: { Small: '300', Big: '400' },
		})
	}
	assertNoEnvelopeByAction(outsider, 'coopBlindPreview')
})

test('blindPreviewAction does not scale team preview targets by teammate count', () => {
	const { sender, target, outsider } = createLobbyMatch('teams', true)
	clearSent(sender, target, outsider)

	blindPreviewAction(
		{
			previewKey: 'ante:1|Small',
			targets: { Small: '100' },
		},
		sender,
	)
	clearSent(sender, target, outsider)

	blindPreviewAction(
		{
			previewKey: 'ante:1|Small',
			targets: { Small: '100' },
		},
		target,
	)

	for (const player of [sender, target]) {
		assertSinglePayloadIncludes(player, 'coopBlindPreview', {
			previewKey: 'ante:1|Small',
			targets: { Small: '100' },
		})
	}
	assertNoEnvelopeByAction(outsider, 'coopBlindPreview')
})

test('handleTeamCoopBlindPlayHand does not overwrite established coop target', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	outsider.isInMatch = false
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 1
	}
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('300'))
	clearSent(sender, target, outsider)

	assert.equal(handleTeamCoopBlindPlayHand('200', sender), true)

	assert.equal(lobby.teamState.getBlindTarget(0)?.toString(), '300')
	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), false)
	assertNoEnvelopeByAction(sender, 'endPvp')
	assertNoEnvelopeByAction(target, 'endPvp')
})

test('handleTeamCoopBlindPlayHand preserves modded blind target notation', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.coopBlindActive = true
	target.coopBlindActive = true
	sender.score = InsaneInt.fromString('e1e20')
	target.score = InsaneInt.fromString('5')
	sender.handsLeft = 0
	target.handsLeft = 1
	clearSent(sender, target)

	assert.equal(handleTeamCoopBlindPlayHand('e1e30', sender), true)

	assert.equal(lobby.teamState.getBlindTarget(1)?.toString(), 'e1e30')
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), false)
	assertNoEnvelopeByAction(sender, 'endPvp')
	assertNoEnvelopeByAction(target, 'endPvp')
})

test('handleTeamCoopBlindPlayHand preserves non-positive modded blind targets until resolution', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.coopBlindActive = true
	target.coopBlindActive = true
	sender.score = InsaneInt.fromString('-150')
	target.score = InsaneInt.fromString('0')
	sender.handsLeft = 0
	target.handsLeft = 1
	clearSent(sender, target)

	assert.equal(handleTeamCoopBlindPlayHand('-100', sender), true)

	assert.equal(lobby.teamState.getBlindTarget(1)?.toString(), '-100')
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), false)
	assertNoEnvelopeByAction(sender, 'endPvp')
	assertNoEnvelopeByAction(target, 'endPvp')
})

test('handleTeamCoopBlindPlayHand ignores malformed blind targets instead of caching NaN state', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	sender.coopBlindActive = true
	target.coopBlindActive = true
	sender.score = InsaneInt.fromString('0')
	target.score = InsaneInt.fromString('0')
	sender.handsLeft = 0
	target.handsLeft = 1
	clearSent(sender, target)

	assert.equal(handleTeamCoopBlindPlayHand('not-a-number', sender), true)

	assert.equal(lobby.teamState.getBlindTarget(1), undefined)
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), false)
	assertNoEnvelopeByAction(sender, 'endPvp')
	assertNoEnvelopeByAction(target, 'endPvp')
})

test('handleTeamCoopBlindPlayHand treats missing coop target as a loss once everyone is out', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		player.score = InsaneInt.fromString('0')
	}
	clearSent(sender, target, outsider)

	assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)

	assert.equal(lobby.isInGame, false)
	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
	assert.equal(lobby.teamState.getBlindTarget(0), undefined)
	for (const player of [sender, target, outsider]) {
		assert.equal(player.coopBlindActive, false)
		assert.equal(player.activeBlindStarted, false)
		assert.equal(player.isInMatch, false)
		assertEnvelopeCountByAction(player, 'lose', 1)
	}
})

test('failRoundAction marks only the reporting coop player finished while teammates remain', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 2
	}
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('100'))
	clearSent(sender, target, outsider)

	failRoundAction(sender)

	assert.equal(lobby.isInGame, true)
	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), false)
	assert.equal(sender.handsLeft, 0)
	assert.equal(target.handsLeft, 2)
	assert.equal(outsider.handsLeft, 2)
	for (const player of [sender, target, outsider]) {
		assert.equal(player.coopBlindActive, true)
		assert.equal(player.isInMatch, true)
		assertNoEnvelopeByAction(player, 'endPvp')
		assertNoEnvelopeByAction(player, 'lose')
	}
})

test('failRoundAction resolves global coop loss when the last teammate is out', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('100'))
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
	}
	sender.handsLeft = 1
	target.handsLeft = 0
	outsider.handsLeft = 0
	sender.score = InsaneInt.fromString('0')
	target.score = InsaneInt.fromString('20')
	outsider.score = InsaneInt.fromString('30')
	clearSent(sender, target, outsider)

	failRoundAction(sender)

	assert.equal(lobby.isInGame, false)
	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
	for (const player of [sender, target, outsider]) {
		assert.equal(player.coopBlindActive, false)
		assert.equal(player.isInMatch, false)
		assertEnvelopeCountByAction(player, 'lose', 1)
	}
})

test('handleTeamCoopBlindPlayHand clears coop state and sends team success when score beats target', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 1
		clearSent(player)
	}
	sender.score = InsaneInt.fromString('60')
	target.score = InsaneInt.fromString('50')
	clearSent(outsider)

	assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)

	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), true)
	assert.equal(lobby.teamState.getBlindTarget(1), undefined)
	for (const teammate of [sender, target]) {
		assert.equal(teammate.coopBlindActive, false)
		assertSinglePayloadIncludes(teammate, 'endCoopBlind', { lost: false })
	}
	assertNoEnvelopeByAction(outsider, 'endCoopBlind')
})

test('failRoundAction resends resolved team success to a late deck-out reporter', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 1
	}
	sender.score = InsaneInt.fromString('0')
	target.score = InsaneInt.fromString('125')
	clearSent(sender, target, outsider)

	assert.equal(handleTeamCoopBlindPlayHand('100', target), true)
	assert.equal(sender.coopBlindActive, false)
	clearSent(sender, target, outsider)

	failRoundAction(sender)

	assert.equal(sender.coopBlindActive, false)
	assert.equal(sender.activeBlindStarted, false)
	assertSinglePayloadIncludes(sender, 'endCoopBlind', { lost: false })
	assertNoEnvelopeByAction(target, 'endCoopBlind')
	assertNoEnvelopeByAction(outsider, 'endCoopBlind')
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), true)
})

test('failRoundAction resends resolved global coop success to a late deck-out reporter', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.gameMode = 'coop'
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 1
	}
	sender.score = InsaneInt.fromString('0')
	target.score = InsaneInt.fromString('125')
	outsider.score = InsaneInt.fromString('0')
	clearSent(sender, target, outsider)

	assert.equal(handleTeamCoopBlindPlayHand('100', target), true)
	assert.equal(sender.coopBlindActive, false)
	clearSent(sender, target, outsider)

	failRoundAction(sender)

	assert.equal(sender.coopBlindActive, false)
	assert.equal(sender.activeBlindStarted, false)
	assertSinglePayloadIncludes(sender, 'endCoopBlind', { lost: false })
	assertNoEnvelopeByAction(target, 'endCoopBlind')
	assertNoEnvelopeByAction(outsider, 'endCoopBlind')
	assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
})

test('handleTeamCoopBlindPlayHand costs one team life and reports loss when all teammates miss target', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	setTeamLivesForTest(lobby, 1, 2)
	setTeamLivesForTest(lobby, 2, 2)
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		clearSent(player)
	}
	sender.score = InsaneInt.fromString('20')
	target.score = InsaneInt.fromString('20')
	clearSent(outsider)

	assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)

	assert.equal(lobby.teamState.getLives(1), 1)
	assert.equal(lobby.teamState.hasResolvedCoopTeam(1), true)
	for (const teammate of [sender, target]) {
		assert.equal(teammate.coopBlindActive, false)
		assertSinglePayloadIncludes(teammate, 'playerInfo', {
			lives: 1,
			lifeLossReason: 'team_coop_blind_failed',
			previousLives: 2,
			team: 1,
		})
		assertSinglePayloadIncludes(teammate, 'endCoopBlind', { lost: true })
	}
	assertNoEnvelopeByAction(outsider, 'win')
})

test('failRoundAction resends resolved team loss to a late deck-out reporter', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	setTeamLivesForTest(lobby, 1, 2)
	setTeamLivesForTest(lobby, 2, 2)
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		player.score = InsaneInt.fromString('20')
	}
	clearSent(sender, target, outsider)

	assert.equal(handleTeamCoopBlindPlayHand('100', target), true)
	assert.equal(sender.coopBlindActive, false)
	clearSent(sender, target, outsider)

	failRoundAction(sender)

	assert.equal(sender.coopBlindActive, false)
	assert.equal(sender.activeBlindStarted, false)
	assertSinglePayloadIncludes(sender, 'endCoopBlind', { lost: true })
	assertNoEnvelopeByAction(target, 'endCoopBlind')
	assertNoEnvelopeByAction(outsider, 'endCoopBlind')
	assert.equal(lobby.teamState.getResolvedCoopTeamLost(1), true)
})

test('handleTeamCoopBlindPlayHand resolves team game over when a team loses its final life', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	setTeamLivesForTest(lobby, 1, 1)
	setTeamLivesForTest(lobby, 2, 2)
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		clearSent(player)
	}
	clearSent(outsider)

	assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)

	assert.equal(lobby.isInGame, false)
	assertEnvelopeCountByAction(sender, 'lose', 1)
	assertEnvelopeCountByAction(target, 'lose', 1)
	assertEnvelopeCountByAction(outsider, 'win', 1)
})

test('handleTeamCoopBlindPlayHand removes an eliminated team from active match state when other teams remain', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	const remainingOpponent = createRecordedClient()
	lobby.attachFreshClient(remainingOpponent)
	remainingOpponent.isInMatch = true
	remainingOpponent.team = 3
	setTeamLivesForTest(lobby, 1, 1)
	setTeamLivesForTest(lobby, 2, 2)
	setTeamLivesForTest(lobby, 3, 2)
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.firstReady = true
		player.handsLeft = 0
		clearSent(player)
	}
	clearSent(outsider, remainingOpponent)

	assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)

	assert.equal(lobby.isInGame, true)
	for (const eliminatedTeammate of [sender, target]) {
		assert.equal(eliminatedTeammate.isInMatch, false)
		assert.equal(eliminatedTeammate.firstReady, false)
		assert.equal(eliminatedTeammate.coopBlindActive, false)
		assertEnvelopeCountByAction(eliminatedTeammate, 'lose', 1)
	}
	for (const remainingPlayer of [outsider, remainingOpponent]) {
		assert.equal(remainingPlayer.isInMatch, true)
		assertNoEnvelopeByAction(remainingPlayer, 'win')
		assertNoEnvelopeByAction(remainingPlayer, 'lose')
	}
})

test('handleTeamCoopBlindPlayHand ignores duplicate resolved-team submissions', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', true)
	lobby.teamState.addResolvedCoopTeam(1)
	sender.coopBlindActive = true
	target.coopBlindActive = true
	clearSent(sender, target)

	assert.equal(handleTeamCoopBlindPlayHand('100', sender), true)

	assertNoEnvelopeByAction(sender, 'endPvp')
	assertNoEnvelopeByAction(target, 'endPvp')
})

test('handleTeamCoopBlindPlayHand counts reserved disconnected co-op scores toward the shared target', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('5000000'))
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 0
	}
	sender.score = InsaneInt.fromString('2000000')
	outsider.score = InsaneInt.fromString('2000000')
	target.score = InsaneInt.fromString('5000000')
	const disconnectedPlayerId = target.id

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		clearSent(sender, outsider)

		assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)

		assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
		for (const player of [sender, outsider]) {
			assertSinglePayloadIncludes(player, 'endCoopBlind', { lost: false })
		}
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
	}
})

test('handleTeamCoopBlindPlayHand waits for reserved disconnected hands before failing', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('5000000'))
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 0
	}
	sender.score = InsaneInt.fromString('0')
	outsider.score = InsaneInt.fromString('0')
	target.score = InsaneInt.fromString('1000000')
	target.handsLeft = 1
	const disconnectedPlayerId = target.id

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		clearSent(sender, outsider)

		assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)

		assert.equal(lobby.teamState.hasResolvedCoopTeam(0), false)
		for (const player of [sender, outsider]) {
			assertNoEnvelopeByAction(player, 'endCoopBlind')
		}
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
	}
})

test('expired team co-op slot resolves a pending blind against the reserved score', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	setTeamLivesForTest(lobby, 1, 2)
	setTeamLivesForTest(lobby, 2, 2)
	lobby.teamState.setBlindTarget(1, InsaneInt.fromString('100'))
	for (const player of [sender, target]) {
		player.coopBlindActive = true
		player.score = InsaneInt.fromString('20')
	}
	sender.handsLeft = 0
	target.handsLeft = 1
	const disconnectedPlayerId = target.id
	mock.timers.enable({ apis: ['setTimeout'] })

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		clearSent(sender, outsider)

		assert.equal(handleTeamCoopBlindPlayHand(undefined, sender), true)
		assert.equal(lobby.teamState.hasResolvedCoopTeam(1), false)
		clearSent(sender, outsider)

		withMutedConsoleLog(() => {
			mock.timers.tick(RECONNECT_GRACE_PERIOD)
		})

		assert.equal(lobby.teamState.getLives(1), 1)
		assert.equal(lobby.teamState.getLives(2), 2)
		assert.equal(lobby.teamState.getResolvedCoopTeamLost(1), true)
		assertSinglePayloadIncludes(sender, 'endCoopBlind', { lost: true })
		assertNoEnvelopeByAction(outsider, 'endCoopBlind')
		assertNoEnvelopeByAction(outsider, 'win')
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
		mock.timers.reset()
	}
})

test('rejoining a co-op slot resolves a blind whose teammates already finished', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('coop', true)
	lobby.teamState.setBlindTarget(0, InsaneInt.fromString('100'))
	for (const player of [sender, target, outsider]) {
		player.coopBlindActive = true
		player.handsLeft = 0
		player.score = InsaneInt.fromString('20')
	}
	const reconnectToken = target.reconnectToken
	const disconnectedPlayerId = target.id

	try {
		withMutedConsoleLog(() => disconnectFromLobbyAction(target))
		const replacement = createRecordedClient()

		rejoinLobbyAction({ code: lobby.code, reconnectToken }, replacement)

		assert.equal(lobby.isInGame, false)
		assert.equal(lobby.teamState.hasResolvedCoopTeam(0), true)
		for (const player of [sender, outsider, replacement]) {
			assertEnvelopeCountByAction(player, 'lose', 1)
		}
	} finally {
		clearReservedReconnectSlot(lobby, disconnectedPlayerId)
	}
})

test('tryStartPendingGroupedBlindIfReady starts Team 2 even while Team 1 is blocked by a disconnected teammate', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', true)
	const outsiderTwo = createRecordedClient()
	const outsiderThree = createRecordedClient()
	for (const player of [outsiderTwo, outsiderThree]) {
		lobby.attachFreshClient(player)
		player.team = 2
		player.isInMatch = true
		player.lives = sender.lives
	}

	readyBlindAction({ blindRow: 'Small', blindKind: 'small' }, sender)
	readyBlindAction({ blindRow: 'Small', blindKind: 'small' }, outsider)
	readyBlindAction({ blindRow: 'Small', blindKind: 'small' }, outsiderTwo)

	mock.timers.enable({ apis: ['setTimeout'] })
	try {
		withMutedConsoleLog(() => {
			disconnectFromLobbyAction(outsiderThree)
			mock.timers.tick(RECONNECT_GRACE_PERIOD / 2)
			disconnectFromLobbyAction(target)
		})
		clearSent(sender, outsider, outsiderTwo)

		withMutedConsoleLog(() => {
			mock.timers.tick(RECONNECT_GRACE_PERIOD / 2)
		})

		assert.equal(sender.coopBlindActive, false)
		assert.equal(outsider.coopBlindActive, true)
		assert.equal(outsiderTwo.coopBlindActive, true)
		assertEnvelopeCountByAction(outsider, 'startBlind', 1)
		assertEnvelopeCountByAction(outsiderTwo, 'startBlind', 1)
		assertNoEnvelopeByAction(sender, 'startBlind')
	} finally {
		clearReservedReconnectSlot(lobby, target.id)
		clearReservedReconnectSlot(lobby, outsiderThree.id)
		mock.timers.reset()
	}
})
