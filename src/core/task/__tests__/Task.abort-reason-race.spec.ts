// npx vitest run core/task/__tests__/Task.abort-reason-race.spec.ts

import { mkdtempSync, rmSync } from "fs"
import * as os from "os"
import * as path from "path"

import type { GlobalState, ProviderSettings } from "@roo-code/types"
import { providerIdentifiers } from "@roo-code/types/provider-identifiers"
import { findLast } from "../../../shared/array"
import { TelemetryService } from "@roo-code/telemetry"

import type { ApiStreamChunk } from "../../../api/transform/stream"

import { Task } from "../Task"
import { ClineProvider } from "../../webview/ClineProvider"

const { mockSaveTaskMessages, mockSaveApiMessages } = vi.hoisted(() => ({
	mockSaveTaskMessages: vi.fn().mockResolvedValue(undefined),
	mockSaveApiMessages: vi.fn().mockResolvedValue(undefined),
}))

// vscode is globally aliased to __mocks__/vscode.js by vitest.config.ts.
vi.mock("delay", () => ({ __esModule: true, default: vi.fn().mockResolvedValue(undefined) }))
vi.mock("execa", () => ({ execa: vi.fn() }))
vi.mock("p-wait-for", () => ({ default: vi.fn().mockResolvedValue(undefined) }))

vi.mock("../../task-persistence", async (importOriginal) => {
	const mod = await importOriginal<typeof import("../../task-persistence")>()
	return {
		...mod,
		saveApiMessages: mockSaveApiMessages,
		saveTaskMessages: mockSaveTaskMessages,
		TaskHistoryStore: vi.fn().mockImplementation(function () {
			return {
				initialize: vi.fn().mockResolvedValue(undefined),
				dispose: vi.fn(),
				get: vi.fn(),
				getAll: vi.fn().mockReturnValue([]),
				upsert: vi.fn().mockResolvedValue([]),
				delete: vi.fn().mockResolvedValue(undefined),
				deleteMany: vi.fn().mockResolvedValue(undefined),
				reconcile: vi.fn().mockResolvedValue(undefined),
				initialized: Promise.resolve(),
			}
		}),
	}
})

vi.mock("../../mentions", () => ({
	parseMentions: vi
		.fn()
		.mockImplementation((text) =>
			Promise.resolve({ text: `processed: ${text}`, mode: undefined, contentBlocks: [] }),
		),
	openMention: vi.fn(),
	getLatestTerminalOutput: vi.fn(),
}))

vi.mock("../../mentions/processUserContentMentions", () => ({
	processUserContentMentions: vi.fn().mockImplementation(async ({ userContent }: { userContent: unknown[] }) => ({
		content: userContent,
		mode: undefined,
	})),
}))

vi.mock("../../../integrations/misc/extract-text", () => ({
	extractTextFromFile: vi.fn().mockResolvedValue(""),
}))

vi.mock("../../environment/getEnvironmentDetails", () => ({
	getEnvironmentDetails: vi.fn().mockResolvedValue(""),
}))

vi.mock("../../ignore/RooIgnoreController")

// Zoo: keep the real exports (getStorageBasePath is used by the persistence fence).
vi.mock("../../../utils/storage", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../utils/storage")>()),
	getTaskDirectoryPath: vi
		.fn()
		.mockImplementation((base: string, id: string) => Promise.resolve(`${base}/tasks/${id}`)),
	getSettingsDirectoryPath: vi.fn().mockImplementation((base: string) => Promise.resolve(`${base}/settings`)),
}))

vi.mock("../../../utils/fs", () => ({
	fileExistsAtPath: vi.fn().mockReturnValue(false),
}))

vi.mock("../../../i18n", () => ({
	t: (key: string) => key,
}))

