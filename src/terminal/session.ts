import type { BrowserContext, Frame, FrameLocator, Locator, Page, Route } from 'playwright';
import type { Pace } from '../record/pace.ts';
import { sleep } from '../record/timeline.ts';
import type {
  Rect,
  Terminal,
  TerminalEvents,
  TerminalFindOptions,
  TerminalTheme,
  TerminalWaitOptions,
  TimelineEvent,
} from '../types.ts';
import { START_MARKER, readCast, writeCast, type CastEvent } from './asciicast.ts';
import {
  APP_ID,
  findText,
  focusTerminal,
  PAGE_API,
  screenText,
  TERMINAL_ID,
  terminalHtml,
  writeOutput,
  type PageMessage,
  type Side,
} from './page.ts';
import { ProgramSource, ReplaySource, type Source, type TerminalClock } from './source.ts';

export const TERMINAL_CAST = 'terminal.cast';

const BINDING = '__autokastTerminalMessage';
const TERMINAL_URL = 'http://autokast.localhost/terminal';
const TERMINAL_PATH = '/__autokast__/terminal';
const DEFAULT_FONT_SIZE = 14;
const READY_TIMEOUT = 15_000;
const POLL = 50;
const IDLE = 1000;
const SCREEN_TAIL = 12;
/**
 * Output that waits to show, in characters: above the first, the program stops until the
 * terminal is below the second.
 */
const HIGH_WATER = 1 << 20;
const LOW_WATER = 1 << 16;
const IDLE_HINT =
  ' (a program that blinks or animates while it waits is never idle: wait for a text)';

/**
 * Terminal options with every default applied.
 */
export interface ResolvedTerminal {
  command?: string | string[];
  cwd: string;
  env: Record<string, string>;
  replay?: string;
  side: Side;
  size: number;
  fontSize?: number;
  fontFamily: string;
  lineHeight: number;
  padding: number;
  theme: TerminalTheme;
}

export interface TerminalSettings {
  /**
   * The page that shows beside the terminal.
   */
  url?: string;
  /**
   * Default time limit of the waits, in milliseconds.
   */
  timeout: number;
}

/**
 * The clock of a terminal: the real clock, then the record time once the recording starts.
 */
class SessionClock implements TerminalClock {
  private readonly origin = performance.now();
  private pace?: Pace;
  private offset = 0;

  now(): number {
    return this.pace ? this.offset + this.pace.now() : performance.now() - this.origin;
  }

  sleep(ms: number): Promise<void> {
    if (!(ms > 0)) {
      return Promise.resolve();
    }
    return this.pace ? this.pace.sleep(ms) : sleep(ms);
  }

  follow(pace: Pace): void {
    this.offset = this.now() - pace.now();
    this.pace = pace;
  }
}

function describePattern(pattern: string | RegExp): string {
  return typeof pattern === 'string' ? JSON.stringify(pattern) : String(pattern);
}

function describeEvents(events: TerminalEvents): string {
  const parts = [
    ...(events.text === undefined ? [] : [`text: ${describePattern(events.text)}`]),
    ...(events.idle === undefined ? [] : [`idle: ${events.idle}`]),
    ...(events.exit ? ['exit: true'] : []),
  ];
  return `{ ${parts.join(', ')} }`;
}

function matches(text: string, pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') {
    return text.includes(pattern);
  }
  pattern.lastIndex = 0;
  return pattern.test(text);
}

/**
 * Removes the headers with which a server refuses to show in a frame.
 */
export function allowFrame(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (key === 'x-frame-options') {
      continue;
    }
    if (key === 'content-security-policy') {
      // The value can have more than one policy, with commas between them.
      const kept = value
        .split(',')
        .map((policy) =>
          policy
            .split(';')
            .filter((directive) => !/^\s*frame-ancestors\b/i.test(directive))
            .join(';'),
        )
        .filter((policy) => policy.trim())
        .join(',');
      if (kept) {
        result[name] = kept;
      }
      continue;
    }
    result[name] = value;
  }
  return result;
}

/**
 * A terminal in a page: xterm.js shows the output of a program, or of a recording, and
 * sends it the keys of the page. The program runs in Node; a binding and `page.evaluate`
 * connect the two, so no server is necessary.
 */
