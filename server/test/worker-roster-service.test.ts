import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkerRosterService } from '../src/worker-roster-service.js'

test('WorkerRosterService: loads defaults, saves overrides, and looks up role settings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worker-roster-test-'))
  const rosterPath = join(dir, 'worker-roster.json')
  const catalogPath = join(dir, 'worker-catalog.json')

  try {
    const service = new WorkerRosterService(rosterPath, catalogPath)
    await service.initialize()

    const snapshot = service.snapshot()
    assert.equal(snapshot.roles.length, 7)
    assert.equal(snapshot.catalog.length, 4)

    // Verify default roles
    const planner = service.getRole('planner')
    assert.ok(planner)
    assert.equal(planner.providerId, 'antigravity-cli')
    assert.equal(planner.model, 'gemini-3.8-flash')
    assert.equal(planner.thinkingLevel, 'high')

    const jev = service.getRole('jev')
    assert.ok(jev)
    assert.equal(jev.providerId, 'sub-pi')
    assert.equal(jev.model, 'openrouter/typesafe/jev-1.13')
    assert.equal(jev.thinkingLevel, 'none')

    // Test execution settings resolution for a role
    const coderSettings = service.getExecutionSettingsForRole('coder')
    assert.equal(coderSettings.providerId, 'codex-cli')
    assert.equal(coderSettings.model, 'gpt-4o')
    assert.equal(coderSettings.thinkingLevel, 'medium')
    assert.equal(coderSettings.mode, 'implement')

    // Add a custom model
    await service.addCustomModel('antigravity-cli', 'gemini-future-pro', 'Gemini Future Pro')
    const updatedCatalog = service.snapshot().catalog.find((c) => c.providerId === 'antigravity-cli')
    assert.ok(updatedCatalog?.models.some((m) => m.id === 'gemini-future-pro'))

    // Save updated roles
    const modifiedRoles = snapshot.roles.map((r) =>
      r.roleId === 'coder' ? { ...r, model: 'o3-mini', thinkingLevel: 'high' as const } : r
    )
    await service.saveRoles(modifiedRoles)

    const reloaded = new WorkerRosterService(rosterPath, catalogPath)
    await reloaded.initialize()
    const coderReloaded = reloaded.getRole('coder')
    assert.equal(coderReloaded?.model, 'o3-mini')
    assert.equal(coderReloaded?.thinkingLevel, 'high')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
