// Keeps the gate's history current while the governance view is open: the source's recorded history once, then a
// forward block scan from the round the page opened at (event-only calls never show in /versions), and a
// "scan range" action for older periods. Lives in the lazily loaded history chunk.
import { status } from '../chain'
import { cfg } from '../config'
import { type Abi, derive, type Model, releaseAbi } from './history'
import { type ChainSource, type GateCall, pickSource } from './source'

export interface HistoryState {
  source: ChainSource['name'] | null
  model: Model | null
  /** Rounds covered by the forward scan and scan-range actions. */
  scanned: { from: number; to: number }[]
  /** The newest round the forward scan has read. */
  head: number
  progress: { done: number; total: number } | null
  error: string | null
}

const STEP = 40

export class LiveHistory {
  private calls: GateCall[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private busy = false
  private stopped = false
  state: HistoryState = { source: null, model: null, scanned: [], head: 0, progress: null, error: null }

  constructor(
    private readonly onChange: (s: HistoryState) => void,
    private readonly abi: Abi = releaseAbi(),
    private source: ChainSource | null = null,
    private readonly appId = cfg.appId,
  ) {}

  private set(patch: Partial<HistoryState>) {
    this.state = { ...this.state, ...patch }
    this.onChange(this.state)
  }

  private add(calls: GateCall[]) {
    this.calls.push(...calls)
    this.set({ model: derive(this.calls, this.abi) })
  }

  private covered(from: number, to: number) {
    this.set({ scanned: [...this.state.scanned, { from, to }] })
  }

  async start(openedAt: number, intervalMs = 15_000): Promise<void> {
    try {
      this.source ??= await pickSource(this.appId)
      this.set({ source: this.source.name, head: openedAt })
      this.add(await this.source.history())
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : String(e) })
      return
    }
    if (!this.stopped) this.timer = setInterval(() => void this.forward(), intervalMs)
  }

  /** Reads the blocks after the last one scanned, at most STEP per tick. */
  async forward(): Promise<void> {
    if (this.busy || !this.source) return
    this.busy = true
    try {
      const last = (await status())['last-round']
      // The indexer may trail algod by a few rounds: overlap (calls are deduplicated by transaction id).
      const from = this.state.head + 1 - (this.source.name === 'indexer' ? 10 : 0)
      const to = Math.min(last, from + STEP - 1)
      if (to >= from) {
        this.add(await this.source.scan(from, to))
        this.covered(from, to)
        this.set({ head: to, error: null })
      }
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : String(e) })
    } finally {
      this.busy = false
    }
  }

  /** Scans an older range block by block (time travel) or by one filtered query (indexer). */
  async scanRange(from: number, to: number): Promise<void> {
    if (!this.source || to < from) return
    try {
      this.set({ progress: { done: 0, total: to - from + 1 } })
      const calls = await this.source.scan(from, to, (done, total) => this.set({ progress: { done, total } }))
      this.add(calls)
      this.covered(from, to)
      this.set({ progress: null })
    } catch (e) {
      this.set({ progress: null, error: e instanceof Error ? e.message : String(e) })
    }
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
