import * as path from "path"
import * as lockfile from "proper-lockfile"

/**
 * Shared staleness window for per-file advisory locks. `safeWriteJson` takes
 * the same lock inline; callers that must serialize with its writes, such as
 * interrupted-write recovery for a reader, use `withFileLock`.
 */
export const LOCK_STALE_MS = 31_000

const RECOVERY_RETRY_MS = 1000
const RECOVERY_GRACE_MS = 4000

export interface FileLockOptions {
	/** Recovery may wait out a crashed writer's staleness window without stealing a live lock. */
	waitForStaleLock?: boolean
}

/**
 * Run one operation while holding the advisory lock for a file path, using
 * the lock protocol `safeWriteJson` uses, so the operation serializes with
 * every write to that path. Callers must not acquire the same lock again
 * from inside `operation`.
 */
export async function withFileLock<T>(
	filePath: string,
	operation: (absoluteFilePath: string) => Promise<T>,
	options?: FileLockOptions,
): Promise<T> {
	const absoluteFilePath = path.resolve(filePath)
	const releaseLock = await lockfile.lock(absoluteFilePath, {
		stale: LOCK_STALE_MS,
		update: 10000, // Update mtime every 10 seconds to prevent staleness if operation is long
		realpath: false, // the file may not exist, which is the case recovery handles
		retries: options?.waitForStaleLock
			? {
					retries: Math.ceil((LOCK_STALE_MS + RECOVERY_GRACE_MS) / RECOVERY_RETRY_MS),
					factor: 1,
					minTimeout: RECOVERY_RETRY_MS,
					maxTimeout: RECOVERY_RETRY_MS,
				}
			: { retries: 5, factor: 2, minTimeout: 100, maxTimeout: 1000 },
		onCompromised: (err) => {
			console.error(`Lock at ${absoluteFilePath} was compromised:`, err)
			throw err
		},
	})

	let result: T
	try {
		result = await operation(absoluteFilePath)
	} catch (operationError) {
		// The operation error is the primary failure; a release error is only logged.
		try {
			await releaseLock()
		} catch (releaseError) {
			console.error(`Failed to release lock for ${absoluteFilePath}:`, releaseError)
		}
		throw operationError
	}

	try {
		await releaseLock()
	} catch (releaseError) {
		// The operation already succeeded, matching how safeWriteJson handles release failures.
		console.error(`Failed to release lock for ${absoluteFilePath}:`, releaseError)
	}
	return result
}
