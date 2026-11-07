// npx vitest run src/__tests__/cache-write-ttl-pricing.test.ts

import { describe, it, expect } from "vitest"

import { anthropicModels } from "../providers/anthropic.js"
import {
	CACHE_WRITE_MULTIPLIER_1H,
	deriveCacheWritesPrice12h,
	deriveCacheWritesPrice1h,
	type ModelInfo,
} from "../model.js"

/**
 * Catalog invariant for the TTL accounting program (ADR-0006 phase 1).
 *
 * A model that advertises prompt caching on a provider which can report a
 * long-lived cache write must carry the matching per-TTL write rate. Without it
 * the cost layer can only fall back to the aggregate write rate, which
 * under-reports every long-lived write (37.5% for Anthropic 1h, 50% for OpenAI 12h).
 */
// Zoo-local: only the Anthropic catalog carries 1h rates here; the upstream Bedrock and
// OpenAI 5.6/6 catalog cases belong to provider hunks that were not ported.
describe("cache-write TTL pricing catalog invariant", () => {
	const anthropicFamilyEntries = Object.entries(anthropicModels as Record<string, ModelInfo>)

	it("every Anthropic catalog entry with prompt caching defines cacheWritesPrice1h", () => {
		const missing = anthropicFamilyEntries
			.filter(([, info]) => info.supportsPromptCache && info.cacheWritesPrice1h === undefined)
			.map(([id]) => id)

		expect(missing).toEqual([])
	})

	it("Anthropic 1h rates match the documented 2x input-price relationship", () => {
		for (const [id, info] of anthropicFamilyEntries) {
			if (info.cacheWritesPrice1h === undefined || info.inputPrice === undefined) continue
			expect(info.cacheWritesPrice1h, id).toBeCloseTo(info.inputPrice * CACHE_WRITE_MULTIPLIER_1H, 9)
		}
	})

	it("deriveCacheWritesPrice1h scales inputPrice by 2x and stays undefined without one", () => {
		expect(deriveCacheWritesPrice1h(3.0)).toBe(6.0)
		expect(deriveCacheWritesPrice1h(undefined)).toBeUndefined()
	})

	it("deriveCacheWritesPrice12h scales inputPrice by 2.5x and stays undefined without one", () => {
		expect(deriveCacheWritesPrice12h(4.0)).toBe(10.0)
		expect(deriveCacheWritesPrice12h(undefined)).toBeUndefined()
	})
})
