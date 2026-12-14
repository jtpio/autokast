import path from 'node:path';
import type {
  BrowserOptions,
  CaptureOptions,
  CursorMotionOptions,
  PacingOptions,
  RecordOptions,
  RenderOptions,
  Size,
  TerminalOptions,
  TypingOptions,
} from '../types.ts';
import { resolveTheme } from '../terminal/page.ts';
import type { ResolvedTerminal } from '../terminal/session.ts';
import { hashString } from './random.ts';

/**
 * Default record options.
 */
export const DEFAULTS = {
  name: 'screencast',
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 2,
  capture: { mode: 'realtime', fps: 60, clockLead: 600_000, format: 'jpeg', quality: 92 },
  cursor: { speed: 1, curvature: 0.2, minDuration: 220, maxDuration: 1000, human: false },
  typing: { delay: 45, variance: 0.35 },
  pacing: {
    startDelay: 400,
    endDelay: 900,
    beforeClick: 60,
    afterClick: 180,
    afterType: 120,
    pressDuration: 90,
  },
  scrollBehavior: 'smooth',
  timeout: 10_000,
  terminal: {
    side: 'left',
    size: 0.5,
    fontFamily:
      'ui-monospace, "SF Mono", Menlo, Consolas, "Cascadia Mono", "DejaVu Sans Mono", ' +
      '"Liberation Mono", monospace',
    lineHeight: 1,
    padding: 12,
  },
} as const;

/**
 * Defaults of the Cast calls, in milliseconds.
 */
export const CAST_DEFAULTS = {
  hoverHold: 450,
  zoomDuration: 900,
  /**
   * By default a camera move blocks only for this part of its duration, at most
   * `zoomWaitMax` ms: the next action overlaps the rest of the move.
   */
  zoomWaitPart: 0.35,
  zoomWaitMax: 320,
  spotlightDuration: 2000,
  captionBase: 1500,
  captionPerChar: 55,
  /**
   * Typing of a URL in the address bar: time for each character, the longest time for
   * the whole URL, and the pause between the last character and the page change.
   */
  addressPerChar: 32,
  addressMax: 1500,
  addressEnter: 380,
  addressShow: 2000,
  /**
   * Longest wait for the entrance animations of a new tab.
   */
  tabSettle: 2000,
  dragHold: 110,
  dragSlowdown: 1.6,
  dragMinDuration: 700,
  doubleClickGap: 70,
};

/**
 * Record options with every default applied.
 */
