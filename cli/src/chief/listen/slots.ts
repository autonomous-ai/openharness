/** So many at once, and of those that wait the one with the highest [rank] first. */
export class Slots {
  private busy = 0
  private readonly waiting: Array<{ rank: number; go: () => void }> = []

  constructor(private readonly most: number) {}

  async run<T>(rank: number, task: () => Promise<T>): Promise<T> {
    if (this.busy < this.most) this.busy++
    else await new Promise<void>((go) => {
      const before = this.waiting.findIndex((one) => one.rank < rank)
      this.waiting.splice(before < 0 ? this.waiting.length : before, 0, { rank, go })
    })
    // The place goes from one to the next, so nobody comes between.
    try { return await task() } finally {
      const next = this.waiting.shift()
      if (next) next.go()
      else this.busy--
    }
  }
}
