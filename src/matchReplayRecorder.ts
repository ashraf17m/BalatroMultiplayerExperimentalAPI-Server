import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const MATCH_REPLAY_FORMAT_VERSION = 2

type JsonObject = Record<string, unknown>

type MatchStartConfig = {
	seed?: string
	stake: number
	back: string
	challenge: string
	sleeve: string
	cocktail: string
}

export type MatchReplayParticipant = {
	id: string
	username: string
	team: number | null
	lives: number
}

type MatchReplayStart = {
	lobbyCode: string
	gameMode: string
	lobbyType: string
	options: JsonObject
	matchConfig: MatchStartConfig | null
	participants: MatchReplayParticipant[]
	resumedFrom?: string
}

type MatchReplayEventInput = {
	actorId?: string
	actorStep?: number
	scope: 'player' | 'team' | 'match'
	scopeId?: number
	type: string
	data: JsonObject
	matchSeq?: number
}

type MatchReplayEvent = MatchReplayEventInput & { sequence: number }

type MatchCheckpointPosition = 'initial' | 'before_action' | 'after_action'

type MatchCheckpoint = {
	actorId: string
	actorStep: number
	sequence: number
	position: MatchCheckpointPosition
	path: string
}

type MatchReplayManifest = {
	formatVersion: number
	id: string
	lobbyCode: string
	status: 'recording' | 'completed' | 'abandoned' | 'interrupted' | 'error'
	createdAt: string
	updatedAt: string
	completedAt?: string
	rules: {
		gameMode: string
		lobbyType: string
		options: JsonObject
		matchConfig: MatchStartConfig | null
		resumedFrom?: string
	}
	participants: MatchReplayParticipant[]
	eventCount: number
	checkpoints: MatchCheckpoint[]
	gaps: Array<{ actorId: string; expectedStep: number; receivedStep: number }>
	result?: unknown
	error?: string
}

type ActiveRecording = {
	directory: string
	eventsPath: string
	manifest: MatchReplayManifest
	participantIds: Set<string>
	checkpointKeys: Set<string>
	lastSteps: Map<string, number>
	failed: boolean
	/** Match-wide monotone stamp shared by the journal entry and the wire relay. */
	matchSeq: number
	pendingEventLines: string[]
	flushScheduled: boolean
}

const ACTIONS_WITH_CANONICAL_SERVER_EVENTS = new Set([
	'ENEMY_LOCATION',
	'TEAM_CARD_SYNC',
	'TEAM_HAND_LEVEL_SYNC',
	'COOP_BLIND_START',
	'COOP_BOSS_BLIND',
	'PHANTOM_ADD',
	'PHANTOM_REMOVE',
	'ASTEROID',
	'LETS_GO_GAMBLING',
	'EAT_PIZZA',
	'SOLD_JOKER',
	'SPENT_LAST_SHOP',
	'MAGNET_REQUEST',
	'MAGNET_RESPONSE',
])
const MANIFEST_WRITE_INTERVAL = 50

const isJsonObject = (value: unknown): value is JsonObject =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

type ParsedPlayerStreamEntry =
	| { kind: 'settlement'; type: string }
	| { kind: 'action'; type: string; data: JsonObject }

const parsePlayerStreamEntry = (
	rawActionData: string,
	stepIndex: number,
): ParsedPlayerStreamEntry | null => {
	if (!Number.isSafeInteger(stepIndex) || stepIndex < 1) {
		return null
	}
	let parsed: Record<string, unknown>
	try {
		const candidate = JSON.parse(rawActionData) as unknown
		if (!isJsonObject(candidate)) return null
		parsed = candidate
	} catch {
		return null
	}

	if (typeof parsed.type !== 'string' || parsed.type.length === 0) {
		return null
	}

	if (parsed.formatVersion === MATCH_REPLAY_FORMAT_VERSION) {
		if (parsed.format !== 'mpe.action_replay' || parsed.sequence !== stepIndex) {
			return null
		}
		if (parsed.settled === true) {
			return { kind: 'settlement', type: parsed.type }
		}
		if (!isJsonObject(parsed.payload)) return null
		return { kind: 'action', type: parsed.type, data: parsed.payload }
	}

	// Legacy v1 shape ({ step, type, data }) kept for unit/compat tests.
	if (parsed.step !== stepIndex || !isJsonObject(parsed.data)) {
		return null
	}
	return { kind: 'action', type: parsed.type, data: parsed.data }
}

let defaultRootDirectory: string | null = null

export const configureMatchReplayRecording = (rootDirectory?: string) => {
	defaultRootDirectory = resolve(
		rootDirectory ?? process.env.MP_REPLAY_DATA_DIR ?? 'data/match-replays',
	)
}

const participantDirectory = (playerId: string) =>
	createHash('sha256').update(playerId).digest('hex').slice(0, 20)

const writeFileAtomicAsync = async (path: string, contents: string) => {
	const temporaryPath = `${path}.tmp`
	await writeFile(temporaryPath, contents, 'utf8')
	await rename(temporaryPath, path)
}

