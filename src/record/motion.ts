import type { Point, Rect, Size } from '../types.ts';
import type { Random } from './random.ts';

/**
 * Settings that shape the duration of a cursor move.
 */
export interface MoveTiming {
  speed: number;
  minDuration: number;
  maxDuration: number;
}

/**
 * A cursor path: maps progress in [0, 1] to a point.
 */
export type CursorPath = (progress: number) => Point;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Duration of a cursor move in milliseconds (a Fitts-like log law). Zero below one pixel.
 */
export function moveDuration(distance: number, timing: MoveTiming): number {
  if (distance < 1) {
    return 0;
  }
  const base = (210 + 120 * Math.log2(1 + distance / 60)) / timing.speed;
  return clamp(base, timing.minDuration, timing.maxDuration);
}

/**
 * Position profile of a move: minimum jerk, time-warped so the peak speed comes at about 39%
 * of the move and the deceleration is longer than the acceleration, as in human reaching.
 */
export function moveEase(progress: number): number {
  const w = clamp(progress, 0, 1) ** 0.8;
  return w * w * w * (10 - 15 * w + 6 * w * w);
}

/**
 * Position profile of a drag: minimum jerk, time-warped so the start is gentle (peak speed
 * at about 56% of the move). A dragged element can then follow the cursor.
 */
export function dragEase(progress: number): number {
  const w = clamp(progress, 0, 1) ** 1.2;
  return w * w * w * (10 - 15 * w + 6 * w * w);
}

/**
 * Smooth acceleration and deceleration, for scrolling.
 */
