import { createServer, type Socket } from 'node:net'
import {
	configureMatchReplayRecording,
	flushAllMatchReplayRecorders,
} from './matchReplayRecorder.js'
import { startAdminServer } from './admin/adminServer.js'
import { disconnectFromLobbyAction } from './lobbyModerationHandlers.js'
import {
	createMonitorDashboardServer,
	isMonitorDashboardHttpRequest,
	type MonitorDashboardServer,
} from './monitor/monitorDashboard.js'
import {
	flushPlayerDirectoryPersistence,
	isIpBanned,
	normalizeIpAddress,
	recordPlayerConnection,
	recordPlayerDisconnected,
} from './playerDirectory.js'
import {
	sendSystemConnected,
	sendSystemRequestVersion,
} from './protocol/v2/index.js'
import {
	flushServerLogs,
	getServerLogPath,
	isServerLogEnabled,
	traceServerEvent,
} from './runtimeTrace.js'
import { isLoopbackHost, resolveServerConfig } from './serverConfig.js'
import { createSocketConnectionHandler } from './socket/socketConnection.js'
import { handleIncomingSocketMessage } from './socket/socketDispatch.js'

const {
	adminPort,
	explicitGameplayPort,
	gameplayPort,
	genericPort,
	host,
	isRailwayDeployment,
	railwayApplicationPort,
	railwayTcpProxyDomain,
	railwayTcpProxyPort,
} = resolveServerConfig(process.env)

configureMatchReplayRecording()

interface BigIntWithToJSON {
	prototype: {
		toJSON: () => string
	}
}
;(BigInt as unknown as BigIntWithToJSON).prototype.toJSON = function () {
	return this.toString()
}

const gameplaySocketConnectionHandler = createSocketConnectionHandler({
	onClientSocketReady: (client, controls) => {
		recordPlayerConnection(client, controls)
	},
	onConnected: (client) => {
		sendSystemConnected(client)
		sendSystemRequestVersion(client)
	},
	onDisconnected: (client) => {
		recordPlayerDisconnected(client)
		disconnectFromLobbyAction(client)
	},
	onMessage: handleIncomingSocketMessage,
})

const handleGameplaySocketConnection = (socket: Socket) => {
	const ip = normalizeIpAddress(socket.remoteAddress)
	if (isIpBanned(ip)) {
		console.warn(`Rejected banned IP ${ip}.`)
		traceServerEvent('socket.rejected_banned_ip', {
			remoteAddress: ip,
			remotePort: socket.remotePort,
			localAddress: socket.localAddress,
			localPort: socket.localPort,
		})
		socket.end()
		return
	}

	gameplaySocketConnectionHandler(socket)
}

const monitorDashboard = createMonitorDashboardServer()
const monitorSharesGameplayPort =
	!!monitorDashboard && monitorDashboard.port === gameplayPort

const createMultiplexedConnectionHandler =
	(
		dashboard: MonitorDashboardServer,
		gameplayHandler: (socket: Socket) => void,
	) =>
	(socket: Socket) => {
		let handled = false
		let fallbackTimer: ReturnType<typeof setTimeout> | null = null

		const cleanup = () => {
			if (fallbackTimer) {
				clearTimeout(fallbackTimer)
				fallbackTimer = null
			}
			socket.off('data', handleInitialData)
			socket.off('error', handleInitialError)
		}

		const useGameplay = (initialData?: Buffer) => {
			if (handled) return
			handled = true
			cleanup()
			if (initialData) {
				socket.unshift(initialData)
			}
			gameplayHandler(socket)
			socket.resume()
		}

		const useDashboard = (initialData: Buffer) => {
			if (handled) return
			handled = true
			cleanup()
			dashboard.handleConnection(socket, initialData)
			socket.resume()
		}

		function handleInitialData(data: Buffer) {
			socket.pause()
			if (isMonitorDashboardHttpRequest(data)) {
				useDashboard(data)
				return
			}
			useGameplay(data)
		}

		function handleInitialError() {
			if (!handled) {
				handled = true
				cleanup()
				socket.destroy()
			}
		}

		socket.pause()
		socket.once('data', handleInitialData)
		socket.once('error', handleInitialError)
		fallbackTimer = setTimeout(() => useGameplay(), 75)
		fallbackTimer.unref?.()
		socket.resume()
	}

const server = createServer(
	monitorSharesGameplayPort && monitorDashboard
		? createMultiplexedConnectionHandler(
				monitorDashboard,
				handleGameplaySocketConnection,
		  )
		: handleGameplaySocketConnection,
)

server.listen(gameplayPort, host, () => {
	console.log(`Gameplay server internal bind listening on ${host}:${gameplayPort}`)
	if (isServerLogEnabled()) {
		console.log(`Server trace log writing to ${getServerLogPath()}`)
	}
	traceServerEvent('server.started', {
		gameplayPort,
		genericPort,
		host,
		isRailwayDeployment,
		railwayApplicationPort,
		railwayTcpProxyDomain,
		railwayTcpProxyPort,
	})
	if (
		(explicitGameplayPort || railwayApplicationPort) &&
		genericPort &&
		gameplayPort !== genericPort
	) {
		console.log(
			`Gameplay TCP bind port detected; using internal port ${gameplayPort} instead of generic PORT ${genericPort}.`,
		)
	} else if (
		isRailwayDeployment &&
		!explicitGameplayPort &&
		!railwayApplicationPort &&
		genericPort &&
		gameplayPort !== genericPort
	) {
		console.log(
			`Railway TCP deployment detected; using internal fallback port ${gameplayPort} instead of generic PORT ${genericPort}. The public TCP proxy port is separate.`,
		)
	}
	if (railwayTcpProxyDomain && railwayTcpProxyPort) {
		console.log(
			`Railway TCP proxy available at ${railwayTcpProxyDomain}:${railwayTcpProxyPort} -> internal ${host}:${gameplayPort}`,
		)
	} else if (isRailwayDeployment) {
		console.log(
			'Railway deployment detected with no public TCP proxy configured yet. Create one in Public Networking -> TCP Proxy.',
		)
	}
	if (!isLoopbackHost(host)) {
		console.warn(
			'WARNING: Gameplay server is exposed beyond localhost. Use only on a trusted network unless you add your own transport security.',
		)
	}
})
const adminServer = startAdminServer(adminPort)
if (monitorDashboard) {
	if (monitorSharesGameplayPort) {
		console.log(
			`Monitor dashboard sharing gameplay port ${host}:${gameplayPort}/admin`,
		)
	} else {
		monitorDashboard.listen()
	}
}

let shuttingDown = false
const shutdown = (signal: string) => {
	if (shuttingDown) return
	shuttingDown = true
	traceServerEvent('server.shutdown', { signal })
	server.close()
	adminServer?.close()
	const forceExitTimer = setTimeout(() => process.exit(0), 3000)
	forceExitTimer.unref?.()
	void Promise.allSettled([
		flushPlayerDirectoryPersistence(),
		flushAllMatchReplayRecorders(),
		flushServerLogs(),
	]).finally(() => {
		clearTimeout(forceExitTimer)
		process.exit(0)
	})
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
