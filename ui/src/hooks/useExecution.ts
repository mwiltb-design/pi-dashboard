import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../api'
import type {
  ExecutionGoal,
  ExecutionSnapshot,
} from '../types'

export function useExecution() {
  const [snapshot, setSnapshot] = useState<ExecutionSnapshot>({ history: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()

  const refresh = useCallback(async () => {
    try {
      const response = await apiFetch('/api/execution')
      if (response.ok) {
        const data = (await response.json()) as ExecutionSnapshot
        setSnapshot(data)
        setError(undefined)
      } else {
        setError(`Failed to fetch execution state (${response.status})`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error fetching execution state')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const interval = setInterval(() => {
      void refresh()
    }, 3000)
    return () => clearInterval(interval)
  }, [refresh])

  const startGoal = useCallback(async (params: {
    title: string
    description: string
    tasks: Array<{ title: string; objective: string; providerId?: string; mode?: 'research' | 'review' | 'implement'; dependencies?: string[] }>
  }): Promise<ExecutionGoal> => {
    const res = await apiFetch('/api/execution/goal', {
      method: 'POST',
      body: JSON.stringify(params),
    })
    if (!res.ok) throw new Error(`Failed to start goal (${res.status})`)
    const goal = (await res.json()) as ExecutionGoal
    await refresh()
    return goal
  }, [refresh])

  const recordDecision = useCallback(async (
    goalId: string,
    taskId: string,
    decision: { verdict: 'accepted' | 'redo' | 'blocked'; reason: string; nextAction: string }
  ): Promise<ExecutionGoal> => {
    const res = await apiFetch('/api/execution/decision', {
      method: 'POST',
      body: JSON.stringify({ goalId, taskId, decision }),
    })
    if (!res.ok) throw new Error(`Failed to record decision (${res.status})`)
    const goal = (await res.json()) as ExecutionGoal
    await refresh()
    return goal
  }, [refresh])

  const pauseGoal = useCallback(async (goalId: string): Promise<ExecutionGoal> => {
    const res = await apiFetch('/api/execution/pause', {
      method: 'POST',
      body: JSON.stringify({ goalId }),
    })
    if (!res.ok) throw new Error(`Failed to pause goal (${res.status})`)
    const goal = (await res.json()) as ExecutionGoal
    await refresh()
    return goal
  }, [refresh])

  const resumeGoal = useCallback(async (goalId: string): Promise<ExecutionGoal> => {
    const res = await apiFetch('/api/execution/resume', {
      method: 'POST',
      body: JSON.stringify({ goalId }),
    })
    if (!res.ok) throw new Error(`Failed to resume goal (${res.status})`)
    const goal = (await res.json()) as ExecutionGoal
    await refresh()
    return goal
  }, [refresh])

  const evaluateGoal = useCallback(async (goalId: string, evaluation: string): Promise<ExecutionGoal> => {
    const res = await apiFetch('/api/execution/evaluate', {
      method: 'POST',
      body: JSON.stringify({ goalId, evaluation }),
    })
    if (!res.ok) throw new Error(`Failed to evaluate goal (${res.status})`)
    const goal = (await res.json()) as ExecutionGoal
    await refresh()
    return goal
  }, [refresh])

  const revisePlan = useCallback(async (
    goalId: string,
    tasks: Array<{ title: string; objective: string; providerId?: string; mode?: 'research' | 'review' | 'implement'; dependencies?: string[] }>
  ): Promise<ExecutionGoal> => {
    const res = await apiFetch('/api/execution/revise', {
      method: 'POST',
      body: JSON.stringify({ goalId, tasks }),
    })
    if (!res.ok) throw new Error(`Failed to revise plan (${res.status})`)
    const goal = (await res.json()) as ExecutionGoal
    await refresh()
    return goal
  }, [refresh])

  return {
    activeGoal: snapshot.activeGoal,
    history: snapshot.history,
    loading,
    error,
    refresh,
    startGoal,
    recordDecision,
    pauseGoal,
    resumeGoal,
    evaluateGoal,
    revisePlan,
  }
}
