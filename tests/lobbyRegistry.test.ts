import assert from 'node:assert/strict'
import test from 'node:test'
import type Lobby from '../src/Lobby.js'
import {
	Lobbies,
	allocateLobbyCode,
	getLobbyByCode,
	removeLobbyByCode,
} from '../src/lobbyRegistry.js'

const withRandomSequence = <T>(values: number[], callback: () => T): T => {
	const originalRandom = Math.random
	let index = 0
	Math.random = () => {
		const value = values[index]
		index += 1
		assert.notEqual(value, undefined, 'Math.random sequence exhausted')
		return value
	}
	try {
		return callback()
	} finally {
		Math.random = originalRandom
	}
}

const randomForLetterIndex = (index: number) => index / 26

test('allocateLobbyCode creates fixed uppercase lobby codes', () => {
	const code = withRandomSequence(
		[
			randomForLetterIndex(0),
			randomForLetterIndex(1),
			randomForLetterIndex(2),
			randomForLetterIndex(3),
			randomForLetterIndex(4),
		],
		() => allocateLobbyCode(),
	)

	assert.equal(code, 'ABCDE')
	assert.match(code, /^[A-Z]{5}$/)
})

test('allocateLobbyCode retries when a generated code is already registered', () => {
	Lobbies.set('AAAAA', {} as Lobby)
	try {
		const code = withRandomSequence(
			[
				randomForLetterIndex(0),
				randomForLetterIndex(0),
				randomForLetterIndex(0),
				randomForLetterIndex(0),
				randomForLetterIndex(0),
				randomForLetterIndex(1),
				randomForLetterIndex(1),
				randomForLetterIndex(1),
				randomForLetterIndex(1),
				randomForLetterIndex(1),
			],
			() => allocateLobbyCode(),
		)

		assert.equal(code, 'BBBBB')
	} finally {
		Lobbies.delete('AAAAA')
	}
})

test('removeLobbyByCode releases registered lobby codes', () => {
	const lobby = {} as Lobby
	Lobbies.set('ZZZZZ', lobby)

	assert.equal(getLobbyByCode('ZZZZZ'), lobby)
	removeLobbyByCode('ZZZZZ')
	assert.equal(getLobbyByCode('ZZZZZ'), undefined)
})
