/**
 * Whether a timeout value is usable as an SDK `timeout` option: a finite
 * number greater than zero.
 *
 * The value `0` means "no explicit timeout" (the SDKs turn `timeout: 0` into an
 * immediate abort), and negative, `NaN`, `Infinity` and fractional values make
 * the SDK's own validation throw — so none of them may be forwarded.
 */
export function hasUsableTimeout(timeoutMs?: number): timeoutMs is number {
	return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
}

/** Maximum delay a Node timer (and therefore an SDK timeout option) accepts. */
export const MAX_TIMEOUT_MS = 2_147_483_647

/**
 * Convert a validated timeout to the value forwarded to an SDK or Node timer:
 * round fractions up (uint32 validation rejects them) and cap at the maximum
 * delay (Node clamps larger values to 1 ms otherwise).
 */
export function toSdkTimeoutMs(timeoutMs: number): number {
	return Math.min(Math.max(1, Math.ceil(timeoutMs)), MAX_TIMEOUT_MS)
}

/**
 * Merge an optional external abort signal with an optional timeout.
 *
 * Timeout values <= 0 and non-finite values are treated as disabled; finite
 * delays are rounded up and capped at 2^31-1 ms (Node clamps larger delays
 * to 1 ms and rejects non-integer ones). The timeout is created via the
 * native AbortSignal.timeout() API, which self-manages its timer — callers do
 * not need to (and cannot) clear it manually.
 */
export function mergeAbortSignalAndTimeout(externalSignal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
	// Node's AbortSignal.timeout() throws ERR_OUT_OF_RANGE for non-integer
	// delays (Infinity) and clamps delays above 2^31-1 ms to 1 ms, which would
	// abort almost immediately; treat non-finite values as "no timeout",
	// round fractional delays up to whole milliseconds (uint32 validation
	// throws for 1500.5), and cap the rest.
	const hasTimeout = hasUsableTimeout(timeoutMs)

	if (!hasTimeout) {
		return externalSignal
	}

	const timeoutSignal = AbortSignal.timeout(toSdkTimeoutMs(timeoutMs))

	if (!externalSignal) {
		return timeoutSignal
	}

	return mergeAbortSignals(externalSignal, timeoutSignal)
}

/**
 * Merge two abort signals using the standard AbortSignal.any() API.
 *
 * Returns the primary signal directly when no secondary signal is provided to
 * avoid creating unnecessary controllers/listeners for the common single-signal
 * path.
 */
export function mergeAbortSignals(primarySignal: AbortSignal, secondarySignal?: AbortSignal): AbortSignal {
	if (!secondarySignal) {
		return primarySignal
	}

	return AbortSignal.any([primarySignal, secondarySignal])
}

/**
 * Bridge an optional caller-owned (external) abort signal to a per-request
 * signal, with an explicit detach handle.
 *
 * The returned `signal` aborts together with the external signal (immediately
 * if it is already aborted). Callers must invoke `dispose()` once the request
 * ends - on completion, failure, and early generator exit alike: the listener
 * is registered on the caller's long-lived signal, and an anonymous listener
 * left attached would outlive the request and retain the per-request
 * controller for every completed request.
 *
 * With no external signal, returns `{ signal: undefined, dispose: noop }` so
 * the client-level timeout remains the only cancellation mechanism.
 */
export function bridgeExternalAbortSignal(externalSignal?: AbortSignal): {
	signal?: AbortSignal
	dispose: () => void
} {
	if (!externalSignal) {
		return { signal: undefined, dispose: () => {} }
	}

	const controller = new AbortController()
	if (externalSignal.aborted) {
		controller.abort()
		return { signal: controller.signal, dispose: () => {} }
	}

	// Retain the callback so the listener can be detached once this request
	// ends: an anonymous listener on a long-lived external signal would
	// outlive the request and retain the per-request controller.
	const onExternalAbort = () => controller.abort()
	externalSignal.addEventListener("abort", onExternalAbort, { once: true })
	return {
		signal: controller.signal,
		dispose: () => externalSignal.removeEventListener("abort", onExternalAbort),
	}
}

/**
 * Throw an AbortError if the given signal is already aborted.
 *
 * Use as a fast-fail guard at the top of request-building code paths so
 * callers receive a consistent `name === "AbortError"` when the operation
 * was cancelled before it started, without building or issuing the request.
 */
export function throwIfAborted(signal?: AbortSignal): void {
	if (!signal?.aborted) {
		return
	}

	const abortError = new Error("This operation was aborted")
	abortError.name = "AbortError"
	throw abortError
}

/**
 * Request options this series passes to the OpenAI SDK call. The SDK's
 * `RequestOptions` declares `signal` as `AbortSignal | null | undefined`,
 * which does not satisfy the builder's base constraint, so the builder is
 * typed with only the options this series sets. The built config is still
 * assignable to the SDK's `RequestOptions`.
 */
export type OpenAiRequestOptions = {
	signal?: AbortSignal
}

/**
 * Whether a failure indicates an aborted request: the caller's signal fired,
 * the SDK raised a native abort error, or the error carries the OpenAI SDK
 * abort error message (exactly "Request was aborted."). The message check
 * is an exact match on purpose: a substring match would misclassify
 * unrelated errors that merely mention aborting.
 */
export function isRequestAborted(error: unknown, signal?: AbortSignal): boolean {
	const candidate = error as { name?: string; message?: string }
	return (
		Boolean(signal?.aborted) ||
		candidate?.name === "AbortError" ||
		candidate?.name === "APIUserAbortError" ||
		candidate?.message === "Request was aborted."
	)
}

/**
 * Fresh error satisfying the Task.ts abort contract: `name ===
 * "AbortError"` and a message ending in "aborted" (no trailing period). The
 * OpenAI SDK's own abort error does not satisfy this contract (name "Error",
 * message "Request was aborted."), so raw SDK abort errors must be
 * normalized instead of rethrown.
 */
export function createAbortError(providerName: string): Error {
	const abortError = new Error(`The ${providerName} request was aborted`)
	abortError.name = "AbortError"
	return abortError
}
