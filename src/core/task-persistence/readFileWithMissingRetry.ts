import * as fs from "fs/promises"

import { getErrorCode } from "../../utils/errorCode"
import { recoverMissingJsonFile } from "../../utils/jsonFileRecovery"

export { getErrorCode }

// safeWriteJson commits a replacement with a single atomic rename. Only the
// Windows EPERM fallback replaces a file in two renames (target to backup,
// new file to target), because a single rename over an open file fails with
// EPERM on Windows. A reader can see ENOENT between those two renames, so
// retry once, then recover under the writer's lock if a process crash left
// recoverable backups. Recovery may retry lock acquisition for up to 35 seconds.
const READ_RETRY_MIN_MS = 1
const READ_RETRY_MAX_MS = 10
const READ_RETRY_RANGE_MS = READ_RETRY_MAX_MS - READ_RETRY_MIN_MS + 1

/**
 * @param options.recover Set to false when the caller already holds this file's
 * advisory lock: recovery takes the same lock and would wait on itself.
 */
export async function readFileWithMissingRetry(filePath: string, options: { recover?: boolean } = {}): Promise<string> {
	try {
		return await fs.readFile(filePath, "utf8")
	} catch (error) {
		if (getErrorCode(error) !== "ENOENT") {
			throw error
		}

		const retryDelay = READ_RETRY_MIN_MS + Math.floor(Math.random() * READ_RETRY_RANGE_MS)
		await new Promise((resolve) => setTimeout(resolve, retryDelay))
		try {
			return await fs.readFile(filePath, "utf8")
		} catch (retryError) {
			if (getErrorCode(retryError) !== "ENOENT") throw retryError
			if (options.recover === false || !(await recoverMissingJsonFile(filePath))) throw retryError
			return fs.readFile(filePath, "utf8")
		}
	}
}
