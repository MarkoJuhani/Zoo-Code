import { openAiCodexDefaultModelId, openAiCodexModels } from "../providers/openai-codex.js"
import { openAiNativeDefaultModelId, openAiNativeModels } from "../providers/openai.js"

describe("OpenAI native models", () => {
	it("describes GPT-6.1 Terra pricing and optional native reasoning without changing defaults", () => {
		expect(openAiNativeDefaultModelId).toBe("gpt-5.6-sol")
		expect(openAiCodexDefaultModelId).toBe("gpt-5.6-sol")
		const model = openAiNativeModels["gpt-6.1-terra"]
		expect(model).toMatchObject({
			maxTokens: 128_000,
			contextWindow: 1_050_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["none", "low", "medium", "high", "xhigh", "max"],
			reasoningEffort: "medium",
			supportsTemperature: false,
			supportsVerbosity: true,
			inputPrice: 1,
			outputPrice: 5,
			cacheWritesPrice: 1.25,
			cacheWritesPrice12h: 2.5,
			cacheReadsPrice: 0.05,
			longContextPricing: {
				thresholdTokens: 272_000,
				inputPriceMultiplier: 2,
				outputPriceMultiplier: 1.5,
				cacheWritesPriceMultiplier: 2,
				cacheReadsPriceMultiplier: 2,
				appliesToServiceTiers: ["default", "flex", "priority"],
			},
		})
		expect(model).not.toHaveProperty("requiredReasoningEffort", true)
		expect(model.tiers).toEqual([
			{
				name: "flex",
				contextWindow: 1_050_000,
				inputPrice: 0.5,
				outputPrice: 2.5,
				cacheWritesPrice: 0.625,
				cacheReadsPrice: 0.025,
			},
			{
				name: "priority",
				contextWindow: 1_050_000,
				inputPrice: 2,
				outputPrice: 10,
				cacheWritesPrice: 2.5,
				cacheReadsPrice: 0.1,
			},
		])
		expect(openAiCodexModels["gpt-6.1-terra"]).toMatchObject({
			maxTokens: 128_000,
			contextWindow: 872_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			requiredReasoningEffort: true,
			reasoningEffort: "low",
			supportsTemperature: false,
			supportsVerbosity: true,
			inputPrice: 0,
			outputPrice: 0,
		})
	})

	it("describes GPT-6 Astra without changing the provider default", () => {
		expect(openAiNativeDefaultModelId).toBe("gpt-5.6-sol")
		expect(openAiNativeModels["gpt-6-astra"]).toMatchObject({
			maxTokens: 128_000,
			contextWindow: 1_050_000,
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			requiredReasoningEffort: true,
			reasoningEffort: "medium",
			supportsTemperature: false,
			inputPrice: 10,
			cacheWritesPrice: 12.5,
			cacheReadsPrice: 1,
			outputPrice: 50,
			longContextPricing: {
				thresholdTokens: 272_000,
				inputPriceMultiplier: 2,
				outputPriceMultiplier: 1.5,
				cacheWritesPriceMultiplier: 2,
				cacheReadsPriceMultiplier: 2,
				appliesToServiceTiers: ["default", "flex", "priority"],
			},
		})

		expect(openAiNativeModels["gpt-6-astra"].tiers).toEqual([
			{
				name: "flex",
				contextWindow: 1_050_000,
				inputPrice: 5,
				outputPrice: 25,
				cacheWritesPrice: 6.25,
				cacheReadsPrice: 0.5,
			},
			{
				name: "priority",
				contextWindow: 1_050_000,
				inputPrice: 20,
				outputPrice: 100,
				cacheWritesPrice: 25,
				cacheReadsPrice: 2,
			},
		])
	})

	it("describes GPT-6 Sol and Luna with verified pricing and context metadata", () => {
		expect(openAiNativeModels["gpt-6-sol"]).toEqual({
			maxTokens: 128_000,
			contextWindow: 1_050_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["none", "low", "medium", "high", "xhigh", "max"],
			reasoningEffort: "medium",
			inputPrice: 2,
			outputPrice: 10,
			cacheWritesPrice: 2.5,
			cacheReadsPrice: 0.2,
			longContextPricing: {
				thresholdTokens: 272_000,
				inputPriceMultiplier: 2,
				outputPriceMultiplier: 1.5,
				cacheWritesPriceMultiplier: 2,
				cacheReadsPriceMultiplier: 2,
				appliesToServiceTiers: ["default", "flex", "priority"],
			},
			supportsVerbosity: true,
			supportsTemperature: false,
			tiers: [
				{
					name: "flex",
					contextWindow: 1_050_000,
					inputPrice: 1,
					outputPrice: 5,
					cacheWritesPrice: 1.25,
					cacheReadsPrice: 0.1,
				},
				{
					name: "priority",
					contextWindow: 1_050_000,
					inputPrice: 4,
					outputPrice: 20,
					cacheWritesPrice: 5,
					cacheReadsPrice: 0.4,
				},
			],
			description: "GPT-6 Sol: Built for complex coding and agentic workflows",
		})

		expect(openAiNativeModels["gpt-6-luna"]).toEqual({
			maxTokens: 128_000,
			contextWindow: 1_050_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["none", "low", "medium", "high", "xhigh", "max"],
			reasoningEffort: "medium",
			inputPrice: 0.1,
			outputPrice: 0.5,
			cacheWritesPrice: 0.125,
			cacheReadsPrice: 0.01,
			longContextPricing: {
				thresholdTokens: 272_000,
				inputPriceMultiplier: 2,
				outputPriceMultiplier: 1.5,
				cacheWritesPriceMultiplier: 2,
				cacheReadsPriceMultiplier: 2,
				appliesToServiceTiers: ["default", "flex", "priority"],
			},
			supportsVerbosity: true,
			supportsTemperature: false,
			tiers: [
				{
					name: "flex",
					contextWindow: 1_050_000,
					inputPrice: 0.05,
					outputPrice: 0.25,
					cacheWritesPrice: 0.0625,
					cacheReadsPrice: 0.005,
				},
				{
					name: "priority",
					contextWindow: 1_050_000,
					inputPrice: 0.2,
					outputPrice: 1,
					cacheWritesPrice: 0.25,
					cacheReadsPrice: 0.02,
				},
			],
			description: "GPT-6 Luna: Efficient model for focused, high-volume tasks",
		})
	})

	it("uses current GPT-5.6 base pricing and context metadata", () => {
		expect(openAiNativeModels["gpt-5.6-sol"]).toMatchObject({
			contextWindow: 1_050_000,
			inputPrice: 4,
			cacheWritesPrice: 5,
			cacheReadsPrice: 0.4,
			outputPrice: 20,
		})
		expect(openAiNativeModels["gpt-5.6-terra"]).toMatchObject({
			contextWindow: 1_050_000,
			inputPrice: 2,
			cacheWritesPrice: 2.5,
			cacheReadsPrice: 0.2,
			outputPrice: 12,
		})
		expect(openAiNativeModels["gpt-5.6-luna"]).toMatchObject({
			contextWindow: 1_050_000,
			inputPrice: 0.2,
			cacheWritesPrice: 0.25,
			cacheReadsPrice: 0.02,
			outputPrice: 1.2,
		})
	})
})

