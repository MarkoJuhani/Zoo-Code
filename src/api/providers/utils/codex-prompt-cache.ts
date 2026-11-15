import * as vscode from "vscode"

import { Package } from "../../../shared/package"

/**
 * Opt-in extended prompt-cache lifetime for the ChatGPT-subscription Codex backend
 * (`zoo-code.openAiCodexPromptCacheTtl`). OpenAI documents these fields for the paid
 * Responses API. Codex CLI 0.169.0 (openai/codex#59480) sends the same per-turn
 * `prompt_cache_options: { ttl: "30m" | "12h" }`, omitted when unset, but only when its
 * host asks for it: the CLI's own default sends nothing. The backend has rejected these
 * fields before (openai/codex#17815), so the provider sends them only when asked and
 * drops them for the session on rejection.
 */
export type CodexPromptCacheTtl = "30m" | "12h"

export type CodexPromptCacheField =
	| { prompt_cache_options: { ttl: CodexPromptCacheTtl } }
	| { prompt_cache_retention: "24h" }

const SETTING = "openAiCodexPromptCacheTtl"

export function getCodexPromptCacheTtl(): CodexPromptCacheTtl | undefined {
	const value = vscode.workspace.getConfiguration(Package.name).get<string>(SETTING, "off")
	return value === "30m" || value === "12h" ? value : undefined
}

/** GPT-5.6+ and GPT-6 take `prompt_cache_options.ttl`; earlier models take `prompt_cache_retention`. */
export function usesPromptCacheOptions(modelId: string): boolean {
	const match = /^gpt-(\d+)(?:\.(\d+))?/.exec(modelId)
	if (!match) return false
	const major = Number(match[1])
	const minor = Number(match[2] ?? 0)
	return major > 5 || (major === 5 && minor >= 6)
}

/** Earlier models offer only `in_memory` or `24h`, so any opt-in maps to `24h` there. */
export function codexPromptCacheField(modelId: string, ttl: CodexPromptCacheTtl): CodexPromptCacheField {
	return usesPromptCacheOptions(modelId) ? { prompt_cache_options: { ttl } } : { prompt_cache_retention: "24h" }
}

/** Short description for stream diagnostics, e.g. `ttl=30m` or `retention=24h`. */
export function describeCodexPromptCacheField(field: CodexPromptCacheField): string {
	return "prompt_cache_options" in field ? `ttl=${field.prompt_cache_options.ttl}` : "retention=24h"
}

/** Whether a request error is the backend refusing the cache-lifetime field. */
export function isPromptCacheParamRejection(message: string): boolean {
	return (
		/unsupported parameter|unknown parameter|unrecognized request argument/i.test(message) &&
		/prompt_cache_(options|retention)/.test(message)
	)
}

// Per extension-host session: a rejected field is not sent again until the window reloads.
const rejectedFields = new Set<string>()

export function isCodexPromptCacheFieldRejected(field: CodexPromptCacheField): boolean {
	return Object.keys(field).some((key) => rejectedFields.has(key))
}

export function markCodexPromptCacheFieldRejected(field: CodexPromptCacheField): void {
	for (const key of Object.keys(field)) rejectedFields.add(key)
}

/** Test-only: forget session rejections. */
export function resetCodexPromptCacheRejections(): void {
	rejectedFields.clear()
}
