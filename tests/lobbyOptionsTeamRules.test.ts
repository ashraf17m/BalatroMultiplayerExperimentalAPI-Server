import assert from 'node:assert/strict'
import test from 'node:test'
import {
	lobbyOptionsAction,
	startGameAction,
} from '../src/gameFlowHandlers.js'
import { MAX_GROUP_LOBBY_PLAYERS, MAX_TEAMS } from '../src/constants.js'
import { getLobbyCustomWinnerCount } from '../src/lobbyOptions.js'
import { setLobbyTypeAction } from '../src/lobbyTypeHandlers.js'
import { setTeamAction, setTeamLockAction } from '../src/teamHandlers.js'
import {
	assertEnvelopeCountByAction,
	assertHasEnvelopeByAction,
	assertLatestPayloadIncludes,
	assertSystemError,
	clearSent,
	createLobbyMatch,
	getLatestPayloadByAction,
} from './helpers.js'

test('lobbyOptionsAction normalizes host updates, clamps max players, and applies derived gamemode constraints', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	clearSent(sender, target)

	lobbyOptionsAction(
		{
			options: {
				timer: 'false',
				pvp_start_round: '4',
				stake: 3.8,
				custom_seed: 77,
				max_players: 999,
				gamemode: 'gamemode_mp_survival',
				death_on_round_loss: 'not-a-bool',
				unknown_key: 'ignored',
			},
		},
		sender,
	)

	assert.equal(lobby.gameMode, 'survival')
	assert.equal(lobby.options.timer, false)
	assert.equal(lobby.options.pvp_start_round, 4)
	assert.equal(lobby.options.stake, 3)
	assert.equal(lobby.options.custom_seed, '77')
	assert.equal(lobby.options.max_players, MAX_GROUP_LOBBY_PLAYERS)
	assert.equal(lobby.options.starting_lives, 1)
	assert.equal(lobby.options.disable_live_and_timer_hud, false)
	assert.equal(lobby.options.death_on_round_loss, true)
	assert.equal(lobby.options.unknown_key, undefined)

	const optionsPayload = getLatestPayloadByAction(sender, 'options').options as Record<
		string,
		unknown
	>
	assert.equal(optionsPayload.gamemode, 'gamemode_mp_survival')
	assert.equal(optionsPayload.starting_lives, 1)
	assert.equal(optionsPayload.disable_live_and_timer_hud, undefined)
	assertEnvelopeCountByAction(target, 'options', 1)
})

test('coop gamemode forces timer off without leaking that state back to normal gamemodes', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	clearSent(sender, target)

	lobbyOptionsAction(
		{
			options: {
				gamemode: 'gamemode_mp_coop',
				timer: true,
				starting_lives: 9,
				disable_live_and_timer_hud: false,
			},
		},
		sender,
	)

	assert.equal(lobby.gameMode, 'coop')
	assert.equal(lobby.lobbyType, 'coop')
	assert.equal(lobby.options.team_card_sync, true)
	assert.equal(lobby.options.timer, false)
	assert.equal(lobby.options.starting_lives, 1)
	assert.equal(lobby.options.disable_live_and_timer_hud, true)
	assert.deepEqual(
		lobby.getPlayers().map((player) => player.team),
		[null, null, null],
	)

	const coopPayload = getLatestPayloadByAction(sender, 'options').options as Record<
		string,
		unknown
	>
	assert.equal(coopPayload.gamemode, 'gamemode_mp_coop')
	assert.equal(coopPayload.team_card_sync, true)
	assert.equal(coopPayload.timer, false)
	assert.equal(coopPayload.starting_lives, 1)
	assert.equal(coopPayload.disable_live_and_timer_hud, true)
	assertEnvelopeCountByAction(target, 'options', 1)
	assertLatestPayloadIncludes(target, 'typeChanged', {
		lobbyType: 'coop',
	})

	clearSent(sender, target)
	lobbyOptionsAction(
		{
			options: {
				gamemode: 'gamemode_mp_attrition',
			},
		},
		sender,
	)

	assert.equal(lobby.gameMode, 'attrition')
	assert.equal(lobby.lobbyType, 'ffa')
	assert.equal(lobby.options.team_card_sync, false)
	assert.equal(lobby.options.timer, true)
	assert.equal(lobby.options.starting_lives, 4)
	assert.equal(lobby.options.disable_live_and_timer_hud, false)

	const attritionPayload = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(attritionPayload.gamemode, 'gamemode_mp_attrition')
	assert.equal(attritionPayload.team_card_sync, false)
	assert.equal(attritionPayload.timer, true)
	assert.equal(attritionPayload.starting_lives, 4)
	assert.equal(attritionPayload.disable_live_and_timer_hud, false)
	assertEnvelopeCountByAction(target, 'options', 1)
	assertLatestPayloadIncludes(target, 'typeChanged', {
		lobbyType: 'ffa',
	})
})

