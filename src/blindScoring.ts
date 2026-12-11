import { InsaneInt } from './InsaneInt.js'
import type Lobby from './Lobby.js'
import type Client from './Client.js'
import { isDuelByePlayer, isDuelByeResolved } from './lobbyDuelCoordinator.js'
import { isDuelsLobbyType } from './lobbyTypes.js'
import { getLobbyOptionsScoreRule, type PvpScoreRule } from './lobbyOptions.js'

const ZERO_SCORE = new InsaneInt(0, 0, 0)

const cloneScore = (score: InsaneInt) =>
	new InsaneInt(score.startingECount, score.coefficient, score.exponent)

export const sumScoreValues = (scores: Iterable<InsaneInt>) => {
	let total = new InsaneInt(0, 0, 0)
	for (const score of scores) {
		total = total.add(score)
	}
	return total
}

export const highestScore = (scores: Iterable<InsaneInt>) => {
	let highest = new InsaneInt(0, 0, 0)
	for (const score of scores) {
		if (score.greaterThan(highest)) highest = score
	}
	return highest
}

const sortScoresAscending = (scores: Iterable<InsaneInt>) =>
	Array.from(scores, cloneScore).sort((left, right) =>
		left.equalTo(right) ? 0 : left.lessThan(right) ? -1 : 1,
	)

const medianScore = (scores: Iterable<InsaneInt>) => {
	const sortedScores = sortScoresAscending(scores)
	const count = sortedScores.length
	if (count === 0) {
		return cloneScore(ZERO_SCORE)
	}

	const upperMiddleIndex = Math.floor(count / 2)
	if (count % 2 === 1) {
		return sortedScores[upperMiddleIndex]
	}

	return sortedScores[upperMiddleIndex - 1]
		.add(sortedScores[upperMiddleIndex])
		.div(new InsaneInt(0, 2, 0))
}

export const buildTeamScoreSnapshot = (players: Client[]) => {
	const teamScores = new Map<number, InsaneInt>()
	const teamsWithHands = new Set<number>()

	for (const player of players) {
		const teamId = player.team ?? 1
		teamScores.set(
			teamId,
			(teamScores.get(teamId) ?? new InsaneInt(0, 0, 0)).add(player.score),
		)
		if (player.handsLeft > 0) {
			teamsWithHands.add(teamId)
		}
	}

	return { teamScores, teamsWithHands }
}

const divideScoreByCount = (totalScore: InsaneInt, count: number) => {
	return totalScore.div(new InsaneInt(0, Math.max(1, count), 0))
}

const averageScore = (scores: Iterable<InsaneInt>, count: number) =>
	divideScoreByCount(sumScoreValues(scores), count)

const getLog10Score = (score: InsaneInt) => {
	const normalizedScore = cloneScore(score)
	normalizedScore.balance()

	if (!normalizedScore.greaterThan(ZERO_SCORE)) {
		return null
	}

	if (normalizedScore.startingECount > 0) {
		return new InsaneInt(
			normalizedScore.startingECount - 1,
			normalizedScore.coefficient,
			normalizedScore.exponent,
		)
	}

	return new InsaneInt(
		0,
		Math.log10(normalizedScore.coefficient) + normalizedScore.exponent,
		0,
	)
}

const getAverageLog10Score = (scores: InsaneInt[]) => {
	const logScores: InsaneInt[] = []
	for (const score of scores) {
		const logScore = getLog10Score(score)
		if (!logScore) {
			return null
		}
		logScores.push(logScore)
	}

	return averageScore(logScores, logScores.length)
}

export const createScoreBeatsRuleTargetPredicate = (
	scores: InsaneInt[],
	scoreRule: PvpScoreRule,
): ((score: InsaneInt) => boolean) => {
	if (scoreRule === 'average') {
		const target = averageScore(scores, scores.length)
		return (score) => score.greaterThan(target)
	}

	if (scoreRule === 'median') {
		const target = medianScore(scores)
		return (score) => score.greaterThan(target)
	}

	if (scoreRule === 'geometric') {
		if (scores.length === 0) {
			return () => false
		}
		if (scores.some((candidate) => !candidate.greaterThan(ZERO_SCORE))) {
			return (score) => score.greaterThan(ZERO_SCORE)
		}
		const averageLogScore = getAverageLog10Score(scores)
		if (!averageLogScore) {
			return () => false
		}
		return (score) => {
			const logScore = getLog10Score(score)
			return !!logScore && logScore.greaterThan(averageLogScore)
		}
	}

	return () => false
}

