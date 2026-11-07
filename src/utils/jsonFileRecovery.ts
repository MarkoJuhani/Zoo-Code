import * as fs from "fs/promises"
import * as path from "path"

import { getErrorCode } from "./errorCode"

import { withFileLock } from "./fileLock"

function getTempFilePrefix(absoluteFilePath: string, kind: "new" | "bak"): string {
	return `.${path.basename(absoluteFilePath)}.${kind}_`
}

function isReplacementLeftover(absoluteFilePath: string, entry: string): boolean {
	return (
		entry.endsWith(".tmp") &&
		(entry.startsWith(getTempFilePrefix(absoluteFilePath, "new")) ||
			entry.startsWith(getTempFilePrefix(absoluteFilePath, "bak")))
	)
}

/**
 * Recover a missing canonical file for a reader or startup scan, without a new
 * write. A live writer retains its lock; a crashed writer's lock must age out.
 * The unlocked scan is only a hint: recovery rechecks everything under the lock.
 */
export async function recoverMissingJsonFile(
	filePath: string,
	options: { waitForStaleLock?: boolean } = {},
): Promise<boolean> {
	const absoluteFilePath = path.resolve(filePath)
	let entries: string[]
	try {
		entries = await fs.readdir(path.dirname(absoluteFilePath))
	} catch (error: unknown) {
		if (getErrorCode(error) === "ENOENT") return false
		throw error
	}
	if (!entries.some((entry) => isReplacementLeftover(absoluteFilePath, entry))) return false
	try {
		return await withFileLock(
			absoluteFilePath,
			async (lockedPath) => {
				const recovery = await recoverInterruptedReplacement(lockedPath)
				if (recovery.restoredFrom) {
					console.warn(`[jsonFileRecovery] Restored ${absoluteFilePath} from ${recovery.restoredFrom}`)
					return true
				}
				// A peer may have committed while this reader waited for the lock.
				try {
					await fs.access(lockedPath)
					return true
				} catch (error) {
					if (getErrorCode(error) === "ENOENT") return false
					throw error
				}
			},
			{ waitForStaleLock: options.waitForStaleLock ?? true },
		)
	} catch (error) {
		console.warn(`[jsonFileRecovery] Recovery failed for ${absoluteFilePath}:`, getErrorCode(error) ?? error)
		throw error
	}
}

/**
 * Put a backup back at the canonical path only while that path is still absent.
 * A plain rename would replace a file a writer committed after the absence check
 * (possible once a stale lock is stolen), resurrecting older content. A hard link
 * fails with EEXIST instead. Filesystems without hard links fall back to rename.
 *
 * @returns false when a newer canonical file appeared, so the backup is stale.
 */
async function restoreWithoutOverwrite(backupPath: string, absoluteFilePath: string): Promise<boolean> {
	try {
		await fs.link(backupPath, absoluteFilePath)
	} catch (error: unknown) {
		const code = getErrorCode(error)
		if (code === "EEXIST") return false
		if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "EXDEV") throw error
		await fs.rename(backupPath, absoluteFilePath)
		return true
	}
	await fs.unlink(backupPath)
	return true
}

/**
 * Heals the canonical path after an interrupted previous write. Must run
 * under the advisory lock and before any data is read or written: temp and
 * backup files are only ever created while that lock is held, so anything
 * matching their name patterns belongs to a writer that can no longer
 * commit or clean it up (a crashed process, or a stale lock that was
 * stolen).
 *
 * The two-step replacement used by the EPERM fallback (and by versions
 * before the single-rename commit) can be interrupted after the target was
 * renamed to its backup but before the replacement landed. A process exit
 * at that point leaves the canonical path absent, which readers see as a
 * permanent ENOENT that no retry can repair, so the newest backup is
 * restored first. Leftover replacement and backup files are garbage
 * collected afterwards.
 *
 * @returns Whether leftover files were found, and the backup path that was
 * restored, if any.
 */
export async function recoverInterruptedReplacement(
	absoluteFilePath: string,
): Promise<{ foundLeftovers: boolean; restoredFrom: string | null }> {
	const dirPath = path.dirname(absoluteFilePath)
	const backupPrefix = getTempFilePrefix(absoluteFilePath, "bak")

	let entries: string[]
	try {
		entries = await fs.readdir(dirPath)
	} catch (error: unknown) {
		if (getErrorCode(error) === "ENOENT") {
			return { foundLeftovers: false, restoredFrom: null }
		}
		// A failed scan cannot establish that no committed backups need recovery.
		throw error
	}

	const orphanedPaths = entries
		.filter((entry) => isReplacementLeftover(absoluteFilePath, entry))
		.map((entry) => path.join(dirPath, entry))

	if (orphanedPaths.length === 0) {
		return { foundLeftovers: false, restoredFrom: null }
	}

	let restoredFrom: string | null = null
	let canonicalPathMissing = false

	try {
		await fs.access(absoluteFilePath)
	} catch (error: unknown) {
		if (getErrorCode(error) !== "ENOENT") {
			// Unknown canonical state must not authorize deleting committed backups.
			throw error
		}
		canonicalPathMissing = true
	}

	if (canonicalPathMissing) {
		// The canonical path is absent. An interrupted two-step replacement
		// leaves the committed content in the newest backup, so restore it
		// and keep readers on the last committed state.
		const backupStats = (
			await Promise.all(
				orphanedPaths
					.filter((orphanPath) => path.basename(orphanPath).startsWith(backupPrefix))
					.map(async (backupPath) => {
						try {
							return { backupPath, mtimeMs: (await fs.stat(backupPath)).mtimeMs }
						} catch (error: unknown) {
							if (getErrorCode(error) === "ENOENT") {
								return null
							}
							// An unreadable backup could be the newest committed state.
							// Intentionally block writes until it becomes readable or is
							// explicitly removed, rather than risk losing committed history.
							throw error
						}
					}),
			)
		).filter((entry): entry is { backupPath: string; mtimeMs: number } => entry !== null)
		if (backupStats.length > 0) {
			backupStats.sort((a, b) => b.mtimeMs - a.mtimeMs)
			const newestBackupPath = backupStats[0].backupPath
			try {
				if (await restoreWithoutOverwrite(newestBackupPath, absoluteFilePath)) {
					restoredFrom = newestBackupPath
				}
			} catch (restoreError) {
				console.error(
					`Failed to restore interrupted-write backup ${newestBackupPath} to ${absoluteFilePath}:`,
					restoreError,
				)
				throw restoreError
			}
		}
	}

	for (const orphanPath of orphanedPaths) {
		if (orphanPath === restoredFrom) {
			continue
		}
		try {
			await fs.unlink(orphanPath)
		} catch (cleanupError) {
			console.error(`Failed to clean up interrupted-write leftover ${orphanPath}:`, cleanupError)
		}
	}

	return { foundLeftovers: true, restoredFrom }
}