// Millisecond limits keep the idle-watchdog cases on real timers; the real limits are covered
// in StreamIdleWatchdog.spec.ts.
const TEST_IDLE_LIMITS_MS = { output: 20, reasoning: 40 } as const
vi.mock("../StreamIdleWatchdog", async (importOriginal) => {
	const mod = await importOriginal<typeof import("../StreamIdleWatchdog")>()
	return {
		...mod,
		StreamIdleWatchdog: class extends mod.StreamIdleWatchdog {
			constructor() {
				super(TEST_IDLE_LIMITS_MS)
			}
		},
	}
})

// Zoo: saveClineMessages runs inside the real ordinary-persistence fence, which needs an
// existing storage root. Without one the save fails before the saveTaskMessages hook runs.
const storageRoots: string[] = []

function makeMockProvider() {
	const storageRoot = mkdtempSync(path.join(os.tmpdir(), "test-storage-abort-race-"))
	storageRoots.push(storageRoot)
	return {
		log: vi.fn(),
		taskHistoryStore: { get: () => undefined },
		updateTaskHistory: vi.fn().mockResolvedValue([]),
		getState: vi.fn().mockResolvedValue({}),
		getSkillsManager: vi.fn().mockReturnValue(undefined),
		postStateToWebviewWithoutTaskHistory: vi.fn().mockResolvedValue(undefined),
		flushPostStateToWebviewThrottled: vi.fn().mockResolvedValue(undefined),
		postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		postStateToWebview: vi.fn().mockResolvedValue(undefined),
		postStateToWebviewThrottled: vi.fn().mockResolvedValue(undefined),
		context: {
			globalStorageUri: { fsPath: storageRoot },
			globalState: {
				get: vi.fn().mockImplementation((_key: keyof GlobalState) => undefined),
				update: vi.fn().mockResolvedValue(undefined),
				keys: vi.fn().mockReturnValue([]),
			},
			workspaceState: {
				get: vi.fn().mockImplementation(() => undefined),
				update: vi.fn().mockResolvedValue(undefined),
				keys: vi.fn().mockReturnValue([]),
			},
			secrets: {
				get: vi.fn().mockResolvedValue(undefined),
				store: vi.fn().mockResolvedValue(undefined),
				delete: vi.fn().mockResolvedValue(undefined),
			},
			extensionUri: { fsPath: "/mock/extension" },
			extension: { packageJSON: { version: "1.0.0" } },
		},
	}
}

