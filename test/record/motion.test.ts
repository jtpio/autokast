import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  circlePath,
  cursorPath,
  easeInOutCubic,
  humanMove,
  moveDuration,
  moveEase,
  scrollDuration,
  typingDelay,
  underlinePath,
} from '../../src/record/motion.ts';
import { createRandom } from '../../src/record/random.ts';

const timing = { speed: 1, minDuration: 220, maxDuration: 1000 };

describe('moveDuration', () => {
  it('does not wait for a near-zero distance', () => {
    assert.equal(moveDuration(0, timing), 0);
    assert.equal(moveDuration(0.9, timing), 0);
  });

  it('grows with the distance, inside the limits', () => {
    const distances = [1, 10, 60, 200, 500, 1000, 1500];
    const durations = distances.map((distance) => moveDuration(distance, timing));
    for (let i = 1; i < durations.length; i++) {
      assert.ok(durations[i] >= durations[i - 1]);
    }
    assert.ok(durations.every((ms) => ms >= 220 && ms <= 1000));
    assert.equal(Math.round(moveDuration(60, timing)), 330);
    assert.equal(Math.round(moveDuration(420, timing)), 570);
    assert.equal(moveDuration(1e6, timing), 1000);
  });

  it('divides by the speed, then clamps', () => {
    const free = { speed: 1, minDuration: 0, maxDuration: Infinity };
    const fast = { ...free, speed: 2 };
    assert.equal(moveDuration(500, fast), moveDuration(500, free) / 2);
    assert.equal(moveDuration(10, { ...timing, speed: 4 }), 220);
  });
});

describe('moveEase', () => {
  it('starts at 0, ends at 1 and never goes back', () => {
    assert.equal(moveEase(0), 0);
    assert.equal(moveEase(1), 1);
    assert.equal(moveEase(-1), 0);
    assert.equal(moveEase(2), 1);
    let previous = 0;
    for (let i = 1; i <= 1000; i++) {
      const value = moveEase(i / 1000);
      assert.ok(value >= previous);
      previous = value;
    }
  });

  it('starts and stops smoothly, with a longer deceleration', () => {
    const speed = (u: number) => (moveEase(u + 1e-4) - moveEase(u - 1e-4)) / 2e-4;
    assert.ok(speed(0.001) < 0.01 && speed(0.999) < 0.01);
    let peak = 0;
    for (let i = 1; i < 1000; i++) {
      if (speed(i / 1000) > speed(peak / 1000)) {
        peak = i;
      }
    }
    assert.ok(peak > 350 && peak < 480, `peak speed at ${peak / 1000}`);
  });

  it('scroll easing is symmetric', () => {
    assert.equal(easeInOutCubic(0), 0);
    assert.equal(easeInOutCubic(0.5), 0.5);
    assert.equal(easeInOutCubic(1), 1);
    assert.ok(Math.abs(easeInOutCubic(0.2) + easeInOutCubic(0.8) - 1) < 1e-12);
  });
});

describe('cursorPath', () => {
  const from = { x: 100, y: 500 };
  const to = { x: 900, y: 200 };

  it('starts and ends exactly on the points', () => {
    for (let seed = 0; seed < 50; seed++) {
      const path = cursorPath(from, to, 0.3, createRandom(seed));
      assert.deepEqual(path(0), from);
      assert.deepEqual(path(1), to);
    }
  });

  it('gives the same path for the same seed', () => {
    const a = cursorPath(from, to, 0.2, createRandom(42));
    const b = cursorPath(from, to, 0.2, createRandom(42));
    const c = cursorPath(from, to, 0.2, createRandom(43));
    for (const s of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      assert.deepEqual(a(s), b(s));
    }
    assert.notDeepEqual(a(0.5), c(0.5));
  });

  it('is straight with no curvature and bends with curvature', () => {
    const distanceToLine = (p: { x: number; y: number }) =>
      Math.abs((to.y - from.y) * p.x - (to.x - from.x) * p.y + to.x * from.y - to.y * from.x) /
      Math.hypot(to.x - from.x, to.y - from.y);
    const straight = cursorPath(from, to, 0, createRandom(1));
    const curved = cursorPath(from, to, 0.2, createRandom(1));
    assert.ok(distanceToLine(straight(0.5)) < 1e-9);
    const bend = distanceToLine(curved(0.5));
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    assert.ok(bend > 0.02 * length && bend < 0.15 * length, `bend ${bend}`);
  });

  it('stays inside the bounds', () => {
    const bounds = { width: 1280, height: 720 };
    for (let seed = 0; seed < 100; seed++) {
      const path = cursorPath({ x: 5, y: 5 }, { x: 1275, y: 5 }, 1, createRandom(seed), bounds);
      for (let i = 0; i <= 100; i++) {
        const p = path(i / 100);
        assert.ok(p.x >= 0 && p.x <= 1280 && p.y >= 0 && p.y <= 720);
      }
    }
  });

  it('handles a zero-length move', () => {
    const path = cursorPath(from, from, 0.2, createRandom(1));
    assert.deepEqual(path(0.5), from);
    assert.deepEqual(path(1), from);
  });
});

