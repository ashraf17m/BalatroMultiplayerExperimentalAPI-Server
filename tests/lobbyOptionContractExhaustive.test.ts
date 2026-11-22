import assert from 'node:assert/strict'
import test from 'node:test'
import { lobbyOptionsAction } from '../src/gameFlowHandlers.js'
import lobbyOptionContract from '../src/lobbyOptionContract.json' with { type: 'json' }
import {
	getDefaultLobbyOptions,
	normalizeLobbyOptionValue,
	type LobbyOptions,
} from '../src/lobbyOptions.js'
import { MAX_GROUP_LOBBY_PLAYERS } from '../src/constants.js'
import {
	assertEnvelopeCountByAction,
	clearSent,
	createLobbyMatch,
	getLatestPayloadByAction,
} from './helpers.js'

const contract = lobbyOptionContract as {
	booleanKeys: string[]
	numericKeys: string[]
	stringKeys: string[]
	sharedDeckKeys: string[]
	baseDefaults: Record<string, string | number | boolean>
	groupLobbyDefaults: Record<string, string | number | boolean>
}

const latestOptionsPayload = (
	client: Parameters<typeof getLatestPayloadByAction>[0],
) => getLatestPayloadByAction(client, 'options').options as Record<string, unknown>

const assertNormalizedOption = (
	key: string,
	value: Parameters<typeof normalizeLobbyOptionValue>[1],
	expected: ReturnType<typeof normalizeLobbyOptionValue>,
	label: string,
) => {
	assert.equal(normalizeLobbyOptionValue(key, value), expected, `${key} ${label}`)
}

test('lobby option defaults cover every contract key with expected group overrides', () => {
	const headToHeadDefaults = getDefaultLobbyOptions('1v1')
	const ffaDefaults = getDefaultLobbyOptions('ffa')
	const groupDefaults = getDefaultLobbyOptions('teams')
	const duelsDefaults = getDefaultLobbyOptions('duels')
	const coopDefaults = getDefaultLobbyOptions('coop')

	for (const key of [
		...contract.booleanKeys,
		...contract.numericKeys,
		...contract.stringKeys,
	]) {
		if (key === 'max_players') {
			assert.equal(headToHeadDefaults[key], 2)
			assert.equal(groupDefaults[key], contract.groupLobbyDefaults[key])
			continue
		}
		if (key === 'pvp_custom_winners_percent') {
			assert.equal(headToHeadDefaults[key], 0)
			assert.equal(groupDefaults[key], contract.groupLobbyDefaults[key])
			continue
		}
		if (key === 'weekly') {
			assert.equal(headToHeadDefaults[key], undefined)
			assert.equal(groupDefaults[key], undefined)
			continue
		}

		assert.notEqual(
			headToHeadDefaults[key],
			undefined,
			`missing head-to-head default for ${key}`,
		)
		assert.notEqual(
			groupDefaults[key],
			undefined,
			`missing group default for ${key}`,
		)
		assert.equal(
			headToHeadDefaults[key],
			contract.baseDefaults[key],
			`head-to-head default mismatch for ${key}`,
		)
	}

	assert.equal(headToHeadDefaults.team_card_sync, false)
	assert.equal(ffaDefaults.team_card_sync, false)
	assert.equal(groupDefaults.team_card_sync, true)
	assert.equal(duelsDefaults.team_card_sync, false)
	assert.equal(coopDefaults.team_card_sync, true)
})

test('boolean lobby option contract accepts only booleans and true/false strings', () => {
	for (const key of contract.booleanKeys) {
		assertNormalizedOption(key, true, true, 'true')
		assertNormalizedOption(key, false, false, 'false')
		assertNormalizedOption(key, 'true', true, "'true'")
		assertNormalizedOption(key, 'false', false, "'false'")
		assertNormalizedOption(key, 'TRUE', undefined, 'rejects uppercase')
		assertNormalizedOption(key, 1, undefined, 'rejects number')
		assertNormalizedOption(key, null, undefined, 'rejects null')
	}
})

test('numeric lobby option contract normalizes finite numbers and parseable strings only', () => {
	for (const key of contract.numericKeys) {
		if (
			key === 'coop_blind_scaling_per_player' ||
			key === 'coop_blind_scaling_curve'
		) {
			assertNormalizedOption(key, 1.5, 1.5, 'preserves decimal')
			assertNormalizedOption(key, ' 2.5x ', 2.5, 'parses prefix decimal')
			assertNormalizedOption(key, '', undefined, 'rejects empty string')
			assertNormalizedOption(
				key,
				Number.POSITIVE_INFINITY,
				undefined,
				'rejects infinity',
			)
			assertNormalizedOption(key, false, undefined, 'rejects boolean')
			assertNormalizedOption(key, null, undefined, 'rejects null')
			continue
		}

		assertNormalizedOption(key, 3.8, 3, 'truncates')
		assertNormalizedOption(key, ' 42px ', 42, 'parses prefix integer')
		assertNormalizedOption(key, '', undefined, 'rejects empty string')
		assertNormalizedOption(
			key,
			Number.POSITIVE_INFINITY,
			undefined,
			'rejects infinity',
		)
		assertNormalizedOption(key, false, undefined, 'rejects boolean')
		assertNormalizedOption(key, null, undefined, 'rejects null')
	}
})

