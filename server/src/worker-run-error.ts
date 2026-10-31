export class WorkerRunError extends Error {
  constructor(
    message: string,
    readonly partialResult?: string,
    readonly resultTruncated = false,
    readonly exitCode?: number | null,
    readonly signal?: NodeJS.Signals | null,
  ) {
    super(message)
    this.name = 'WorkerRunError'
  }
}
