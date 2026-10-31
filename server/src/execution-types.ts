export type ExecutionGoalStatus = 'planning' | 'executing' | 'evaluating' | 'completed' | 'blocked' | 'paused'
export type ExecutionTaskStatus = 'queued' | 'running' | 'checking' | 'accepted' | 'redo' | 'blocked'

export interface ExecutionDecision {
  verdict: 'accepted' | 'redo' | 'blocked' | 'accept' | 'reject' | 'revise'
  reason: string
  nextAction: string
  evaluatedAt: string
}

export interface ExecutionCheck {
  command?: string
  summary: string
  passed: boolean
}

export interface ExecutionTask {
  id: string
  seq: number
  title: string
  objective: string
  dependencies: string[]
  status: ExecutionTaskStatus
  providerId: string
  mode: 'research' | 'review' | 'implement'
  workerTaskId?: string
  workerRunId?: string
  workerSessionId?: string
  command?: string
  result?: string
  checks: ExecutionCheck[]
  changedFiles: Array<{ path: string; state: string }>
  decision?: ExecutionDecision
  retryCount: number
  startedAt?: string
  finishedAt?: string
}

export interface ExecutionGoal {
  id: string
  title: string
  description: string
  status: ExecutionGoalStatus
  progress: string
  tasks: ExecutionTask[]
  createdAt: string
  updatedAt: string
  completedAt?: string
  overallEvaluation?: string
}

export interface ExecutionSnapshot {
  activeGoal?: ExecutionGoal
  history: ExecutionGoal[]
}