test('string lobby option contract stringifies primitive wire values and rejects null', () => {
	for (const key of contract.stringKeys) {
		if (key === 'pvp_score_rule') {
			assertNormalizedOption(key, 'median', 'median', 'valid score rule')
			assertNormalizedOption(key, 'abc', undefined, 'rejects unknown score rule')
			assertNormalizedOption(key, 7, undefined, 'rejects number')
			assertNormalizedOption(key, false, undefined, 'rejects bool')
			assertNormalizedOption(key, null, undefined, 'rejects null')
			continue
		}
		if (key === 'timer_ownership') {
			assertNormalizedOption(key, 'host', 'host', 'valid timer ownership')
			assertNormalizedOption(key, 'anyone', 'anyone', 'valid timer ownership anyone')
			assertNormalizedOption(key, 'abc', undefined, 'rejects unknown ownership')
			assertNormalizedOption(key, null, undefined, 'rejects null')
			continue
		}

		assertNormalizedOption(key, 'abc', 'abc', 'string')
		assertNormalizedOption(key, 7, '7', 'number')
		assertNormalizedOption(key, false, 'false', 'bool')
		assertNormalizedOption(key, null, undefined, 'rejects null')
	}
})

test('unknown lobby option keys are ignored by the normalizer', () => {
	assertNormalizedOption('not_a_real_option', true, undefined, 'ignored')
	assertNormalizedOption('__proto__', 'x', undefined, 'ignored')
})

test('lobbyOptionsAction applies every contract key and ignores invalid overwrite attempts', () => {
	const { lobby, sender, target } = createLobbyMatch('teams', false)
	const validOptions: Record<string, string | number | boolean> = {}

	for (const key of contract.booleanKeys) {
		validOptions[key] = false
	}
	for (const key of contract.numericKeys) {
		validOptions[key] = key === 'max_players' ? 999 : 9.7
	}
	for (const key of contract.stringKeys) {
		validOptions[key] =
			key === 'pvp_score_rule'
				? 'median'
				: key === 'timer_ownership'
				  ? 'host'
				  : `${key}_value`
	}
	validOptions.gamemode = 'gamemode_mp_showdown'

	clearSent(sender, target)
	lobbyOptionsAction({ options: validOptions }, sender)

	assert.equal(lobby.gameMode, 'showdown')
	for (const key of contract.booleanKeys) {
		assert.equal(lobby.options[key], false, `${key} applied`)
	}
	for (const key of contract.numericKeys) {
		const expectedValue =
			key === 'max_players'
				? MAX_GROUP_LOBBY_PLAYERS
				: key === 'coop_blind_scaling_per_player' ||
				    key === 'coop_blind_scaling_curve'
				  ? 9.7
				  : 9
		assert.equal(lobby.options[key], expectedValue, `${key} applied`)
	}
	for (const key of contract.stringKeys) {
		assert.equal(
			lobby.options[key],
			key === 'pvp_score_rule'
				? 'median'
				: key === 'timer_ownership'
				  ? 'host'
				  : `${key}_value`,
			`${key} applied`,
		)
	}

	const broadcastOptions = latestOptionsPayload(sender)
	assert.equal(broadcastOptions.gamemode, 'gamemode_mp_showdown')
	assert.equal(broadcastOptions.max_players, MAX_GROUP_LOBBY_PLAYERS)
	assertEnvelopeCountByAction(target, 'options', 1)

	const previousOptions = { ...lobby.options } as LobbyOptions
	const invalidOptions: Record<string, unknown> = {}
	for (const key of contract.booleanKeys) invalidOptions[key] = 'yes'
	for (const key of contract.numericKeys) invalidOptions[key] = false
	for (const key of contract.stringKeys) invalidOptions[key] = null
	invalidOptions.gamemode = 'gamemode_mp_missing'
	invalidOptions.unknown = 'ignored'

	clearSent(sender)
	lobbyOptionsAction(
		{ options: invalidOptions as Record<string, never> },
		sender,
	)

	assert.equal(lobby.gameMode, 'showdown')
	for (const key of [
		...contract.booleanKeys,
		...contract.numericKeys,
		...contract.stringKeys,
	]) {
		assert.equal(lobby.options[key], previousOptions[key], `${key} preserved`)
	}

	const invalidBroadcastOptions = latestOptionsPayload(sender)
	assert.deepEqual(invalidBroadcastOptions, { gamemode: 'gamemode_mp_showdown' })
})

test('survival gamemode accepts configurable lives and HUD options', () => {
	const { lobby, sender } = createLobbyMatch('teams', false)

	lobbyOptionsAction(
		{
			options: {
				gamemode: 'gamemode_mp_survival',
				starting_lives: 9,
				disable_live_and_timer_hud: false,
			},
		},
		sender,
	)

	assert.equal(lobby.gameMode, 'survival')
	assert.equal(lobby.options.starting_lives, 9)
	assert.equal(lobby.options.disable_live_and_timer_hud, false)
	const optionsPayload = latestOptionsPayload(sender)
	assert.equal(optionsPayload.starting_lives, 9)
	assert.equal(optionsPayload.disable_live_and_timer_hud, false)
})

test('survival gamemode defaults to one life when lives are not explicit', () => {
	const { lobby, sender } = createLobbyMatch('teams', false)

	lobbyOptionsAction(
		{
			options: {
				gamemode: 'gamemode_mp_survival',
			},
		},
		sender,
	)

	assert.equal(lobby.gameMode, 'survival')
	assert.equal(lobby.options.starting_lives, 1)
	assert.equal(lobby.options.disable_live_and_timer_hud, false)
	const optionsPayload = latestOptionsPayload(sender)
	assert.equal(optionsPayload.starting_lives, 1)
	assert.equal(optionsPayload.disable_live_and_timer_hud, undefined)
})
