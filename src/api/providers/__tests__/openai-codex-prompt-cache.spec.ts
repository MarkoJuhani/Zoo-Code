// npx vitest run api/providers/__tests__/openai-codex-prompt-cache.spec.ts

vitest.mock("@roo-code/telemetry", () => ({
	TelemetryService: {
		instance: {
			captureException: vitest.fn(),
		},
	},
}))

// Render the real English strings so error messages carry the backend detail, as in production.
vitest.mock("../../../i18n", async () => {
	const common = (
		await vitest.importActual<{ default: Record<string, unknown> }>("../../../i18n/locales/en/common.json")
	).default
	const lookup = (key: string) =>
		key
			.replace(/^common:/, "")
			.split(".")
			.reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], common)
	return {
		t: (key: string, options?: Record<string, unknown>) => {
			const template = lookup(key)
			if (typeof template !== "string") return key
			return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""))
		},
	}
})

import * as vscode from "vscode"

import { OpenAiCodexHandler } from "../openai-codex"
import {
	codexPromptCacheField,
	getCodexPromptCacheTtl,
	isPromptCacheParamRejection,
	resetCodexPromptCacheRejections,
	usesPromptCacheOptions,
} from "../utils/codex-prompt-cache"
import { openAiCodexOAuthManager } from "../../../integrations/openai-codex/oauth"
import { asyncStreamFrom, collectStream } from "../../../test-utils/stream"

function completedStream() {
	return asyncStreamFrom([
		{
			type: "response.completed",
			response: {
				id: "response-1",
				status: "completed",
				output: [],
				usage: { input_tokens: 1, output_tokens: 1 },
			},
		},
	])
}

function setPromptCacheTtl(value: string | undefined) {
	vitest.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
		get: (key: string, defaultValue?: unknown) => (key === "openAiCodexPromptCacheTtl" ? value : defaultValue),
	} as unknown as vscode.WorkspaceConfiguration) // Only `get` is read; the full interface is not needed.
}

function createHandler(apiModelId: string) {
	const handler = new OpenAiCodexHandler({ apiModelId })
	vitest.spyOn(openAiCodexOAuthManager, "getAccessToken").mockResolvedValue("test-token")
	vitest.spyOn(openAiCodexOAuthManager, "getAccountId").mockResolvedValue("acct_test")
	return handler
}

/** A backend 400 on both transports: the SDK rejects, then the SSE fallback gets the same answer. */
function rejectingTransports(create: ReturnType<typeof vitest.fn>, detail: string) {
	create.mockRejectedValueOnce(new Error(`400 ${detail}`))
	vitest.stubGlobal(
		"fetch",
		vitest.fn().mockResolvedValueOnce({
			ok: false,
			status: 400,
			text: async () => JSON.stringify({ error: { message: detail, type: "invalid_request_error" } }),
		}),
	)
}

afterEach(() => {
	resetCodexPromptCacheRejections()
	vitest.restoreAllMocks()
	vitest.unstubAllGlobals()
})

describe("codex prompt cache helpers", () => {
	it("reads only the two opt-in values and treats anything else as off", () => {
		setPromptCacheTtl("30m")
		expect(getCodexPromptCacheTtl()).toBe("30m")
		setPromptCacheTtl("12h")
		expect(getCodexPromptCacheTtl()).toBe("12h")
		for (const value of ["off", "24h", "", undefined]) {
			setPromptCacheTtl(value)
			expect(getCodexPromptCacheTtl()).toBeUndefined()
		}
	})

	it("uses prompt_cache_options for GPT-5.6+ and GPT-6, retention for earlier models", () => {
		for (const id of ["gpt-6.1-sol", "gpt-6-astra", "gpt-5.6-sol", "gpt-5.6-luna"]) {
			expect(usesPromptCacheOptions(id)).toBe(true)
			expect(codexPromptCacheField(id, "12h")).toEqual({ prompt_cache_options: { ttl: "12h" } })
		}
		for (const id of ["gpt-5.5", "gpt-5.4", "gpt-5.1-codex", "gpt-5"]) {
			expect(usesPromptCacheOptions(id)).toBe(false)
			expect(codexPromptCacheField(id, "30m")).toEqual({ prompt_cache_retention: "24h" })
		}
	})

	it("recognizes only a rejection of the cache-lifetime field", () => {
		expect(isPromptCacheParamRejection("400 Unsupported parameter: prompt_cache_options")).toBe(true)
		expect(isPromptCacheParamRejection("Unknown parameter: 'prompt_cache_retention'.")).toBe(true)
		expect(isPromptCacheParamRejection("400 Unsupported parameter: max_output_tokens")).toBe(false)
		expect(isPromptCacheParamRejection("429 rate limit for prompt_cache_options users")).toBe(false)
	})
})

