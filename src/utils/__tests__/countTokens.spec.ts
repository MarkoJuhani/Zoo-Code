// npx vitest utils/__tests__/countTokens.spec.ts

import { Anthropic } from "@anthropic-ai/sdk"

const { exec, poolFactory, tiktokenMock } = vi.hoisted(() => {
	const exec = vi.fn()
	return {
		exec,
		poolFactory: vi.fn(() => ({ exec })),
		tiktokenMock: vi.fn(async () => 7),
	}
})

vi.mock("workerpool", () => ({ default: { pool: poolFactory } }))
vi.mock("../tiktoken", () => ({ tiktoken: tiktokenMock }))

type CountTokensModule = typeof import("../countTokens")

async function loadModule(): Promise<CountTokensModule> {
	// countTokens keeps the pool and stall state at module level; reload per test.
	vi.resetModules()
	return import("../countTokens")
}

function textOfLength(length: number): Anthropic.Messages.ContentBlockParam[] {
	return [{ type: "text", text: "a".repeat(length) }]
}

describe("countTokens", () => {
	beforeEach(() => {
		exec.mockReset()
		poolFactory.mockClear()
		tiktokenMock.mockClear()
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("counts small inputs inline without creating the worker pool", async () => {
		const { countTokens, INLINE_COUNT_MAX_CHARS } = await loadModule()

		await expect(countTokens(textOfLength(INLINE_COUNT_MAX_CHARS))).resolves.toBe(7)

		expect(tiktokenMock).toHaveBeenCalledTimes(1)
		expect(poolFactory).not.toHaveBeenCalled()
		expect(exec).not.toHaveBeenCalled()
	})

	it("counts inline when the worker is not requested", async () => {
		const { countTokens, INLINE_COUNT_MAX_CHARS } = await loadModule()

		await expect(countTokens(textOfLength(INLINE_COUNT_MAX_CHARS + 1), { useWorker: false })).resolves.toBe(7)

		expect(poolFactory).not.toHaveBeenCalled()
	})

	it("includes tool_result text when deciding to use the worker", async () => {
		const { countTokens, INLINE_COUNT_MAX_CHARS } = await loadModule()
		exec.mockResolvedValue({ success: true, count: 42 })
		const content: Anthropic.Messages.ContentBlockParam[] = [
			{ type: "tool_result", tool_use_id: "t1", content: "b".repeat(INLINE_COUNT_MAX_CHARS + 1) },
		]

		await expect(countTokens(content)).resolves.toBe(42)

		expect(exec).toHaveBeenCalledWith("countTokens", [content])
		expect(tiktokenMock).not.toHaveBeenCalled()
	})

	it("uses the worker result for large inputs", async () => {
		const { countTokens, INLINE_COUNT_MAX_CHARS } = await loadModule()
		exec.mockResolvedValue({ success: true, count: 42 })

		await expect(countTokens(textOfLength(INLINE_COUNT_MAX_CHARS + 1))).resolves.toBe(42)

		expect(poolFactory).toHaveBeenCalledTimes(1)
		expect(tiktokenMock).not.toHaveBeenCalled()
	})

	it("falls back inline and disables the pool when the worker fails", async () => {
		const { countTokens, INLINE_COUNT_MAX_CHARS } = await loadModule()
		vi.spyOn(console, "error").mockImplementation(() => {})
		exec.mockRejectedValue(new Error("worker crashed"))
		const large = textOfLength(INLINE_COUNT_MAX_CHARS + 1)

		await expect(countTokens(large)).resolves.toBe(7)
		await expect(countTokens(large)).resolves.toBe(7)

		expect(exec).toHaveBeenCalledTimes(1)
		expect(tiktokenMock).toHaveBeenCalledTimes(2)
	})

	it("bounds a slow worker start, counts inline meanwhile, and resumes the worker once it answers", async () => {
		vi.useFakeTimers()
		const { countTokens, INLINE_COUNT_MAX_CHARS, WORKER_COUNT_TIMEOUT_MS } = await loadModule()
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const large = textOfLength(INLINE_COUNT_MAX_CHARS + 1)

		let answerFirstJob: (value: unknown) => void = () => {}
		exec.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answerFirstJob = resolve
				}),
		)

		const first = countTokens(large)
		await vi.advanceTimersByTimeAsync(WORKER_COUNT_TIMEOUT_MS - 1)
		expect(tiktokenMock).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		await expect(first).resolves.toBe(7)

		// While the timed-out job is outstanding, do not queue behind it.
		await expect(countTokens(large)).resolves.toBe(7)
		expect(exec).toHaveBeenCalledTimes(1)
		expect(tiktokenMock).toHaveBeenCalledTimes(2)

		// The late answer is ignored but marks the worker usable again.
		answerFirstJob({ success: true, count: 99 })
		await vi.advanceTimersByTimeAsync(0)
		exec.mockResolvedValueOnce({ success: true, count: 42 })

		await expect(countTokens(large)).resolves.toBe(42)
		expect(exec).toHaveBeenCalledTimes(2)
	})
})
