import assert from 'node:assert/strict'
import {
	generateKeyPairSync,
	sign as cryptoSign,
} from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
	createAdminSignatureVerifier,
	loadAdminPublicKey,
} from '../src/admin/adminAuth.js'
import { withMutedConsoleWarn, withTemporaryEnv } from './helpers.js'

test('loadAdminPublicKey reads a configured public key path', () => {
	const tempDir = mkdtempSync(join(tmpdir(), 'mp-admin-key-'))
	try {
		const { publicKey } = generateKeyPairSync('ed25519')
		const publicKeyPath = join(tempDir, 'admin_public.pem')
		writeFileSync(
			publicKeyPath,
			publicKey.export({ type: 'spki', format: 'pem' }),
			'utf-8',
		)

		const loaded = withTemporaryEnv(
			'ADMIN_PUBLIC_KEY_PATH',
			publicKeyPath,
			() => loadAdminPublicKey(),
		)

		assert.equal(loaded.path, publicKeyPath)
		assert.ok(loaded.key)
	} finally {
		rmSync(tempDir, { recursive: true, force: true })
	}
})

test('loadAdminPublicKey rejects unreadable configured key material', () => {
	const tempDir = mkdtempSync(join(tmpdir(), 'mp-admin-bad-key-'))
	try {
		const publicKeyPath = join(tempDir, 'admin_public.pem')
		writeFileSync(publicKeyPath, 'not a public key', 'utf-8')

		const loaded = withMutedConsoleWarn(() =>
			withTemporaryEnv('ADMIN_PUBLIC_KEY_PATH', publicKeyPath, () =>
				loadAdminPublicKey(),
			),
		)

		assert.equal(loaded.key, null)
		assert.equal(loaded.path, null)
	} finally {
		rmSync(tempDir, { recursive: true, force: true })
	}
})

test('createAdminSignatureVerifier accepts matching signatures only', () => {
	const { publicKey, privateKey } = generateKeyPairSync('ed25519')
	const verifier = createAdminSignatureVerifier(publicKey)
	const payload = JSON.stringify({ command: 'message', message: 'hello' })
	const signature = cryptoSign(null, Buffer.from(payload), privateKey).toString(
		'base64',
	)

	assert.equal(verifier(payload, signature), true)
	assert.equal(verifier(`${payload} `, signature), false)
	assert.equal(verifier(payload, 'invalid signature'), false)
})
