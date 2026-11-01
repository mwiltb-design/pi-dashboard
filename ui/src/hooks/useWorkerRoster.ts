import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../api'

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

export function useWorkerRoster() {
  const [snapshot, setSnapshot] = useState<WorkerRosterSnapshot | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [scanning, setScanning] = useState<boolean>(false)
  const [saving, setSaving] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const fetchRoster = useCallback(async () => {
    try {
      setLoading(true)
      const res = await apiFetch('/api/worker-roster')
      if (res.ok) {
        const data = (await res.json()) as WorkerRosterSnapshot
        setSnapshot(data)
        setError(null)
      } else {
        setError(`Failed to load worker roster: HTTP ${res.status}`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to worker roster service')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchRoster()
  }, [fetchRoster])

  const saveRoles = useCallback(async (roles: WorkerRoleConfig[]) => {
    try {
      setSaving(true)
      const res = await apiFetch('/api/worker-roster', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roles }),
      })
      if (res.ok) {
        const data = (await res.json()) as WorkerRosterSnapshot
        setSnapshot(data)
        setSuccessMessage('Worker roster saved successfully')
        setTimeout(() => setSuccessMessage(null), 3000)
        return true
      }
      setError('Failed to save worker roster')
      return false
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error saving worker roster')
      return false
    } finally {
      setSaving(false)
    }
  }, [])

  const scanModels = useCallback(async () => {
    try {
      setScanning(true)
      const res = await apiFetch('/api/worker-roster/scan', { method: 'POST' })
      if (res.ok) {
        const data = (await res.json()) as WorkerRosterSnapshot
        setSnapshot(data)
        setSuccessMessage('Model catalog scanned and updated with Pi')
        setTimeout(() => setSuccessMessage(null), 3500)
        return true
      }
      setError('Model scan failed')
      return false
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error scanning models with Pi')
      return false
    } finally {
      setScanning(false)
    }
  }, [])

  const addCustomModel = useCallback(async (providerId: WorkerProviderId, modelId: string, modelName?: string) => {
    try {
      setSaving(true)
      const res = await apiFetch('/api/worker-roster/custom-model', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerId, modelId, modelName }),
      })
      if (res.ok) {
        const data = (await res.json()) as { snapshot: WorkerRosterSnapshot }
        if (data.snapshot) setSnapshot(data.snapshot)
        setSuccessMessage(`Custom model "${modelId}" added to catalog`)
        setTimeout(() => setSuccessMessage(null), 3000)
        return true
      }
      setError('Failed to add custom model')
      return false
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error adding custom model')
      return false
    } finally {
      setSaving(false)
    }
  }, [])

  const resetDefaults = useCallback(async () => {
    try {
      setSaving(true)
      const res = await apiFetch('/api/worker-roster/reset', { method: 'POST' })
      if (res.ok) {
        const data = (await res.json()) as WorkerRosterSnapshot
        setSnapshot(data)
        setSuccessMessage('Worker roster reset to recommended defaults')
        setTimeout(() => setSuccessMessage(null), 3000)
        return true
      }
      setError('Failed to reset roster')
      return false
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error resetting roster')
      return false
    } finally {
      setSaving(false)
    }
  }, [])

  return {
    snapshot,
    loading,
    scanning,
    saving,
    error,
    successMessage,
    fetchRoster,
    saveRoles,
    scanModels,
    addCustomModel,
    resetDefaults,
  }
}
