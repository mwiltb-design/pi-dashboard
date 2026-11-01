export type WorkerRoleId = 'planner' | 'coder' | 'engineer' | 'scout' | 'reviewer' | 'scribe' | 'jev'
export type WorkerProviderId = 'antigravity-cli' | 'codex-cli' | 'claude-cli' | 'sub-pi'
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export interface WorkerRoleConfig {
  roleId: WorkerRoleId
  name: string
  icon: string
  description: string
  mode: 'research' | 'review' | 'implement'
  providerId: WorkerProviderId
  model: string
  thinkingLevel: ReasoningEffort
}

export interface ModelDescriptor {
  id: string
  name: string
  recommended?: boolean
  reasoningSupported?: boolean
  custom?: boolean
}

export interface ProviderModelCatalog {
  providerId: WorkerProviderId
  providerName: string
  models: ModelDescriptor[]
}

export interface WorkerRosterSnapshot {
  roles: WorkerRoleConfig[]
  catalog: ProviderModelCatalog[]
  lastScannedAt: string
}