test('coop blind scaling option preserves fractional per-player multipliers', () => {
	const { lobby, sender } = createLobbyMatch('coop', false)
	lobby.gameMode = 'coop'

	lobbyOptionsAction(
		{
			options: {
				coop_blind_scaling_per_player: 1.5,
			},
		},
		sender,
	)

	assert.equal(lobby.options.coop_blind_scaling_per_player, 1.5)
	const optionsPayload = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(optionsPayload.coop_blind_scaling_per_player, 1.5)
})

test('lobbyOptionsAction rejects non-host and in-game changes without mutating options', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	const previousStake = lobby.options.stake

	lobbyOptionsAction({ options: { stake: 7 } }, target)

	assert.equal(lobby.options.stake, previousStake)
	assertSystemError(target, /only the host/i)

	lobby.isInGame = true
	lobbyOptionsAction({ options: { stake: 8 } }, sender)

	assert.equal(lobby.options.stake, previousStake)
	assertSystemError(sender, /locked once the match starts/i)
})

test('setTeamAction enforces lobby type, host authority, locks, and team id bounds', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	target.isTeamLocked = true
	clearSent(sender, target)

	setTeamAction({ playerId: outsider.id, team: 3 }, target)
	assert.equal(outsider.team, 2)
	assertSystemError(target, /only the host/i)

	setTeamAction({ team: 2 }, target)
	assert.equal(target.team, 1)
	assertSystemError(target, /locked by the host/i)

	setTeamAction({ playerId: target.id, team: 999 }, sender)
	assert.equal(target.team, MAX_TEAMS)
	assertLatestPayloadIncludes(sender, 'playerTeam', {
		playerId: target.id,
		team: MAX_TEAMS,
	})

	setTeamAction({ playerId: target.id, team: 1.5 }, sender)
	assert.equal(target.team, MAX_TEAMS)
	assertSystemError(sender, /invalid team/i)

	lobby.lobbyType = 'ffa'
	setTeamAction({ team: 2 }, sender)
	assertSystemError(sender, /only available in teams/i)
})

test('setTeamLockAction allows only the host to lock other players before the match starts', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	clearSent(sender, target)

	setTeamLockAction({ playerId: outsider.id, locked: true }, target)
	assert.equal(outsider.isTeamLocked, false)
	assertSystemError(target, /only the host/i)

	setTeamLockAction({ playerId: sender.id, locked: true }, sender)
	assert.equal(sender.isTeamLocked, false)
	assertSystemError(sender, /cannot lock your own/i)

	setTeamLockAction({ playerId: target.id, locked: true }, sender)
	assert.equal(target.isTeamLocked, true)
	const playerUpdate = assertLatestPayloadIncludes(target, 'playerUpdated', {})
	assert.equal(
		(playerUpdate.player as Record<string, unknown>).isTeamLocked,
		true,
	)

	lobby.isInGame = true
	setTeamLockAction({ playerId: target.id, locked: false }, sender)
	assert.equal(target.isTeamLocked, true)
	assertSystemError(sender, /unavailable once the match starts/i)
})

