import type { Locator, Page } from 'playwright';
import { BACKGROUND_PRESETS } from '../render/background.ts';
import type { TabControl } from '../render/browser.ts';
import { computeLayout, tabControlAt, type Layout } from '../render/compositor.ts';
import {
  resolveOptions as resolveRenderOptions,
  type ResolvedOptions as RenderResolved,
} from '../render/defaults.ts';
import {
  speechReader,
  VOICE_GAP,
  VOICE_HOLD,
  VOICE_LEAD,
  type Speech,
  type SpeechClip,
} from '../render/voice.ts';
import type {
  CaptionOptions,
  Cast,
  CircleOptions,
  ClickOptions,
  DragOptions,
  GotoOptions,
  MouseButton,
  MoveOptions,
  NewTabOptions,
  Point,
  Rect,
  ScrollOptions,
  Session,
  ScrollToOptions,
  ShowUrlOptions,
  Size,
  SpotlightOptions,
  Target,
  Terminal,
  TimelineEvent,
  TypeOptions,
  UnderlineOptions,
  ZoomToOptions,
} from '../types.ts';
import { settleAnimations } from './animations.ts';
import type { CursorStyleProbe } from './cursor-style.ts';
import { CAST_DEFAULTS, type ResolvedOptions } from './defaults.ts';
import { caretLinePrefix, leadingWhitespace } from './editor.ts';
import {
  circlePath,
  clamp,
  cursorPath,
  dragEase,
  easeInOutCubic,
  humanMove,
  moveDuration,
  type Bounds,
  moveEase,
  scrollDuration,
  typingDelay,
  underlinePath,
} from './motion.ts';
import type { Pace } from './pace.ts';
import { createRandom, type Random } from './random.ts';
import { hitCheck, planScroll, scrollIdle, type Block, type ScrollPlan } from './scroll.ts';
import { castTerminal } from '../terminal/session.ts';
import type { Tabs } from './tabs.ts';
import type { Timeline } from './timeline.ts';

const MOVE_TICK = 8;
const SCROLL_TICK = 16;
const STABLE_INTERVAL = 20;
const MAX_SCROLL_STEPS = 8;

/**
 * Small moves of the cursor in a wait, with the `cursor.human` option: the shortest wait
 * that has them, the pause before a move and the length of a move, in milliseconds, and
 * how far a move goes from the place where the cursor was, in pixels.
 */
const REST = {
  min: 900,
  pause: [450, 1400],
  move: [380, 820],
  near: [8, 28],
  far: [34, 64],
  margin: 6,
};

/**
 * Size of the box of a gesture at a point, which has no size, in pixels.
 */
const POINT_BOX = 28;

type Modifier = NonNullable<ClickOptions['modifiers']>[number];

interface Resolved {
  point: Point;
  box?: Rect;
  locator?: Locator;
}

/**
 * The Cast call that threw an error, and the record time of the failure.
 */
export interface CallFailure {
  call: string;
  t: number;
}

export interface DirectorContext {
  tabs: Tabs;
  options: ResolvedOptions;
  timeline: Timeline;
  pace: Pace;
  cursorStyle: CursorStyleProbe;
  /**
   * The speech of the captions, when its length is known before the recording.
   */
  speech?: Speech;
  terminal?: Terminal;
}

function isPoint(target: Target): target is Point | Rect {
  return (
    typeof target === 'object' &&
    target !== null &&
    typeof (target as Point).x === 'number' &&
    typeof (target as Point).y === 'number'
  );
}

function isRect(target: Point | Rect): target is Rect {
  return typeof (target as Rect).width === 'number' && typeof (target as Rect).height === 'number';
}

/**
 * True when a position (fractions of the target size) is outside the target.
 */
function isOutside(position?: { x: number; y: number }): boolean {
  return !!position && (position.x < 0 || position.x > 1 || position.y < 0 || position.y > 1);
}