export function easeInOutCubic(progress: number): number {
  const u = clamp(progress, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
}

function bezier(p0: Point, p1: Point, p2: Point, p3: Point, s: number): Point {
  const r = 1 - s;
  const a = r * r * r;
  const b = 3 * r * r * s;
  const c = 3 * r * s * s;
  const d = s * s * s;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/**
 * The area where a path stays: the viewport, from 0, or a box with its own top-left corner.
 */
export type Bounds = Size & Partial<Point>;

function inside(point: Point, bounds: Bounds): boolean {
  const { x = 0, y = 0 } = bounds;
  return (
    point.x >= x && point.y >= y && point.x <= x + bounds.width && point.y <= y + bounds.height
  );
}

function keepIn(point: Point, bounds: Bounds): Point {
  const { x = 0, y = 0 } = bounds;
  return {
    x: clamp(point.x, x, x + bounds.width),
    y: clamp(point.y, y, y + bounds.height),
  };
}

/**
 * A slightly curved path from `from` to `to`: a cubic Bezier whose control points are offset
 * perpendicular to the straight line by up to `curvature` times the distance. The bend
 * flips side when it would leave `bounds`. The path starts and ends exactly on the points.
 */
export function cursorPath(
  from: Point,
  to: Point,
  curvature: number,
  random: Random,
  bounds?: Bounds,
): CursorPath {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const sign = random() < 0.5 ? -1 : 1;
  const bend = curvature * distance * (0.2 + 0.4 * random());
  const k1 = bend * (0.8 + 0.4 * random());
  const k2 = bend * (0.8 + 0.4 * random());
  const f1 = 0.25 + 0.1 * random();
  const f2 = 0.65 + 0.1 * random();
  if (distance < 1) {
    return (s) => (s >= 1 ? { ...to } : { ...from });
  }
  const nx = -dy / distance;
  const ny = dx / distance;
  const controls = (side: number): [Point, Point] => [
    { x: from.x + dx * f1 + nx * k1 * side, y: from.y + dy * f1 + ny * k1 * side },
    { x: from.x + dx * f2 + nx * k2 * side, y: from.y + dy * f2 + ny * k2 * side },
  ];
  let [c1, c2] = controls(sign);
  if (bounds && !inside(bezier(from, c1, c2, to, 0.5), bounds)) {
    [c1, c2] = controls(-sign);
  }
  return (s) => {
    if (s <= 0) {
      return { ...from };
    }
    if (s >= 1) {
      return { ...to };
    }
    const p = bezier(from, c1, c2, to, s);
    return bounds ? keepIn(p, bounds) : p;
  };
}

/**
 * A human move goes past its target only when it is longer than this, in pixels.
 */
const OVERSHOOT_DISTANCE = 140;

function within(point: Point, bounds?: Bounds): Point {
  return bounds ? keepIn(point, bounds) : point;
}

/**
 * A cursor move as a hand makes it, for the `cursor.human` option. The path bends more
 * than `cursorPath` and wavers a little, and a long move can go past its target and come
 * back. `path` maps the time progress in [0, 1] to a point, with the easing inside. The
 * move takes `stretch` times the usual duration.
 */
export function humanMove(
  from: Point,
  to: Point,
  curvature: number,
  random: Random,
  bounds?: Bounds,
): { path: CursorPath; stretch: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) {
    return { path: (s) => (s >= 1 ? { ...to } : { ...from }), stretch: 1 };
  }
  const ux = dx / distance;
  const uy = dy / distance;
  const overshoot = distance > OVERSHOOT_DISTANCE && random() < 0.6;
  let aim = to;
  if (overshoot) {
    const past = clamp(distance * (0.03 + 0.05 * random()), 6, 26);
    const side = (random() * 2 - 1) * past * 0.6;
    aim = within({ x: to.x + ux * past - uy * side, y: to.y + uy * past + ux * side }, bounds);
  }
  const reach = cursorPath(from, aim, curvature * 1.5, random, bounds);
  const waver = Math.min(5, distance * 0.02) * (0.5 + random());
  const waves = 1 + 2 * random();
  const phase = 2 * Math.PI * random();
  // The time of the peak speed is not the same for each move.
  const warp = 0.85 + 0.3 * random();
  const split = overshoot ? 0.76 + 0.06 * random() : 1;
  const path = (progress: number): Point => {
    if (progress <= 0) {
      return { ...from };
    }
    if (progress >= 1) {
      return { ...to };
    }
    if (progress < split) {
      const s = moveEase((progress / split) ** warp);
      const point = reach(s);
      const offset = waver * Math.sin(Math.PI * s) * Math.sin(2 * Math.PI * waves * s + phase);
      return within({ x: point.x - uy * offset, y: point.y + ux * offset }, bounds);
    }
    const s = easeInOutCubic((progress - split) / (1 - split));
    return { x: aim.x + (to.x - aim.x) * s, y: aim.y + (to.y - aim.y) * s };
  };
  return { path, stretch: overshoot ? 1.22 : 1.08 };
}

/**
 * Largest radii of a circle gesture, in pixels: around a larger target, the circle is
 * inside it.
 */
const CIRCLE_MAX = { x: 150, y: 110 };

/**
 * Radius of a circle gesture for half of the size of its target: an ellipse must be
 * wider than a rectangle by the square root of 2 to go around its corners, and the hand
 * makes it a little wider.
 */
const CIRCLE_LOOSE = 1.56;

/**
 * A loose circle around `box`, as a hand draws it: an ellipse that leans a little, with a
 * radius that is not constant and that becomes smaller with each turn. Maps the time
 * progress in [0, 1] to a point. `duration` is its usual length in milliseconds.
 */
export function circlePath(
  box: Rect,
  turns: number,
  padding: number,
  random: Random,
  bounds?: Size,
): { path: CursorPath; duration: number } {
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const rx = Math.min((box.width / 2) * CIRCLE_LOOSE + padding, CIRCLE_MAX.x);
  const ry = Math.min((box.height / 2) * CIRCLE_LOOSE + padding, CIRCLE_MAX.y);
  const lean = (random() * 2 - 1) * 0.22;
  const start = 2 * Math.PI * random();
  const direction = random() < 0.5 ? -1 : 1;
  const phase = 2 * Math.PI * random();
  const path = (progress: number): Point => {
    const p = clamp(progress, 0, 1);
    // A slow start and a slow end, with a constant speed between them.
    const eased = p - Math.sin(2 * Math.PI * p) / (2 * Math.PI);
    const angle = start + direction * 2 * Math.PI * turns * eased;
    const scale = (1 + 0.07 * Math.sin(angle * 0.9 + phase)) * (1 - 0.08 * eased);
    const x = rx * scale * Math.cos(angle);
    const y = ry * scale * Math.sin(angle);
    return within(
      {
        x: center.x + x * Math.cos(lean) - y * Math.sin(lean),
        y: center.y + x * Math.sin(lean) + y * Math.cos(lean),
      },
      bounds,
    );
  };
  return { path, duration: clamp(turns * (520 + 2.2 * (rx + ry)), 700, 2600) };
}

/**
 * A line below `box` that the cursor follows from left to right, then back for each
 * more pass, a little shorter each time: the gesture that shows a line of text. Maps the
 * time progress in [0, 1] to a point. `duration` is its usual length in milliseconds.
 */
export function underlinePath(
  box: Rect,
  passes: number,
  random: Random,
  bounds?: Size,
): { path: CursorPath; duration: number } {
  const y = box.y + box.height + 5;
  const left = box.x + 2;
  const right = box.x + Math.max(box.width - 2, 12);
  const count = Math.max(1, Math.round(passes));
  const slope = (random() * 2 - 1) * 2;
  const phase = 2 * Math.PI * random();
  // The ends of each pass: a pass back stops before the start of the line.
  const stops = [left];
  for (let i = 0; i < count; i++) {
    stops.push(i % 2 === 0 ? right - i * 4 : left + (right - left) * 0.12 * i);
  }
  const path = (progress: number): Point => {
    const p = clamp(progress, 0, 1) * count;
    const pass = Math.min(count - 1, Math.floor(p));
    const s = moveEase(p - pass);
    const x = stops[pass] + (stops[pass + 1] - stops[pass]) * s;
    const along = (x - left) / Math.max(1, right - left);
    return within(
      { x, y: y + slope * along + 1.4 * Math.sin(3 * Math.PI * along + phase) },
      bounds,
    );
  };
  const width = right - left;
  return { path, duration: count * clamp(260 + 1.5 * width, 380, 1100) };
}

/**
 * Delay before typing the next character: the mean delay with random variation,
 * a bit longer after a space, punctuation or a new line.
 */
export function typingDelay(
  previous: string,
  delay: number,
  variance: number,
  random: Random,
): number {
  let ms = delay * (1 + clamp(variance, 0, 1) * (random() * 2 - 1));
  if (previous === '\n') {
    ms *= 2;
  } else if (/[.,;:!?]/.test(previous)) {
    ms *= 1.6;
  } else if (previous === ' ') {
    ms *= 1.25;
  }
  return Math.max(0, ms);
}

/**
 * Default duration of a smooth scroll over `distance` pixels.
 */
export function scrollDuration(distance: number): number {
  return clamp(300 + distance * 0.6, 400, 900);
}
