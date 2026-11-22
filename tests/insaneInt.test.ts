import assert from 'node:assert/strict'
import test from 'node:test'
import { InsaneInt, parseFiniteInsaneInt } from '../src/InsaneInt.js'

const score = (value: string) => InsaneInt.fromString(value)

test('InsaneInt parses and serializes supported score notations', () => {
	for (const value of ['0', '5', '1e6', '3e20', 'e1e20', 'ee1e20']) {
		assert.equal(score(value).toString(), value)
	}
})

test('InsaneInt normalizes hash-expanded notation to leading-e notation', () => {
	assert.equal(score('1e20#2').toString(), 'ee1e20')
})

test('InsaneInt compares normal, scientific, and leading-e scores by scale', () => {
	assert.equal(score('2').greaterThan(score('1')), true)
	assert.equal(score('1e6').greaterThan(score('9e5')), true)
	assert.equal(score('e1e20').greaterThan(score('9e999999')), true)
	assert.equal(score('1e20').lessThan(score('e1e20')), true)
	assert.equal(score('3e20').equalTo(score('3e20')), true)
})

test('InsaneInt compares mixed raw and scientific representations by value', () => {
	assert.equal(score('8400000').greaterThan(score('2.5e6')), true)
	assert.equal(score('2.5e6').lessThan(score('8400000')), true)
	assert.equal(score('8400000').equalTo(score('8.4e6')), true)
	assert.equal(score('-2.5e6').greaterThan(score('-8400000')), true)
	assert.equal(score('-8400000').lessThan(score('-2.5e6')), true)
})

test('InsaneInt addition preserves score scale for modded values', () => {
	assert.equal(score('1e20').add(score('2e20')).toString(), '3e20')
	assert.equal(score('9e5').add(score('1e5')).toString(), '1e6')
	assert.equal(score('e1e20').add(score('1')).toString(), 'e1e20')
	assert.equal(
		score('eeeeee7.891e47').add(score('1.256e12554')).toString(),
		'eeeeee7.891e47',
	)
})

test('InsaneInt division preserves score scale and handles zero divisors', () => {
	assert.equal(score('6e10').div(score('3')).toString(), '2e10')
	assert.equal(
		score('eeeeee7.891e47').div(score('2')).toString(),
		'eeeeee3.9455e47',
	)
	assert.equal(score('5').div(score('0')).toString(), '0')
})

test('InsaneInt clones existing values without aliasing the original object', () => {
	const original = score('e1e20')
	const clone = InsaneInt.fromString(original)

	assert.notEqual(clone, original)
	assert.equal(clone.toString(), original.toString())
})

test('parseFiniteInsaneInt rejects blank and malformed score strings', () => {
	assert.equal(parseFiniteInsaneInt(''), null)
	assert.equal(parseFiniteInsaneInt('   '), null)
	assert.equal(parseFiniteInsaneInt('not-a-score'), null)
	assert.equal(parseFiniteInsaneInt(' e1e20 ')?.toString(), 'e1e20')
})

// Overflow contract: a score that overflowed a double is a real played hand.
// It is recorded as the largest double (fail open), never rejected.
const MAX_DOUBLE_TEXT = '1.7976931348623157e308'

test('parseFiniteInsaneInt maps overflow tokens to the largest double', () => {
	for (const token of [
		'inf',
		'INF',
		'+inf',
		'infinity',
		'Infinity',
		'nan',
		'NaN',
		'-nan',
		'naneinf',
		'  naneinf  ',
	]) {
		assert.equal(parseFiniteInsaneInt(token)?.toString(), MAX_DOUBLE_TEXT)
	}
})

test('parseFiniteInsaneInt maps negative overflow to zero', () => {
	assert.equal(parseFiniteInsaneInt('-inf')?.toString(), '0')
	assert.equal(parseFiniteInsaneInt('-Infinity')?.toString(), '0')
})

test('parseFiniteInsaneInt clamps numeric text that overflows a double', () => {
	// Exponent too big for a double: parts parse to Infinity -> largest double.
	assert.equal(
		parseFiniteInsaneInt('1e' + '9'.repeat(400))?.toString(),
		MAX_DOUBLE_TEXT,
	)
	// A 400-digit integer overflows the coefficient -> largest double.
	assert.equal(parseFiniteInsaneInt('9'.repeat(400))?.toString(), MAX_DOUBLE_TEXT)
	// The client's canonical overflow text round-trips exactly.
	assert.equal(parseFiniteInsaneInt(MAX_DOUBLE_TEXT)?.toString(), MAX_DOUBLE_TEXT)
	// Exponents beyond double range are still valid InsaneInt scores, not overflow.
	assert.equal(parseFiniteInsaneInt('1e999999')?.toString(), '1e999999')
})

test('overflowed scores beat every double-range score and tie with each other', () => {
	const overflowed = parseFiniteInsaneInt('naneinf')
	assert.ok(overflowed)
	assert.equal(overflowed.greaterThan(score('123456789')), true)
	assert.equal(overflowed.greaterThan(score('9e300')), true)
	assert.equal(overflowed.greaterThan(score('1e308')), true)
	assert.equal(overflowed.equalTo(parseFiniteInsaneInt('inf') as InsaneInt), true)
	assert.equal(score('0').lessThan(overflowed), true)
	// Modded tower scores are genuinely bigger than a double overflow.
	assert.equal(overflowed.lessThan(score('e1e20')), true)
	assert.equal(overflowed.lessThan(score('1e999999')), true)
})
