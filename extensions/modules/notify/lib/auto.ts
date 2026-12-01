// auto-notifier — lifecycle-driven desktop pings (opt-in via notify.onQuestion
// / notify.onComplete).
//
// Pure state machine, no pi types: the module feeds it events and timers, the
// notifier backend is injected. Keeping it a class (not a bag of closures) is
// what lets the tests drive fake time deterministically.
//
// The two signals are deliberately coarse and CONTENT-FREE: a blocking prompt
// produces "Pi needs input", a finished run "Pi finished". Prompt titles, tool
// text, paths and transcript content never leave the process — a desktop
// banner is visible to anyone at the screen.
//
// Guard rails (each one is a published failure mode of naive notifiers):
//   - a 2 s delay before the input ping: switching windows or pressing Enter
//     is not "the user is away"
//   - idle command dialogs are ignored: /config and /diff are the USER working,
//     not the agent waiting on them
//   - completion only after a long run and a 1 s grace window, cancelled if a
//     new run starts (retries, queued follow-ups, goal continuations are one
//     piece of work, not three)
//   - off the lifecycle barrier: notify() can never delay a turn
//   - one ping per kind per 10 s (a prompt storm must not become a banner storm)

export const QUESTION_DELAY_MS = 2_000;
export const COMPLETE_MIN_RUN_MS = 15_000;
export const COMPLETE_GRACE_MS = 1_000;
export const RATE_LIMIT_MS = 10_000;

export type NotifyKind = "question" | "complete";

export interface AutoNotifyHooks {
  /** Delivery seam — resolves regardless; failures must never surface. */
  send(message: string): void;
  /** Injectable clock/timers (tests drive fake time). */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AutoNotifyOptions {
  hooks: AutoNotifyHooks;
  /** Read at each decision (never cached — a /config save is live). */
  enabled(kind: NotifyKind): boolean;
}

/** Messages are static by contract: no variables, no content. */
export const MESSAGES: Record<NotifyKind, string> = {
  question: "Pi needs input",
  complete: "Pi finished",
};

export class AutoNotifier {
  private readonly hooks: AutoNotifyHooks;
  private readonly opts: AutoNotifyOptions;
  /** A run is in flight (between agent_start and agent_settled). */
  private running = false;
  private runStartedAt = 0;
  private promptActive = false;
  private questionTimer: unknown;
  private completeTimer: unknown;
  /** Last delivery per kind, for the 10 s rate limit. */
  private readonly lastSent = new Map<NotifyKind, number>();

  constructor(opts: AutoNotifyOptions) {
    this.hooks = opts.hooks;
    this.opts = opts;
  }

  /** agent_start: work began (also cancels a pending completion grace). */
  onRunStart(): void {
    this.running = true;
    this.runStartedAt = this.hooks.now();
    this.cancelComplete();
  }

  /** agent_settled: the run ended. `aborted`/`failed` runs never ping. */
  onRunSettled(settled: { aborted?: boolean; failed?: boolean }): void {
    const longEnough = this.hooks.now() - this.runStartedAt >= COMPLETE_MIN_RUN_MS;
    const worthTelling = longEnough && !settled.aborted && !settled.failed;
    this.running = false;
    this.cancelQuestion();
    if (!worthTelling || !this.opts.enabled("complete")) return;
    // Grace window: a retry / queued follow-up / goal continuation starts a new
    // run within a second and turns this into one piece of work.
    this.cancelComplete();
    this.completeTimer = this.hooks.setTimeout(() => {
      this.completeTimer = undefined;
      if (this.running) return;
      this.deliver("complete");
    }, COMPLETE_GRACE_MS);
  }

  /**
   * ui_prompt_start. `interactive` is the host-TUI gate and `idleDialog` marks
   * a command dialog (/config, /diff, /rewind) the user opened on purpose —
   * both suppress the ping, which only makes sense for an agent blocked
   * mid-work.
   */
  onPromptStart(opts: { activeRun: boolean; interactive: boolean; idleDialog: boolean; kind?: string }): void {
    this.cancelQuestion();
    if (!opts.interactive || opts.idleDialog || !opts.activeRun) return;
    // `custom` is the extension overlay kind — /config, /diff, /rewind and the
    // /agent picker all land here.
    if (opts.kind === "custom") return;
    this.promptActive = true;
    this.questionTimer = this.hooks.setTimeout(() => {
      this.questionTimer = undefined;
      if (!this.promptActive || !this.running) return;
      if (!this.opts.enabled("question")) return;
      this.deliver("question");
    }, QUESTION_DELAY_MS);
  }

  /** ui_prompt_end: the user answered (or the prompt was cancelled). */
  onPromptEnd(): void {
    this.promptActive = false;
    this.cancelQuestion();
  }

  /** Session shutdown/switch: drop every timer and every pending state. */
  reset(): void {
    this.cancelQuestion();
    this.cancelComplete();
    this.running = false;
    this.promptActive = false;
    this.lastSent.clear();
  }

  /** True while a completion grace timer is pending (test/status hook). */
  hasPendingCompletion(): boolean {
    return this.completeTimer !== undefined;
  }

  private deliver(kind: NotifyKind): void {
    const now = this.hooks.now();
    const last = this.lastSent.get(kind);
    if (last !== undefined && now - last < RATE_LIMIT_MS) return;
    this.lastSent.set(kind, now);
    try {
      this.hooks.send(MESSAGES[kind]);
    } catch {
      /* a notification failure must never reach the session */
    }
  }

  private cancelQuestion(): void {
    if (this.questionTimer !== undefined) {
      this.hooks.clearTimeout(this.questionTimer);
      this.questionTimer = undefined;
    }
  }

  private cancelComplete(): void {
    if (this.completeTimer !== undefined) {
      this.hooks.clearTimeout(this.completeTimer);
      this.completeTimer = undefined;
    }
  }
}