describe('humanMove', () => {
  const from = { x: 100, y: 500 };
  const to = { x: 900, y: 200 };
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const fromStart = (p: { x: number; y: number }) => Math.hypot(p.x - from.x, p.y - from.y);

  it('starts and ends exactly on the points, with the same path for the same seed', () => {
    for (let seed = 0; seed < 50; seed++) {
      const { path } = humanMove(from, to, 0.2, createRandom(seed));
      assert.deepEqual(path(0), from);
      assert.deepEqual(path(1), to);
    }
    const a = humanMove(from, to, 0.2, createRandom(7));
    const b = humanMove(from, to, 0.2, createRandom(7));
    assert.deepEqual(a.path(0.4), b.path(0.4));
    assert.equal(a.stretch, b.stretch);
  });

  it('goes a little past the target of a long move and comes back, for some moves', () => {
    let past = 0;
    for (let seed = 0; seed < 100; seed++) {
      const { path, stretch } = humanMove(from, to, 0.2, createRandom(seed));
      let far = 0;
      for (let i = 0; i <= 200; i++) far = Math.max(far, fromStart(path(i / 200)));
      const over = far - length;
      assert.ok(over < 30, `seed ${seed}: ${over} px past the target`);
      if (over > 4) {
        past++;
        assert.ok(stretch > 1.15, 'a move with a correction takes longer');
      }
    }
    assert.ok(past > 35 && past < 85, `${past} of 100 moves go past the target`);
  });

  it('does not go past the target of a short move', () => {
    const near = { x: from.x + 90, y: from.y + 20 };
    for (let seed = 0; seed < 50; seed++) {
      const { path, stretch } = humanMove(from, near, 0.2, createRandom(seed));
      for (let i = 0; i <= 100; i++) {
        assert.ok(fromStart(path(i / 100)) < fromStart(near) + 3);
      }
      assert.ok(stretch < 1.15);
    }
  });

  it('stays inside the bounds, and handles a zero-length move', () => {
    const bounds = { width: 1280, height: 720 };
    for (let seed = 0; seed < 100; seed++) {
      const { path } = humanMove({ x: 5, y: 5 }, { x: 1275, y: 3 }, 1, createRandom(seed), bounds);
      for (let i = 0; i <= 100; i++) {
        const p = path(i / 100);
        assert.ok(p.x >= 0 && p.x <= 1280 && p.y >= 0 && p.y <= 720);
      }
    }
    assert.deepEqual(humanMove(from, from, 0.2, createRandom(1)).path(0.5), from);
  });
});