test('setLobbyTypeAction switches party lobby types and applies type locks', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	target.team = 2
	target.isReadyLobby = true
	target.isTeamLocked = true
	target.firstReady = true
	lobby.teamState.setLives(2, 4)
	assert.equal(lobby.options.team_card_sync, true)
	clearSent(sender, target)

	setLobbyTypeAction({ lobbyType: 'ffa' }, target)
	assert.equal(lobby.lobbyType, 'teams')
	assertSystemError(target, /only the host/i)

	setLobbyTypeAction({ lobbyType: 'ffa' }, sender)
	assert.equal(lobby.lobbyType, 'ffa')
	assert.equal(lobby.options.team_card_sync, false)
	assert.equal(lobby.teamState.getLives(2), 0)
	assert.deepEqual(
		lobby.getPlayers().map((player) => player.team),
		[null, null, null],
	)
	assert.equal(target.isReadyLobby, false)
	assert.equal(target.isTeamLocked, false)
	assert.equal(target.firstReady, false)
	const typeChanged = assertLatestPayloadIncludes(outsider, 'typeChanged', {
		lobbyType: 'ffa',
	})
	const ffaOptions = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(ffaOptions.team_card_sync, false)
	assert.deepEqual(
		(typeChanged.players as Array<Record<string, unknown>>).map((player) => ({
			playerId: player.playerId,
			team: player.team,
			isTeamLocked: player.isTeamLocked,
			isReadyLobby: player.isReadyLobby,
		})),
		[
			{
				playerId: sender.id,
				team: undefined,
				isTeamLocked: false,
				isReadyLobby: false,
			},
			{
				playerId: target.id,
				team: undefined,
				isTeamLocked: false,
				isReadyLobby: false,
			},
			{
				playerId: outsider.id,
				team: undefined,
				isTeamLocked: false,
				isReadyLobby: false,
			},
		],
	)

	setLobbyTypeAction({ lobbyType: 'teams' }, sender)
	assert.equal(lobby.lobbyType, 'teams')
	assert.equal(lobby.options.team_card_sync, true)
	const teamsOptions = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(teamsOptions.team_card_sync, true)
	assert.deepEqual(
		lobby.getPlayers().map((player) => player.team),
		[1, 1, 1],
	)

	setLobbyTypeAction({ lobbyType: '1v1' }, sender)
	assert.equal(lobby.lobbyType, 'teams')
	assertSystemError(sender, /2 players max/i)

	lobby.removePlayer(outsider.id)
	lobby.options.max_players = 12
	lobby.options.pvp_score_rule = 'median'
	clearSent(sender, target)

	setLobbyTypeAction({ lobbyType: '1v1' }, sender)
	assert.equal(lobby.lobbyType, '1v1')
	assert.equal(lobby.options.team_card_sync, false)
	assert.equal(lobby.options.max_players, 2)
	assert.equal(lobby.options.pvp_score_rule, 'highest')
	const headToHeadOptions = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(headToHeadOptions.team_card_sync, false)
	assert.equal(headToHeadOptions.max_players, 2)
	assert.equal(headToHeadOptions.pvp_score_rule, 'highest')
	assertLatestPayloadIncludes(target, 'typeChanged', {
		lobbyType: '1v1',
	})

	clearSent(sender, target)
	setLobbyTypeAction({ lobbyType: 'ffa' }, sender)
	assert.equal(lobby.lobbyType, 'ffa')
	assert.equal(lobby.options.team_card_sync, false)
	assert.equal(lobby.options.max_players, 16)
	assert.equal(lobby.options.pvp_custom_winners, 8)
	const ffaFromHeadToHeadOptions = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(ffaFromHeadToHeadOptions.team_card_sync, false)
	assert.equal(ffaFromHeadToHeadOptions.max_players, 16)
	assert.equal(ffaFromHeadToHeadOptions.pvp_custom_winners, 8)
	assertLatestPayloadIncludes(target, 'typeChanged', {
		lobbyType: 'ffa',
	})
})

test('lobbyOptionsAction keeps head-to-head scoring options locked', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('1v1', false)
	lobby.removePlayer(outsider.id)
	clearSent(sender, target)

	lobbyOptionsAction(
		{
			options: {
				max_players: 10,
				pvp_score_rule: 'geometric',
			},
		},
		sender,
	)

	assert.equal(lobby.options.max_players, 2)
	assert.equal(lobby.options.pvp_score_rule, 'highest')
	const optionsPayload = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(optionsPayload.max_players, 2)
	assert.equal(optionsPayload.pvp_score_rule, 'highest')
	assertEnvelopeCountByAction(target, 'options', 1)
})

