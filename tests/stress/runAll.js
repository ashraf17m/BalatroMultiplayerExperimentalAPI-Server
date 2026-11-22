#!/usr/bin/env node
/**
 * Run every stress test in series. Each test is its own process so a hang
 * in one doesn't take down the others. Times out each one at 60 s.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const tests = [
	{ name: 'slowConsumerFreeze', script: 'slowConsumerFreeze.ts' },
	{ name: 'oversizedMessage', script: 'oversizedMessage.ts' },
]

const run = (test) =>
	new Promise((resolve) => {
		const start = Date.now()
		const child = spawn(
			process.execPath,
			[resolve(__dirname, '..', '..', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
				resolve(__dirname, test.script)],
			{ stdio: 'inherit', env: { ...process.env, MP_STRESS: '1' } },
		)
		const timer = setTimeout(() => {
			console.error(`!! ${test.name} exceeded 60s — killing`)
			child.kill('SIGKILL')
		}, 60_000)
		timer.unref()
		child.on('exit', (code) => {
			clearTimeout(timer)
			const ms = Date.now() - start
			resolve({ name: test.name, code, ms })
		})
	})

const results = []
for (const t of tests) {
	console.log(`\n=== ${t.name} ===`)
	const r = await run(t)
	results.push(r)
}

console.log('\n=== stress summary ===')
let failed = 0
for (const r of results) {
	const tag = r.code === 0 ? 'PASS' : 'FAIL'
	console.log(`  ${tag}  ${r.name}  (${r.ms}ms, exit=${r.code})`)
	if (r.code !== 0) failed++
}
process.exit(failed === 0 ? 0 : 1)
