import {
	bridgeExternalAbortSignal,
	createAbortError,
	hasUsableTimeout,
	isRequestAborted,
	MAX_TIMEOUT_MS,
	mergeAbortSignalAndTimeout,
	mergeAbortSignals,
	throwIfAborted,
	toSdkTimeoutMs,
} from "../abort-signal"

describe("abort-signal utilities", () => {
	describe("mergeAbortSignalAndTimeout", () => {
		it("returns undefined when no signal or positive timeout is provided", () => {
			expect(mergeAbortSignalAndTimeout(undefined, 0)).toBeUndefined()
			expect(mergeAbortSignalAndTimeout(undefined, -1)).toBeUndefined()
			expect(mergeAbortSignalAndTimeout(undefined, NaN)).toBeUndefined()
			expect(mergeAbortSignalAndTimeout()).toBeUndefined()
		})

		it("forwards external signal directly when timeout is disabled", () => {
			const controller = new AbortController()

			expect(mergeAbortSignalAndTimeout(controller.signal, -1)).toBe(controller.signal)
			expect(mergeAbortSignalAndTimeout(controller.signal, NaN)).toBe(controller.signal)
			expect(mergeAbortSignalAndTimeout(controller.signal)).toBe(controller.signal)
		})

		it("creates a self-managed timeout signal when only positive timeout is provided", async () => {
			const result = mergeAbortSignalAndTimeout(undefined, 50)

			expect(result).toBeInstanceOf(AbortSignal)
			expect(result?.aborted).toBe(false)

			await vi.waitFor(() => expect(result?.aborted).toBe(true))
		})

		it("merges external signal and timeout signal", () => {
			const controller = new AbortController()

			const result = mergeAbortSignalAndTimeout(controller.signal, 100)

			expect(result).toBeInstanceOf(AbortSignal)
			expect(result).not.toBe(controller.signal)
			expect(result?.aborted).toBe(false)

			controller.abort()

			expect(result?.aborted).toBe(true)
		})

		it("aborts via timeout alone when the external signal stays active", async () => {
			const controller = new AbortController()

			const result = mergeAbortSignalAndTimeout(controller.signal, 50)

			expect(result).not.toBe(controller.signal)
			expect(result?.aborted).toBe(false)

			await vi.waitFor(() => expect(result?.aborted).toBe(true))
		})
	})

	describe("mergeAbortSignals", () => {
		it("returns primary signal directly when secondary signal is absent", () => {
			const controller = new AbortController()

			const result = mergeAbortSignals(controller.signal)

			expect(result).toBe(controller.signal)
		})

		it("returns a merged signal when secondary signal is present", () => {
			const primaryController = new AbortController()
			const secondaryController = new AbortController()

			const result = mergeAbortSignals(primaryController.signal, secondaryController.signal)

			expect(result).not.toBe(primaryController.signal)
			expect(result).not.toBe(secondaryController.signal)
			expect(result.aborted).toBe(false)

			secondaryController.abort()

			expect(result.aborted).toBe(true)
		})

		it("aborts merged signal when primary signal is aborted", () => {
			const primaryController = new AbortController()
			const secondaryController = new AbortController()

			const result = mergeAbortSignals(primaryController.signal, secondaryController.signal)

			expect(result.aborted).toBe(false)

			primaryController.abort()

			expect(result.aborted).toBe(true)
		})

		it("returns an aborted signal when primary is already aborted", () => {
			const primaryController = new AbortController()
			const secondaryController = new AbortController()
			primaryController.abort()

			const result = mergeAbortSignals(primaryController.signal, secondaryController.signal)

			expect(result.aborted).toBe(true)
		})
	})

	describe("throwIfAborted", () => {
		it("does not throw when signal is undefined", () => {
			expect(() => throwIfAborted()).not.toThrow()
		})

		it("does not throw when signal is not aborted", () => {
			const controller = new AbortController()

			expect(() => throwIfAborted(controller.signal)).not.toThrow()
		})

		it("throws an AbortError when signal is already aborted", () => {
			const controller = new AbortController()
			controller.abort()

			let caught: unknown
			try {
				throwIfAborted(controller.signal)
			} catch (error) {
				caught = error
			}

			expect(caught).toBeInstanceOf(Error)
			expect((caught as Error).name).toBe("AbortError")
			expect((caught as Error).message).toBe("This operation was aborted")
		})
	})

	describe("isRequestAborted", () => {
		it("returns true when the caller signal is aborted", () => {
			const controller = new AbortController()
			controller.abort()

			expect(isRequestAborted(new Error("boom"), controller.signal)).toBe(true)
			expect(isRequestAborted(undefined, controller.signal)).toBe(true)
		})

		it("returns true for a native AbortError or the OpenAI SDK APIUserAbortError", () => {
			const native = new Error("This operation was aborted")
			native.name = "AbortError"
			expect(isRequestAborted(native)).toBe(true)

			const sdk = new Error("whatever")
			sdk.name = "APIUserAbortError"
			expect(isRequestAborted(sdk)).toBe(true)
		})

		it("matches the OpenAI SDK abort message exactly, not as a substring", () => {
			expect(isRequestAborted(new Error("Request was aborted."))).toBe(true)
			expect(isRequestAborted(new Error("Request was aborted"))).toBe(false)
			expect(isRequestAborted(new Error("Request was aborted. Please retry"))).toBe(false)
		})

		it("returns false for unrelated errors, nullish errors, and live signals", () => {
			expect(isRequestAborted(new Error("the abort failed"))).toBe(false)
			expect(isRequestAborted(undefined)).toBe(false)
			expect(isRequestAborted(null)).toBe(false)

			const controller = new AbortController()
			expect(isRequestAborted(new Error("boom"), controller.signal)).toBe(false)
		})
	})

	describe("createAbortError", () => {
		it("builds an error satisfying the Task.ts abort contract", () => {
			const error = createAbortError("LM Studio")

			expect(error).toBeInstanceOf(Error)
			expect(error.name).toBe("AbortError")
			expect(error.message).toBe("The LM Studio request was aborted")
		})

		it("interpolates the provider name", () => {
			expect(createAbortError("Qwen Code").message).toBe("The Qwen Code request was aborted")
		})

		it("returns a fresh error on each call", () => {
			expect(createAbortError("X")).not.toBe(createAbortError("X"))
		})
	})
})