function sameBox(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

function intersect(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

/**
 * `bounds` grown to hold `point`.
 */
function withPoint(bounds: Bounds, point: Point): Bounds {
  const { x = 0, y = 0, width, height } = bounds;
  const left = Math.min(x, point.x);
  const top = Math.min(y, point.y);
  return {
    x: left,
    y: top,
    width: Math.max(x + width, point.x) - left,
    height: Math.max(y + height, point.y) - top,
  };
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * How long a zoom call blocks: the whole camera move for `wait: true`, none for `false`,
 * else the given milliseconds or, by default, the first part of the move.
 */
function zoomWait(options: ZoomToOptions): number {
  const duration = options.duration ?? CAST_DEFAULTS.zoomDuration;
  if (typeof options.wait === 'number') {
    return options.wait;
  }
  if (options.wait !== undefined) {
    return options.wait ? duration : 0;
  }
  return Math.min(duration * CAST_DEFAULTS.zoomWaitPart, CAST_DEFAULTS.zoomWaitMax);
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Short description of a target, for error messages and the action log.
 */
export function describeTarget(target: Target): string {
  if (typeof target === 'string') {
    return JSON.stringify(shorten(target, 60));
  }
  if (isPoint(target)) {
    const { x, y } = target;
    return JSON.stringify(
      isRect(target) ? { x, y, width: target.width, height: target.height } : { x, y },
    );
  }
  return shorten(String(target), 60);
}

function describeText(text: string): string {
  return JSON.stringify(shorten(text, 30));
}

/**
 * The Cast implementation: drives the page with human-like input and logs the timeline.
 */
export class Director implements Cast {
  readonly viewport: Size;
  /**
   * The last Cast call that succeeded, for error messages.
   */
  lastCall?: string;
  private readonly options: ResolvedOptions;
  private readonly timeline: Timeline;
  private readonly pace: Pace;
  private readonly browserTabs: Tabs;
  /**
   * Default time limit for Playwright waits, which run in real time.
   */
  private readonly timeout: number;
  private readonly cursorStyle: CursorStyleProbe;
  private readonly motionRandom: Random;
  private readonly typingRandom: Random;
  private readonly restRandom: Random;
  private readonly failures = new WeakMap<object, CallFailure>();
  private position: Point;
  private region?: 'cut' | 'speed';
  /**
   * Start and playback rate of the region that is open.
   */
  private regionStart = 0;
  private regionRate = 1;
  /**
   * Record time that the cuts and the speed changes took out of the video.
   */
  private removed = 0;
  private readonly clipOf?: (text: string) => SpeechClip | undefined;
  /**
   * Output time at which the voice of the last caption ends.
   */
  private voiceEnd = 0;
  /**
   * The layout of the render options of the script, for the places of the tab strip.
   */
  private frameLayout?: { options: RenderResolved; layout: Layout };
  /**
   * The cursor is on the tab strip, above the page, after a click on it. `frameMove` is
   * true during a move to or from the tab strip: only these moves leave the page.
   */
  private onStrip = false;
  private frameMove = false;
  private readonly castTerminal?: Terminal;

  constructor(context: DirectorContext) {
    this.castTerminal =
      context.terminal && castTerminal(context.terminal, (call, action) => this.step(call, action));
    this.browserTabs = context.tabs;
    this.options = context.options;
    this.timeline = context.timeline;
    this.pace = context.pace;
    this.timeout = context.options.timeout * context.pace.timeoutScale;
    this.cursorStyle = context.cursorStyle;
    this.viewport = { ...context.options.viewport };
    this.position = { ...context.options.cursor.start };
    this.motionRandom = createRandom(context.options.seed);
    this.typingRandom = createRandom(context.options.seed ^ 0x9e3779b9);
    this.restRandom = createRandom(context.options.seed ^ 0x51ed270b);
    this.clipOf = context.speech && speechReader(context.speech);
  }

  get page(): Page {
    return this.browserTabs.active;
  }

  get tabs(): Page[] {
    return this.browserTabs.pages;
  }

  get terminal(): Terminal {
    if (!this.castTerminal) {
      throw new Error(
        `cast.terminal needs the terminal option of the script, for example ` +
          `terminal: { command: 'bash' }.`,
      );
    }
    return this.castTerminal;
  }

  /**
   * Time for which the video must continue after the last call, so that the voice of
   * the last caption ends in it. 0 without a voice.
   */
  voiceTail(): number {
    return this.voiceEnd > 0 ? Math.max(0, this.voiceEnd + VOICE_HOLD - this.outputNow()) : 0;
  }

  /**
   * The innermost Cast call that threw `error`, if a Cast call threw it.
   */
  failureOf(error: unknown): CallFailure | undefined {
    return typeof error === 'object' && error !== null ? this.failures.get(error) : undefined;
  }

  moveTo(target: Target, options: MoveOptions = {}): Promise<void> {
    return this.step(`moveTo(${describeTarget(target)})`, async () => {
      const { point } = await this.resolve(target, options);
      await this.moveCursor(point, options.duration);
    });
  }

  click(target: Target, options: ClickOptions = {}): Promise<void> {
    return this.step(`click(${describeTarget(target)})`, () => this.clickTarget(target, options));
  }

  dblclick(target: Target, options: ClickOptions = {}): Promise<void> {
    return this.step(`dblclick(${describeTarget(target)})`, () =>
      this.clickTarget(target, { ...options, clickCount: 2 }),
    );
  }

  rightClick(target: Target, options: ClickOptions = {}): Promise<void> {
    return this.step(`rightClick(${describeTarget(target)})`, () =>
      this.clickTarget(target, { ...options, button: 'right' }),
    );
  }

  hover(target: Target, options: MoveOptions & { hold?: number } = {}): Promise<void> {
    return this.step(`hover(${describeTarget(target)})`, async () => {
      const { point, box } = await this.resolve(target, options);
      await this.moveCursor(point, options.duration);
      await this.rest(options.hold ?? CAST_DEFAULTS.hoverHold, box);
    });
  }

  circle(target: Target, options: CircleOptions = {}): Promise<void> {
    return this.step(`circle(${describeTarget(target)})`, async () => {
      const box = await this.gestureBox(target, options.timeout);
      const turns = options.turns ?? 1.2 + 0.2 * this.motionRandom();
      const circle = circlePath(
        box,
        turns,
        options.padding ?? 10,
        this.motionRandom,
        this.viewport,
      );
      await this.moveCursor(circle.path(0));
      await this.follow(options.duration ?? circle.duration, circle.path);
    });
  }

  underline(target: Target, options: UnderlineOptions = {}): Promise<void> {
    return this.step(`underline(${describeTarget(target)})`, async () => {
      const box = await this.gestureBox(target, options.timeout);
      const line = underlinePath(box, options.passes ?? 2, this.motionRandom, this.viewport);
      await this.moveCursor(line.path(0));
      await this.follow(options.duration ?? line.duration, line.path);
    });
  }

  /**
   * Waits for `ms`. With the `cursor.human` option, the cursor makes small moves in a
   * long wait, as the hand of a person who talks, and stays near its place. `within`
   * keeps it in a rectangle.
   */
  async rest(ms: number, within?: Rect): Promise<void> {
    if (!this.options.cursor.human || this.region === 'cut' || !(ms >= REST.min) || this.onStrip) {
      await this.pace.sleep(ms);
      return;
    }
    const random = this.restRandom;
    const between = ([low, high]: number[]) => low + (high - low) * random();
    const area = intersect(within ?? { x: 0, y: 0, ...this.viewport }, {
      x: REST.margin,
      y: REST.margin,
      width: this.viewport.width - 2 * REST.margin,
      height: this.viewport.height - 2 * REST.margin,
    });
    const anchor = { ...this.position };
    const end = this.timeline.now() + ms;
    for (;;) {
      const pause = between(REST.pause);
      const length = between(REST.move);
      if (!area || end - this.timeline.now() < pause + length + 150) {
        break;
      }
      await this.pace.sleep(pause);
      const radius = between(random() < 0.25 ? REST.far : REST.near);
      const angle = 2 * Math.PI * random();
      // A hand moves the cursor more to the side than up and down.
      await this.moveCursor(
        {
          x: clamp(anchor.x + radius * Math.cos(angle), area.x, area.x + area.width),
          y: clamp(anchor.y + radius * 0.7 * Math.sin(angle), area.y, area.y + area.height),
        },
        length,
      );
    }
    await this.pace.sleep(end - this.timeline.now());
  }

  drag(from: Target, to: Target, options: DragOptions = {}): Promise<void> {
    return this.step(`drag(${describeTarget(from)}, ${describeTarget(to)})`, async () => {
      const source = await this.resolve(from, options);
      await this.moveCursor(source.point, options.duration);
      await this.pace.sleep(this.options.pacing.beforeClick);
      await this.mouseDown('left', 1);
      try {
        await this.pace.sleep(CAST_DEFAULTS.dragHold);
        const destination = await this.resolve(to, { ...options, position: options.toPosition });
        const distance = Math.hypot(
          destination.point.x - this.position.x,
          destination.point.y - this.position.y,
        );
        const duration =
          options.dragDuration ??
          Math.max(
            CAST_DEFAULTS.dragMinDuration,
            CAST_DEFAULTS.dragSlowdown * moveDuration(distance, this.options.cursor),
          );
        const curvature = this.options.cursor.curvature / 2;
        await this.moveCursor(destination.point, duration, curvature, dragEase);
        await this.pace.sleep(CAST_DEFAULTS.dragHold);
      } finally {
        await this.mouseUp('left', 1);
      }
      await this.pace.sleep(this.options.pacing.afterClick);
    });
  }

  select(
    target: Locator | string,
    values: string | string[],
    options: ClickOptions = {},
  ): Promise<void> {
    return this.step(`select(${describeTarget(target)}, ${JSON.stringify(values)})`, async () => {
      await this.clickTarget(target, { ...options, afterClick: 0 });
      await this.locatorOf(target).selectOption(values, {
        timeout: options.timeout ?? this.timeout,
      });
      await this.pace.sleep(options.afterClick ?? this.options.pacing.afterClick);
    });
  }

  scroll(delta: { x?: number; y?: number }, options: ScrollOptions = {}): Promise<void> {
    return this.step(`scroll(${JSON.stringify(delta)})`, async () => {
      if (options.at !== undefined) {
        const { point } = await this.resolve(options.at);
        await this.moveCursor(point);
      } else if (this.onStrip) {
        // The page gets no wheel above it: the hand comes back to the page first.
        const { width, height } = this.viewport;
        await this.moveCursor({ x: clamp(this.position.x, 0, width), y: height / 2 });
      }
      const dx = delta.x ?? 0;
      const dy = delta.y ?? 0;
      const distance = Math.hypot(dx, dy);
      if (distance === 0) {
        return;
      }
      await this.wheel(dx, dy, options.duration ?? scrollDuration(distance));
    });
  }

  scrollTo(target: Target, options: ScrollToOptions = {}): Promise<void> {
    return this.step(`scrollTo(${describeTarget(target)})`, async () => {
      const timeout = options.timeout ?? this.timeout;
      const block = options.block ?? 'center';
      if (isPoint(target)) {
        const rect = isRect(target) ? target : { ...target, width: 0, height: 0 };
        const plan = await this.page
          .locator(':root')
          .evaluate(planScroll, { block, ifNeeded: false, cursor: this.position, rect });
        if (plan.point && (plan.dx || plan.dy)) {
          await this.moveCursor(plan.point);
          await this.wheel(
            plan.dx,
            plan.dy,
            options.duration ?? scrollDuration(Math.hypot(plan.dx, plan.dy)),
          );
        }
        return;
      }
      const locator = this.locatorOf(target);
      await locator.waitFor({ state: 'visible', timeout });
      await this.bringIntoView(locator, {
        block,
        ifNeeded: block === 'nearest',
        duration: options.duration,
        timeout,
        smooth: true,
      });
    });
  }

  type(text: string, options: TypeOptions = {}): Promise<void> {
    return this.step(`type(${describeText(text)})`, async () => {
      if (options.into !== undefined) {
        await this.clickTarget(options.into, { position: options.position });
      }
      const delay = options.delay ?? this.options.typing.delay;
      const variance = options.variance ?? this.options.typing.variance;
      const chars = [...text.replace(/\r\n?/g, '\n')];
      const auto = (options.indent ?? 'auto') === 'auto';
      let due = this.timeline.now();
      let previous = '';
      for (let i = 0; i < chars.length; i++) {
        const char = chars[i];
        if (previous) {
          due += typingDelay(previous, delay, variance, this.typingRandom);
          await this.pace.sleep(due - this.timeline.now());
        }
        const t = await this.pace.input(() =>
          char === '\n' ? this.page.keyboard.press('Enter') : this.page.keyboard.type(char),
        );
        this.timeline.push({ type: 'key', t, kind: 'text', key: char });
        previous = char;
        if (auto && char === '\n') {
          const next = chars
            .slice(i + 1)
            .join('')
            .split('\n')[0];
          const present = await this.alignIndent(leadingWhitespace(next), delay, variance);
          i += present;
          previous = present > 0 ? chars[i] : previous;
        }
        // After a slow dispatch, keep the rhythm instead of rushing to catch up.
        due = Math.max(due, this.timeline.now());
      }
      await this.pace.sleep(this.options.pacing.afterType);
    });
  }

  press(keys: string, options: { hold?: number } = {}): Promise<void> {
    return this.step(`press(${JSON.stringify(keys)})`, async () => {
      const t = await this.pace.input(() =>
        this.page.keyboard.press(keys, { delay: options.hold }),
      );
      this.timeline.push({ type: 'key', t, kind: 'shortcut', key: keys });
      await this.pace.sleep(this.options.pacing.afterType);
    });
  }

  zoomTo(target: Target, options: ZoomToOptions = {}): Promise<void> {
    return this.step(`zoomTo(${describeTarget(target)})`, async () => {
      const focus = await this.resolveRect(target);
      const { scale, level, padding, duration, easing, follow } = options;
      const t = this.timeline.now();
      this.push({ type: 'zoom', t, focus, scale, level, padding, duration, easing, follow });
      await this.pace.sleep(zoomWait(options));
    });
  }

  zoom(
    level: string | number,
    options: Omit<ZoomToOptions, 'scale' | 'level' | 'padding'> = {},
  ): Promise<void> {
    return this.step(`zoom(${JSON.stringify(level)})`, async () => {
      if (typeof level === 'number' && !(level > 0 && Number.isFinite(level))) {
        throw new Error(`cast.zoom(level) needs a level name or a scale above 0, got ${level}.`);
      }
      const { x, y } = this.position;
      const { duration, easing } = options;
      this.push({
        type: 'zoom',
        t: this.timeline.now(),
        focus: { x, y, width: 0, height: 0 },
        ...(typeof level === 'number' ? { scale: level } : { level }),
        duration,
        easing,
        follow: options.follow ?? 'cursor',
        anchor: 'cursor',
      });
      await this.pace.sleep(zoomWait(options));
    });
  }

  zoomOut(
    options: Omit<ZoomToOptions, 'scale' | 'level' | 'padding' | 'follow'> = {},
  ): Promise<void> {
    return this.step('zoomOut()', async () => {
      const { duration, easing } = options;
      this.push({ type: 'zoom', t: this.timeline.now(), focus: null, duration, easing });
      await this.pace.sleep(zoomWait(options));
    });
  }

  wait(ms: number): Promise<void> {
    return this.step(`wait(${ms})`, async () => {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new Error(`cast.wait(ms) needs a number of milliseconds of 0 or more, got ${ms}.`);
      }
      await this.rest(ms);
    });
  }

  cut<T>(fn: () => Promise<T>): Promise<T> {
    return this.step('cut()', () =>
      this.inRegion('cut', fn, (t, end) => this.push({ type: 'cut', t, end })),
    );
  }

  speed<T>(rate: number, fn: () => Promise<T>): Promise<T> {
    return this.step(`speed(${rate})`, async () => {
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new Error(
          `cast.speed(rate, fn) needs a rate above 0 (4 plays 4x faster), got ${rate}.`,
        );
      }
      return this.inRegion(
        'speed',
        fn,
        (t, end) => this.push({ type: 'speed', t, end, rate }),
        rate,
      );
    });
  }

  private get browserFrame(): boolean {
    return this.options.render?.frame?.chrome === 'browser';
  }

  showUrl(options: ShowUrlOptions = {}): Promise<void> {
    return this.step('showUrl()', async () => {
      if (!this.browserFrame) return;
      const show = options.duration ?? CAST_DEFAULTS.addressShow;
      this.push({ type: 'url', t: this.timeline.now(), url: this.page.url(), show });
      if (options.wait ?? true) {
        await this.pace.sleep(show);
      }
    });
  }

  goto(url: string, options: GotoOptions = {}): Promise<void> {
    return this.step(`goto(${describeText(url)})`, async () => {
      const target = new URL(url, this.page.url()).href;
      if (this.region !== 'cut' && (options.typing ?? this.browserFrame)) {
        await this.typeAddress(target);
      }
      await this.load(options.cut, () => this.page.goto(target));
    });
  }

  /**
   * Shows `url` as typed text in the address bar, then waits as a person who presses Enter.
   */
  private async typeAddress(url: string): Promise<void> {
    const text = url.replace(/^https?:\/\//, '');
    const typing = Math.min(CAST_DEFAULTS.addressMax, CAST_DEFAULTS.addressPerChar * text.length);
    this.push({ type: 'url', t: this.timeline.now(), url, typing });
    await this.pace.sleep(typing + CAST_DEFAULTS.addressEnter);
  }

  newTab(open: string | (() => Promise<unknown>), options: NewTabOptions = {}): Promise<Page> {
    const call = typeof open === 'string' ? `newTab(${describeText(open)})` : 'newTab(fn)';
    return this.step(call, async () => {
      const timeout = options.timeout ?? this.timeout;
      if (typeof open !== 'string') {
        const opened = this.page.context().waitForEvent('page', { timeout });
        // The wait fails by itself when `open` fails first.
        opened.catch(() => {});
        await open();
        return this.load(options.cut, async () => {
          const page = await opened.catch((error: unknown) => {
            throw new Error(
              `No new tab opened within ${timeout} ms. The function of cast.newTab(fn) must ` +
                `make the page open a tab, for example with a click on a link that has ` +
                `target="_blank".`,
              { cause: error },
            );
          });
          // The capture needs a moment to show another page.
          await this.cutOut(() => this.browserTabs.open(page));
          await this.settle(page, timeout);
          return page;
        });
      }
      const target = new URL(open, this.page.url()).href;
      const page = await this.clickTabStrip({ control: 'new' }, () => this.browserTabs.create());
      if (this.region !== 'cut' && (options.typing ?? this.browserFrame)) {
        await this.typeAddress(target);
      }
      await this.load(options.cut, async () => {
        await page.goto(target, { timeout });
        await this.settle(page, timeout);
      });
      return page;
    });
  }

  switchTab(tab: number | Page): Promise<void> {
    const call = `switchTab(${typeof tab === 'number' ? tab : 'page'})`;
    return this.step(call, async () => {
      const page = this.tabPage(tab);
      if (page === this.page) {
        return;
      }
      const control = { control: 'tab' as const, tab: this.browserTabs.idOf(page) };
      await this.clickTabStrip(control, () => this.browserTabs.select(page));
    });
  }

  closeTab(tab?: number | Page): Promise<void> {
    const call = `closeTab(${tab === undefined ? '' : typeof tab === 'number' ? tab : 'page'})`;
    return this.step(call, async () => {
      const page = this.tabPage(tab ?? this.page);
      if (this.browserTabs.pages.length === 1) {
        throw new Error('cast.closeTab() cannot close the last tab.');
      }
      const control = { control: 'close' as const, tab: this.browserTabs.idOf(page) };
      await this.clickTabStrip(control, () => this.browserTabs.close(page));
    });
  }

  /**
   * Moves the cursor to a control of the tab strip and clicks it, as a person does in a
   * browser. `act` runs in a cut, because the capture needs a moment to show another page:
   * at the press on a tab, and at the release on a button. Without a tab strip in the
   * video, `act` runs at once.
   */
  private async clickTabStrip<T>(control: TabControl, act: () => Promise<T>): Promise<T> {
    const point = this.tabControl(control);
    if (!point) {
      return this.cutOut(act);
    }
    const start = this.timeline.now();
    // Along the tab strip, a hand moves nearly straight: a curve would dip into the page.
    const curvature = this.options.cursor.curvature * (this.onStrip ? 0.15 : 1);
    await this.moveCursor(point, undefined, curvature, moveEase, true);
    const { x, y } = point;
    this.push({ type: 'chromeClick', t: start, at: this.timeline.now(), ...control, x, y });
    await this.pace.sleep(this.options.pacing.beforeClick);
    // The page gets no press: the click is on the browser frame.
    const press = { x, y, button: 'left' as const, frame: true };
    this.timeline.push({ type: 'mouseDown', t: this.timeline.now(), ...press });
    const onPress = control.control === 'tab';
    const result = onPress ? await this.cutOut(act) : undefined;
    await this.pace.sleep(this.options.pacing.pressDuration);
    this.timeline.push({ type: 'mouseUp', t: this.timeline.now(), ...press });
    const released = onPress ? (result as T) : await this.cutOut(act);
    await this.pace.sleep(this.options.pacing.afterClick);
    return released;
  }

  /**
   * Place of a control of the tab strip in the layout of the render options of the script,
   * with their preset. Undefined when the video has no tab strip, and in a cut or a speed
   * change.
   */
  private tabControl(control: TabControl): Point | undefined {
    if (this.region || this.options.render?.frame?.tabs === false) {
      return undefined;
    }
    if (!this.frameLayout) {
      const session: Session = {
        version: 1,
        name: this.options.name,
        createdAt: '',
        viewport: this.viewport,
        deviceScaleFactor: this.options.deviceScaleFactor,
        captureMode: this.options.capture.mode,
        frameSize: this.viewport,
        duration: 0,
        frames: [],
        cursor: [],
        events: [],
        render: this.options.render,
      };
      const options = resolveRenderOptions(
        session,
        { frame: { tabs: true } },
        BACKGROUND_PRESETS,
        0,
      );
      this.frameLayout = { options, layout: computeLayout(options, this.viewport) };
    }
    const { options, layout } = this.frameLayout;
    return tabControlAt(options, layout, this.browserTabs.views(), control);
  }

  private insideViewport(point: Point): boolean {
    const { width, height } = this.viewport;
    return point.x >= 0 && point.y >= 0 && point.x <= width && point.y <= height;
  }

  private tabPage(tab: number | Page): Page {
    if (typeof tab !== 'number') {
      return tab;
    }
    const pages = this.browserTabs.pages;
    if (!Number.isInteger(tab) || tab < 0 || tab >= pages.length) {
      throw new Error(
        `There is no tab ${tab}: the tab strip has ${pages.length} tabs, from 0 to ` +
          `${pages.length - 1}.`,
      );
    }
    return pages[tab];
  }

  /**
   * Waits until a new tab has loaded and its entrance animations have ended.
   */
  private async settle(page: Page, timeout: number): Promise<void> {
    await page.waitForLoadState('load', { timeout });
    await page.evaluate(settleAnimations, CAST_DEFAULTS.tabSettle).catch(() => 0);
  }

  /**
   * Runs the load of a page: in a cut only when the script asks for it with `cut: true`.
   */
  private load<T>(cut: boolean | undefined, fn: () => Promise<T>): Promise<T> {
    return cut ? this.cutOut(fn) : fn();
  }

  /**
   * Runs `fn` in a cut region, or as it is inside a cut or a speed change, which cannot
   * hold a cut.
   */
  private cutOut<T>(fn: () => Promise<T>): Promise<T> {
    if (this.region) {
      return fn();
    }
    return this.inRegion('cut', fn, (t, end) => this.push({ type: 'cut', t, end }));
  }

  caption(text: string, options: CaptionOptions = {}): Promise<void> {
    return this.step(`caption(${describeText(text)})`, async () => {
      const duration =
        options.duration ?? CAST_DEFAULTS.captionBase + CAST_DEFAULTS.captionPerChar * text.length;
      const { highlight } = options;
      const clip = this.clipOf?.(text);
      if (clip && !this.region) {
        // A voice starts when the voice of the caption before it is at its end.
        await this.rest(this.voiceEnd + VOICE_GAP - VOICE_LEAD - this.outputNow());
      }
      this.push({
        type: 'caption',
        t: this.timeline.now(),
        duration,
        text,
        ...(highlight ? { highlight } : {}),
      });
      if (clip) {
        this.voiceEnd = this.outputNow() + VOICE_LEAD + clip.duration;
      }
      if (options.wait) {
        await this.pace.sleep(duration);
      }
    });
  }

  spotlight(target: Target, options: SpotlightOptions = {}): Promise<void> {
    return this.step(`spotlight(${describeTarget(target)})`, async () => {
      const rect = await this.resolveRect(target);
      const duration = options.duration ?? CAST_DEFAULTS.spotlightDuration;
      const { padding, radius } = options;
      this.push({ type: 'spotlight', t: this.timeline.now(), duration, rect, padding, radius });
      if (options.wait) {
        await this.pace.sleep(duration);
      }
    });
  }

  marker(label: string): void {
    const t = this.timeline.now();
    this.push({ type: 'marker', t, label: String(label) });
    this.push({ type: 'action', t, end: t, call: `marker(${describeText(String(label))})` });
  }

  /**
   * Runs one Cast call. Remembers the innermost failing call for the error message.
   */
  private async step<T>(call: string, action: () => Promise<T>): Promise<T> {
    const t = this.timeline.now();
    try {
      const result = await action();
      // A tab that the page closed during the action is gone for the next call.
      await this.browserTabs.idle();
      this.lastCall = `cast.${call}`;
      return result;
    } catch (error) {
      if (typeof error === 'object' && error !== null && !this.failures.has(error)) {
        this.failures.set(error, { call: `cast.${call}`, t: this.timeline.now() });
      }
      throw error;
    } finally {
      this.timeline.push({ type: 'action', t, end: this.timeline.now(), call });
    }
  }

  private push(event: TimelineEvent): void {
    this.timeline.push(withoutUndefined(event));
  }

  /**
   * Output time of this moment: the record time without the cuts, at the playback rate
   * of the speed changes.
   */
  private outputNow(): number {
    const now = this.timeline.now();
    if (!this.region) {
      return now - this.removed;
    }
    return this.regionStart - this.removed + (now - this.regionStart) / this.regionRate;
  }

  private async inRegion<T>(
    kind: 'cut' | 'speed',
    fn: () => Promise<T>,
    done: (t: number, end: number) => void,
    rate = Infinity,
  ): Promise<T> {
    if (this.region) {
      throw new Error(
        `cast.${kind}() cannot run inside cast.${this.region}(): cut and speed regions do not nest. ` +
          `Move the cast.${kind}() call out of the cast.${this.region}() callback.`,
      );
    }
    this.region = kind;
    const t = this.timeline.now();
    this.regionStart = t;
    this.regionRate = rate;
    if (kind === 'cut') {
      await this.pace.capture(false);
    }
    try {
      return await fn();
    } finally {
      const end = kind === 'cut' ? await this.pace.capture(true) : this.timeline.now();
      this.region = undefined;
      this.removed += (end - t) * (1 - 1 / rate);
      done(t, end);
    }
  }

  private locatorOf(target: string | Locator): Locator {
    if (typeof target === 'string') {
      return this.page.locator(target);
    }
    if (target.page() !== this.page) {
      throw new Error(
        `The target ${describeTarget(target)} is on a page that is not in the active tab. ` +
          `Select its tab with cast.switchTab() first, or make the target from cast.page.`,
      );
    }
    return target;
  }

  private async resolve(target: Target, options: MoveOptions = {}): Promise<Resolved> {
    if (isPoint(target)) {
      if (!isRect(target)) {
        return { point: { x: target.x, y: target.y } };
      }
      return { point: this.pointIn(target, options.position), box: target };
    }
    const locator = this.locatorOf(target);
    const box = await this.stableBox(locator, options.timeout);
    return { point: this.pointIn(box, options.position), box, locator };
  }

  private async resolveRect(target: Target): Promise<Rect> {
    if (isPoint(target)) {
      const { x, y } = target;
      return isRect(target)
        ? { x, y, width: target.width, height: target.height }
        : { x, y, width: 0, height: 0 };
    }
    return this.stableBox(this.locatorOf(target));
  }

  /**
   * A point inside `box`: at `position` (fractions of the size), or near the center of the
   * visible part with a small random offset.
   */
  private pointIn(box: Rect, position?: { x: number; y: number }): Point {
    if (position) {
      return { x: box.x + box.width * position.x, y: box.y + box.height * position.y };
    }
    const area = intersect(box, { x: 0, y: 0, ...this.viewport }) ?? box;
    const jitterX = Math.min(area.width * 0.15, 8);
    const jitterY = Math.min(area.height * 0.15, 4);
    return {
      x: area.x + area.width / 2 + (this.motionRandom() * 2 - 1) * jitterX,
      y: area.y + area.height / 2 + (this.motionRandom() * 2 - 1) * jitterY,
    };
  }

  /**
   * Waits until the element is visible, scrolls it into view, and returns its bounding box
   * once two reads in a row give the same box.
   */
  private async stableBox(locator: Locator, timeout = this.timeout): Promise<Rect> {
    await locator.waitFor({ state: 'visible', timeout });
    const plan = await this.bringIntoView(locator, {
      block: 'center',
      ifNeeded: true,
      timeout,
      smooth: this.options.scrollBehavior === 'smooth',
    });
    // Without an animation that can move it, the box from the scroll plan is final: no
    // need to compare two boxes a frame apart.
    if (plan && !plan.inFrame && !plan.moving) {
      return plan.box;
    }
    // The time limit is for the page, so the scroll animation does not count.
    const deadline = Date.now() + timeout;
    const remaining = () => Math.max(1, deadline - Date.now());
    let previous = await locator.boundingBox({ timeout: remaining() });
    for (;;) {
      await this.pace.sleep(STABLE_INTERVAL);
      const box = await locator.boundingBox({ timeout: remaining() });
      if (box && previous && sameBox(box, previous)) {
        return box;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `${String(locator)} did not stop moving within ${timeout} ms ` +
            `(last bounding box: ${JSON.stringify(box)}).`,
        );
      }
      previous = box;
    }
  }

  private async clickTarget(target: Target, options: ClickOptions): Promise<void> {
    const resolved = await this.resolve(target, options);
    await this.moveCursor(resolved.point, options.duration);
    let ready: Promise<void> | undefined;
    if (resolved.locator && resolved.box) {
      // Outside the target, the click lands on whatever is at that point, like a real
      // click: a check that the target receives it would always fail.
      const check = !options.force && !isOutside(options.position);
      // The check runs during the pause before the press, so that it adds no time.
      ready = this.prepareClick(resolved.locator, resolved.box, check, options.timeout);
      ready.catch(() => {});
    }
    await this.pace.sleep(this.options.pacing.beforeClick);
    await ready;
    await this.pressButton(options.button ?? 'left', options.clickCount ?? 1, options.modifiers);
    await this.pace.sleep(options.afterClick ?? this.options.pacing.afterClick);
  }

  /**
   * Before the press: moves the cursor again when the element moved after the cursor
   * arrived, then makes sure that the click reaches it. One in-page check covers the usual
   * case; Playwright's trial click, with its waits and error messages, runs only when that
   * check fails, and for elements in a child frame.
   */
  private async prepareClick(
    locator: Locator,
    box: Rect,
    check: boolean,
    timeout?: number,
  ): Promise<void> {
    const state = await locator.evaluate(hitCheck, this.position, {
      timeout: timeout ?? this.timeout,
    });
    let current = box;
    if (state.inFrame) {
      current = await this.followTarget(locator, box, timeout);
    } else if (!sameBox(state.box, box)) {
      current = await this.followTarget(locator, box, timeout, state.box);
    } else if (state.receives || !check) {
      return;
    }
    if (check) {
      await this.checkActionable(locator, current, timeout);
    }
  }

  /**
   * Moves the cursor again when the element moved after the cursor arrived.
   * Keeps the same relative position inside the element. Returns the current box.
   */
  private async followTarget(
    locator: Locator,
    box: Rect,
    timeout?: number,
    moved?: Rect,
  ): Promise<Rect> {
    const now = moved ?? (await locator.boundingBox({ timeout: timeout ?? this.timeout }));
    if (now && sameBox(now, box)) {
      return now;
    }
    const current = await this.stableBox(locator, timeout);
    const fx = box.width > 0 ? (this.position.x - box.x) / box.width : 0.5;
    const fy = box.height > 0 ? (this.position.y - box.y) / box.height : 0.5;
    const point = { x: current.x + current.width * fx, y: current.y + current.height * fy };
    const distance = Math.hypot(point.x - this.position.x, point.y - this.position.y);
    await this.moveCursor(point, Math.min(250, moveDuration(distance, this.options.cursor)));
    return current;
  }

  /**
   * Runs the Playwright actionability checks at the exact cursor point, without clicking.
   */
  private async checkActionable(locator: Locator, box: Rect, timeout?: number): Promise<void> {
    const border = await locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        x: parseFloat(style.borderLeftWidth) || 0,
        y: parseFloat(style.borderTopWidth) || 0,
      };
    });
    const { x, y } = this.position;
    await locator.click({
      trial: true,
      position: { x: x - box.x - border.x, y: y - box.y - border.y },
      timeout: timeout ?? this.timeout,
    });
    // The trial run moves the mouse to a rounded point: put it back on the exact point.
    await this.page.mouse.move(x, y);
  }

  private async pressButton(
    button: MouseButton,
    clickCount: number,
    modifiers: Modifier[] = [],
  ): Promise<void> {
    const hold =
      clickCount > 1
        ? Math.min(this.options.pacing.pressDuration, 60)
        : this.options.pacing.pressDuration;
    for (const key of modifiers) {
      await this.pace.input(() => this.page.keyboard.down(key));
    }
    try {
      for (let count = 1; count <= clickCount; count++) {
        if (count > 1) {
          await this.pace.sleep(CAST_DEFAULTS.doubleClickGap);
        }
        await this.mouseDown(button, count);
        await this.pace.sleep(hold);
        await this.mouseUp(button, count);
      }
    } finally {
      for (const key of [...modifiers].reverse()) {
        await this.pace.input(() => this.page.keyboard.up(key));
      }
    }
  }

  private async mouseDown(button: MouseButton, clickCount: number): Promise<void> {
    const { x, y } = this.position;
    const t = await this.pace.input(() => this.page.mouse.down({ button, clickCount }));
    this.timeline.push({ type: 'mouseDown', t, x, y, button });
  }

  private async mouseUp(button: MouseButton, clickCount: number): Promise<void> {
    const { x, y } = this.position;
    const page = this.page;
    const t = await this.pace.input(() =>
      page.mouse.up({ button, clickCount }).catch((error: unknown) => {
        // A click that closes its page, such as a close button, can close it before the
        // release gets its answer.
        if (!page.isClosed()) {
          throw error;
        }
      }),
    );
    this.timeline.push({ type: 'mouseUp', t, x, y, button });
  }

  /**
   * Moves the cursor along a human-like path, sampled every few milliseconds. `toStrip`
   * marks a move to the tab strip, above the page.
   */
  private async moveCursor(
    to: Point,
    duration?: number,
    curvature = this.options.cursor.curvature,
    ease = moveEase,
    toStrip = false,
  ): Promise<void> {
    const from = this.position;
    const fromStrip = this.onStrip;
    this.onStrip = toStrip;
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    if (distance === 0) {
      return;
    }
    // Only a move to or from the tab strip leaves the page. To the strip, the path can go
    // up to a little above the middle of the tabs.
    const { width, height } = this.viewport;
    let area: Bounds = this.viewport;
    if (toStrip) {
      area = withPoint({ x: 0, y: 1.5 * to.y, width, height: height - 1.5 * to.y }, from);
    } else if (fromStrip) {
      area = withPoint(this.viewport, from);
    }
    this.frameMove = toStrip || fromStrip;
    try {
      // A move of less than one pixel takes no time, also with a duration.
      const length = (stretch: number) =>
        distance < 1 ? 0 : (duration ?? moveDuration(distance, this.options.cursor) * stretch);
      // A drag keeps the usual path: the element that it moves must not go past its place.
      if (this.options.cursor.human && ease === moveEase) {
        const move = humanMove(from, to, curvature, this.motionRandom, area);
        await this.follow(length(move.stretch), (progress) =>
          progress >= 1 ? to : move.path(progress),
        );
        return;
      }
      const path = cursorPath(from, to, curvature, this.motionRandom, area);
      await this.follow(length(1), (progress) => (progress >= 1 ? to : path(ease(progress))));
    } finally {
      this.frameMove = false;
    }
  }

  /**
   * Moves the cursor along `at`, which gives its place for a time progress of 0 to 1.
   */
  private follow(duration: number, at: (progress: number) => Point): Promise<void> {
    return this.pace.animate(duration, MOVE_TICK, (progress, t) => {
      const point = at(progress);
      this.position = point;
      this.cursorStyle.pointer = point;
      if (this.frameMove) {
        this.cursorStyle.outside(!this.insideViewport(point));
      }
      this.timeline.sample(point, t);
      return () => this.page.mouse.move(point.x, point.y);
    });
  }

  /**
   * The rectangle that a gesture shows: the target, or a small box at a point.
   */
  private async gestureBox(target: Target, timeout?: number): Promise<Rect> {
    const { point, box } = await this.resolve(target, { timeout });
    return (
      box ?? {
        x: point.x - POINT_BOX / 2,
        y: point.y - POINT_BOX / 2,
        width: POINT_BOX,
        height: POINT_BOX,
      }
    );
  }

  /**
   * Scrolls by wheel events at the cursor, with an ease-in-out over `duration`.
   */
  private async wheel(dx: number, dy: number, duration: number): Promise<void> {
    const target = { x: Math.round(dx), y: Math.round(dy) };
    let planned = { x: 0, y: 0 };
    const sent = { x: 0, y: 0 };
    await this.pace.animate(duration, SCROLL_TICK, (progress) => {
      const eased = easeInOutCubic(progress);
      const total = { x: Math.round(target.x * eased), y: Math.round(target.y * eased) };
      if (total.x === planned.x && total.y === planned.y) {
        return undefined;
      }
      planned = total;
      // A skipped step adds to the next one: the delta comes from what is already sent.
      return () => {
        const delta = { x: total.x - sent.x, y: total.y - sent.y };
        sent.x = total.x;
        sent.y = total.y;
        return this.page.mouse.wheel(delta.x, delta.y);
      };
    });
  }

  /**
   * Brings an element into view. Smooth: wheel steps over each scroll container, outer
   * to inner, with the cursor moved over the container first. Falls back to an instant
   * scroll when the wheel does not reach the element. Returns the last plan when the
   * element is in view after a smooth scroll: it holds the element box.
   */
  private async bringIntoView(
    locator: Locator,
    view: { block: Block; ifNeeded: boolean; timeout: number; smooth: boolean; duration?: number },
  ): Promise<ScrollPlan | undefined> {
    const { timeout } = view;
    if (view.smooth) {
      let last = { level: -1, distance: Infinity };
      for (let i = 0; i < MAX_SCROLL_STEPS; i++) {
        const plan = await locator.evaluate(
          planScroll,
          { block: view.block, ifNeeded: view.ifNeeded, cursor: this.position },
          { timeout },
        );
        const distance = Math.hypot(plan.dx, plan.dy);
        if (distance < 1 && plan.inView && !plan.inFrame) {
          return plan;
        }
        const stuck = plan.level === last.level && distance >= last.distance - 1;
        if (plan.inFrame || distance < 1 || !plan.point || stuck) {
          break;
        }
        last = { level: plan.level, distance };
        await this.moveCursor(plan.point);
        await this.wheel(plan.dx, plan.dy, view.duration ?? scrollDuration(distance));
        await locator.evaluate(scrollIdle, undefined, { timeout });
      }
    }
    await locator.scrollIntoViewIfNeeded({ timeout });
    return undefined;
  }

  /**
   * After Enter in `auto` indent mode: removes the indentation that the editor added and
   * that `wanted` does not have. Returns how many characters of `wanted` are already there.
   */
  private async alignIndent(wanted: string, delay: number, variance: number): Promise<number> {
    const read = () => this.page.evaluate(caretLinePrefix).catch(() => null);
    let present = await read();
    if (present === null || /\S/.test(present)) {
      return 0;
    }
    for (let presses = present.length; presses > 0 && !wanted.startsWith(present); presses--) {
      await this.pace.sleep(typingDelay('', delay, variance, this.typingRandom));
      await this.pace.input(() => this.page.keyboard.press('Backspace'));
      const after = await read();
      if (after === null || after.length >= present.length) {
        return 0;
      }
      present = after;
    }
    return wanted.startsWith(present) ? present.length : 0;
  }
}
