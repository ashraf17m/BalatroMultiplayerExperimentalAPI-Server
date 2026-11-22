import assert from 'node:assert/strict'
import test from 'node:test'
import {
	DEFAULT_ADMIN_PORT,
	DEFAULT_RAILWAY_GAMEPLAY_PORT,
	isLoopbackHost,
	parseOptionalPort,
	resolveServerConfig,
} from '../src/serverConfig.js'

const DEFAULT_LOCAL_GAMEPLAY_PORT = 12345

test('parseOptionalPort accepts only integer TCP port values', () => {
	assert.equal(parseOptionalPort('1'), 1)
	assert.equal(parseOptionalPort('12345'), 12345)
	assert.equal(parseOptionalPort('65535'), 65535)
	assert.equal(parseOptionalPort('8788'), 8788)

	for (const value of [
		undefined,
		'',
		'0',
		'-1',
		'65536',
		'12.5',
		'abc',
	]) {
		assert.equal(parseOptionalPort(value), undefined)
	}
})

test('resolveServerConfig uses local defaults unless explicit env values are set', () => {
	assert.deepEqual(resolveServerConfig({}), {
		adminPort: DEFAULT_ADMIN_PORT,
		explicitGameplayPort: undefined,
		gameplayPort: DEFAULT_LOCAL_GAMEPLAY_PORT,
		genericPort: undefined,
		host: '127.0.0.1',
		isRailwayDeployment: false,
		railwayApplicationPort: undefined,
		railwayTcpProxyDomain: undefined,
		railwayTcpProxyPort: undefined,
	})

	assert.deepEqual(
		resolveServerConfig({
			ADMIN_PORT: '9001',
			HOST: ' 0.0.0.0 ',
			PORT: '9000',
		}),
		{
			adminPort: 9001,
			explicitGameplayPort: undefined,
			gameplayPort: 9000,
			genericPort: 9000,
			host: '0.0.0.0',
			isRailwayDeployment: false,
			railwayApplicationPort: undefined,
			railwayTcpProxyDomain: undefined,
			railwayTcpProxyPort: undefined,
		},
	)
})

test('resolveServerConfig prioritizes gameplay-specific ports over generic PORT', () => {
	assert.equal(
		resolveServerConfig({
			GAMEPLAY_PORT: '5432',
			PORT: '1234',
			RAILWAY_TCP_APPLICATION_PORT: '4321',
		}).gameplayPort,
		5432,
	)

	assert.equal(
		resolveServerConfig({
			PORT: '1234',
			RAILWAY_TCP_APPLICATION_PORT: '4321',
		}).gameplayPort,
		4321,
	)
})

test('resolveServerConfig handles Railway TCP deployment defaults and proxy info', () => {
	const config = resolveServerConfig({
		PORT: '3000',
		RAILWAY_PROJECT_ID: 'project-a',
		RAILWAY_TCP_PROXY_DOMAIN: ' turntable.proxy.rlwy.net ',
		RAILWAY_TCP_PROXY_PORT: '46550',
	})

	assert.deepEqual(
		{
			gameplayPort: config.gameplayPort,
			genericPort: config.genericPort,
			host: config.host,
			isRailwayDeployment: config.isRailwayDeployment,
			railwayTcpProxyDomain: config.railwayTcpProxyDomain,
			railwayTcpProxyPort: config.railwayTcpProxyPort,
		},
		{
			gameplayPort: DEFAULT_RAILWAY_GAMEPLAY_PORT,
			genericPort: 3000,
			host: '0.0.0.0',
			isRailwayDeployment: true,
			railwayTcpProxyDomain: 'turntable.proxy.rlwy.net',
			railwayTcpProxyPort: 46550,
		},
	)
})

test('isLoopbackHost only treats loopback bind hosts as local', () => {
	assert.equal(isLoopbackHost('127.0.0.1'), true)
	assert.equal(isLoopbackHost('localhost'), true)
	assert.equal(isLoopbackHost('::1'), true)
	assert.equal(isLoopbackHost('0.0.0.0'), false)
	assert.equal(isLoopbackHost('turntable.proxy.rlwy.net'), false)
})
