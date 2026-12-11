import type Lobby from './Lobby.js'
import type Client from './Client.js'
import type { LobbyType } from './actions.js'
import { syncDuelNemesisAssignmentsForLobby } from './lobbyDuelCoordinator.js'
import { isDuelsLobbyType } from './lobbyTypes.js'

const stableNemesisHash = (value: string): number => {
	let hash = 2166136261
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i)
		hash = Math.imul(hash, 16777619)
	}
	return hash >>> 0
}

const rankPlayers = (
	lobbyCode: string,
	scope: string,
	players: Client[],
) =>
	players
		.map((player) => ({
			player,
			hash: stableNemesisHash(`${lobbyCode}:${scope}:${player.id}`),
		}))
		.sort((a, b) => a.hash - b.hash || a.player.id.localeCompare(b.player.id))
		.map((entry) => entry.player)

const getEligiblePlayers = (
	players: ReadonlyMap<string, Client>,
	requireActive: boolean,
) =>
	Array.from(players.values()).filter(
		(player) => !requireActive || player.isInMatch,
	)

const pairNemeses = (left: Client, right: Client) => {
	left.nemesisPlayerId = right.id
	right.nemesisPlayerId = left.id
}

const assignFfaNemeses = (lobbyCode: string, players: Client[]) => {
	const rankedPlayers = rankPlayers(lobbyCode, 'ffa-pairs', players)
	for (let index = 0; index + 1 < rankedPlayers.length; index += 2) {
		pairNemeses(rankedPlayers[index], rankedPlayers[index + 1])
	}
}

type TeamBucket = {
	teamId: number
	players: Client[]
}

const pickTopTwoTeamBuckets = (
	lobbyCode: string,
	buckets: TeamBucket[],
	pairIndex: number,
): [TeamBucket | undefined, TeamBucket | undefined] => {
	let first: TeamBucket | undefined
	let firstHash = 0
	let second: TeamBucket | undefined
	let secondHash = 0

	const compareBucket = (
		bucket: TeamBucket,
		hash: number,
		other: TeamBucket,
		otherHash: number,
	) =>
		bucket.players.length !== other.players.length
			? other.players.length - bucket.players.length
			: hash - otherHash || bucket.teamId - other.teamId

	for (const bucket of buckets) {
		if (bucket.players.length === 0) continue
		const hash = stableNemesisHash(
			`${lobbyCode}:team-pairs:${pairIndex}:${bucket.teamId}`,
		)
		if (!first || compareBucket(bucket, hash, first, firstHash) < 0) {
			second = first
			secondHash = firstHash
			first = bucket
			firstHash = hash
		} else if (!second || compareBucket(bucket, hash, second, secondHash) < 0) {
			second = bucket
			secondHash = hash
		}
	}

	return [first, second]
}

const assignTeamNemeses = (lobbyCode: string, players: Client[]) => {
	const bucketsByTeam = new Map<number, Client[]>()
	for (const player of players) {
		const teamId = player.team ?? 1
		let teamPlayers = bucketsByTeam.get(teamId)
		if (!teamPlayers) {
			teamPlayers = []
			bucketsByTeam.set(teamId, teamPlayers)
		}
		teamPlayers.push(player)
	}

	const buckets: TeamBucket[] = Array.from(bucketsByTeam.entries()).map(
		([teamId, teamPlayers]) => ({
			teamId,
			players: rankPlayers(lobbyCode, `team-${teamId}-players`, teamPlayers),
		}),
	)

	let pairIndex = 0
	while (true) {
		const [leftBucket, rightBucket] = pickTopTwoTeamBuckets(
			lobbyCode,
			buckets,
			pairIndex,
		)
		if (!leftBucket || !rightBucket) {
			break
		}

		const left = leftBucket.players.shift()
		const right = rightBucket.players.shift()
		if (!left || !right) {
			break
		}

		pairNemeses(left, right)
		pairIndex += 1
	}
}

export const refreshLobbyNemesisAssignments = (
	lobbyCode: string,
	lobbyType: LobbyType,
	players: ReadonlyMap<string, Client>,
	requireActive: boolean,
): void => {
	if (isDuelsLobbyType(lobbyType)) {
		return
	}

	const eligiblePlayers = getEligiblePlayers(players, requireActive)
	const preservedIds = new Set<string>()
	if (requireActive) {
		const eligibleById = new Map(
			eligiblePlayers.map((player) => [player.id, player]),
		)
		for (const player of eligiblePlayers) {
			if (preservedIds.has(player.id) || !player.nemesisPlayerId) {
				continue
			}
			const partner = eligibleById.get(player.nemesisPlayerId)
			if (
				!partner ||
				partner.id === player.id ||
				preservedIds.has(partner.id) ||
				partner.nemesisPlayerId !== player.id
			) {
				continue
			}
			if (
				lobbyType === 'teams' &&
				(!player.team ||
					!partner.team ||
					player.team === partner.team)
			) {
				continue
			}
			preservedIds.add(player.id)
			preservedIds.add(partner.id)
		}
	}

	for (const player of players.values()) {
		if (!preservedIds.has(player.id)) {
			player.nemesisPlayerId = null
		}
	}

	const playersToAssign = requireActive
		? eligiblePlayers.filter((player) => !preservedIds.has(player.id))
		: eligiblePlayers
	if (lobbyType === 'teams') {
		assignTeamNemeses(lobbyCode, playersToAssign)
	} else {
		assignFfaNemeses(lobbyCode, playersToAssign)
	}
}

export const refreshLobbyNemesisAssignmentsForLobby = (lobby: Lobby): void => {
	if (syncDuelNemesisAssignmentsForLobby(lobby)) {
		return
	}

	refreshLobbyNemesisAssignments(
		lobby.code,
		lobby.lobbyType,
		lobby.getPlayerMap(),
		lobby.isInGame,
	)
}
