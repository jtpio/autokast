import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, CDPSession, Page } from 'playwright';
import type { FrameRef, Size } from '../types.ts';
import { FRAMES_DIR, FrameWriter, type Capture } from './capture.ts';
import { sleep } from './timeline.ts';

/**
 * Chromium flags for frame-perfect capture: the page paints only on BeginFrame, and all
 * animation and scrolling runs on the main thread, on the page clock.
 */
export const FRAME_PERFECT_ARGS = [
  '--enable-begin-frame-control',
  '--run-all-compositor-stages-before-draw',
  '--disable-new-content-rendering-timeout',
  '--disable-threaded-animation',
  '--disable-threaded-scrolling',
  '--disable-checker-imaging',
  '--disable-image-animation-resync',
];

/**
 * Page script for frame-perfect capture. Under the page clock, Chromium can hold idle
 * callbacks after input until the end of the recording: run them on timers, which follow
 * the page clock. The JupyterLab cell toolbar, for example, shows from an idle callback.
 */
export function idleCallbacksOnTimers(): void {
  window.requestIdleCallback = (callback) =>
    window.setTimeout(() => {
      const end = performance.now() + 16;
      callback({ didTimeout: false, timeRemaining: () => Math.max(0, end - performance.now()) });
    }, 1);
  window.cancelIdleCallback = (id) => window.clearTimeout(id);
}

/**
 * Real-time waits of the pump, in milliseconds.
 */
const WAIT = {
  /**
   * For input sent just before a frame. Mouse input is acknowledged only after the frame.
   */
  inputSettle: 20,
  /**
   * For the acknowledgement of the previous frame's input, then a short gap, so that the
   * browser can forward follow-up events (a wheel gives a scroll gesture) before the frame.
   */
  ack: 100,
  ackGap: 5,
  /**
   * Before a stuck BeginFrame gets a small step of virtual time.
   */
  watchdog: 100,
  /**
   * For virtual time to advance at all.
   */
  advance: 30_000,
  /**
   * For one frame to finish.
   */
  frame: 30_000,
  /**
   * For the tabs to give another page when the page of the active tab closes.
   */
  closed: 2000,
};

/**
 * Virtual time step, in ms, that releases a BeginFrame blocked by a renderer task that
 * waits on the frozen page clock (seen after wheel input).
 */
const KICK = 1;

const FREE_RUN_INTERVAL = 1000 / 60;

export interface PumpSettings {
  fps: number;
  /**
   * How far the page's wall clock starts ahead of the real clock, in ms.
   */
  clockLead: number;
  format: 'jpeg' | 'png';
  quality: number;
}

interface QueuedInput {
  send: (t: number) => unknown;
  resolve: (t: number) => void;
}

/**
 * The clock of one page: virtual time ticks of the page at virtual time `baseVirtual` of
 * the pump, and the virtual time of the pump when the page last got a frame.
 */
interface PageClock {
  cdp: CDPSession;
  base: number;
  baseVirtual: number;
  left: number;
}

interface Waiter {
  frame: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * Drives the page clock for frame-perfect capture. Before the recording, a free-running loop
 * sends frames in real time, so that the page loads and Playwright works. During the
 * recording, each step advances virtual time by one frame, sends the queued input, and
 * captures the frame. Record time is `frame * frameMs`.
 */
export class FramePump implements Capture {
  readonly frameMs: number;
  /**
   * Keeps page time from going faster than the real clock, for a recording that shows a
   * program outside the page: that program runs in real time.
   */
  realtime = false;
  private readonly context: BrowserContext;
  private cdp: CDPSession;
  private readonly clocks = new Map<Page, PageClock>();
  private current?: Page;
  private next?: { page: Page; done: () => void; fail: (error: unknown) => void };
  /**
   * Wall time of the page clock at virtual time 0, in seconds.
   */
  private wall = 0;
  private readonly settings: PumpSettings;
  private readonly writer: FrameWriter;
  private frame = -1;
  private virtual = 0;
  private base = 0;
  private baseVirtual = 0;
  private running = false;
  private freeRunning = false;
  private loop: Promise<void> = Promise.resolve();
  private freeLoop: Promise<void> = Promise.resolve();
  private capturing = true;
  private lastImage?: string;
  private end = Infinity;
  private inputs: QueuedInput[] = [];
  private readonly unsettled = new Set<Promise<unknown>>();
  private waiters: Waiter[] = [];
  private error?: unknown;

  private constructor(
    context: BrowserContext,
    page: Page,
    cdp: CDPSession,
    dir: string,
    settings: PumpSettings,
  ) {
    this.context = context;
    this.current = page;
    this.cdp = cdp;
    this.settings = settings;
    this.frameMs = 1000 / settings.fps;
    this.writer = new FrameWriter(dir, settings.format);
  }

