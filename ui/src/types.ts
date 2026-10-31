export type ViewId =
  | 'chat'
  | 'files'
  | 'terminal'
  | 'sessions'
  | 'skills'
  | 'workers'
  | 'execution'
  | 'previewer'
  | 'settings'

export interface NavigationItem {
  id: ViewId
  label: string
  icon: string
  mobilePriority?: boolean
}

export interface PluginSummary {
  id: string
  name: string
  version: string
  dashboardVersion?: string
  description: string
  icon: string
  enabled: boolean
  frontendUrl: string
  permissions: string[]
  source: 'bundled' | 'repository'
  removable: boolean
  repository?: string
  commit?: string
  digest?: string
  rollbackAvailable: boolean
  backend: boolean
  runtimeStatus?: 'not-applicable' | 'disabled' | 'healthy' | 'unavailable' | 'version-mismatch'
  storageBytes?: number
  agentTools: Array<{ name: string; label: string; description: string; access: 'read' | 'write'; parameterNames: string[] }>
  agentSkills: Array<{ name: string; description: string; access?: 'read' | 'write' }>
  agentAccess: { read: boolean; write: boolean }
}

export interface PluginReview {
  reviewId: string
  digest: string
  repository: string
  commit: string
  plugin: Pick<PluginSummary, 'id' | 'name' | 'version' | 'dashboardVersion' | 'description' | 'icon' | 'permissions'>
  files: Array<{ path: string; size: number }>
  totalBytes: number
  expiresAt: string
  operation: 'install' | 'upgrade'
  currentVersion?: string
}

export interface ViewMeta {
  section: string
  title: string
  eyebrow: string
}

export type ExecutionGoalStatus = 'planning' | 'executing' | 'evaluating' | 'completed' | 'blocked' | 'paused'
export type ExecutionTaskStatus = 'queued' | 'running' | 'checking' | 'accepted' | 'redo' | 'blocked'

export interface ExecutionDecision {
  verdict: 'accepted' | 'redo' | 'blocked'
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