export class TerminalSession implements Terminal {
  /**
   * The address of the terminal page. In a split, it has the origin of the other page, so
   * that this page is in a same-origin frame: its cookies and its frame rules then apply
   * as in a tab.
   */
  readonly url: string;
  private readonly context: BrowserContext;
  private readonly options: ResolvedTerminal;
  private readonly settings: TerminalSettings;
  private readonly clock = new SessionClock();
  private readonly events: CastEvent[] = [];
  private source!: Source;
  private html = '';
  private page?: Page;
  private size = { cols: 80, rows: 24 };
  private started = false;
  private ready?: { resolve: () => void; reject: (error: unknown) => void };
  private attached = false;
  private generation = 0;
  private load = '';
  private throttled = false;
  private history = '';
  private pending = '';
  private flushing = false;
  private lastOutput = 0;
  private exit?: number;
  private timeoutScale = 1;
  /**
   * In frame-perfect mode, page time is slower than the real clock when the page paints
   * slowly, and the frame pump keeps it from going faster. The output of a live program
   * then shows at the page time that keeps its real pace from the last input.
   */
  private paced = false;
  private early = false;
  private anchor = { real: 0, clock: 0 };
  private lastDue = 0;
  private queue: Array<{ due: number; chunk: string }> = [];
  private queued = 0;
  private draining = false;

  private constructor(
    context: BrowserContext,
    options: ResolvedTerminal,
    settings: TerminalSettings,
  ) {
    this.context = context;
    this.options = options;
    this.settings = settings;
    this.url = settings.url ? new URL(TERMINAL_PATH, settings.url).href : TERMINAL_URL;
  }

