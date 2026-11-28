// npx vitest run core/task/__tests__/StreamIdleWatchdog.spec.ts

import type { ApiStreamChunk } from "../../../api/transform/stream"
import { STREAM_IDLE_LIMITS_MS, StreamIdleTimeoutError, StreamIdleWatchdog } from "../StreamIdleWatchdog"

const toolChunk: ApiStreamChunk = {
	type: "tool_call_partial",
	index: 0,
	id: "call_1",
	name: "read_file",
	arguments: "{",
}
const textChunk: ApiStreamChunk = { type: "text", text: "hi" }
const reasoningChunk: ApiStreamChunk = { type: "reasoning", text: "thinking" }
const usageChunk: ApiStreamChunk = { type: "usage", inputTokens: 1, outputTokens: 1 }

/** A provider wait that never ends, like a stream receiving only keepalives. */
const silentWait = () => new Promise<never>(() => {})

describe("StreamIdleWatchdog", () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("keeps the agreed limits", () => {
		expect(STREAM_IDLE_LIMITS_MS).toEqual({ output: 90_000, reasoning: 200_000 })
	})

	it("never arms before the first chunk", async () => {
		const watchdog = new StreamIdleWatchdog()
		const onTimeout = vi.fn()
		const settled = vi.fn()
		void watchdog.race(silentWait(), onTimeout).then(settled, settled)

		expect(vi.getTimerCount()).toBe(0)
		await vi.advanceTimersByTimeAsync(10 * STREAM_IDLE_LIMITS_MS.reasoning)
		expect(onTimeout).not.toHaveBeenCalled()
		expect(settled).not.toHaveBeenCalled()
	})

	it.each([
		["tool-call", toolChunk],
		["text", textChunk],
	])("stops a wait after %s output at the output limit", async (_label, chunk) => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(chunk)
		const onTimeout = vi.fn()
		const result = watchdog.race(silentWait(), onTimeout)
		const assertion = expect(result).rejects.toMatchObject({
			name: "StreamIdleTimeoutError",
			phase: "output",
			quietMs: STREAM_IDLE_LIMITS_MS.output,
			lastChunkType: chunk.type,
		})

		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.output - 1)
		expect(onTimeout).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)

		await assertion
		expect(onTimeout).toHaveBeenCalledOnce()
		expect(onTimeout.mock.calls[0][0]).toBeInstanceOf(StreamIdleTimeoutError)
	})

	it("allows a longer pause after reasoning", async () => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(reasoningChunk)
		const onTimeout = vi.fn()
		const result = watchdog.race(silentWait(), onTimeout)
		const assertion = expect(result).rejects.toMatchObject({ phase: "reasoning", quietMs: 200_000 })

		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.reasoning - 1)
		expect(onTimeout).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)

		await assertion
		expect(onTimeout).toHaveBeenCalledOnce()
	})

	it("keeps the current phase across metadata chunks", async () => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(reasoningChunk)
		watchdog.observe(usageChunk)
		watchdog.observe(undefined)
		const onTimeout = vi.fn()
		const result = watchdog.race(silentWait(), onTimeout)
		const assertion = expect(result).rejects.toMatchObject({ phase: "reasoning", lastChunkType: "usage" })

		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.output)
		expect(onTimeout).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.reasoning - STREAM_IDLE_LIMITS_MS.output)

		await assertion
	})

	it("switches from the reasoning limit to the output limit once output starts", async () => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(reasoningChunk)
		watchdog.observe(toolChunk)
		const result = watchdog.race(silentWait(), vi.fn())
		const assertion = expect(result).rejects.toMatchObject({ phase: "output" })

		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.output)
		await assertion
	})

	it("returns a chunk that arrives in time and clears its timer", async () => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(toolChunk)
		const onTimeout = vi.fn()

		await expect(watchdog.race(Promise.resolve("next"), onTimeout)).resolves.toBe("next")
		expect(vi.getTimerCount()).toBe(0)
		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.output)
		expect(onTimeout).not.toHaveBeenCalled()
	})

	it("passes a provider error through and clears its timer", async () => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(toolChunk)
		const failure = new Error("terminated")

		await expect(watchdog.race(Promise.reject(failure), vi.fn())).rejects.toBe(failure)
		expect(vi.getTimerCount()).toBe(0)
	})

	it("keeps the idle error when its own abort cancels the wait", async () => {
		const watchdog = new StreamIdleWatchdog()
		watchdog.observe(toolChunk)
		const controller = new AbortController()
		// Like Task's abort race: the wait rejects as soon as the request is aborted.
		const wait = new Promise<never>((_, reject) => {
			controller.signal.addEventListener("abort", () => reject(new Error("Request cancelled by user")), {
				once: true,
			})
		})
		const result = watchdog.race(wait, () => controller.abort())
		const assertion = expect(result).rejects.toBeInstanceOf(StreamIdleTimeoutError)

		await vi.advanceTimersByTimeAsync(STREAM_IDLE_LIMITS_MS.output)
		await assertion
		expect(controller.signal.aborted).toBe(true)
	})
})