describe("OpenAiCodexHandler prompt cache lifetime opt-in", () => {
	it("sends nothing when the setting is off (the default)", async () => {
		const handler = createHandler("gpt-6.1-sol")
		const create = vitest.fn().mockResolvedValue(completedStream())
		Reflect.set(handler, "client", { responses: { create } })

		await collectStream(handler.createMessage("System prompt", []))

		const [body] = create.mock.calls[0]
		expect(body).not.toHaveProperty("prompt_cache_options")
		expect(body).not.toHaveProperty("prompt_cache_retention")
	})

	it("sends prompt_cache_options.ttl for a GPT-6 model and reports it in diagnostics", async () => {
		setPromptCacheTtl("30m")
		const handler = createHandler("gpt-6.1-sol")
		const create = vitest.fn().mockResolvedValue(completedStream())
		Reflect.set(handler, "client", { responses: { create } })

		await collectStream(handler.createMessage("System prompt", []))

		expect(create.mock.calls[0][0]).toMatchObject({ prompt_cache_options: { ttl: "30m" } })
		expect(handler.getStreamTransportDiagnostics()?.promptCacheLifetime).toBe("ttl=30m")
	})

	it("sends prompt_cache_retention 24h for an earlier model", async () => {
		setPromptCacheTtl("12h")
		const handler = createHandler("gpt-5.4")
		const create = vitest.fn().mockResolvedValue(completedStream())
		Reflect.set(handler, "client", { responses: { create } })

		await collectStream(handler.createMessage("System prompt", []))

		expect(create.mock.calls[0][0]).toMatchObject({ prompt_cache_retention: "24h" })
		expect(create.mock.calls[0][0]).not.toHaveProperty("prompt_cache_options")
	})

	it("retries once without the field when the backend rejects it, then stops sending it", async () => {
		setPromptCacheTtl("30m")
		const warn = vitest.spyOn(console, "warn").mockImplementation(() => {})
		const handler = createHandler("gpt-6.1-sol")
		const create = vitest.fn().mockResolvedValue(completedStream())
		rejectingTransports(create, "Unsupported parameter: prompt_cache_options")
		Reflect.set(handler, "client", { responses: { create } })

		// The task never sees the rejection.
		await collectStream(handler.createMessage("System prompt", []))

		expect(create).toHaveBeenCalledTimes(2)
		expect(create.mock.calls[0][0]).toHaveProperty("prompt_cache_options")
		expect(create.mock.calls[1][0]).not.toHaveProperty("prompt_cache_options")
		expect(warn).toHaveBeenCalledTimes(1)
		expect(handler.getStreamTransportDiagnostics()?.promptCacheLifetime).toBe("rejected")

		// Later requests in this session leave it out without another round trip.
		await collectStream(handler.createMessage("System prompt", []))
		expect(create).toHaveBeenCalledTimes(3)
		expect(create.mock.calls[2][0]).not.toHaveProperty("prompt_cache_options")
	})

	it("does not swallow an unrelated 400", async () => {
		setPromptCacheTtl("30m")
		const handler = createHandler("gpt-6.1-sol")
		const create = vitest.fn().mockResolvedValue(completedStream())
		rejectingTransports(create, "Unsupported parameter: max_output_tokens")
		Reflect.set(handler, "client", { responses: { create } })

		await expect(collectStream(handler.createMessage("System prompt", []))).rejects.toThrow(/max_output_tokens/)
		expect(create).toHaveBeenCalledTimes(1)
	})
})