describe("Task abort-reason race", () => {
	let mockApiConfig: ProviderSettings

	afterEach(() => {
		for (const root of storageRoots.splice(0)) rmSync(root, { recursive: true, force: true })
	})

	beforeEach(() => {
		vi.clearAllMocks()
		mockSaveTaskMessages.mockResolvedValue(undefined)

		if (!TelemetryService.hasInstance()) {
			TelemetryService.createInstance([])
		}

		mockApiConfig = {
			apiProvider: providerIdentifiers.anthropic,
			apiModelId: "claude-3-5-sonnet-20241022",
			apiKey: "test-api-key",
		}
	})

	it("keeps user_cancelled when a cancel lands during abortStream cleanup", async () => {
		const mockProvider = makeMockProvider()

		const task = new Task({
			// Double cast: plain object satisfies only the methods called by this code path.
			provider: mockProvider as unknown as ClineProvider,
			apiConfiguration: mockApiConfig,
			task: "test task",
			startTask: false,
		})

		vi.spyOn(task.diffViewProvider, "reset").mockResolvedValue(undefined)
		vi.spyOn(task, "dispose").mockResolvedValue(undefined)
		const abortTaskSpy = vi.spyOn(task, "abortTask")

		// eslint-disable-next-line require-yield -- intentional error-only async source
		task["attemptApiRequest"] = async function* () {
			throw new Error("mid-stream API failure")
		}

		// abortStream calls updateApiReqMsg("streaming_failed") synchronously before saving,
		// so the api_req_started row has cancelReason="streaming_failed" when we are inside it.
		mockSaveTaskMessages.mockImplementation(async () => {
			const apiReqMsg = findLast(task.clineMessages, (m) => m.say === "api_req_started")
			const parsed = apiReqMsg?.text ? (JSON.parse(apiReqMsg.text) as { cancelReason?: string }) : {}
			if (parsed.cancelReason === "streaming_failed" && !task.didFinishAbortingStream) {
				// cancelTask sets abortReason before abort=true.
				task["abortReason"] = "user_cancelled"
				task["abort"] = true
			}
		})

		// The outer catch in recursivelyMakeClineRequests swallows the abort throw and returns true.
		const result = await task.recursivelyMakeClineRequests([{ type: "text", text: "help me" }])
		expect(result).toBe(true)
		expect(task.didFinishAbortingStream).toBe(true)
		expect(abortTaskSpy).toHaveBeenCalledOnce()
		expect(task.abortReason).toBe("user_cancelled")
	})

	it("keeps pre-existing abortReason when cancel lands during retry backoff", async () => {
		const mockProvider = makeMockProvider()
		// autoApprovalEnabled causes the else branch to call backoffAndAnnounce.
		mockProvider.getState = vi.fn().mockResolvedValue({ autoApprovalEnabled: true })

		const task = new Task({
			// Double cast: plain object satisfies only the methods called by this code path.
			provider: mockProvider as unknown as ClineProvider,
			apiConfiguration: mockApiConfig,
			task: "test task",
			startTask: false,
		})

		vi.spyOn(task.diffViewProvider, "reset").mockResolvedValue(undefined)
		vi.spyOn(task, "dispose").mockResolvedValue(undefined)

		// eslint-disable-next-line require-yield -- intentional error-only async source
		task["attemptApiRequest"] = async function* () {
			throw new Error("mid-stream failure")
		}

		// Simulate cancel landing during backoff: cancelTask sets abortReason before abort=true.
		// Use a distinct seed value so ??= (keeps it) is distinguishable from = (overwrites).
		task["backoffAndAnnounce"] = async () => {
			task["abortReason"] = "streaming_failed"
			task["abort"] = true
		}

		const abortTaskSpy = vi.spyOn(task, "abortTask")
		// break after backoff exits the while loop; the outer try returns false.
		const result = await task.recursivelyMakeClineRequests([{ type: "text", text: "help me" }])
		expect(result).toBe(false)
		expect(abortTaskSpy).toHaveBeenCalledOnce()
		expect(task.abortReason).toBe("streaming_failed")
	})

	describe("idle watchdog", () => {
		const toolChunk: ApiStreamChunk = {
			type: "tool_call_partial",
			index: 0,
			id: "call_1",
			name: "read_file",
			arguments: '{"path":',
		}
		/** Upstream that only sends keepalives: no further chunk ever arrives. */
		const silence = () => new Promise<never>(() => {})
		const idleLogLines = (provider: ReturnType<typeof makeMockProvider>) =>
			provider.log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("idleTimeout"))

		it("aborts a silent request after tool-call output and retries the same content", async () => {
			const mockProvider = makeMockProvider()
			const task = new Task({
				// Double cast: plain object satisfies only the methods called by this code path.
				provider: mockProvider as unknown as ClineProvider,
				apiConfiguration: mockApiConfig,
				task: "test task",
				startTask: false,
			})
			vi.spyOn(task.diffViewProvider, "reset").mockResolvedValue(undefined)
			vi.spyOn(task, "dispose").mockResolvedValue(undefined)

			const retryAttempts: number[] = []
			const controllers: AbortController[] = []
			task["attemptApiRequest"] = async function* (retryAttempt: number) {
				retryAttempts.push(retryAttempt)
				const controller = new AbortController()
				task.currentRequestAbortController = controller
				controllers.push(controller)
				if (retryAttempts.length === 1) {
					yield toolChunk
					await silence()
				}
				// End the test after the retry starts.
				task["abortReason"] = "user_cancelled"
				task["abort"] = true
				throw new Error("stop after retry")
			}

			await task.recursivelyMakeClineRequests([{ type: "text", text: "help me" }])

			// The idle retry keeps retryAttempt, which also bounds context-window truncation retries.
			expect(retryAttempts).toEqual([0, 0])
			expect(controllers[0].signal.aborted).toBe(true)
			const firstRequest = task.clineMessages.find((m) => m.say === "api_req_started")
			const parsed = JSON.parse(firstRequest?.text ?? "{}") as {
				cancelReason?: string
				streamingFailedMessage?: string
			}
			expect(parsed.cancelReason).toBe("streaming_failed")
			// Zoo stopped this request, so the message must not blame the provider.
			expect(parsed.streamingFailedMessage).toMatch(
				/^No response data for \d+ s after the model started its output/,
			)
			const lines = idleLogLines(mockProvider)
			expect(lines).toHaveLength(1)
			expect(lines[0]).toContain("phase=output")
			expect(lines[0]).toContain("lastChunk=tool_call_partial")
			expect(lines[0]).toContain("action=retry")
		})

		it("asks instead of retrying again when the retried response also goes silent", async () => {
			const mockProvider = makeMockProvider()
			const task = new Task({
				// Double cast: plain object satisfies only the methods called by this code path.
				provider: mockProvider as unknown as ClineProvider,
				apiConfiguration: mockApiConfig,
				task: "test task",
				startTask: false,
			})
			vi.spyOn(task.diffViewProvider, "reset").mockResolvedValue(undefined)
			vi.spyOn(task, "dispose").mockResolvedValue(undefined)
			const askSpy = vi.spyOn(task, "ask").mockResolvedValue({ response: "noButtonClicked" })

			let calls = 0
			task["attemptApiRequest"] = async function* () {
				calls++
				task.currentRequestAbortController = new AbortController()
				yield toolChunk
				await silence()
			}

			// Declining the prompt fails the request; the outer handler turns that into a result.
			await task.recursivelyMakeClineRequests([{ type: "text", text: "help me" }]).catch(() => undefined)

			expect(calls).toBe(2)
			expect(askSpy).toHaveBeenCalledOnce()
			expect(askSpy).toHaveBeenCalledWith("api_req_failed", expect.stringMatching(/^No response data/))
			const actions = idleLogLines(mockProvider).map((line) => /action=(\w+)/.exec(line)?.[1])
			expect(actions).toEqual(["retry", "ask"])
		})

		it("keeps user_cancelled when the user cancels during a quiet wait", async () => {
			const mockProvider = makeMockProvider()
			const task = new Task({
				// Double cast: plain object satisfies only the methods called by this code path.
				provider: mockProvider as unknown as ClineProvider,
				apiConfiguration: mockApiConfig,
				task: "test task",
				startTask: false,
			})
			vi.spyOn(task.diffViewProvider, "reset").mockResolvedValue(undefined)
			vi.spyOn(task, "dispose").mockResolvedValue(undefined)
			const abortTaskSpy = vi.spyOn(task, "abortTask")

			let calls = 0
			task["attemptApiRequest"] = async function* () {
				calls++
				const controller = new AbortController()
				task.currentRequestAbortController = controller
				yield toolChunk
				// Cancel well before the 20 ms output limit, the way cancelTask does.
				setTimeout(() => {
					task["abortReason"] = "user_cancelled"
					task["abort"] = true
					controller.abort()
				}, 2)
				await silence()
			}

			await task.recursivelyMakeClineRequests([{ type: "text", text: "help me" }])
			// Past the limit: a cleared timer must not log or abort anything later.
			await new Promise((resolve) => setTimeout(resolve, 3 * TEST_IDLE_LIMITS_MS.output))

			expect(calls).toBe(1)
			expect(abortTaskSpy).toHaveBeenCalledOnce()
			expect(task.abortReason).toBe("user_cancelled")
			expect(idleLogLines(mockProvider)).toHaveLength(0)
		})
	})
})
