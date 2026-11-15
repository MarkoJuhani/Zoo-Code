import matter from "gray-matter"

const DATA_ONLY_LANGUAGES = ["yaml", "yml", "json"]

/**
 * Parse frontmatter that may only carry data.
 *
 * gray-matter selects its parser from the opening delimiter (`---js`, `---javascript`, ...)
 * and its built-in JavaScript engine runs the block through `eval`. Files from a workspace
 * are untrusted, so any engine other than YAML or JSON is refused before gray-matter runs.
 * The same rule protects slash commands in `services/command/commands.ts` (upstream #2420).
 */
export function parseDataOnlyFrontmatter(content: string): matter.GrayMatterFile<string> {
	// gray-matter strips a leading BOM before detecting the opening delimiter.
	const input = content.replace(/^\uFEFF/, "")
	// Like gray-matter, treat a line of four or more dashes as content, not as an opening delimiter.
	if (matter.test(input) && input.charAt(3) !== "-") {
		const { name: language } = matter.language(input)
		if (language && !DATA_ONLY_LANGUAGES.includes(language.toLowerCase())) {
			throw new Error(`Unsupported frontmatter language: ${language}`)
		}
	}
	return matter(content)
}
