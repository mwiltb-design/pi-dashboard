import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import curatedMemory from '../extensions/curated-memory.js'

test('curated-memory injects the active project MEMORY.md instead of a stale Default PI_DASHBOARD_WORKSPACE', async () => {
  const root = await mkdtemp(join(tmpdir(), 'curated-memory-ext-'))
  const defaultDir = join(root, 'Default')
  const projectDir = join(root, 'Brainstormer')
  await mkdir(defaultDir, { recursive: true })
  await mkdir(projectDir, { recursive: true })
  await writeFile(join(defaultDir, 'MEMORY.md'), '# Default Project Memory\nDO NOT INJECT THIS\n', 'utf8')
  await writeFile(join(projectDir, 'MEMORY.md'), '# Brainstormer Memory\nACTIVE PROJECT BLUEPRINT\n', 'utf8')

  const prevWorkspace = process.env.PI_DASHBOARD_WORKSPACE
  const prevProjectMem = process.env.PI_DASHBOARD_PROJECT_MEMORY_PATH
  const prevCwd = process.cwd()

  try {
    // Case 1: PI_DASHBOARD_PROJECT_MEMORY_PATH is explicitly set to the active project while PI_DASHBOARD_WORKSPACE is stale
    process.env.PI_DASHBOARD_WORKSPACE = defaultDir
    process.env.PI_DASHBOARD_PROJECT_MEMORY_PATH = join(projectDir, 'MEMORY.md')

    let beforeStart: ((event: { systemPrompt: string }) => { systemPrompt: string }) | undefined
    curatedMemory({
      on(event: string, handler: any) {
        if (event === 'before_agent_start') beforeStart = handler
      },
    } as any)

    assert.ok(beforeStart)
    const res1 = beforeStart({ systemPrompt: 'BASE' })
    assert.match(res1.systemPrompt, /ACTIVE PROJECT BLUEPRINT/)
    assert.doesNotMatch(res1.systemPrompt, /DO NOT INJECT THIS/)

    // Case 2: PI_DASHBOARD_PROJECT_MEMORY_PATH is unset, cwd is the active project, PI_DASHBOARD_WORKSPACE is still stale Default
    delete process.env.PI_DASHBOARD_PROJECT_MEMORY_PATH
    process.chdir(projectDir)
    const res2 = beforeStart({ systemPrompt: 'BASE' })
    assert.match(res2.systemPrompt, /ACTIVE PROJECT BLUEPRINT/)
    assert.doesNotMatch(res2.systemPrompt, /DO NOT INJECT THIS/)
  } finally {
    process.chdir(prevCwd)
    if (prevWorkspace === undefined) delete process.env.PI_DASHBOARD_WORKSPACE
    else process.env.PI_DASHBOARD_WORKSPACE = prevWorkspace
    if (prevProjectMem === undefined) delete process.env.PI_DASHBOARD_PROJECT_MEMORY_PATH
    else process.env.PI_DASHBOARD_PROJECT_MEMORY_PATH = prevProjectMem
    await rm(root, { recursive: true, force: true })
  }
})
