import { Anthropic } from "@anthropic-ai/sdk"
import workerpool from "workerpool"

import { countTokensResultSchema } from "../workers/types"
import { tiktoken } from "./tiktoken"

let pool: workerpool.Pool | null | undefined = undefined

// Inputs up to this many characters are counted on the calling thread. Encoding
// them takes a few milliseconds, while the first worker job in an extension host
// must wait for the worker thread to start, which has taken minutes in debug
// hosts and stalled request preparation (`prepPhase=contextCheck`).
export const INLINE_COUNT_MAX_CHARS = 64_000

// Upper bound on waiting for the worker. On expiry the count is computed inline
// and the late worker result is ignored.
export const WORKER_COUNT_TIMEOUT_MS = 5_000

// True while a timed-out worker job is still outstanding. Later calls count
// inline instead of queueing behind it, so a slow worker start costs at most one
// timeout per extension host.
let workerStalled = false

export type CountTokensOptions = {
	useWorker?: boolean
}

/** Cheap upper-bound estimate of the text the tokenizer would encode. */
function approximateTextLength(content: Anthropic.Messages.ContentBlockParam[]): number {
	let length = 0
	for (const block of content) {
		if (block.type === "text") {
			length += block.text?.length ?? 0
		} else if (block.type === "tool_result") {
			if (typeof block.content === "string") {
				length += block.content.length
			} else if (Array.isArray(block.content)) {
				for (const item of block.content) {
					if (item.type === "text") {
						length += item.text?.length ?? 0
					}
				}
			}
		} else if (block.type === "tool_use") {
			try {
				length += JSON.stringify(block.input ?? null)?.length ?? 0
			} catch {
				// tiktoken handles serialization errors itself.
			}
		}
		// Images are counted from their data length without encoding text.
	}
	return length
}

const WORKER_TIMED_OUT = Symbol("workerTimedOut")

export async function countTokens(
	content: Anthropic.Messages.ContentBlockParam[],
	{ useWorker = true }: CountTokensOptions = {},
): Promise<number> {
	if (!useWorker || workerStalled || approximateTextLength(content) <= INLINE_COUNT_MAX_CHARS) {
		return tiktoken(content)
	}

	// Lazily create the worker pool if it doesn't exist.
	if (typeof pool === "undefined") {
		pool = workerpool.pool(__dirname + "/workers/countTokens.js", {
			maxWorkers: 1,
			maxQueueSize: 10,
		})
	}

	// If the worker pool was disabled after an error, use the non-worker implementation.
	if (!pool) {
		return tiktoken(content)
	}

	const activePool = pool
	let timer: ReturnType<typeof setTimeout> | undefined

	try {
		const job = activePool.exec("countTokens", [content])
		const timeout = new Promise<typeof WORKER_TIMED_OUT>((resolve) => {
			timer = setTimeout(() => resolve(WORKER_TIMED_OUT), WORKER_COUNT_TIMEOUT_MS)
		})

		const data = await Promise.race([job, timeout])

		if (data === WORKER_TIMED_OUT) {
			workerStalled = true
			console.warn(
				`[countTokens] worker did not answer within ${WORKER_COUNT_TIMEOUT_MS}ms; counting inline until it responds`,
			)
			void job.then(
				() => {
					workerStalled = false
				},
				(error: unknown) => {
					workerStalled = false
					if (pool === activePool) {
						pool = null
					}
					console.error(error)
				},
			)
			return tiktoken(content)
		}

		const result = countTokensResultSchema.parse(data)

		if (!result.success) {
			throw new Error(result.error)
		}

		return result.count
	} catch (error) {
		pool = null
		console.error(error)
		return tiktoken(content)
	} finally {
		clearTimeout(timer)
	}
}