describe("OpenAI Codex models", () => {
	it("describes GPT-6 Sol and Luna subscription contracts", () => {
		expect(openAiCodexModels["gpt-6-sol"]).toEqual({
			maxTokens: 128_000,
			contextWindow: 872_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			reasoningEffort: "medium",
			inputPrice: 0,
			outputPrice: 0,
			supportsVerbosity: true,
			supportsTemperature: false,
			description: "GPT-6 Sol: Previous generation workhorse model via ChatGPT subscription",
		})

		expect(openAiCodexModels["gpt-6-luna"]).toEqual({
			maxTokens: 128_000,
			contextWindow: 872_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			reasoningEffort: "medium",
			inputPrice: 0,
			outputPrice: 0,
			supportsVerbosity: true,
			supportsTemperature: false,
			description: "GPT-6 Luna: Fast and affordable model for easier tasks via ChatGPT subscription",
		})
	})
})

// contextWindow is Zoo's supported ceiling: manageContext reserves output and
// truncates against it (src/core/context-management/index.ts), while Codex routing
// sends no default-context setting. Use official max_context_window=872K for all
// three, not the 272K default, stale 372K expectation, or native API's 1,050K.
// Zero Codex display prices represent subscription routing, not free API calls.
describe("GPT-6.1 Sol provider-specific contracts", () => {
	it("uses native pricing and required medium reasoning", () => {
		expect(openAiNativeModels["gpt-6.1-sol"]).toEqual({
			maxTokens: 128000,
			contextWindow: 1_050_000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			requiredReasoningEffort: true,
			reasoningEffort: "medium",
			inputPrice: 2.0,
			outputPrice: 10.0,
			cacheWritesPrice: 2.5,
			cacheReadsPrice: 0.1,
			longContextPricing: {
				thresholdTokens: 272_000,
				inputPriceMultiplier: 2,
				outputPriceMultiplier: 1.5,
				cacheWritesPriceMultiplier: 2,
				cacheReadsPriceMultiplier: 2,
				appliesToServiceTiers: ["default", "flex", "priority"],
			},
			supportsVerbosity: true,
			supportsTemperature: false,
			tiers: [
				{
					name: "flex",
					contextWindow: 1_050_000,
					inputPrice: 1.0,
					outputPrice: 5.0,
					cacheWritesPrice: 1.25,
					cacheReadsPrice: 0.05,
				},
				{
					name: "priority",
					contextWindow: 1_050_000,
					inputPrice: 4.0,
					outputPrice: 20.0,
					cacheWritesPrice: 5.0,
					cacheReadsPrice: 0.2,
				},
			],
			description: "GPT-6.1 Sol: Near-Astra performance for complex coding and professional work at a lower cost",
		})
	})
	it("uses subscription pricing and required low reasoning", () => {
		expect(openAiCodexModels["gpt-6.1-sol"]).toEqual({
			maxTokens: 128000,
			// Use Codex's supported maximum rather than its 272K default compaction budget.
			contextWindow: 872000,
			includedTools: ["apply_patch"],
			excludedTools: ["apply_diff", "write_to_file"],
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			requiredReasoningEffort: true,
			reasoningEffort: "low",
			inputPrice: 0,
			outputPrice: 0,
			supportsVerbosity: true,
			supportsTemperature: false,
			description:
				"GPT-6.1 Sol: Near-Astra performance for complex coding and professional work via ChatGPT subscription",
		})
	})
	it("keeps provider defaults and supported Codex ceilings distinct from native", () => {
		expect(openAiNativeDefaultModelId).toBe("gpt-5.6-sol")
		expect(openAiCodexDefaultModelId).toBe("gpt-5.6-sol")
		for (const id of ["gpt-6-sol", "gpt-6-luna", "gpt-6.1-sol"] as const) {
			expect(openAiCodexModels[id].contextWindow).toBe(872_000)
			expect(openAiNativeModels[id].contextWindow).toBe(1_050_000)
		}
	})
})

