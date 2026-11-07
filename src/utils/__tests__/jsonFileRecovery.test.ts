import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import * as lockfile from "proper-lockfile"

import { LOCK_STALE_MS } from "../fileLock"
import { recoverMissingJsonFile } from "../jsonFileRecovery"
import { safeWriteJson } from "../safeWriteJson"
import { readFileWithMissingRetry } from "../../core/task-persistence/readFileWithMissingRetry"

vi.mock("fs/promises", async () => {
	const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises")
	return {
		...actual,
		readdir: vi.fn(actual.readdir),
		rename: vi.fn(actual.rename),
		link: vi.fn(actual.link),
		unlink: vi.fn(actual.unlink),
	}
})

describe("reader recovery", () => {
	let dir: string
	let target: string
	let backup: string
	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "json-reader-recovery-"))
		target = path.join(dir, "ui_messages.json")
		backup = path.join(dir, ".ui_messages.json.bak_1_saved.tmp")
		await fs.writeFile(backup, JSON.stringify({ committed: true }))
	})
	afterEach(async () => {
		vi.restoreAllMocks()
		await fs.rm(dir, { recursive: true, force: true })
	})

	it.each(["hint-scan", "locked-scan", "restore"] as const)(
		"preserves the backup after a failed %s and recovers on retry",
		async (step) => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
			const error = Object.assign(new Error("Private filesystem detail"), { code: "EIO" })
			if (step === "restore") vi.mocked(fs.link).mockRejectedValueOnce(error)
			else {
				if (step === "locked-scan") {
					const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises")
					vi.mocked(fs.readdir).mockImplementationOnce(actual.readdir)
				}
				vi.mocked(fs.readdir).mockRejectedValueOnce(error)
			}
			vi.spyOn(console, "error").mockImplementation(() => {})
			await expect(readFileWithMissingRetry(target)).rejects.toBe(error)
			if (step !== "hint-scan") {
				expect(warn).toHaveBeenCalledWith(expect.stringContaining("Recovery failed"), "EIO")
			}
			expect(JSON.parse(await fs.readFile(backup, "utf8"))).toEqual({ committed: true })
			await expect(fs.readFile(target)).rejects.toMatchObject({ code: "ENOENT" })
			expect(JSON.parse(await readFileWithMissingRetry(target))).toEqual({ committed: true })
		},
	)

	it("rechecks the canonical file under lock and never replaces a newer commit with a stale backup", async () => {
		await fs.writeFile(target, JSON.stringify({ newest: true }))
		await recoverMissingJsonFile(target)
		expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({ newest: true })
		await expect(fs.readFile(backup)).rejects.toMatchObject({ code: "ENOENT" })
	})

	it("never restores a backup over a canonical file committed after the absence check", async () => {
		// A writer that stole a stale lock commits between recovery's absence check and its restore.
		const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises")
		vi.mocked(fs.link).mockImplementationOnce(async (existingPath, newPath) => {
			await actual.writeFile(target, JSON.stringify({ newer: true }))
			return actual.link(existingPath, newPath)
		})

		await expect(recoverMissingJsonFile(target)).resolves.toBe(true)

		expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({ newer: true })
		await expect(fs.access(backup)).rejects.toMatchObject({ code: "ENOENT" })
	})

	it("restores through the reader and reports the restoration", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		expect(JSON.parse(await readFileWithMissingRetry(target))).toEqual({ committed: true })
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("Restored"))
	})

	it("does not steal a live writer lock", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const release = await lockfile.lock(target, { stale: LOCK_STALE_MS, realpath: false })
		try {
			await expect(recoverMissingJsonFile(target, { waitForStaleLock: false })).rejects.toMatchObject({
				code: "ELOCKED",
			})
			expect(await fs.readFile(backup, "utf8")).toContain("committed")
			await expect(fs.access(target)).rejects.toMatchObject({ code: "ENOENT" })
		} finally {
			await release()
		}
		await expect(recoverMissingJsonFile(target)).resolves.toBe(true)
	})

	it("returns false when only an uncommitted replacement exists", async () => {
		await fs.rename(backup, path.join(dir, ".ui_messages.json.new_1.tmp"))
		await expect(recoverMissingJsonFile(target)).resolves.toBe(false)
	})

	it("does not create a missing task directory", async () => {
		await fs.rm(dir, { recursive: true })
		await expect(recoverMissingJsonFile(target)).resolves.toBe(false)
		await expect(fs.stat(dir)).rejects.toMatchObject({ code: "ENOENT" })
	})

	it("never matches or deletes guarded-publication candidates", async () => {
		// guardedPublication deliberately retains both candidates after an attempted
		// replacement; the ordinary branch's recovery pass must leave them alone.
		const guardedTemp = path.join(dir, "ui_messages.json.guarded-new_1_abc.tmp")
		const guardedBackup = `${guardedTemp}.backup`
		await fs.writeFile(guardedTemp, JSON.stringify({ candidate: "new" }))
		await fs.writeFile(guardedBackup, JSON.stringify({ candidate: "old" }))
		vi.spyOn(console, "warn").mockImplementation(() => {})

		await safeWriteJson(target, { written: true })

		expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({ written: true })
		await expect(fs.access(backup)).rejects.toMatchObject({ code: "ENOENT" })
		expect(JSON.parse(await fs.readFile(guardedTemp, "utf8"))).toEqual({ candidate: "new" })
		expect(JSON.parse(await fs.readFile(guardedBackup, "utf8"))).toEqual({ candidate: "old" })
	})
})
