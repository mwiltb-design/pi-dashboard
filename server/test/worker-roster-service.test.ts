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
    assert.equal(planner.model, 'gemini-4-argon-medium')
    assert.equal(planner.thinkingLevel, 'medium')

    const jev = service.getRole('jev')
    assert.ok(jev)
    assert.equal(jev.providerId, 'sub-pi')
    assert.equal(jev.model, 'openrouter/typesafe/jev-1.13')
    assert.equal(jev.thinkingLevel, 'none')

    // Test execution settings resolution for a role
    const coderSettings = service.getExecutionSettingsForRole('coder')
    assert.equal(coderSettings.providerId, 'antigravity-cli')
    assert.equal(coderSettings.model, 'gemini-3.8-flash-medium')
    assert.equal(coderSettings.thinkingLevel, 'medium')
    assert.equal(coderSettings.mode, 'implement')

    // Add a custom model
    await service.addCustomModel('antigravity-cli', 'gemini-future-pro', 'Gemini Future Pro')
    const updatedCatalog = service.snapshot().catalog.find((c) => c.providerId === 'antigravity-cli')
    assert.ok(updatedCatalog?.models.some((m) => m.id === 'gemini-future-pro'))

    // Test scan and prune
    await service.scanAndUpdateModels({
      'antigravity-cli': [
        { id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)', reasoningSupported: true },
      ],
    })
    const prunedCatalog = service.snapshot().catalog.find((c) => c.providerId === 'antigravity-cli')
    // Discovered model is present
    assert.ok(prunedCatalog?.models.some((m) => m.id === 'gemini-4-argon-high'))
    // Custom model is preserved
    assert.ok(prunedCatalog?.models.some((m) => m.id === 'gemini-future-pro'))
    // Un-scanned older model is pruned
    assert.ok(!prunedCatalog?.models.some((m) => m.id === 'gemini-3.8-flash-low'))

    // Save updated roles
    const modifiedRoles = snapshot.roles.map((r) =>
      r.roleId === 'coder' ? { ...r, model: 'gpt-6-astra', thinkingLevel: 'high' as const } : r
    )
    await service.saveRoles(modifiedRoles)

    const reloaded = new WorkerRosterService(rosterPath, catalogPath)
    await reloaded.initialize()
    const coderReloaded = reloaded.getRole('coder')
    assert.equal(coderReloaded?.model, 'gpt-6-astra')
    assert.equal(coderReloaded?.thinkingLevel, 'high')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