const canResolveThresholdRuleEarlyForPlayers = (
	players: Client[],
	scoreRule: PvpScoreRule,
) => {
	const playersWithHands = players.filter((player) => player.handsLeft > 0)
	if (playersWithHands.length !== 1) {
		return false
	}

	const activePlayer = playersWithHands[0]
	const settledPlayers = players.filter(
		(player) => player.id !== activePlayer.id,
	)
	if (settledPlayers.length === 0) {
		return false
	}

	const beatsTarget = createScoreBeatsRuleTargetPredicate(
		players.map((player) => player.score),
		scoreRule,
	)
	return (
		beatsTarget(activePlayer.score) &&
		settledPlayers.every((player) => !beatsTarget(player.score))
	)
}

const canResolveThresholdRuleEarlyForTeams = (
	players: Client[],
	scoreRule: PvpScoreRule,
) => {
	const { teamScores, teamsWithHands } = buildTeamScoreSnapshot(players)

	if (teamsWithHands.size !== 1 || teamScores.size <= 1) {
		return false
	}

	const activeTeamId = teamsWithHands.values().next().value!
	const activeTeamScore = teamScores.get(activeTeamId)!

	const beatsTarget = createScoreBeatsRuleTargetPredicate(
		Array.from(teamScores.values()),
		scoreRule,
	)
	if (!beatsTarget(activeTeamScore)) {
		return false
	}

	for (const [teamId, score] of teamScores.entries()) {
		if (teamId !== activeTeamId && beatsTarget(score)) {
			return false
		}
	}
	return true
}

const getTotalActiveHands = (players: Client[]) => {
	let totalHands = 0
	for (const player of players) {
		totalHands += Math.max(0, player.handsLeft)
	}
	return totalHands
}

const scoreStrictlyBeatsEveryOtherPlayer = (
	activePlayer: Client,
	players: Client[],
) =>
	players
		.filter((player) => player.id !== activePlayer.id)
		.every((player) => activePlayer.score.greaterThan(player.score))

const scoreStrictlyBeatsEveryOtherTeam = (
	activeTeamId: number,
	activeTeamScore: InsaneInt,
	teamScores: Map<number, InsaneInt>,
) =>
	Array.from(teamScores.entries())
		.filter(([teamId]) => teamId !== activeTeamId)
		.every(([, teamScore]) => activeTeamScore.greaterThan(teamScore))

const isDuelPairResolved = (left: Client, right: Client) => {
	if (left.pvpTimedOut !== right.pvpTimedOut) {
		return true
	}

	const leftOutOfHands = left.handsLeft <= 0
	const rightOutOfHands = right.handsLeft <= 0

	if (leftOutOfHands && rightOutOfHands) {
		return true
	}

	if (leftOutOfHands) {
		return right.score.greaterThan(left.score)
	}

	if (rightOutOfHands) {
		return left.score.greaterThan(right.score)
	}

	return false
}

const shouldResolveDuelRoundNow = (lobby: Lobby, players: Client[]) => {
	const playersById = new Map(players.map((player) => [player.id, player]))
	const seenPlayerIds = new Set<string>()

	for (const player of players) {
		if (seenPlayerIds.has(player.id)) {
			continue
		}
		seenPlayerIds.add(player.id)

		if (isDuelByePlayer(lobby, player)) {
			if (!isDuelByeResolved(lobby, player)) {
				return false
			}
			continue
		}

		const opponentId = lobby.duelState.getOpponentId(player.id)
		const opponent = opponentId ? playersById.get(opponentId) : undefined
		if (!opponent) {
			continue
		}

		seenPlayerIds.add(opponent.id)
		if (!isDuelPairResolved(player, opponent)) {
			return false
		}
	}

	return true
}

export const shouldResolveBlindNow = (lobby: Lobby, players: Client[]) => {
	const scoreRule = getLobbyOptionsScoreRule(lobby.options)
	const totalActiveHands = getTotalActiveHands(players)

	if (isDuelsLobbyType(lobby.lobbyType)) {
		return shouldResolveDuelRoundNow(lobby, players)
	}

	if (totalActiveHands <= 0) {
		return true
	}

	if (scoreRule !== 'highest') {
		return lobby.lobbyType === 'teams'
			? canResolveThresholdRuleEarlyForTeams(players, scoreRule)
			: canResolveThresholdRuleEarlyForPlayers(players, scoreRule)
	}

	if (lobby.lobbyType === 'teams') {
		const { teamScores, teamsWithHands } = buildTeamScoreSnapshot(players)

		if (teamsWithHands.size === 1) {
			const activeTeamId = teamsWithHands.values().next().value!
			const activeTeamScore = teamScores.get(activeTeamId)!
			return scoreStrictlyBeatsEveryOtherTeam(activeTeamId, activeTeamScore, teamScores)
		}

		return false
	}

	const playersWithHands = players.filter((player) => player.handsLeft > 0)
	if (playersWithHands.length !== 1) {
		return false
	}

	const activePlayer = playersWithHands[0]
	return scoreStrictlyBeatsEveryOtherPlayer(activePlayer, players)
}
