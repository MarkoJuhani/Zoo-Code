// npx vitest src/core/assistant-message/__tests__/presentAssistantMessage-images.spec.ts

import { describe, it, expect, beforeEach, beforeAll, vi } from "vitest"
import { Anthropic } from "@anthropic-ai/sdk"
import { presentAssistantMessage } from "../presentAssistantMessage"
import { Task } from "../../task/Task"

type UserContentBlock = Anthropic.TextBlockParam | Anthropic.ImageBlockParam | Anthropic.ToolResultBlockParam

// Real Task.prototype methods, imported past the module-level automock. Binding
// the real implementations (rather than copies of their logic) keeps these tests
// failing when the production behavior changes.
let realPushToolResultToUserContent: Task["pushToolResultToUserContent"]
let realDeliverQuestionResultUnprotected: () => Promise<unknown>

beforeAll(async () => {
	const actual = await vi.importActual<typeof import("../../task/Task")>("../../task/Task")
	realPushToolResultToUserContent = actual.Task.prototype.pushToolResultToUserContent
	realDeliverQuestionResultUnprotected = actual.Task.prototype["deliverQuestionResultUnprotected"]
})

// Mock dependencies
vi.mock("../../task/Task")
vi.mock("../../tools/validateToolUse", () => ({
	validateToolUse: vi.fn(),
	isValidToolName: vi.fn((toolName: string) =>
		["read_file", "write_to_file", "ask_followup_question", "attempt_completion", "use_mcp_tool"].includes(
			toolName,
		),
	),
}))
vi.mock("@roo-code/telemetry", () => ({
	TelemetryService: {
		instance: {
			captureToolUsage: vi.fn(),
			captureConsecutiveMistakeError: vi.fn(),
		},
	},
}))