describe("bridgeExternalAbortSignal", () => {
	it("returns an undefined signal and a noop dispose without an external signal", () => {
		const { signal, dispose } = bridgeExternalAbortSignal()
		expect(signal).toBeUndefined()
		expect(() => dispose()).not.toThrow()
	})

	it("returns an already-aborted signal when the external signal is aborted", () => {
		const controller = new AbortController()
		controller.abort()
		const { signal, dispose } = bridgeExternalAbortSignal(controller.signal)
		expect(signal?.aborted).toBe(true)
		expect(() => dispose()).not.toThrow()
	})

	it("aborts the per-request signal when the external signal aborts", () => {
		const controller = new AbortController()
		const { signal } = bridgeExternalAbortSignal(controller.signal)
		expect(signal?.aborted).toBe(false)
		controller.abort()
		expect(signal?.aborted).toBe(true)
	})

	it("detaches the retained listener on dispose", () => {
		const controller = new AbortController()
		const addSpy = vitest.spyOn(controller.signal, "addEventListener")
		const removeSpy = vitest.spyOn(controller.signal, "removeEventListener")

		const { signal, dispose } = bridgeExternalAbortSignal(controller.signal)

		expect(addSpy).toHaveBeenCalledTimes(1)
		const [event, listener, opts] = addSpy.mock.calls[0]
		expect(event).toBe("abort")
		expect(opts).toEqual({ once: true })

		dispose()
		expect(removeSpy).toHaveBeenCalledTimes(1)
		expect(removeSpy).toHaveBeenCalledWith("abort", listener)

		// After dispose the bridge no longer forwards aborts: the per-request
		// signal stays live, proving the exact retained callback was detached.
		controller.abort()
		expect(signal?.aborted).toBe(false)
	})
})

describe("hasUsableTimeout", () => {
	it("accepts only finite positive values", () => {
		expect(hasUsableTimeout(1)).toBe(true)
		expect(hasUsableTimeout(50)).toBe(true)
		expect(hasUsableTimeout(12.5)).toBe(true)
	})

	it("rejects values the SDK timeout option cannot take", () => {
		expect(hasUsableTimeout(undefined)).toBe(false)
		expect(hasUsableTimeout(0)).toBe(false)
		expect(hasUsableTimeout(-5)).toBe(false)
		expect(hasUsableTimeout(Number.NaN)).toBe(false)
		expect(hasUsableTimeout(Number.POSITIVE_INFINITY)).toBe(false)
	})
})

describe("toSdkTimeoutMs", () => {
	it("rounds fractional delays up", () => {
		expect(toSdkTimeoutMs(1500.4)).toBe(1501)
		expect(toSdkTimeoutMs(1)).toBe(1)
	})

	it("caps delays above the maximum Node timer delay", () => {
		expect(toSdkTimeoutMs(MAX_TIMEOUT_MS)).toBe(MAX_TIMEOUT_MS)
		expect(toSdkTimeoutMs(MAX_TIMEOUT_MS + 1)).toBe(MAX_TIMEOUT_MS)
		expect(toSdkTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(MAX_TIMEOUT_MS)
	})
})
