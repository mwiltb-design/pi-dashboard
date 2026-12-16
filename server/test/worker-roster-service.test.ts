import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkerRosterService, route } from '../src/worker-roster-service.js'
import { WorkerPlanService } from '../src/worker-plan-service.js'

test('global slots persist across projects, reject legacy choices and fail closed after removal', async t => {
  const root = await mkdtemp(join(tmpdir(), 'global-workers-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const service = new WorkerRosterService(root)
  await service.initialize()
  const slots = service.snapshot().slots
  assert.equal(slots.length, 5)
  assert.equal(route('coder').providerId, 'sub-pi')
  assert.equal(route('planner').tier, 'advanced')
  assert.throws(() => route('coder', 'sub-pi', 'advanced'))
  assert.throws(() => route('jev'))
  assert.throws(() => service.resolve('sub-pi'))
  slots[0].model = 'provider/vendor/model'
  await assert.rejects(service.saveSlots(slots))
  await service.scanAndUpdateModels({ 'sub-pi': [{ id: slots[0].model, name: 'model' }] })
  await service.saveSlots(slots)
  const next = new WorkerRosterService(root)
  await next.initialize()
  assert.deepEqual(next.resolve('sub-pi').model, { provider: 'provider', id: 'vendor/model' })
  await next.scanAndUpdateModels({ 'sub-pi': [] })
  assert.throws(() => next.resolve('sub-pi'), /unavailable/)
})

test('board persists evidence, preserves accepted steps and supports correction', async t => {
  const root = await mkdtemp(join(tmpdir(), 'board-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'board.json')
  const board = new WorkerPlanService(path)
  const plan = await board.publishPlan('Goal', [{ title: 'Build', criteria: 'Pass tests' }, { title: 'Review', roleId: 'reviewer' }])
  assert.equal(plan.steps[0].providerId, 'sub-pi')
  assert.equal(plan.steps[1].providerId, 'codex-cli')
  await board.updateStep(1, { status: 'completed', evaluation: { verdict: 'approve', notes: 'Passed' } })
  await assert.rejects(board.amendRemainingSteps(1, []))
  await assert.rejects(board.overrideStep(1, { roleId: 'planner' }))
  await board.updateStep(2, { status: 'failed' })
  await board.amendRemainingSteps(2, [{ title: 'Diagnose', roleId: 'reviewer', tier: 'advanced' }])
  const resumed = new WorkerPlanService(path)
  await resumed.initialize()
  assert.equal(resumed.snapshot()?.steps[0].evaluation?.notes, 'Passed')
  assert.equal(resumed.snapshot()?.steps[1].tier, 'advanced')
  assert.equal(resumed.snapshot()?.status, 'running')
})