describe("presentAssistantMessage - Image Handling in Native Tool Calling", () => {
	let mockTask: any

	beforeEach(() => {
		// Create a mock Task with minimal properties needed for testing
		mockTask = {
			taskId: "test-task-id",
			instanceId: "test-instance",
			abort: false,
			presentAssistantMessageLocked: false,
			presentAssistantMessageHasPendingUpdates: false,
			currentStreamingContentIndex: 0,
			assistantMessageContent: [],
			userMessageContent: [],
			didCompleteReadingStream: false,
			didRejectTool: false,
			didAlreadyUseTool: false,
			consecutiveMistakeCount: 0,
			getTaskMode: vi.fn().mockResolvedValue("code"),
			api: {
				getModel: () => ({ id: "test-model", info: {} }),
			},
			recordToolUsage: vi.fn(),
			toolRepetitionDetector: {
				check: vi.fn().mockReturnValue({ allowExecution: true }),
			},
			providerRef: {
				deref: () => ({
					getState: vi.fn().mockResolvedValue({
						mode: "code",
						customModes: [],
					}),
				}),
			},
			say: vi.fn().mockResolvedValue(undefined),
			ask: vi.fn().mockResolvedValue({ response: "yesButtonClicked" }),
		}

		// Bind the REAL Task.prototype method to this structural double: it only
		// reads and rewrites `userMessageContent`, which the double provides.
		mockTask.pushToolResultToUserContent = vi.fn((toolResult: Anthropic.ToolResultBlockParam) =>
			realPushToolResultToUserContent.call(mockTask, toolResult),
		)

		// Question protocol: only the persistence boundary is stubbed. The real
		// registerQuestion and deliverQuestionResult write through the task
		// history store; the delivered result itself comes from the real method.
		mockTask.clineMessages = []
		mockTask.addToClineMessages = vi.fn().mockResolvedValue(undefined)
		mockTask.saveClineMessages = vi.fn().mockResolvedValue(true)
		mockTask.registerQuestion = vi.fn(async (text: string, toolCallId: string) => {
			mockTask.pendingQuestion = { id: `question-${toolCallId}`, taskId: mockTask.taskId, toolCallId, text }
			return true
		})
		mockTask.deliverQuestionResult = vi.fn(() => realDeliverQuestionResultUnprotected.call(mockTask))
	})

	// The followup tool records the user's answer on the pending question, then
	// receives "messageResponse" from ask(), as the webview answer path does.
	const answerFollowup = (answer: (question: string) => { text: string; images?: string[] }) =>
		vi.fn(async (type: string, message: string) => {
			if (type === "followup" && mockTask.pendingQuestion) {
				mockTask.pendingQuestion = { ...mockTask.pendingQuestion, answer: answer(message) }
				return { response: "messageResponse" }
			}
			return { response: "yesButtonClicked" }
		})

	it("should preserve images in tool_result for native tool calling", async () => {
		// Set up a tool_use block with an ID (indicates native tool calling)
		const toolCallId = "tool_call_123"
		mockTask.assistantMessageContent = [
			{
				type: "tool_use",
				id: toolCallId, // ID indicates native tool calling
				name: "ask_followup_question",
				params: { question: "What do you see?" },
				nativeArgs: { question: "What do you see?", follow_up: [] },
			},
		]

		// Create a mock askApproval that includes images in the response
		const imageBlock: Anthropic.ImageBlockParam = {
			type: "image",
			source: {
				type: "base64",
				media_type: "image/png",
				data: "base64ImageData",
			},
		}

		mockTask.ask = answerFollowup(() => ({
			text: "I see a cat",
			images: ["data:image/png;base64,base64ImageData"],
		}))

		// Execute presentAssistantMessage
		await presentAssistantMessage(mockTask)

		// Verify that userMessageContent was populated
		expect(mockTask.userMessageContent.length).toBeGreaterThan(0)

		// Find the tool_result block
		const toolResult = mockTask.userMessageContent.find(
			(item: any) => item.type === "tool_result" && item.tool_use_id === toolCallId,
		)

		expect(toolResult).toBeDefined()
		expect(toolResult.tool_use_id).toBe(toolCallId)

		// For native tool calling, tool_result content should be a string (text only)
		expect(typeof toolResult.content).toBe("string")
		expect(toolResult.content).toContain("I see a cat")

		// Images should be added as separate blocks AFTER the tool_result
		const imageBlocks = mockTask.userMessageContent.filter((item: any) => item.type === "image")
		expect(imageBlocks.length).toBeGreaterThan(0)
		expect(imageBlocks[0].source.data).toBe("base64ImageData")
	})

	it("should convert to string when no images are present (native tool calling)", async () => {
		// Set up a tool_use block with an ID (indicates native protocol)
		const toolCallId = "tool_call_456"
		mockTask.assistantMessageContent = [
			{
				type: "tool_use",
				id: toolCallId,
				name: "ask_followup_question",
				params: { question: "What is your name?" },
				nativeArgs: { question: "What is your name?", follow_up: [] },
			},
		]

		// Response with text but NO images
		mockTask.ask = answerFollowup(() => ({ text: "My name is Alice", images: undefined }))

		await presentAssistantMessage(mockTask)

		const toolResult = mockTask.userMessageContent.find(
			(item: any) => item.type === "tool_result" && item.tool_use_id === toolCallId,
		)

		expect(toolResult).toBeDefined()

		// When no images, content should be a string
		expect(typeof toolResult.content).toBe("string")
		expect(toolResult.content).toContain("My name is Alice")
	})

	it("should fail fast when tool_use is missing id (legacy/XML-style tool call)", async () => {
		// tool_use without an id is treated as legacy/XML-style tool call and must be rejected.
		mockTask.assistantMessageContent = [
			{
				type: "tool_use",
				name: "ask_followup_question",
				params: { question: "What do you see?" },
			},
		]

		mockTask.ask = vi.fn().mockResolvedValue({
			response: "yesButtonClicked",
			text: "I see a dog",
			images: ["data:image/png;base64,dogImageData"],
		})

		await presentAssistantMessage(mockTask)

		const textBlocks = mockTask.userMessageContent.filter((item: any) => item.type === "text")
		expect(textBlocks.length).toBeGreaterThan(0)
		expect(textBlocks.some((b: any) => String(b.text).includes("XML tool calls are no longer supported"))).toBe(
			true,
		)
		// Should not proceed to execute tool or add images as tool output.
		expect(mockTask.userMessageContent.some((item: any) => item.type === "image")).toBe(false)
	})

	it("should handle empty tool result gracefully", async () => {
		const toolCallId = "tool_call_789"
		mockTask.assistantMessageContent = [
			{
				type: "tool_use",
				id: toolCallId,
				name: "attempt_completion",
				params: { result: "Task completed" },
			},
		]

		// Empty response
		mockTask.ask = vi.fn().mockResolvedValue({
			response: "yesButtonClicked",
			text: undefined,
			images: undefined,
		})

		await presentAssistantMessage(mockTask)

		const toolResult = mockTask.userMessageContent.find(
			(item: any) => item.type === "tool_result" && item.tool_use_id === toolCallId,
		)

		expect(toolResult).toBeDefined()
		// Should have fallback text
		expect(toolResult.content).toBeTruthy()
	})

	describe("Multiple tool calls handling", () => {
		it("should send tool_result with is_error for skipped tools in native tool calling when didRejectTool is true", async () => {
			// Simulate multiple tool calls with native protocol (all have IDs)
			const toolCallId1 = "tool_call_001"
			const toolCallId2 = "tool_call_002"

			mockTask.assistantMessageContent = [
				{
					type: "tool_use",
					id: toolCallId1,
					name: "read_file",
					params: { path: "test.txt" },
				},
				{
					type: "tool_use",
					id: toolCallId2,
					name: "write_to_file",
					params: { path: "output.txt", content: "test" },
				},
			]

			// First tool is rejected
			mockTask.didRejectTool = true

			// Process the second tool (should be skipped)
			mockTask.currentStreamingContentIndex = 1
			await presentAssistantMessage(mockTask)

			// Find the tool_result for the second tool
			const toolResult = mockTask.userMessageContent.find(
				(item: any) => item.type === "tool_result" && item.tool_use_id === toolCallId2,
			)

			// Verify that a tool_result block was created (not a text block)
			expect(toolResult).toBeDefined()
			expect(toolResult.tool_use_id).toBe(toolCallId2)
			expect(toolResult.is_error).toBe(true)
			expect(toolResult.content).toContain("due to user rejecting a previous tool")

			// Ensure no text blocks were added for this rejection
			const textBlocks = mockTask.userMessageContent.filter(
				(item: any) => item.type === "text" && item.text.includes("due to user rejecting"),
			)
			expect(textBlocks.length).toBe(0)
		})

		it("should reject subsequent tool calls when a legacy/XML-style tool call is encountered", async () => {
			mockTask.assistantMessageContent = [
				{
					type: "tool_use",
					name: "read_file",
					params: { path: "test.txt" },
				},
				{
					type: "tool_use",
					name: "write_to_file",
					params: { path: "output.txt", content: "test" },
				},
			]

			// First tool is rejected
			mockTask.didRejectTool = true

			// Process the second tool (should be skipped)
			mockTask.currentStreamingContentIndex = 1
			await presentAssistantMessage(mockTask)

			const textBlocks = mockTask.userMessageContent.filter((item: any) => item.type === "text")
			expect(textBlocks.some((b: any) => String(b.text).includes("XML tool calls are no longer supported"))).toBe(
				true,
			)
			// Ensure no tool_result blocks were added
			expect(mockTask.userMessageContent.some((item: any) => item.type === "tool_result")).toBe(false)
		})

		it("should handle partial tool blocks when didRejectTool is true in native tool calling", async () => {
			const toolCallId = "tool_call_005"

			mockTask.assistantMessageContent = [
				{
					type: "tool_use",
					id: toolCallId,
					name: "write_to_file",
					params: { path: "output.txt", content: "test" },
					partial: true, // Partial tool block
				},
			]

			mockTask.didRejectTool = true

			await presentAssistantMessage(mockTask)

			// Find the tool_result
			const toolResult = mockTask.userMessageContent.find(
				(item: any) => item.type === "tool_result" && item.tool_use_id === toolCallId,
			)

			// Verify tool_result was created for partial block
			expect(toolResult).toBeDefined()
			expect(toolResult.is_error).toBe(true)
			expect(toolResult.content).toContain("was interrupted and not executed")
		})
	})

	describe("tool_result contiguity (GitHub #1307)", () => {
		it("relocates an earlier tool's images after a later tool_result with no images", async () => {
			const toolCallId1 = "tool_call_img_3"
			const toolCallId2 = "tool_call_img_4"

			// Zoo-local: a task holds one pending question at a time, so the
			// second tool_result comes from an unknown tool, not a second followup.
			mockTask.assistantMessageContent = [
				{
					type: "tool_use",
					id: toolCallId1,
					name: "ask_followup_question",
					params: { question: "Q1?", follow_up: [] },
					nativeArgs: { question: "Q1?", follow_up: [] },
				},
				{
					type: "tool_use",
					id: toolCallId2,
					name: "not_a_real_tool",
					params: {},
				},
			]

			mockTask.recordToolError = vi.fn()
			mockTask.ask = answerFollowup(() => ({
				text: "answer a",
				images: ["data:image/png;base64,a-result"],
			}))

			await presentAssistantMessage(mockTask)

			// Anthropic rejects user messages where image blocks sit between
			// tool_result blocks, so the first tool's image must move after the
			// second tool_result instead of staying between them.
			expect(mockTask.userMessageContent.map((block: UserContentBlock) => block.type)).toEqual([
				"tool_result",
				"tool_result",
				"image",
			])
			expect(
				mockTask.userMessageContent
					.filter(
						(block: UserContentBlock): block is Anthropic.ToolResultBlockParam =>
							block.type === "tool_result",
					)
					.map((block: Anthropic.ToolResultBlockParam) => block.tool_use_id),
			).toEqual([toolCallId1, toolCallId2])
			expect(
				mockTask.userMessageContent
					.filter((block: UserContentBlock): block is Anthropic.ImageBlockParam => block.type === "image")
					.map(
						(block: Anthropic.ImageBlockParam) =>
							(block.source as { type: "base64"; media_type: string; data: string }).data,
					),
			).toEqual(["a-result"])
		})
	})
})
