import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

function retryable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

export async function retryFileOperation<T>(operation: () => Promise<T>, attempts = 6): Promise<T> {
  let delay = 15
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (attempt >= attempts - 1 || !retryable(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay *= 2
    }
  }
}

export function renameWithRetry(source: string, target: string): Promise<void> {
  return retryFileOperation(() => rename(source, target))
}

export async function atomicWriteFile(path: string, contents: string | Buffer, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, contents, { mode })
  await renameWithRetry(temp, path)
}
