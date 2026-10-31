import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ExecutionService } from '../src/execution-service.js'

test('ExecutionService: lifecycle from goal start to acceptance and completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-service-test-'))
  const storePath = join(root, 'execution-store.json')
  const service = new ExecutionService(storePath)
  await service.initialize()

  try {
    // 1. Start a goal with 3 tasks
    const goal = await service.startGoal({
      title: 'Implement Execution Loop',
      description: 'Build backend and UI for autonomous Pi execution loop',
      tasks: [
        { title: 'Task 1: Types', objective: 'Create execution types' },
        { title: 'Task 2: Service', objective: 'Create execution service' },
        { title: 'Task 3: Extension', objective: 'Create Pi execution extension' },
      ],
    })

    assert.equal(goal.status, 'executing')
    assert.equal(goal.tasks.length, 3)
    assert.equal(goal.tasks[0].status, 'running')
    assert.equal(goal.tasks[1].status, 'queued')
    assert.equal(goal.tasks[2].status, 'queued')

    // 2. Pi evaluates Task 1 and accepts it
    const afterTask1 = await service.recordDecision(goal.id, goal.tasks[0].id, {
      verdict: 'accepted',
      reason: 'Types compiled cleanly and covered all requirements',
      nextAction: 'Proceed to Task 2',
    })

    assert.equal(afterTask1.tasks[0].status, 'accepted')
    assert.equal(afterTask1.tasks[0].decision?.verdict, 'accepted')
    assert.equal(afterTask1.tasks[1].status, 'running') // Automatically advanced!
    assert.equal(afterTask1.tasks[2].status, 'queued')

    // 3. Pi requests a redo on Task 2
    const afterRedo = await service.recordDecision(goal.id, goal.tasks[1].id, {
      verdict: 'redo',
      reason: 'Missing retry count tracking',
      nextAction: 'Fix and re-evaluate',
    })

    assert.equal(afterRedo.tasks[1].status, 'redo')
    assert.equal(afterRedo.tasks[1].retryCount, 1)

    // 4. Task 2 correction is accepted
    const afterTask2Accepted = await service.recordDecision(goal.id, goal.tasks[1].id, {
      verdict: 'accepted',
      reason: 'Correction verified and tests pass',
      nextAction: 'Proceed to Task 3',
    })

    assert.equal(afterTask2Accepted.tasks[1].status, 'accepted')
    assert.equal(afterTask2Accepted.tasks[2].status, 'running') // Advanced to Task 3!

    // 5. Task 3 accepted -> transitions goal to evaluating
    const afterTask3 = await service.recordDecision(goal.id, goal.tasks[2].id, {
      verdict: 'accepted',
      reason: 'Extension tools functional',
      nextAction: 'Evaluate overall goal',
    })

    assert.equal(afterTask3.tasks[2].status, 'accepted')
    assert.equal(afterTask3.status, 'evaluating')

    // 6. Final evaluation completes the goal
    const completedGoal = await service.evaluateGoal(
      goal.id,
      'All 3 tasks verified against goal. Architecture is sound.'
    )

    assert.equal(completedGoal.status, 'completed')
    assert.ok(completedGoal.completedAt)
    assert.equal(service.getActiveGoal(), undefined)

    // Verify snapshot
    const snapshot = await service.snapshot()
    assert.equal(snapshot.activeGoal, undefined)
    assert.equal(snapshot.history.length, 1)
    assert.equal(snapshot.history[0].id, goal.id)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
