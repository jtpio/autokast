import type { EasingName } from '../types.ts';

export type EasingFunction = (t: number) => number;

/**
 * The default camera curve: the integral of a skewed bell-shaped velocity t^3 (1 - t)^4.
 * It has no linear middle, a quick but soft start and a long, soft landing.
 */
function smooth(t: number): number {
  const t2 = t * t;
  const t4 = t2 * t2;
  return t4 * (70 - 224 * t + 280 * t2 - 160 * t2 * t + 35 * t4);
}

/**
 * A damped spring released at rest toward 1, settled within the move: a Hermite term
 * removes what is left of its distance and velocity at t = 1. `zeta` < 1 overshoots.
 */
function spring(zeta: number, omega: number): EasingFunction {
  let x: EasingFunction;
  let v: EasingFunction;
  if (zeta < 1) {
    const a = zeta * omega;
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    x = (t) => 1 - Math.exp(-a * t) * (Math.cos(wd * t) + (a / wd) * Math.sin(wd * t));
    v = (t) => ((omega * omega) / wd) * Math.exp(-a * t) * Math.sin(wd * t);
  } else {
    x = (t) => 1 - (1 + omega * t) * Math.exp(-omega * t);
    v = (t) => omega * omega * t * Math.exp(-omega * t);
  }
  const rest = 1 - x(1);
  const speed = v(1);
  return (t) => x(t) + rest * t * t * (3 - 2 * t) - speed * t * t * (t - 1);
}

const SPRING_DAMPING = 0.65;

const EASINGS: Record<EasingName, EasingFunction> = {
  linear: (t) => t,
  easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  easeInOutQuart: (t) => (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2),
  easeInOutQuint: (t) => (t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2),
  easeOutCubic: (t) => 1 - (1 - t) ** 3,
  easeOutQuart: (t) => 1 - (1 - t) ** 4,
  easeOutExpo: (t) => (t >= 1 ? 1 : (1 - 2 ** (-10 * t)) / (1 - 2 ** -10)),
  smooth,
  /**
   * About 7% past the target at mid-move, then back. One full period in the move puts
   * the end on a turning point, so it stops with no velocity.
   */
  spring: spring(SPRING_DAMPING, (2 * Math.PI) / Math.sqrt(1 - SPRING_DAMPING ** 2)),
  snappy: spring(1, 8),
  gentle: (t) => (1 - Math.cos(Math.PI * t)) / 2,
};

/**
 * Curves that go past the target before they settle, each with the curve without
 * overshoot that the camera blends in where the view has no room to overshoot.
 */
export const OVERSHOOT: Partial<Record<EasingName, EasingName>> = { spring: 'snappy' };

export const EASING_NAMES = Object.keys(EASINGS) as EasingName[];

/**
 * Returns the easing function for a name. The result clamps its input to [0, 1].
 */
export function easing(name: EasingName | undefined): EasingFunction {
  const fn = (name && EASINGS[name]) || smooth;
  return (t) => (t <= 0 ? 0 : t >= 1 ? 1 : fn(t));
}

/**
 * Cubic Hermite smoothstep, clamped.
 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