// GPT-6.2 values come from developers.openai.com/api/docs/models/gpt-6.2-{astra,sol}
// and Codex models.json (max_context_window=872K). The docs reject reasoning effort
// "none" and state no flex price, so neither model offers "none" or a flex tier.
describe("GPT-6.2 Astra and Sol provider-specific contracts", () => {
	it.each([
		["gpt-6.2-astra", { input: 8, output: 40, cacheWrite: 10, cacheWrite12h: 20, cacheRead: 0.4 }],
		["gpt-6.2-sol", { input: 2, output: 10, cacheWrite: 2.5, cacheWrite12h: 5, cacheRead: 0.1 }],
	] as const)("prices native %s with a 2x priority tier and no flex tier", (id, price) => {
		const model = openAiNativeModels[id]
		expect(model).toMatchObject({
			maxTokens: 128000,
			contextWindow: 1_050_000,
			supportsImages: true,
			supportsPromptCache: true,
			supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
			requiredReasoningEffort: true,
			reasoningEffort: "medium",
			inputPrice: price.input,
			outputPrice: price.output,
			cacheWritesPrice: price.cacheWrite,
			cacheWritesPrice12h: price.cacheWrite12h,
			cacheReadsPrice: price.cacheRead,
			longContextPricing: {
				thresholdTokens: 272_000,
				inputPriceMultiplier: 2,
				outputPriceMultiplier: 1.5,
				cacheWritesPriceMultiplier: 2,
				cacheReadsPriceMultiplier: 2,
				appliesToServiceTiers: ["default", "priority"],
			},
			supportsVerbosity: true,
			supportsTemperature: false,
		})
		expect(model.tiers).toEqual([
			{
				name: "priority",
				contextWindow: 1_050_000,
				inputPrice: price.input * 2,
				outputPrice: price.output * 2,
				cacheWritesPrice: price.cacheWrite * 2,
				cacheReadsPrice: price.cacheRead * 2,
			},
		])
	})

	it.each(["gpt-6.2-astra", "gpt-6.2-sol"] as const)(
		"routes Codex %s through the subscription with required low reasoning",
		(id) => {
			expect(openAiCodexModels[id]).toMatchObject({
				maxTokens: 128000,
				contextWindow: 872_000,
				supportsImages: true,
				supportsPromptCache: true,
				supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
				requiredReasoningEffort: true,
				reasoningEffort: "low",
				inputPrice: 0,
				outputPrice: 0,
				supportsVerbosity: true,
				supportsTemperature: false,
			})
		},
	)
})
