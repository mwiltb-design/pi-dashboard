import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import type { TestContext } from 'node:test'

// Change native environment entries before importing modules that cache homedir().
export function useTestHome(t: TestContext, home: string) {
  const env = process.env
  for (const key of ['HOME', 'USERPROFILE']) {
    const previous = env[key]
    t.after(() => {
      if (previous === undefined) delete env[key]
      else env[key] = previous
    })
    env[key] = home
  }
  assert.equal(homedir(), home)
}
