const routine = ['result', 'pace', 'budget']
const quietAfter = 2

export class ChiefAttention {
  private readonly scores = new Map<string, number>()

  constructor(saved?: unknown) {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return
    for (const kind of routine) {
      const score = Object.getOwnPropertyDescriptor(saved, kind)?.value
      if (Number.isInteger(score) && score > 0 && score <= quietAfter) this.scores.set(kind, score)
    }
  }

  record(kind: string, action: 'later' | 'engage'): void {
    if (!routine.includes(kind)) return
    if (action === 'engage') this.scores.delete(kind)
    else if (action === 'later') this.scores.set(kind, Math.min(quietAfter, (this.scores.get(kind) ?? 0) + 1))
  }

  quiet(kind: string): boolean {
    return this.scores.get(kind) === quietAfter
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.scores)
  }

  clear(): void {
    this.scores.clear()
  }
}
