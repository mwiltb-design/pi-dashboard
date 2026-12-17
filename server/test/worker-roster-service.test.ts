import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkerRosterService, independent } from '../src/worker-roster-service.js'
import { WorkerPlanService } from '../src/worker-plan-service.js'

test('global slots persist across projects, reject legacy choices and fail closed after removal', async t => {
  const root = await mkdtemp(join(tmpdir(), 'global-workers-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const service = new WorkerRosterService(root)
  await service.initialize()
  const slots = service.snapshot().slots
  assert.equal(slots.length, 7)
  assert.throws(() => service.resolve('sub-pi', 'advanced'))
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
  const plan = await board.publishPlan('Goal', [{ title: 'Build', criteria: 'Pass tests' }, { title: 'Review', taskType: 'review' }])
  assert.equal(plan.steps[0].providerId, undefined)
  assert.equal(plan.steps[1].taskType, 'review')
  await board.updateStep(1, { status: 'completed', evaluation: { verdict: 'approve', notes: 'Passed' } })
  await assert.rejects(board.amendRemainingSteps(1, []))
  await assert.rejects(board.overrideStep(1, { taskType: 'plan' }))
  await board.updateStep(2, { status: 'failed' })
  await board.amendRemainingSteps(2, [{ title: 'Diagnose', taskType: 'review', tier: 'advanced' }])
  const resumed = new WorkerPlanService(path)
  await resumed.initialize()
  assert.equal(resumed.snapshot()?.steps[0].evaluation?.notes, 'Passed')
  assert.equal(resumed.snapshot()?.steps[1].tier, 'advanced')
  assert.equal(resumed.snapshot()?.status, 'running')
})

test('ready workers respect preferences, web routing and actual model family', async t => {
  const root = await mkdtemp(join(tmpdir(), 'routing-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const roster = new WorkerRosterService(root)
  const { slots, preferences } = await roster.scanAndUpdateModels({
    'sub-pi': [{id: 'pi/gpt-test', name: 'GPT'}],
    'codex-cli': [{id: 'gpt-code', name: 'GPT'}],
    'antigravity-cli': [{id: 'gemini-test', name: 'Gemini'}, {id: 'claude-test', name: 'Claude'}],
  })
  const available = ['sub-pi','codex-cli','antigravity-cli']
  const ids = ['pi/gpt-test','gpt-code','gpt-code','gemini-test','claude-test','sonnet','opus']
  slots.forEach((s,i) => { s.model = ids[i]; s.thinkingLevel = 'none' })
  await roster.saveSlots(slots)
  assert.equal(roster.choose({ taskType: 'research' },available).providerId, 'sub-pi')
  assert.equal(roster.choose({ taskType: 'research', web: true },available).providerId, 'antigravity-cli')
  assert.equal(roster.choose({ taskType: 'plan' },available).tier, 'advanced')
  assert.throws(() => roster.choose({ taskType: 'implement', providerId: 'claude-cli' },available))
  assert.equal(roster.choose({ taskType: 'implement' },['claude-cli']).providerId,'claude-cli')
  await roster.saveSlots(slots, { ...preferences, 'sub-pi':'reserve', 'codex-cli':'preferred' })
  assert.equal(roster.choose({ taskType: 'implement' }, available).providerId,'codex-cli')
  assert.equal(roster.choose({ taskType: 'implement', providerId: 'sub-pi' }, available).providerId,'sub-pi')
  assert.equal(roster.choose({ taskType: 'review', reviewOf: 'GPT' },available).providerId,'antigravity-cli')
  assert.throws(() => roster.choose({ taskType: 'review', reviewOf: 'GPT', tier: 'advanced' },available))
  assert.throws(() => roster.choose({ taskType: 'review', reviewOf: 'GPT' },['codex-cli','sub-pi']))
  assert.equal(independent('Gemini','primary','gpt-main'),true)
  assert.equal(independent('Gemini','sub-pi','gemini-other'),false)
})

test('only complex boards require independent review and group work by family', async t => {
  const root = await mkdtemp(join(tmpdir(), 'review-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const board = new WorkerPlanService(join(root,'board.json'))
  for (const complexity of ['moderate','escalated','complex']) {
    await board.publishPlan('Goal', [{title:'Build'}, {title:'Test'}],complexity)
    await board.updateStep(1, {status:'completed',modelId:'gpt-a'})
    const plan = await board.updateStep(2, {status:'completed',modelId:'gpt-b'})
    if (complexity !== 'complex') {
      assert.equal(plan.status,'completed')
      assert.equal(plan.steps.length,2)
      continue
    }
    assert.equal(plan.steps.length,3)
    assert.equal(plan.steps[2].reviewOf,'GPT')
    assert.equal(plan.status,'running')
    await assert.rejects(board.updateStep(3,{status:'completed',providerId:'codex-cli',modelId:'gpt-c'}))
    const finished = await board.updateStep(3,{status:'completed',providerId:'antigravity-cli',modelId:'gemini-test'})
    assert.equal(finished.status,'completed')
  }
})

test('upgrading five saved slots and a named-role board keeps choices and evidence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-upgrade-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const initial = new WorkerRosterService(root).snapshot()
  const slots = initial.slots.slice(0, 5)
  slots[0].model = 'pi/gpt-workhorse'
  await writeFile(join(root, 'models.json'), JSON.stringify({ slots, catalog: initial.catalog.slice(0, 3) }))
  const upgraded = new WorkerRosterService(root)
  await upgraded.initialize()
  assert.deepEqual(upgraded.snapshot().slots.slice(0, 5), slots)
  assert.deepEqual(upgraded.snapshot().slots.slice(5).map(s => s.model), ['', ''])
  const path = join(root, 'plan.json')
  await writeFile(path, JSON.stringify({ plan: { steps: [
    { roleId: 'coder', status: 'completed', evaluation: { notes: 'Passed' } },
    { roleId: 'scout', status: 'pending', providerId: 'codex-cli', tier: 'advanced' },
  ] } }))
  const board = new WorkerPlanService(path)
  await board.initialize()
  const steps = board.snapshot()!.steps
  assert.equal(steps[0].evaluation?.notes, 'Passed')
  assert.equal(steps[1].taskType, 'research')
  assert.equal(steps[1].providerId, undefined)
})

test('failed runs reconcile after restart, late failures cannot overwrite retries and success requires Pi', async t => {
  const root = await mkdtemp(join(tmpdir(), 'board-sync-'))
  t.after(() => rm(root, {recursive:true, force:true}))
  const path = join(root,'board.json')
  const board = new WorkerPlanService(path)
  await board.publishPlan('Goal',[{ title:'Create script' }])
  await board.updateStep(1,{taskId:'script', status:'running'})
  const failure = {id:'script', currentRunId:'a', status:'failed' as const, error:'Sub PI reached the 8-turn limit'}
  await board.syncTask(failure)
  const resumed = new WorkerPlanService(path)
  await resumed.initialize()
  assert.equal(resumed.snapshot()?.status,'failed')
  assert.equal(resumed.snapshot()?.steps[0].failure,failure.error)
  await resumed.syncTask({id:'script',currentRunId:'b',status:'queued'},true)
  await resumed.syncTask(failure)
  assert.equal(resumed.snapshot()?.steps[0].status,'running')
  assert.equal(resumed.snapshot()?.steps[0].failure,undefined)
  await resumed.syncTask({id:'script',currentRunId:'b',status:'completed'})
  assert.equal(resumed.snapshot()?.steps[0].status,'awaiting-pi')
  await assert.rejects(resumed.amendRemainingSteps(1,[{title:'Overwrite'}]))
  await resumed.updateStep(1,{status:'completed',evaluation:{verdict:'approve',notes:'Verified'}})
  await resumed.syncTask(failure)
  assert.equal(resumed.snapshot()?.status,'completed')
})
