/**
 * How Dock Labs' glass moves (crates/muelle-core/src/spring.rs and `moves` in
 * apps/bar/src/glass.rs). Plain numbers and no DOM, so `npm test` can run it.
 */
export class Spring {
  velocity = 0
  target: number

  /** `omega` is the speed in rad/s; a move takes about 6 / omega seconds. */
  constructor(
    public value: number,
    private omega: number,
  ) {
    this.target = value
  }

  get settled() {
    return this.value === this.target && this.velocity === 0
  }

  /** At rest at `value`, at once. */
  rest(value: number) {
    this.value = this.target = value
    this.velocity = 0
  }

  /** Critically damped, solved exactly: never past the target, steady at any frame time. */
  step(dt: number) {
    const distance = this.value - this.target
    const c = this.velocity + this.omega * distance
    const decay = Math.exp(-this.omega * dt)
    this.velocity = (c - this.omega * (distance + c * dt)) * decay
    this.arrive((distance + c * dt) * decay)
  }

  /** As `step`, but loose: it swings past the target a few times, as jelly does. */
  wobble(dt: number) {
    const damping = 0.35
    const distance = this.value - this.target
    const slow = damping * this.omega
    const fast = this.omega * Math.sqrt(1 - damping * damping)
    const swing = (this.velocity + slow * distance) / fast
    const [sin, cos] = [Math.sin(fast * dt), Math.cos(fast * dt)]
    const decay = Math.exp(-slow * dt)
    this.velocity = decay * ((swing * fast - slow * distance) * cos - (distance * fast + slow * swing) * sin)
    this.arrive(decay * (distance * cos + swing * sin))
  }

  private arrive(next: number) {
    this.value = this.target + next
    if (Math.abs(next) < 0.001 && Math.abs(this.velocity) < 0.01) this.rest(this.target)
  }
}

/** How long each short move of the glass lasts, in seconds. All are at rest once it is over. */
export const RIPPLE = 0.75
export const SPLASH = 0.9
export const SWEEP = 0.85
export const RUN = 0.45

export function smooth(from: number, to: number, x: number) {
  const t = Math.min(Math.max((x - from) / (to - from), 0), 1)
  return t * t * (3 - 2 * t)
}

/** A ring running out from a press: its radius in DIP, and its strength. */
export function ripple(t: number): [radius: number, strength: number] {
  return [12 + 640 * t, Math.max(1 - t / RIPPLE, 0) ** 2]
}

/** The glass gives way, then springs back. */
export function splash(t: number) {
  return -1.7 * Math.sin((t / 0.5) * Math.PI * 2) * Math.exp(-4.5 * t) * (1 - smooth(0.6 * SPLASH, SPLASH, t))
}

/** A drop running through the glass: how far along it is, and how high. */
export function run(t: number): [along: number, height: number] {
  const p = Math.min(Math.max(t / RUN, 0), 1)
  return [smooth(0, 1, p), Math.sin(p * Math.PI)]
}

/** The places something was at during the last `late` ms. It was at each until it was at the next one. */
export function lately<T extends { at: number }>(way: T[], now: number, late: number): T[] {
  return way.filter((_, i) => i === way.length - 1 || now - way[i + 1].at < late)
}