test('lobbyOptionsAction defaults custom winners to half of max players and preserves manual choices', () => {
	const { lobby, sender, target } = createLobbyMatch('ffa', false)
	clearSent(sender, target)

	lobbyOptionsAction({ options: { max_players: 20 } }, sender)

	assert.equal(lobby.options.max_players, 20)
	assert.equal(lobby.options.pvp_custom_winners, 10)
	let optionsPayload = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(optionsPayload.max_players, 20)
	assert.equal(optionsPayload.pvp_custom_winners, 10)

	clearSent(sender, target)
	lobbyOptionsAction({ options: { pvp_custom_winners: 6 } }, sender)
	lobbyOptionsAction({ options: { max_players: 24 } }, sender)

	assert.equal(lobby.options.max_players, 24)
	assert.equal(lobby.options.pvp_custom_winners, 6)
	optionsPayload = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(optionsPayload.max_players, 24)
	assert.equal(optionsPayload.pvp_custom_winners, undefined)

	clearSent(sender, target)
	lobbyOptionsAction({ options: { pvp_custom_winners: 99 } }, sender)

	assert.equal(lobby.options.pvp_custom_winners, 23)
	optionsPayload = getLatestPayloadByAction(sender, 'options')
		.options as Record<string, unknown>
	assert.equal(optionsPayload.pvp_custom_winners, 23)
})

test('custom winner percentage resolves against active entries instead of lobby capacity', () => {
	assert.equal(
		getLobbyCustomWinnerCount(
			{
				max_players: 16,
				pvp_custom_winners: 8,
				pvp_custom_winners_percent: 50,
			},
			12,
		),
		6,
	)
	assert.equal(
		getLobbyCustomWinnerCount(
			{
				max_players: 16,
				pvp_custom_winners: 4,
				pvp_custom_winners_percent: 0,
			},
			12,
		),
		4,
	)
})

test('startGameAction enforces start rules and initializes active match state', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	lobby.options.starting_lives = 3
	lobby.options.back = 'Challenge Deck'
	lobby.options.challenge = 'speed'
	lobby.options.stake = 2
	lobby.options.sleeve = 'sleeve_casl_none'
	lobby.options.cocktail = ''
	lobby.teamState.ensureDeck(1).set('c_test', 'card')
	clearSent(sender, target, outsider)

	startGameAction(sender)

	assert.equal(lobby.isInGame, true)
	assert.equal(lobby.teamState.getDeck(1), undefined)
	for (const player of [sender, target, outsider]) {
		assert.equal(player.isInMatch, true)
		assert.equal(player.lives, 3)
		assert.equal(player.location, 'loc_selecting')
		assert.equal(player.furthestBlind, 0)
		assertEnvelopeCountByAction(player, 'startGame', 1)
		assertLatestPayloadIncludes(player, 'startGame', {
			deck: 'c_multiplayer_1',
			back: 'Challenge Deck',
			challenge: 'speed',
			stake: 2,
			sleeve: 'sleeve_casl_none',
			cocktail: '',
		})
		assertHasEnvelopeByAction(player, 'playerInfo')
	}
})

test('startGameAction reports concrete blocked reasons without starting invalid lobbies', () => {
	const { lobby, sender, target, outsider } = createLobbyMatch('teams', false)
	target.team = 1
	outsider.team = 1

	startGameAction(target)
	assert.equal(lobby.isInGame, false)

	startGameAction(sender)
	assert.equal(lobby.isInGame, false)
	assertSystemError(sender, /assign players to at least two teams/i)

	lobby.lobbyType = '1v1'
	startGameAction(sender)
	assert.equal(lobby.isInGame, false)
	assertSystemError(sender, /not ready to start/i)
})

test('different_decks and team_card_sync remain mutually exclusive across option updates', () => {
	const { lobby, sender } = createLobbyMatch('teams', false)
	assert.equal(lobby.options.team_card_sync, true)

	lobbyOptionsAction({ options: { different_decks: true } }, sender)
	assert.equal(lobby.options.different_decks, true)
	assert.equal(lobby.options.team_card_sync, false)

	lobbyOptionsAction({ options: { team_card_sync: true } }, sender)
	assert.equal(lobby.options.team_card_sync, true)
	assert.equal(lobby.options.different_decks, false)

	lobbyOptionsAction(
		{
			options: {
				gamemode: 'gamemode_mp_attrition',
				different_decks: true,
			},
		},
		sender,
	)
	assert.equal(lobby.options.different_decks, true)

	lobbyOptionsAction({ options: { gamemode: 'gamemode_mp_teams' } }, sender)
	assert.equal(lobby.lobbyType, 'teams')
	assert.equal(lobby.options.different_decks, true)
	assert.equal(lobby.options.team_card_sync, false)
})
