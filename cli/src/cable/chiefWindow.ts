// Keep roster bursts from filling the USB path while the Pro lays out the previous page.
// An old board opts out. A lost receipt can delay a transfer but cannot deadlock recovery.
export class ChiefWindow {
  private bytes = 0
  private seq = 0
  private tail = Promise.resolve()
  private pending?: { receipt: number; release: () => void }
  private closed = false
  constructor(private readonly timeout: () => void) {}
  reserve(size: number) {
    this.bytes += size
    // Leave room in the frame for the optional receipt.
    if (this.bytes < 2048 || size > 8100) return 0
    this.bytes = 0
    return (this.seq = (this.seq % 0x7ffffffe) + 1)
  }
  ack(id: unknown) {
    if (this.pending && this.pending.receipt === id) this.pending.release()
  }
  close() {
    this.closed = true
    this.pending?.release()
  }
  send(receipt: number, write: () => Promise<void>) {
    const next = this.tail.then(async () => {
      if (this.closed) return
      if (!receipt) return write()
      let wake!: () => void
      const received = new Promise<void>((resolve) => {
        wake = resolve
      })
      this.pending = { receipt, release: wake }
      const timer = setTimeout(() => {
        this.timeout()
        wake()
      }, 160)
      timer.unref?.()
      try {
        await write()
        await received
      } finally {
        clearTimeout(timer)
        this.pending = undefined
      }
    })
    this.tail = next.catch(() => {})
    return next
  }
}
