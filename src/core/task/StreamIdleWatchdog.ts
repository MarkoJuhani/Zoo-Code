import type { ApiStreamChunk } from "../../api/transform/stream"

/**
 * How long a started response may stay silent before Zoo stops it and retries.
 *
 * Measured on 10,222 completed Codex requests (2026-11-17): gaps between chunks had a 99.9th
 * percentile of 24.5 s; the three gaps over 60 s all came during reasoning and ended within 150 s.
 * The one stall seen after tool-call output never resumed. Keepalive events are not chunks, so
 * they do not count as progress.
 */
export const STREAM_IDLE_LIMITS_MS = {
	/** After tool-call or text output. */
	output: 90_000,
	/** After reasoning, where the model can legitimately pause for longer. */
	reasoning: 200_000,
} as const

export type StreamIdlePhase = keyof typeof STREAM_IDLE_LIMITS_MS

/** The phase a chunk puts the stream in; undefined keeps the current phase. */
export function streamIdlePhaseAfter(chunk: ApiStreamChunk): StreamIdlePhase | undefined {
	switch (chunk.type) {
		case "reasoning":
			return "reasoning"
		case "text":
		case "tool_call":
		case "tool_call_start":
		case "tool_call_delta":
		case "tool_call_end":
		case "tool_call_partial":
			return "output"
		default:
			// Usage, grounding, and other metadata do not say what the model is doing.
			return undefined
	}
}

export class StreamIdleTimeoutError extends Error {
	constructor(
		readonly phase: StreamIdlePhase,
		readonly quietMs: number,
		readonly lastChunkType: string,
	) {
		super(
			`No response data for ${Math.round(quietMs / 1000)} s after ${phase === "output" ? "the model started its output" : "reasoning"}; stopped the request to retry it.`,
		)
		this.name = "StreamIdleTimeoutError"
	}
}

/**
 * Stops a provider wait that has gone silent after the response started. It arms only while
 * Zoo waits for the next chunk, so Zoo's own processing time never counts. The wait for the
 * first chunk is never armed: that phase has its own retry handling.
 */
export class StreamIdleWatchdog {
	private phase: StreamIdlePhase | undefined
	private lastChunkType = "none"

	constructor(private readonly limitsMs: Readonly<Record<StreamIdlePhase, number>> = STREAM_IDLE_LIMITS_MS) {}

	/** Records a received chunk so the next wait uses the right limit. */
	observe(chunk: ApiStreamChunk | undefined): void {
		if (!chunk) return
		this.lastChunkType = chunk.type
		this.phase = streamIdlePhaseAfter(chunk) ?? this.phase
	}

	/**
	 * Resolves or rejects with `wait`, or rejects with a StreamIdleTimeoutError once the current
	 * phase's limit passes. `onTimeout` runs after the rejection is settled, so a cancellation it
	 * triggers cannot replace the idle error in the race.
	 */
	async race<T>(wait: Promise<T>, onTimeout: (error: StreamIdleTimeoutError) => void): Promise<T> {
		const phase = this.phase
		if (!phase) return wait

		const limitMs = this.limitsMs[phase]
		let timer: ReturnType<typeof setTimeout> | undefined
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				const error = new StreamIdleTimeoutError(phase, limitMs, this.lastChunkType)
				reject(error)
				onTimeout(error)
			}, limitMs)
		})
		try {
			return await Promise.race([wait, timeout])
		} finally {
			clearTimeout(timer)
		}
	}
}
