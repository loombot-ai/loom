// THE GUARDED CLOCK, and it is one file because BOTH ENDS OF THE LINK NEED IT.
//
// `Reconnect` concludes liveness from TRAFFIC and from nothing else, which is the right rule - a socket whose
// peer vanished raises no error, ever - and it is only as good as the clock it is given. `Date.now()` is a
// number that moves BACKWARDS when NTP corrects it, and FORWARDS when a laptop or a phone wakes from sleep.
// Either one silently corrupts the rule: a step back makes real time stop, and a step forward is ninety
// seconds of silence that never happened, so a link that is perfectly alive is declared dead.
//
// So the raw clock is passed through this: a step backwards contributes NOTHING, and a step forward is capped
// at one heartbeat. Real time still counts, one tick at a time - which is the only way it ever should, because
// liveness is concluded from traffic and traffic is 1 Hz.
//
// WHY IT MOVED OUT OF `client.ts`: it was written there for the dial-out, and slice four's phone needs the
// same eight lines for exactly the same reason - a phone sleeps more than a laptop does. Two copies of a guard
// that is ABOUT the difference between wall-clock time and elapsed time is how the two ends drift apart.
export class GuardedClock {
  private readonly now: () => number;
  private readonly maxStepMs: number;
  private lastAt: number | null = null;
  private mono = 0;

  /** `maxStepMs` is how much of a forward jump may count: one heartbeat, so a wake is not three misses. */
  constructor(now: () => number, maxStepMs: number) {
    this.now = now;
    this.maxStepMs = maxStepMs;
  }

  /** The guarded monotonic time. Cheap and idempotent-ish: each call folds the real clock's step in. */
  read(): number {
    const at = this.now();
    const last = this.lastAt;
    this.lastAt = at;
    if (last === null) return this.mono;
    const step = at - last;
    if (step > 0) this.mono += Math.min(step, this.maxStepMs);
    return this.mono;
  }
}