export interface ResolvedOptions {
  name: string;
  url?: string;
  viewport: Size;
  deviceScaleFactor: number;
  colorScheme?: 'light' | 'dark';
  blur: string[];
  sessionDir: string;
  browser: BrowserOptions;
  capture: Required<CaptureOptions>;
  cursor: Required<CursorMotionOptions>;
  typing: Required<TypingOptions>;
  pacing: Required<PacingOptions>;
  scrollBehavior: 'smooth' | 'instant';
  timeout: number;
  seed: number;
  terminal?: ResolvedTerminal;
  render?: RenderOptions;
}

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Invalid record options: ${message}`);
  }
}

function resolveTerminal(
  options: TerminalOptions,
  colorScheme?: 'light' | 'dark',
): ResolvedTerminal {
  const { command, replay } = options;
  const terminal = { ...DEFAULTS.terminal, ...options };
  const env: Record<string, string> = {};
  const variables = {
    ...process.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    ...options.env,
  };
  for (const [name, value] of Object.entries(variables)) {
    if (value !== undefined) {
      env[name] = String(value);
    }
  }
  check(
    command === undefined ||
      (typeof command === 'string' && command.trim() !== '') ||
      (Array.isArray(command) &&
        command.length > 0 &&
        command.every((part) => typeof part === 'string')),
    `terminal.command must be a command line or a list of a program and its arguments, ` +
      `got ${JSON.stringify(command)}`,
  );
  check(
    replay === undefined || (typeof replay === 'string' && replay.trim() !== ''),
    `terminal.replay must be the path of an asciicast file, got ${JSON.stringify(replay)}`,
  );
  check(
    ['left', 'right', 'top', 'bottom'].includes(terminal.side),
    `terminal.side must be "left", "right", "top" or "bottom", got ${JSON.stringify(terminal.side)}`,
  );
  check(
    terminal.size >= 0.1 && terminal.size <= 0.9,
    `terminal.size must be from 0.1 to 0.9, got ${terminal.size}`,
  );
  check(
    terminal.fontSize === undefined || terminal.fontSize > 0,
    `terminal.fontSize must be above 0, got ${terminal.fontSize}`,
  );
  check(
    terminal.lineHeight >= 1,
    `terminal.lineHeight must be 1 or more, got ${terminal.lineHeight}`,
  );
  check(terminal.padding >= 0, `terminal.padding must not be negative, got ${terminal.padding}`);
  return {
    command,
    cwd: path.resolve(options.cwd ?? '.'),
    env,
    replay: replay === undefined ? undefined : path.resolve(replay),
    side: terminal.side,
    size: terminal.size,
    fontSize: terminal.fontSize,
    fontFamily: terminal.fontFamily,
    lineHeight: terminal.lineHeight,
    padding: terminal.padding,
    theme: resolveTheme(options.theme, colorScheme),
  };
}

/**
 * Applies the defaults to record options and validates them.
 */
export function resolveOptions(options: RecordOptions = {}): ResolvedOptions {
  const name = options.name ?? DEFAULTS.name;
  const vertical = options.vertical ?? false;
  let viewport: Size = { ...DEFAULTS.viewport, ...options.viewport };
  if (vertical && viewport.width > viewport.height) {
    viewport = { width: viewport.height, height: viewport.width };
  }
  const deviceScaleFactor = options.deviceScaleFactor ?? DEFAULTS.deviceScaleFactor;
  const capture = { ...DEFAULTS.capture, ...options.capture };
  const cursor = {
    start: { x: viewport.width / 2, y: viewport.height / 2 },
    ...DEFAULTS.cursor,
    ...options.cursor,
  };
  const typing = { ...DEFAULTS.typing, ...options.typing };
  const pacing = { ...DEFAULTS.pacing, ...options.pacing };
  const timeout = options.timeout ?? DEFAULTS.timeout;
  const blur = options.blur ?? [];
  const safeName = name.replace(/[^\w.-]+/g, '-').replace(/^\.+/, '') || DEFAULTS.name;

  check(
    Number.isInteger(viewport.width) && Number.isInteger(viewport.height),
    `viewport must have integer width and height, got ${JSON.stringify(options.viewport)}`,
  );
  check(viewport.width > 0 && viewport.height > 0, 'viewport width and height must be above 0');
  check(deviceScaleFactor > 0, `deviceScaleFactor must be above 0, got ${deviceScaleFactor}`);
  check(capture.quality >= 0 && capture.quality <= 100, 'capture.quality must be 0-100');
  check(
    capture.mode === 'realtime' || capture.mode === 'frame-perfect',
    `capture.mode must be "realtime" or "frame-perfect", got ${JSON.stringify(capture.mode)}`,
  );
  check(capture.fps > 0 && capture.fps <= 240, `capture.fps must be 1-240, got ${capture.fps}`);
  check(
    Number.isFinite(capture.clockLead) && capture.clockLead >= 0,
    `capture.clockLead must be 0 or more milliseconds, got ${capture.clockLead}`,
  );
  check(cursor.speed > 0, `cursor.speed must be above 0, got ${cursor.speed}`);
  check(cursor.minDuration <= cursor.maxDuration, 'cursor.minDuration > cursor.maxDuration');
  check(typing.delay >= 0, 'typing.delay must not be negative');
  check(timeout > 0, `timeout must be above 0 ms, got ${timeout}`);
  check(
    Array.isArray(blur) &&
      blur.every((selector) => typeof selector === 'string' && selector.trim()),
    `blur must be a list of CSS selectors, got ${JSON.stringify(options.blur)}`,
  );

  return {
    name,
    url: options.url,
    viewport,
    deviceScaleFactor,
    colorScheme: options.colorScheme,
    blur,
    sessionDir: path.resolve(options.sessionDir ?? path.join('.autokast', safeName)),
    browser: options.browser ?? {},
    capture,
    cursor,
    typing,
    pacing,
    scrollBehavior: options.scrollBehavior ?? DEFAULTS.scrollBehavior,
    timeout,
    seed: options.seed ?? hashString(name),
    terminal: options.terminal ? resolveTerminal(options.terminal, options.colorScheme) : undefined,
    render: vertical ? { vertical: true, ...options.render } : options.render,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep-merges `overrides` into `base`. Plain objects merge; other values replace.
 * Undefined values in `overrides` are ignored.
 */
export function mergeOptions<T extends object>(base: T, overrides?: Partial<T>): T {
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value === undefined) {
      continue;
    }
    const current = result[key];
    result[key] =
      isPlainObject(current) && isPlainObject(value) ? mergeOptions(current, value) : value;
  }
  return result as T;
}
