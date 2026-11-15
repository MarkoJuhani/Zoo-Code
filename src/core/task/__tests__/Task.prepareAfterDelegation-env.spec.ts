import type { Anthropic } from "@anthropic-ai/sdk"

import { Task } from "../Task"
import { getEnvironmentDetails } from "../../environment/getEnvironmentDetails"

vi.mock("../../environment/getEnvironmentDetails", () => ({
	getEnvironmentDetails: vi.fn().mockResolvedValue("<environment_details>\nfresh\n</environment_details>"),
}))

type HistoryMessage = { role: "user" | "assistant"; content: Anthropic.Messages.ContentBlockParam[] | string }

/** The fields prepareAfterDelegation reads or writes, with the task's real method bound to them. */
function makeParent(history: HistoryMessage[]) {
	return {
		abort: true,
		isStreaming: true,
		isInitialized: false,
		apiConversationHistory: history,
		hydrateApiConversationHistory: vi.fn(),
		getSavedApiConversationHistory: vi.fn().mockResolvedValue([]),
		saveApiConversationHistory: vi.fn().mockResolvedValue(undefined),
	}
}

describe("Task.prepareAfterDelegation environment details", () => {
	beforeEach(() => vi.mocked(getEnvironmentDetails).mockClear())

	it("refreshes environment details on the last user message without the workspace file listing", async () => {
		const parent = makeParent([
			{ role: "user", content: [{ type: "text", text: "<task>start</task>" }] },
			{ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "new_task", input: {} }] },
			{
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: "t1", content: "child result" },
					{ type: "text", text: "<environment_details>\nstale\n</environment_details>" },
				],
			},
		])

		// Bound to a minimal parent; a full Task needs a provider and storage this behavior does not use.
		await Task.prototype.prepareAfterDelegation.call(parent as unknown as Task)

		expect(getEnvironmentDetails).toHaveBeenCalledTimes(1)
		expect(getEnvironmentDetails).toHaveBeenCalledWith(parent, false)
		expect(parent.apiConversationHistory[2].content).toEqual([
			{ type: "tool_result", tool_use_id: "t1", content: "child result" },
			{ type: "text", text: "<environment_details>\nfresh\n</environment_details>" },
		])
		expect(parent.apiConversationHistory).toHaveLength(3)
		// The first message keeps its original content (where the task's single listing lives).
		expect(parent.apiConversationHistory[0].content).toEqual([{ type: "text", text: "<task>start</task>" }])
		expect(parent.abort).toBe(false)
		expect(parent.isInitialized).toBe(true)
		expect(parent.saveApiConversationHistory).toHaveBeenCalledTimes(1)
	})
})
