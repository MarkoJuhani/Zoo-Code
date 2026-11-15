import { parseDataOnlyFrontmatter } from "../frontmatter"

describe("parseDataOnlyFrontmatter", () => {
	it.each(["----\nfoo", "-----\n# Heading"])("treats a %j dash line as content, like gray-matter", (content) => {
		const parsed = parseDataOnlyFrontmatter(content)
		expect(parsed.data).toEqual({})
		expect(parsed.content).toBe(content)
	})

	it.each(["js", "javascript", "coffee"])("refuses %s frontmatter", (language) => {
		expect(() => parseDataOnlyFrontmatter(`---${language}\n({})\n---\nBody`)).toThrow(
			`Unsupported frontmatter language: ${language}`,
		)
	})

	it("parses YAML frontmatter after a BOM and with CRLF line endings", () => {
		const parsed = parseDataOnlyFrontmatter("﻿---\r\nname: x\r\n---\r\nBody")
		expect(parsed.data).toEqual({ name: "x" })
		expect(parsed.content.trim()).toBe("Body")
	})
})
