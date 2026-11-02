import assert from 'node:assert/strict'
import { test } from 'node:test'
import dashboardWorkers from '../extensions/dashboard-workers.js'

test('dashboardWorkers registers worker delegation, continuation, and status tools when token is present', () => {
  process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN = 'mock-token'
  const tools: Array<{ name: string; label: string; description: string }> = []
  const mockPi = {
    registerTool(tool: any) {
      tools.push(tool)
    },
  }

  dashboardWorkers(mockPi as any)

  assert.equal(tools.length, 7)
  assert.equal(tools[0].name, 'dashboard_delegate_worker')
  assert.ok(tools[0].parameters.properties.model)
  assert.ok(tools[0].parameters.properties.thinkingLevel)
  assert.equal(tools[1].name, 'dashboard_continue_worker_task')
  assert.equal(tools[2].name, 'dashboard_get_worker_task')
  assert.equal(tools[3].name, 'dashboard_publish_plan')
  assert.equal(tools[4].name, 'dashboard_get_plan')
  assert.equal(tools[5].name, 'dashboard_evaluate_plan_step')
  assert.equal(tools[6].name, 'dashboard_amend_plan')
})

test('dashboardWorkers does nothing when token is empty', () => {
  process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN = ''
  const tools: any[] = []
  const mockPi = {
    registerTool(tool: any) {
      tools.push(tool)
    },
  }

  dashboardWorkers(mockPi as any)

  assert.equal(tools.length, 0)
})
