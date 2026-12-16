import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../api'

export type WorkerProviderId = 'antigravity-cli' | 'codex-cli' | 'claude-cli' | 'sub-pi'
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export type TaskType = 'research' | 'plan' | 'implement' | 'review'
export type Preference = 'preferred' | 'neutral' | 'reserve'
export type Preferences = Record<WorkerProviderId, Preference>
export type Family = 'GPT' | 'Gemini' | 'Claude'

export interface ModelDescriptor {
  id: string
  name: string
  recommended?: boolean
  reasoningSupported?: boolean
  efforts?: string[]
}

export interface ProviderModelCatalog {
  providerId: WorkerProviderId
  providerName: string
  models: ModelDescriptor[]
}

export interface WorkerRosterSnapshot {
  slots: WorkerSlot[]
  preferences: Preferences
  enabled?: Record<string, boolean>
  catalog: ProviderModelCatalog[]
  lastScannedAt: string
}

export interface WorkerSlot {
  providerId: WorkerProviderId
  tier: 'standard' | 'advanced'
  model: string
  thinkingLevel: ReasoningEffort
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

  const saveSlots = useCallback(async (slots: WorkerSlot[], preferences: Preferences) => {
    try {
      setError(null)
      setSaving(true)
      const res = await apiFetch('/api/worker-roster', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slots, preferences }),
      })
      if (res.ok) {
        const data = (await res.json()) as WorkerRosterSnapshot
        setSnapshot(data)
        setSuccessMessage('Saved globally for every project')
        setTimeout(() => setSuccessMessage(null), 3000)
        return true
      }
      setError((await res.json()).error || 'Unable to save worker models')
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
      setError(null)
      setScanning(true)
      const res = await apiFetch('/api/worker-roster/scan', { method: 'POST' })
      if (res.ok) {
        const data = (await res.json()) as WorkerRosterSnapshot
        setSnapshot(data)
        setSuccessMessage('Catalog refreshed. Check each provider below.')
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


  return { snapshot, loading, scanning, saving, error, successMessage, scanModels, saveSlots }
}