  static async create(
    context: BrowserContext,
    options: ResolvedTerminal,
    settings: TerminalSettings,
  ): Promise<TerminalSession> {
    if (settings.url && !/^https?:/i.test(settings.url)) {
      throw new Error(
        `A terminal shows beside a page with an http or https URL only, got ${settings.url}.`,
      );
    }
    const terminal = new TerminalSession(context, options, settings);
    const recording = options.replay ? await readCast(options.replay) : undefined;
    terminal.source = recording
      ? new ReplaySource(recording.events, terminal.clock)
      : new ProgramSource(options);
    terminal.html = await terminalHtml({
      binding: BINDING,
      fontSize: options.fontSize ?? DEFAULT_FONT_SIZE,
      fontFamily: options.fontFamily,
      lineHeight: options.lineHeight,
      padding: options.padding,
      theme: options.theme,
      ...(recording ? { grid: { cols: recording.cols, rows: recording.rows } } : {}),
      fit: options.fontSize === undefined,
      ...(settings.url
        ? { split: { url: settings.url, side: options.side, size: options.size } }
        : {}),
    });
    await context.exposeBinding(BINDING, ({ page, frame }, message: PageMessage) =>
      terminal.receive(page, frame, message),
    );
    await context.route(
      (url) => url.href === terminal.url,
      (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: terminal.html }),
    );
    return terminal;
  }

  /**
   * True for a program, which runs in real time. False for a replay.
   */
  get live(): boolean {
    return this.source.live;
  }

  get locator(): Locator {
    return this.terminalPage.locator(`#${TERMINAL_ID}`);
  }

  get app(): FrameLocator {
    if (!this.settings.url) {
      throw new Error(
        `terminal.app is the page beside the terminal, and this script has no page: set the ` +
          `url option of the script to the address of the page.`,
      );
    }
    return this.terminalPage.frameLocator(`#${APP_ID}`);
  }

  private get terminalPage(): Page {
    if (!this.page) {
      throw new Error('The terminal is not open yet.');
    }
    return this.page;
  }

  /**
   * Opens the terminal page in `page` and starts the program.
   */
  async open(page: Page): Promise<void> {
    this.page = page;
    const ready = new Promise<void>((resolve, reject) => {
      this.ready = { resolve, reject };
    });
    // The page can fail before the wait below starts.
    ready.catch(() => {});
    await page.goto(this.url);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The terminal page did not start within ${READY_TIMEOUT} ms.`)),
        READY_TIMEOUT,
      );
    });
    await Promise.race([ready, late]).finally(() => clearTimeout(timer));
    if (this.settings.url && this.appFailed(page)) {
      // The server can refuse frames: load the page again without the headers that do so.
      await this.allowFrames(this.settings.url);
      await page.reload();
      if (this.appFailed(page)) {
        throw new Error(
          `The page ${this.settings.url} did not load beside the terminal. Make sure that ` +
            `its server runs.`,
        );
      }
    }
  }

  private appFailed(page: Page): boolean {
    const frame = page.frames().find((item) => item.parentFrame() === page.mainFrame());
    return !frame || frame.url().startsWith('chrome-error:');
  }

  private async allowFrames(url: string): Promise<void> {
    const { origin } = new URL(url);
    await this.context.route(
      (item) => item.origin === origin && item.href !== this.url,
      async (route: Route) => {
        const request = route.request();
        if (request.resourceType() !== 'document') {
          return route.fallback();
        }
        try {
          const response = await route.fetch({ maxRedirects: 0 });
          const headers = response.headers();
          if (response.status() >= 300 && response.status() < 400 && headers.location) {
            // The next address of a redirect does not come to this route. A page that goes
            // there does, and the frame then has the address of its page.
            const target = new URL(headers.location, request.url()).href;
            const cookies = headers['set-cookie'];
            await route.fulfill({
              contentType: 'text/html',
              headers: cookies ? { 'set-cookie': cookies } : {},
              body: `<script>location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')})</script>`,
            });
            return;
          }
          await route.fulfill({ response, headers: allowFrame(headers) });
        } catch {
          await route.abort().catch(() => {});
        }
      },
    );
  }

  /**
   * Starts the record time: the clock of the terminal then follows `pace`.
   */
  follow(pace: Pace, framePerfect: boolean): void {
    this.clock.follow(pace);
    this.timeoutScale = pace.timeoutScale;
    // Beside a page, the output keeps the pace of the page, which shows the effects of
    // the program when they come: the two then stay together.
    this.paced = framePerfect && this.source.live && !this.settings.url;
    this.early = framePerfect && this.source.live && !!this.settings.url;
    this.anchor = { real: performance.now(), clock: this.clock.now() };
    this.lastDue = this.anchor.clock;
    this.events.push({ t: this.anchor.clock, type: 'm', data: START_MARKER });
    if (this.source instanceof ReplaySource) {
      this.source.begin();
    }
  }

  /**
   * Stops the program.
   */
  close(): void {
    this.attached = false;
    this.source?.kill();
  }

  /**
   * Saves the output and the input of the terminal as an asciicast file.
   */
  async save(file: string): Promise<void> {
    await writeCast(file, { ...this.size, events: this.events });
  }

  /**
   * The event as the video shows it: with the address of the page beside the terminal, in
   * the place of the address of the page that has them both.
   */
  shown(event: TimelineEvent): TimelineEvent {
    const { url } = this.settings;
    return event.type === 'url' && event.url === this.url && url ? { ...event, url } : event;
  }

  /**
   * Problems of the recording to tell the user: a program that looks faster than it is,
   * and inputs of the script that were not those of the replay.
   */
  get warnings(): string[] {
    const { source } = this;
    const warnings: string[] = [];
    if (this.early) {
      warnings.push(
        `In frame-perfect mode, a program beside a page looks faster than it is, as all ` +
          `that comes from outside the page. Record it with capture.mode "realtime".`,
      );
    }
    if (source instanceof ReplaySource && source.mismatches.length > 0) {
      const { expected, got } = source.mismatches[0];
      const count = source.mismatches.length;
      warnings.push(
        `The input of the script was not the input of the terminal recording ` +
          `"${this.options.replay}" ${count} time${count === 1 ? '' : 's'}, first with ` +
          `${JSON.stringify(got)} where the recording has ${JSON.stringify(expected)}. The ` +
          `terminal shows the recording: make a new recording when the input changes.`,
      );
    }
    return warnings;
  }

  private async receive(page: Page, frame: Frame, message: PageMessage): Promise<void> {
    // The binding is in all frames of all pages: only the terminal page can use it.
    if (page !== this.page || frame !== page.mainFrame()) {
      return;
    }
    if (message.type === 'data') {
      this.input(message.binary ? Buffer.from(message.data, 'binary') : message.data, message.user);
      return;
    }
    const { cols, rows } = message;
    this.size = { cols, rows };
    this.load = message.id;
    try {
      if (this.started) {
        this.source.resize(cols, rows);
      } else {
        this.started = true;
        await this.source.start(this.size, {
          data: (chunk) => this.output(chunk),
          exit: (code) => {
            this.exit = code;
          },
        });
      }
    } catch (error) {
      this.ready?.reject(error);
      return;
    }
    // A page that loads again starts empty: it gets all the output up to now.
    this.generation++;
    this.attached = true;
    this.pending = this.history;
    void this.flush();
    this.ready?.resolve();
  }

  private input(data: string | Buffer, user: boolean): void {
    if (user) {
      this.anchor = { real: performance.now(), clock: this.clock.now() };
      this.events.push({ t: this.clock.now(), type: 'i', data: data.toString() });
    }
    this.source.write(data, user);
  }

  private output(chunk: string): void {
    if (!this.paced) {
      this.show(chunk);
      return;
    }
    const due = Math.max(this.lastDue, this.anchor.clock + (performance.now() - this.anchor.real));
    this.lastDue = due;
    this.queue.push({ due, chunk });
    this.queued += chunk.length;
    this.throttle();
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      return;
    }
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        await this.clock.sleep(this.queue[0].due - this.clock.now());
        while (this.queue.length > 0 && this.queue[0].due <= this.clock.now()) {
          const { chunk } = this.queue.shift()!;
          this.queued -= chunk.length;
          this.show(chunk);
        }
      }
    } catch {
      // The clock stopped with the recording: the call that waits for it has the error.
      this.queue = [];
      this.queued = 0;
    } finally {
      this.draining = false;
    }
  }

  private show(chunk: string): void {
    this.lastOutput = this.clock.now();
    this.events.push({ t: this.lastOutput, type: 'o', data: chunk });
    this.history += chunk;
    this.pending += chunk;
    this.throttle();
    void this.flush();
  }

  /**
   * Stops a program that writes faster than the terminal shows, until the terminal has
   * shown most of its output.
   */
  private throttle(): void {
    const waiting = this.pending.length + this.queued;
    if (!this.throttled && waiting > HIGH_WATER) {
      this.throttled = true;
      this.source.pause();
    } else if (this.throttled && waiting < LOW_WATER) {
      this.throttled = false;
      this.source.resume();
    }
  }

  /**
   * Sends the pending output to the page, one write at a time to keep its sequence.
   */
  private async flush(): Promise<void> {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    while (this.pending && this.attached && this.page) {
      const data = this.pending;
      const { generation, load } = this;
      this.pending = '';
      const written = await this.page
        .evaluate(writeOutput, { api: PAGE_API, id: load, data })
        .catch(() => false);
      if (!written && generation === this.generation) {
        this.attached = false;
      }
      this.throttle();
    }
    this.flushing = false;
  }

  /**
   * True while output waits to show: in the queue, or on its way to the page.
   */
  private get busy(): boolean {
    return this.queue.length > 0 || this.flushing || (this.attached && this.pending !== '');
  }

  /**
   * Checks the terminal until `check` gives a value, and fails at the time limit. `last`
   * is true when the program stopped and all its output is on the screen: with `final`,
   * the wait then fails at once, because nothing more can come.
   */
  private async poll<T>(
    what: string,
    options: TerminalWaitOptions | undefined,
    final: boolean,
    check: (last: boolean) => Promise<T | undefined> | T | undefined,
  ): Promise<T> {
    // The output of a replay, and of a paced program, comes in record time: their time
    // limit is in record time too, so that a slow page clock does not end the wait.
    const record = this.paced || !this.source.live;
    const now = record ? () => this.clock.now() : () => performance.now();
    const timeout = options?.timeout ?? this.settings.timeout * (record ? 1 : this.timeoutScale);
    const end = now() + timeout;
    for (;;) {
      // Read the state first: output that came before the check is then on the screen.
      const last = this.exit !== undefined && !this.busy;
      const value = await check(last);
      if (value !== undefined) {
        return value;
      }
      const stopped = final && last;
      if (stopped || now() > end) {
        throw new Error(
          `The terminal did not ${what}${stopped ? '' : ` within ${timeout} ms`}.\n` +
            (await this.state()),
        );
      }
      await this.clock.sleep(POLL);
    }
  }

  /**
   * The end of an error message: the state of the program and the last rows of the screen.
   */
  private async state(): Promise<string> {
    const lines: string[] = [];
    const { source } = this;
    if (source instanceof ReplaySource && source.held) {
      lines.push(
        'The terminal recording has no start marker, so it starts with the video: do not ' +
          'wait for the terminal in setup.',
      );
    } else if (source instanceof ReplaySource && source.waiting !== undefined) {
      lines.push(
        `The terminal recording waits for the input ${JSON.stringify(source.waiting)}: ` +
          `the script must give this input first.`,
      );
    } else if (this.exit !== undefined) {
      lines.push(
        source instanceof ReplaySource
          ? 'The terminal recording is at its end.'
          : `The program of the terminal stopped with exit code ${this.exit}.`,
      );
    }
    const screen = (await this.text().catch(() => '')).split('\n').slice(-SCREEN_TAIL);
    lines.push('Terminal screen (last rows):', ...screen.map((line) => `  ${line}`));
    return lines.join('\n');
  }

  /**
   * A check for `poll`: true once the program gave no output for `ms`, from now on.
   */
  private quiet(ms: number): () => true | undefined {
    const start = this.clock.now();
    return () =>
      this.clock.now() - Math.max(start, this.lastOutput) >= ms && !this.busy ? true : undefined;
  }

  text(): Promise<string> {
    return this.terminalPage.evaluate(screenText, PAGE_API);
  }

  async waitForText(pattern: string | RegExp, options?: TerminalWaitOptions): Promise<void> {
    await this.poll(`show ${describePattern(pattern)}`, options, true, async () =>
      matches(await this.text(), pattern) ? true : undefined,
    );
  }

  async waitForIdle(ms = IDLE, options?: TerminalWaitOptions): Promise<void> {
    await this.poll(`stay without output for ${ms} ms${IDLE_HINT}`, options, false, this.quiet(ms));
  }

  waitForExit(options?: TerminalWaitOptions): Promise<number> {
    return this.poll('stop its program', options, false, (last) => (last ? this.exit : undefined));
  }

  async waitFor(
    events: TerminalEvents,
    options?: TerminalWaitOptions,
  ): Promise<'text' | 'idle' | 'exit'> {
    const { text, idle, exit } = events;
    if (text === undefined && idle === undefined && !exit) {
      throw new Error('terminal.waitFor needs one of text, idle and exit.');
    }
    const quiet = idle === undefined ? undefined : this.quiet(idle);
    const parts = [
      ...(text === undefined ? [] : [`show ${describePattern(text)}`]),
      ...(idle === undefined ? [] : [`stay without output for ${idle} ms`]),
      ...(exit ? ['stop its program'] : []),
    ];
    return this.poll(parts.join(' or '), options, !quiet && !exit, async (last) => {
      if (text !== undefined && matches(await this.text(), text)) {
        return 'text';
      }
      if (exit && last) {
        return 'exit';
      }
      return quiet?.() && 'idle';
    });
  }

  find(pattern: string | RegExp, options: TerminalFindOptions = {}): Promise<Rect> {
    const args = {
      api: PAGE_API,
      last: options.last ?? false,
      ...(typeof pattern === 'string'
        ? { source: pattern }
        : { source: pattern.source, flags: pattern.flags }),
    };
    return this.poll(`show ${describePattern(pattern)} in one row`, options, true, async () => {
      return (await this.terminalPage.evaluate(findText, args)) ?? undefined;
    });
  }

  write(data: string): void {
    this.input(data, true);
  }

  async focus(): Promise<void> {
    await this.terminalPage.evaluate(focusTerminal, PAGE_API);
  }
}

/**
 * The terminal of a Cast: each wait is a Cast call, so that it shows in the timeline and
 * an error names it.
 */
export function castTerminal(
  terminal: Terminal,
  step: <T>(call: string, action: () => Promise<T>) => Promise<T>,
): Terminal {
  return {
    get locator() {
      return terminal.locator;
    },
    get app() {
      return terminal.app;
    },
    text: () => terminal.text(),
    waitForText: (pattern, options) =>
      step(`terminal.waitForText(${describePattern(pattern)})`, () =>
        terminal.waitForText(pattern, options),
      ),
    waitForIdle: (ms, options) =>
      step(`terminal.waitForIdle(${ms ?? ''})`, () => terminal.waitForIdle(ms, options)),
    waitForExit: (options) => step('terminal.waitForExit()', () => terminal.waitForExit(options)),
    waitFor: (events, options) =>
      step(`terminal.waitFor(${describeEvents(events)})`, () => terminal.waitFor(events, options)),
    find: (pattern, options) =>
      step(`terminal.find(${describePattern(pattern)})`, () => terminal.find(pattern, options)),
    write: (data) => terminal.write(data),
    focus: () => terminal.focus(),
  };
}