describe('circlePath', () => {
  const turned = (
    path: (s: number) => { x: number; y: number },
    center: { x: number; y: number },
  ) => {
    let total = 0;
    let before = Math.atan2(path(0).y - center.y, path(0).x - center.x);
    for (let i = 1; i <= 400; i++) {
      const p = path(i / 400);
      const angle = Math.atan2(p.y - center.y, p.x - center.x);
      let step = angle - before;
      if (step > Math.PI) step -= 2 * Math.PI;
      if (step < -Math.PI) step += 2 * Math.PI;
      total += step;
      before = angle;
    }
    return Math.abs(total) / (2 * Math.PI);
  };

  it('goes around a small target, outside it', () => {
    const box = { x: 400, y: 300, width: 80, height: 30 };
    const center = { x: 440, y: 315 };
    for (let seed = 0; seed < 30; seed++) {
      const { path, duration } = circlePath(box, 1.3, 10, createRandom(seed));
      // The angle on a flat ellipse is not the angle of its circle: the limit is wide.
      assert.ok(Math.abs(turned(path, center) - 1.3) < 0.25, 'the number of turns');
      for (let i = 0; i <= 100; i++) {
        const p = path(i / 100);
        const inside =
          p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height;
        assert.ok(!inside, `seed ${seed}: the circle crosses the target`);
        assert.ok(Math.hypot(p.x - center.x, p.y - center.y) < 85);
      }
      assert.ok(duration >= 700 && duration <= 2600);
    }
  });

  it('stays inside a large target', () => {
    const box = { x: 100, y: 100, width: 600, height: 400 };
    const { path } = circlePath(box, 1.3, 10, createRandom(3));
    for (let i = 0; i <= 100; i++) {
      const p = path(i / 100);
      assert.ok(p.x > 100 && p.x < 700 && p.y > 100 && p.y < 500);
    }
    assert.ok(Math.abs(turned(path, { x: 400, y: 300 }) - 1.3) < 0.1);
  });
});

describe('underlinePath', () => {
  const box = { x: 200, y: 300, width: 300, height: 20 };

  it('goes below the target from left to right, then back', () => {
    for (let seed = 0; seed < 30; seed++) {
      const { path, duration } = underlinePath(box, 2, createRandom(seed));
      assert.ok(Math.abs(path(0).x - 202) < 1e-9);
      assert.ok(path(0.5).x > 490, 'the end of the first pass is at the right');
      assert.ok(path(1).x > 220 && path(1).x < 260, 'the pass back stops before the start');
      for (let i = 0; i <= 100; i++) {
        const p = path(i / 100);
        assert.ok(p.y > 321 && p.y < 329, `seed ${seed}: y ${p.y}`);
      }
      assert.equal(duration, 2 * (260 + 1.5 * 296));
    }
  });

  it('makes one pass when asked', () => {
    const { path } = underlinePath(box, 1, createRandom(1));
    assert.ok(path(1).x > 490);
  });
});

describe('typingDelay', () => {
  it('varies around the mean delay, deterministically', () => {
    const a = createRandom(9);
    const b = createRandom(9);
    const delays = Array.from({ length: 500 }, () => typingDelay('a', 55, 0.35, a));
    assert.deepEqual(
      delays,
      Array.from({ length: 500 }, () => typingDelay('a', 55, 0.35, b)),
    );
    assert.ok(delays.every((ms) => ms >= 55 * 0.65 - 1e-9 && ms <= 55 * 1.35 + 1e-9));
    const mean = delays.reduce((sum, ms) => sum + ms, 0) / delays.length;
    assert.ok(Math.abs(mean - 55) < 3, `mean ${mean}`);
    assert.ok(new Set(delays).size > 400);
  });

  it('pauses longer after spaces, punctuation and new lines', () => {
    const fixed = () => 0.5;
    assert.equal(typingDelay('a', 50, 0.3, fixed), 50);
    assert.ok(typingDelay(' ', 50, 0.3, fixed) > 50);
    assert.ok(typingDelay('.', 50, 0.3, fixed) > typingDelay(' ', 50, 0.3, fixed));
    assert.ok(typingDelay('\n', 50, 0.3, fixed) > typingDelay('.', 50, 0.3, fixed));
    assert.equal(typingDelay('a', 0, 0.3, fixed), 0);
  });
});

describe('scrollDuration', () => {
  it('stays between 400 and 900 ms', () => {
    assert.equal(scrollDuration(10), 400);
    assert.equal(scrollDuration(500), 600);
    assert.equal(scrollDuration(5000), 900);
  });
});

describe('createRandom', () => {
  it('is deterministic and in [0, 1)', () => {
    const a = createRandom(123);
    const b = createRandom(123);
    for (let i = 0; i < 1000; i++) {
      const value = a();
      assert.equal(value, b());
      assert.ok(value >= 0 && value < 1);
    }
  });
});