const pendingReplayRecorders = new Set<MatchReplayRecorder>()

export const flushAllMatchReplayRecorders = async (): Promise<void> => {
	await Promise.all(
		Array.from(pendingReplayRecorders, (recorder) => recorder.flush()),
	)
}

export class MatchReplayRecorder {
	private active: ActiveRecording | null = null
	private writeChain: Promise<void> = Promise.resolve()

	constructor(private readonly rootDirectory: string | null = defaultRootDirectory) {}

	private enqueueWrite = (
		recording: ActiveRecording,
		operation: () => Promise<void>,
	) => {
		pendingReplayRecorders.add(this)
		const next = this.writeChain
			.then(async () => {
				if (recording.failed) return
				await operation()
			})
			.catch((error) => {
				this.fail(error, recording)
			})
			.finally(() => {
				if (this.writeChain === next && recording.pendingEventLines.length === 0) {
					pendingReplayRecorders.delete(this)
				}
			})
		this.writeChain = next
	}

	private flushPendingEventLines = (recording: ActiveRecording) => {
		if (recording.pendingEventLines.length === 0) {
			recording.flushScheduled = false
			return
		}
		const chunk = recording.pendingEventLines.splice(0).join('')
		recording.flushScheduled = false
		this.enqueueWrite(recording, () => appendFile(recording.eventsPath, chunk, 'utf8'))
	}

	private scheduleEventFlush = (recording: ActiveRecording) => {
		if (recording.flushScheduled) return
		recording.flushScheduled = true
		pendingReplayRecorders.add(this)
		queueMicrotask(() => {
			if (recording.failed) {
				recording.pendingEventLines.length = 0
				recording.flushScheduled = false
				return
			}
			this.flushPendingEventLines(recording)
		})
	}

	flush = async (): Promise<void> => {
		if (this.active) {
			this.flushPendingEventLines(this.active)
		}
		await this.writeChain
		pendingReplayRecorders.delete(this)
	}

	start = (input: MatchReplayStart): string | null => {
		this.finish('interrupted')
		if (!this.rootDirectory) return null

		const lobbyDirectory = join(
			this.rootDirectory,
			participantDirectory(input.lobbyCode),
		)
		const id = randomUUID()
		const directory = join(lobbyDirectory, id)
		const eventsPath = join(directory, 'events.jsonl')
		const now = new Date().toISOString()
		const recording: ActiveRecording = {
			directory,
			eventsPath,
			participantIds: new Set(input.participants.map((player) => player.id)),
			checkpointKeys: new Set(),
			lastSteps: new Map(),
			failed: false,
			matchSeq: 0,
			pendingEventLines: [],
			flushScheduled: false,
			manifest: {
				formatVersion: MATCH_REPLAY_FORMAT_VERSION,
				id,
				lobbyCode: input.lobbyCode,
				status: 'recording',
				createdAt: now,
				updatedAt: now,
				rules: {
					gameMode: input.gameMode,
					lobbyType: input.lobbyType,
					options: input.options,
					matchConfig: input.matchConfig,
					resumedFrom: input.resumedFrom,
				},
				participants: input.participants,
				eventCount: 0,
				checkpoints: [],
				gaps: [],
			},
		}
		this.active = recording
		this.enqueueWrite(recording, async () => {
			// Server recordings are temporary. A new match replaces this lobby's last one.
			await rm(lobbyDirectory, { recursive: true, force: true })
			await mkdir(join(directory, 'players'), { recursive: true })
			await writeFile(eventsPath, '', 'utf8')
		})
		this.persistManifest(recording)
		return id
	}

	private persistManifest = (
		recording: ActiveRecording | null = this.active,
		pretty = false,
	) => {
		if (!recording) return
		this.flushPendingEventLines(recording)
		recording.manifest.updatedAt = new Date().toISOString()
		const serialized = pretty
			? JSON.stringify(recording.manifest, null, 2)
			: JSON.stringify(recording.manifest)
		const body = `${serialized}\n`
		this.enqueueWrite(recording, () =>
			writeFileAtomicAsync(join(recording.directory, 'match.json'), body),
		)
	}

	private fail = (
		error: unknown,
		recording: ActiveRecording | null = this.active,
	) => {
		console.warn(`Match replay recording failed: ${String(error)}`)
		if (!recording || recording.failed) return
		recording.failed = true
		recording.pendingEventLines.length = 0
		recording.manifest.status = 'error'
		recording.manifest.error = String(error)
		recording.manifest.updatedAt = new Date().toISOString()
		const body = `${JSON.stringify(recording.manifest, null, 2)}\n`
		this.writeChain = this.writeChain
			.then(() =>
				writeFileAtomicAsync(join(recording.directory, 'match.json'), body),
			)
			.catch(() => {
				// Gameplay must continue even when replay storage is unavailable.
			})
	}