  static async create(
    context: BrowserContext,
    page: Page,
    dir: string,
    settings: PumpSettings,
  ): Promise<FramePump> {
    await mkdir(path.join(dir, FRAMES_DIR), { recursive: true });
    return new FramePump(context, page, await context.newCDPSession(page), dir, settings);
  }

  get frames(): FrameRef[] {
    return this.writer.frames;
  }

  get frameSize(): Size | undefined {
    return this.writer.frameSize;
  }

  /**
   * Record time in ms: the time of the last frame.
   */
  now(): number {
    return Math.max(0, this.frame) * this.frameMs;
  }

  /**
   * Sends frames in real time, without the page clock, until `start()`.
   */
  startFreeRun(): void {
    this.freeRunning = true;
    this.freeLoop = (async () => {
      while (this.freeRunning) {
        const started = performance.now();
        await this.cdp
          .send('HeadlessExperimental.beginFrame', { interval: this.frameMs })
          .catch(() => {});
        await sleep(FREE_RUN_INTERVAL - (performance.now() - started));
      }
    })();
  }

  /**
   * Pauses the page clock and starts the recording. Resolves once frame 0 is captured.
   */
  async start(): Promise<void> {
    this.freeRunning = false;
    await this.freeLoop;
    // Page time runs slower than real time: with a lead, server time stamps made during
    // the recording stay in the page's past.
    this.wall = (Date.now() + this.settings.clockLead) / 1000;
    const { virtualTimeTicksBase } = await this.cdp.send('Emulation.setVirtualTimePolicy', {
      policy: 'pause',
      initialVirtualTime: this.wall,
    });
    this.base = virtualTimeTicksBase;
    this.running = true;
    this.loop = this.run().catch((error: unknown) => this.fail(error));
    await this.waitFrame(0);
  }

  /**
   * Sends the frames to `page` from the next frame on. The page that had them stops: its
   * clock waits until it gets frames again.
   */
  follow(page: Page): Promise<void> {
    if (this.error) {
      return Promise.reject(this.error);
    }
    return new Promise((done, fail) => {
      this.next?.done();
      this.next = { page, done, fail };
    });
  }

  private async attach(page: Page): Promise<void> {
    if (page === this.current) {
      return;
    }
    if (this.current && !this.current.isClosed()) {
      const { base, baseVirtual } = this;
      this.clocks.set(this.current, { cdp: this.cdp, base, baseVirtual, left: this.virtual });
    }
    for (const [closed, clock] of this.clocks) {
      if (closed.isClosed()) {
        this.clocks.delete(closed);
        void clock.cdp.detach().catch(() => {});
      }
    }
    this.current = page;
    const clock = this.clocks.get(page);
    if (clock) {
      // The clock of the page stopped while it had no frames: it goes on from that time.
      this.cdp = clock.cdp;
      this.base = clock.base;
      this.baseVirtual = clock.baseVirtual + (this.virtual - clock.left);
      return;
    }
    this.cdp = await this.context.newCDPSession(page);
    const { virtualTimeTicksBase } = await this.cdp.send('Emulation.setVirtualTimePolicy', {
      policy: 'pause',
      initialVirtualTime: this.wall + this.virtual / 1000,
    });
    this.base = virtualTimeTicksBase;
    this.baseVirtual = this.virtual;
  }

  /**
   * Stops at record time `end`, after the frame in progress, and waits for the writes.
   * The page then gets no more frames.
   */
  async stop(end = Infinity): Promise<FrameRef[]> {
    this.end = end;
    this.running = false;
    this.freeRunning = false;
    await Promise.all([this.loop, this.freeLoop]);
    this.next?.done();
    this.next = undefined;
    await this.writer.flush();
    return this.frames;
  }

  /**
   * Resolves once `ms` of page time has passed, rounded to whole frames.
   */
  wait(ms: number): Promise<void> {
    if (!(ms > 0)) {
      return this.error ? Promise.reject(this.error) : Promise.resolve();
    }
    return this.waitFrame(this.frame + Math.max(1, Math.round(ms / this.frameMs)));
  }

  /**
   * Sends input right before the next frame. `send` gets the record time of that frame.
   * Resolves with that time once the input is sent, without waiting for its acknowledgement.
   */
  input(send: (t: number) => unknown): Promise<number> {
    if (this.error) {
      return Promise.reject(this.error);
    }
    return new Promise((resolve) => this.inputs.push({ send, resolve }));
  }

  /**
   * Turns screenshots off (inside cut regions) or on. Without screenshots, page time runs
   * as fast as the page can render.
   */
  capture(on: boolean): void {
    this.capturing = on;
  }

  private waitFrame(frame: number): Promise<void> {
    if (this.error) {
      return Promise.reject(this.error);
    }
    if (this.frame >= frame) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => this.waiters.push({ frame, resolve, reject }));
  }

