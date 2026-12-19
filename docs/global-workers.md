# Global worker models and the Multistep Board

## Set up workers

1. Open **Workers → Provider readiness**. Enable the providers you use and sign in to their CLIs. Claude CLI starts disabled.
2. In **System → Global worker models**, select **Refresh and validate**. This checks Pi’s available models, the Codex cache, and the Antigravity model list without running inference. Claude CLI uses model aliases whose availability depends on your subscription.
3. Choose one Sub-Pi workhorse and Standard and Advanced models for each enabled CLI. Select **Save globally**. Your primary Pi model stays independent.

Foci stores selections in `~/.pi-dashboard/workers/models.json`. A new run uses the settings in effect when it starts, including work waiting in the queue. Running tasks keep their original settings. Refresh after switching accounts. If a provider returns an empty catalog, its slots are unavailable until a successful refresh.

## Choose how Pi delegates

Mark each enabled provider **Preferred**, **Neutral**, or **Reserve**. Pi favors Sub-Pi for everyday coding and Antigravity for web searches. Local research can stay with a local worker. To choose a specific provider and tier for one pending step, expand the objective on the board and change **Worker**.

Pi handles trivial work directly. Moderate, Complex, and escalated tasks use a project board. Each objective identifies the task type, instructions, and acceptance criteria. Pi can revise unfinished work while keeping accepted steps.

Only Complex work requires cross-family review. Gemini via Antigravity reviews GPT work. GPT via Pi, Sub-Pi, or Codex can review Gemini work. If no eligible reviewer is available, the review stays pending.

## Continue a task

| Sub-Pi workload | Default turns |
| --- | ---: |
| Routine | 15 |
| Moderate | 30 |
| Complex | 60 |
| Escalated troubleshooting | 90 |

Pi can set a limit from 1 to 90 using `bounds.turnLimit` for a new delegation or `turnLimit` for a continuation. After a turn-limit failure, continuing the task increases the allowance up to 90 unless Pi specifies a limit. Foci never retries automatically. Time and output limits apply separately.

Expand a failed step to see the error and open the linked worker task. Check partial work before continuing, especially after a restart. **Awaiting Pi** means the worker finished and Pi still needs to verify the result.