	private appendEvent = (event: MatchReplayEventInput): number | null => {
		const recording = this.active
		if (!recording || recording.failed) return null
		try {
			const sequence = recording.manifest.eventCount + 1
			const entry: MatchReplayEvent = { sequence, ...event }
			recording.pendingEventLines.push(`${JSON.stringify(entry)}\n`)
			recording.manifest.eventCount = sequence
			this.scheduleEventFlush(recording)
			if (sequence % MANIFEST_WRITE_INTERVAL === 0) {
				this.persistManifest(recording)
			}
			return sequence
		} catch (error) {
			this.fail(error, recording)
			return null
		}
	}

	recordEvent = (event: MatchReplayEventInput): number | null =>
		this.appendEvent(event)

	/**
	 * The wire-visible match sequence of the most recently accepted player
	 * action. Stamped inside appendPlayerAction so the journal entry and the
	 * spectator relay carry the identical ordering token — one acceptance, one
	 * stamp, two consumers. Null when no recording is active.
	 */
	get currentMatchSeq(): number | null {
		return this.active && !this.active.failed ? this.active.matchSeq : null
	}

	appendPlayerAction = (
		playerId: string,
		action: { actionData: string; stepIndex: number },
	): boolean => {
		if (!this.active || this.active.failed || !this.active.participantIds.has(playerId)) {
			return false
		}
		const entry = parsePlayerStreamEntry(action.actionData, action.stepIndex)
		if (!entry) {
			return false
		}
		if (entry.kind === 'settlement') {
			return true
		}

		const previousStep = this.active.lastSteps.get(playerId) ?? 0
		if (action.stepIndex <= previousStep) return true
		// One monotone stamp per accepted action, shared across seats: two
		// spectators ordering by matchSeq provably see the same match.
		this.active.matchSeq += 1
		if (action.stepIndex > previousStep + 1) {
			const gap = {
				actorId: playerId,
				expectedStep: previousStep + 1,
				receivedStep: action.stepIndex,
			}
			this.active.manifest.gaps.push(gap)
			this.appendEvent({
				actorId: playerId,
				scope: 'player',
				type: 'RECORDING_GAP',
				data: { expectedStep: gap.expectedStep, receivedStep: gap.receivedStep },
			})
		}
		this.active.lastSteps.set(playerId, action.stepIndex)

		// These are recipient-side copies. Their server handlers record one canonical event.
		if (ACTIONS_WITH_CANONICAL_SERVER_EVENTS.has(entry.type)) return true
		return this.appendEvent({
			actorId: playerId,
			actorStep: action.stepIndex,
			scope: 'player',
			type: entry.type,
			data: entry.data,
			matchSeq: this.active.matchSeq,
		}) !== null
	}

	captureCheckpoint = (
		playerId: string,
		input: {
			stepIndex: number
			position: MatchCheckpointPosition
			snapshotData: string
		},
	): boolean => {
		if (!this.active || this.active.failed || !this.active.participantIds.has(playerId)) {
			return false
		}
		let snapshot: { step?: unknown }
		try {
			const parsed = JSON.parse(input.snapshotData) as unknown
			if (!isJsonObject(parsed)) {
				return false
			}
			snapshot = parsed as { step?: unknown }
		} catch {
			return false
		}
		try {
			const minStep = input.position === 'initial' ? 0 : 1
			if (!Number.isSafeInteger(input.stepIndex) || input.stepIndex < minStep) {
				return false
			}
			if (snapshot.step !== input.stepIndex) return false
			const checkpointKey = `${playerId}:${input.position}:${input.stepIndex}`
			if (this.active.checkpointKeys.has(checkpointKey)) {
				return true
			}

			const recording = this.active
			const filename = input.position === 'initial'
				? 'initial.json'
				: `checkpoint_${input.position}_${input.stepIndex}.json`
			const relativePath = `players/${participantDirectory(playerId)}/${filename}`
			const absolutePath = join(recording.directory, ...relativePath.split('/'))
			const checkpointBody = `${input.snapshotData}\n`
			this.enqueueWrite(recording, async () => {
				await mkdir(join(absolutePath, '..'), { recursive: true })
				await writeFileAtomicAsync(absolutePath, checkpointBody)
			})
			recording.checkpointKeys.add(checkpointKey)
			recording.manifest.checkpoints.push({
				actorId: playerId,
				actorStep: input.stepIndex,
				sequence: recording.manifest.eventCount,
				position: input.position,
				path: relativePath,
			})
			this.persistManifest(recording)
			return true
		} catch (error) {
			this.fail(error)
			return false
		}
	}

	finish = (
		status: 'completed' | 'abandoned' | 'interrupted',
		result?: unknown,
	): boolean => {
		if (!this.active) return false
		const recording = this.active
		try {
			recording.manifest.status = recording.failed ? 'error' : status
			recording.manifest.completedAt = new Date().toISOString()
			recording.manifest.result = result
			this.persistManifest(recording, true)
			this.active = null
			return !recording.failed
		} catch (error) {
			this.fail(error, recording)
			return false
		}
	}
}