  private fail(error: unknown): void {
    this.error ??= error;
    this.running = false;
    this.next?.fail(this.error);
    this.next = undefined;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(this.error);
    }
  }

  private async run(): Promise<void> {
    let last = -Infinity;
    while (this.running) {
      if (this.realtime) {
        await sleep(last + this.frameMs - performance.now());
        last = performance.now();
      }
      const next = this.next;
      if (next) {
        this.next = undefined;
        await this.attach(next.page).then(next.done, next.fail);
      }
      const frame = this.frame + 1;
      if (this.unsettled.size) {
        await Promise.race([Promise.all(this.unsettled), sleep(WAIT.ack)]);
        await sleep(WAIT.ackGap);
      }
      let result: { screenshotData?: string };
      let t: number;
      try {
        const budget = frame * this.frameMs - this.virtual;
        if (budget > 0.01) {
          await this.advance(budget);
        }
        this.frame = frame;
        t = this.now();
        await this.sendInputs(t);
        const screenshot = this.capturing
          ? this.settings.format === 'png'
            ? { format: 'png' as const, optimizeForSpeed: true }
            : { format: 'jpeg' as const, quality: this.settings.quality, optimizeForSpeed: true }
          : undefined;
        result = await this.beginFrame({
          frameTimeTicks: this.base + this.virtual - this.baseVirtual,
          interval: this.frameMs,
          ...(screenshot ? { screenshot } : {}),
        });
      } catch (error) {
        if (!this.current?.isClosed()) {
          throw error;
        }
        await this.nextAfterClose(error);
        continue;
      }
      // A screenshot always reports damage: equal bytes mean an unchanged frame, which the
      // renderer gets from the previous stored frame. No image (a new renderer starting after
      // a cross-site navigation) also keeps the previous frame.
      const image = result.screenshotData;
      if (image && image !== this.lastImage && t <= this.end) {
        this.lastImage = image;
        this.writer.add(Buffer.from(image, 'base64'), t);
      }
      this.waiters = this.waiters.filter((waiter) => {
        if (waiter.frame > this.frame) {
          return true;
        }
        waiter.resolve();
        return false;
      });
      // A failed input fails the Cast call that waits, but frames go on for error.png.
      if (this.error) {
        for (const waiter of this.waiters.splice(0)) {
          waiter.reject(this.error);
        }
      }
    }
  }

  /**
   * Waits until the tabs give another page after the page of the active tab closed, for
   * example a popup that closes itself. Without another page, `error` stops the capture.
   */
  private async nextAfterClose(error: unknown): Promise<void> {
    const deadline = performance.now() + WAIT.closed;
    while (!this.next && this.running && performance.now() < deadline) {
      await sleep(5);
    }
    if (!this.next && this.running) {
      throw error;
    }
  }

  private async sendInputs(t: number): Promise<void> {
    const inputs = this.inputs.splice(0);
    if (inputs.length === 0) {
      return;
    }
    const sent = inputs.map(({ send }) => {
      const dispatch: Promise<unknown> = Promise.resolve()
        .then(() => send(t))
        .catch((error: unknown) => {
          this.error ??= error;
        })
        .finally(() => this.unsettled.delete(dispatch));
      this.unsettled.add(dispatch);
      return dispatch;
    });
    await Promise.race([Promise.all(sent), sleep(WAIT.inputSettle)]);
    for (const input of inputs) {
      input.resolve(t);
    }
  }

  private async advance(budget: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<void>((resolve, reject) => {
      this.cdp.once('Emulation.virtualTimeBudgetExpired', () => resolve());
      timer = setTimeout(
        () => reject(new Error(`Page time did not advance within ${WAIT.advance} ms.`)),
        WAIT.advance,
      );
    });
    try {
      const { virtualTimeTicksBase } = await this.cdp.send('Emulation.setVirtualTimePolicy', {
        policy: 'advance',
        budget,
      });
      if (virtualTimeTicksBase !== this.base) {
        // A new renderer process (cross-site navigation) has its own clock.
        this.base = virtualTimeTicksBase;
        this.baseVirtual = this.virtual;
      }
      await expired;
    } finally {
      clearTimeout(timer);
    }
    this.virtual += budget;
  }

  private async beginFrame(params: {
    frameTimeTicks: number;
    interval: number;
    screenshot?: { format: 'jpeg' | 'png'; quality?: number; optimizeForSpeed: boolean };
  }): Promise<{ hasDamage: boolean; screenshotData?: string }> {
    const pending = this.cdp.send('HeadlessExperimental.beginFrame', params);
    let done = false;
    pending.then(
      () => (done = true),
      () => (done = true),
    );
    const deadline = performance.now() + WAIT.frame;
    while (!done) {
      await Promise.race([pending, sleep(WAIT.watchdog)]);
      if (done) {
        break;
      }
      if (performance.now() > deadline) {
        throw new Error(
          `The page did not paint a frame within ${WAIT.frame / 1000} s. A native popup, ` +
            `such as a date or color picker, stops frame-perfect capture: avoid it, or ` +
            `record with capture.mode "realtime".`,
        );
      }
      await this.advance(KICK);
    }
    return pending;
  }
}
