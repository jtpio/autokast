import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Rect, TerminalTheme } from '../types.ts';

/**
 * Name of the object that the terminal page puts on `window`.
 */
export const PAGE_API = '__autokastTerminal';

export const TERMINAL_ID = 'autokast-terminal';
export const APP_ID = 'autokast-app';

export type Side = 'left' | 'right' | 'top' | 'bottom';

export interface PageConfig {
  /**
   * Name of the binding that takes the messages of the page.
   */
  binding: string;
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  padding: number;
  theme: TerminalTheme;
  /**
   * The size of a recording in cells: the terminal takes this size, not the size of its pane.
   */
  grid?: { cols: number; rows: number };
  /**
   * With `grid`: selects the largest font size that shows the full grid in the pane.
   */
  fit: boolean;
  /**
   * The page that shows beside the terminal, and the part of the viewport of the terminal.
   */
  split?: { url: string; side: Side; size: number };
}

/**
 * A message from the terminal page: the terminal is ready, or it has input for the program.
 * `id` names one load of the page.
 * `user` is false for the reports that the terminal sends by itself, such as its answer to
 * a query of the program, a mouse report or a focus report.
 */
export type PageMessage =
  | { type: 'ready'; id: string; cols: number; rows: number }
  | { type: 'data'; data: string; user: boolean; binary?: boolean };

const THEMES: Record<'dark' | 'light', TerminalTheme> = {
  dark: {
    background: '#0d1117',
    foreground: '#e6edf3',
    cursor: '#e6edf3',
    cursorAccent: '#0d1117',
    selectionBackground: '#264f78',
    black: '#484f58',
    red: '#ff7b72',
    green: '#3fb950',
    yellow: '#d29922',
    blue: '#58a6ff',
    magenta: '#bc8cff',
    cyan: '#39c5cf',
    white: '#b1bac4',
    brightBlack: '#6e7681',
    brightRed: '#ffa198',
    brightGreen: '#56d364',
    brightYellow: '#e3b341',
    brightBlue: '#79c0ff',
    brightMagenta: '#d2a8ff',
    brightCyan: '#56d4dd',
    brightWhite: '#ffffff',
  },
  light: {
    background: '#ffffff',
    foreground: '#1f2328',
    cursor: '#1f2328',
    cursorAccent: '#ffffff',
    selectionBackground: '#b6d7ff',
    black: '#24292f',
    red: '#cf222e',
    green: '#116329',
    yellow: '#7d4e00',
    blue: '#0969da',
    magenta: '#8250df',
    cyan: '#1b7c83',
    white: '#6e7781',
    brightBlack: '#57606a',
    brightRed: '#a40e26',
    brightGreen: '#1a7f37',
    brightYellow: '#633c01',
    brightBlue: '#218bff',
    brightMagenta: '#a475f9',
    brightCyan: '#3192aa',
    brightWhite: '#8c959f',
  },
};

/**
 * The colors of a theme name, or a theme object over the dark or light colors: the one
 * that is nearer to its background.
 */
export function resolveTheme(
  theme: 'dark' | 'light' | TerminalTheme | undefined,
  colorScheme: 'light' | 'dark' | undefined,
): TerminalTheme {
  if (theme === undefined) {
    return THEMES[colorScheme ?? 'dark'];
  }
  if (typeof theme === 'string') {
    return THEMES[theme];
  }
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(theme.background ?? '');
  const light = hex
    ? hex.slice(1).reduce((sum, part) => sum + parseInt(part, 16), 0) > 382
    : colorScheme === 'light';
  return { ...THEMES[light ? 'light' : 'dark'], ...theme };
}

interface Assets {
  xterm: string;
  fit: string;
  css: string;
}

let assets: Promise<Assets> | undefined;

function loadAssets(): Promise<Assets> {
  const require = createRequire(import.meta.url);
  const read = (id: string) => readFile(require.resolve(id), 'utf8');
  assets ??= Promise.all([
    read('@xterm/xterm/lib/xterm.js'),
    read('@xterm/addon-fit/lib/addon-fit.js'),
    read('@xterm/xterm/css/xterm.css'),
  ]).then(([xterm, fit, css]) => ({ xterm, fit, css }));
  return assets;
}

interface Disposable {
  dispose(): void;
}

/**
 * The parts of the xterm.js API that the page uses.
 */
interface Xterm {
  cols: number;
  rows: number;
  options: { fontSize: number };
  loadAddon(addon: unknown): void;
  open(element: HTMLElement): void;
  resize(cols: number, rows: number): void;
  focus(): void;
  onKey(listener: (event: { key: string }) => void): Disposable;
  onData(listener: (data: string) => void): Disposable;
  onBinary(listener: (data: string) => void): Disposable;
}

interface XtermFit {
  fit(): void;
  proposeDimensions(): { cols: number; rows: number } | undefined;
}

interface XtermGlobals {
  Terminal: new (options: Record<string, unknown>) => Xterm;
  FitAddon: { FitAddon: new () => XtermFit };
}

/**
 * In-page: starts the terminal and connects it to the binding. Self-contained: the page
 * gets the source of this function.
 */
function boot(config: PageConfig, api: string, id: string): void {
  const globals = window as unknown as XtermGlobals & Record<string, unknown>;
  const term = new globals.Terminal({
    fontSize: config.fontSize,
    fontFamily: config.fontFamily,
    lineHeight: config.lineHeight,
    theme: config.theme,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: true,
  });
  const fit = new globals.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(document.getElementById(id)!);
  const { grid } = config;
  if (grid) {
    if (config.fit) {
      for (let size = 32; size >= 6; size -= 0.5) {
        term.options.fontSize = size;
        const room = fit.proposeDimensions();
        if (room && room.cols >= grid.cols && room.rows >= grid.rows) {
          break;
        }
      }
    }
    term.resize(grid.cols, grid.rows);
  } else {
    fit.fit();
  }
  const send = (message: PageMessage) => {
    const binding = globals[config.binding] as (message: PageMessage) => Promise<void>;
    Promise.resolve(binding(message)).catch(() => {});
  };
  let key: string | undefined;
  term.onKey((event) => {
    key = event.key;
  });
  term.onData((data) => {
    const user = data === key || !data.startsWith('\x1b');
    key = undefined;
    send({ type: 'data', data, user });
  });
  term.onBinary((data) => send({ type: 'data', data, user: false, binary: true }));
  const load = Math.random().toString(36).slice(2);
  globals[api] = { term, id: load };
  term.focus();
  send({ type: 'ready', id: load, cols: term.cols, rows: term.rows });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The CSS grid of the page: the terminal takes `size` of the viewport on its side.
 */
function layoutCss(split: PageConfig['split']): string {
  if (!split) {
    return `#${TERMINAL_ID} { grid-area: 1 / 1; }`;
  }
  const part = `${(split.size * 100).toFixed(3)}%`;
  const first = split.side === 'left' || split.side === 'top';
  const tracks = first ? `${part} minmax(0, 1fr)` : `minmax(0, 1fr) ${part}`;
  const horizontal = split.side === 'left' || split.side === 'right';
  const edge = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[split.side];
  return `body { grid-template-${horizontal ? 'columns' : 'rows'}: ${tracks}; }
#${TERMINAL_ID} { order: ${first ? 0 : 1}; border-${edge}: 1px solid rgba(128, 128, 128, 0.4); }
#${APP_ID} { order: ${first ? 1 : 0}; }`;
}

/**
 * The HTML of the terminal page: xterm.js in a pane and, in a split, the other page in
 * a frame beside it.
 */
export async function terminalHtml(config: PageConfig): Promise<string> {
  const { xterm, fit, css } = await loadAssets();
  const { background = '#000000' } = config.theme;
  const args = [config, PAGE_API, `${TERMINAL_ID}-screen`].map((arg) => JSON.stringify(arg));
  const inline = (source: string) => source.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Terminal</title>
<style>${css}
html, body { margin: 0; height: 100%; overflow: hidden; background: ${background}; }
body { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
#${TERMINAL_ID} { box-sizing: border-box; min-width: 0; min-height: 0; padding: ${config.padding}px; background: ${background}; }
#${TERMINAL_ID}-screen { width: 100%; height: 100%; }
#${TERMINAL_ID} .scrollbar { display: none !important; }
#${APP_ID} { width: 100%; height: 100%; border: 0; background: #ffffff; }
${layoutCss(config.split)}
</style>
</head>
<body>
<div id="${TERMINAL_ID}"><div id="${TERMINAL_ID}-screen"></div></div>
${config.split ? `<iframe id="${APP_ID}" src="${escapeHtml(config.split.url)}"></iframe>` : ''}
<script>${inline(xterm)}</script>
<script>${inline(fit)}</script>
<script>(${inline(boot.toString())})(${args.map(inline).join(', ')});</script>
</body>
</html>`;
}

interface PageWriter {
  id: string;
  term: { write(data: string, done: () => void): void };
}

/**
 * In-page: writes program output to the terminal, and resolves once the screen has it.
 * False when the page has no terminal, or is not the load `id`: a write that was on its
 * way to a page that loaded again must not show in the new page.
 */
export function writeOutput(args: { api: string; id: string; data: string }): Promise<boolean> {
  const writer = (window as unknown as Record<string, PageWriter | undefined>)[args.api];
  if (writer?.id !== args.id) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => writer.term.write(args.data, () => resolve(true)));
}

/**
 * In-page: gives the keyboard focus to the terminal.
 */
export function focusTerminal(api: string): void {
  (window as unknown as Record<string, { term?: { focus(): void } }>)[api]?.term?.focus();
}

interface BufferLine {
  translateToString(trimRight: boolean): string;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
}

interface PageTerminal {
  cols: number;
  rows: number;
  element: HTMLElement;
  buffer: { active: { viewportY: number; getLine(y: number): BufferLine | undefined } };
}

/**
 * In-page: the text on the screen of the terminal, one line for each row, without the
 * spaces at the end of a row and without the empty rows at the end.
 */
export function screenText(api: string): string {
  const term = (window as unknown as Record<string, { term?: PageTerminal }>)[api]?.term;
  if (!term) {
    return '';
  }
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let y = 0; y < term.rows; y++) {
    const line = buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? '';
    lines.push(line.replace(/\s+$/, ''));
  }
  while (lines.length > 0 && !lines[lines.length - 1]) {
    lines.pop();
  }
  return lines.join('\n');
}

export interface FindArgs {
  api: string;
  source: string;
  /**
   * Flags of a regular expression. Undefined when `source` is plain text.
   */
  flags?: string;
  last: boolean;
}

/**
 * In-page: the rectangle of the first match of a text on the screen of the terminal (the
 * last one with `last`), in viewport pixels. A match is inside one row. Null without a match.
 */
export function findText(args: FindArgs): Rect | null {
  const term = (window as unknown as Record<string, { term?: PageTerminal }>)[args.api]?.term;
  const screen = term?.element.querySelector('.xterm-screen');
  if (!term || !screen) {
    return null;
  }
  const area = screen.getBoundingClientRect();
  const cell = { width: area.width / term.cols, height: area.height / term.rows };
  const buffer = term.buffer.active;
  let found: Rect | null = null;
  for (let y = 0; y < term.rows; y++) {
    const line = buffer.getLine(buffer.viewportY + y);
    if (!line) {
      continue;
    }
    // A wide character takes two cells: `columns` gives the cell of each character.
    let text = '';
    const columns: number[] = [];
    for (let x = 0; x < term.cols; x++) {
      const item = line.getCell(x);
      if (!item || item.getWidth() === 0) {
        continue;
      }
      const chars = item.getChars() || ' ';
      for (let i = 0; i < chars.length; i++) {
        columns.push(x);
      }
      text += chars;
    }
    columns.push(term.cols);
    text = text.replace(/\s+$/, '');
    const matches: Array<{ start: number; end: number }> = [];
    if (args.flags === undefined) {
      for (let at = text.indexOf(args.source); at >= 0; at = text.indexOf(args.source, at + 1)) {
        matches.push({ start: at, end: at + args.source.length });
      }
    } else {
      const flags = args.flags.includes('g') ? args.flags : `${args.flags}g`;
      for (const match of text.matchAll(new RegExp(args.source, flags))) {
        if (match[0]) {
          matches.push({ start: match.index, end: match.index + match[0].length });
        }
      }
    }
    const match = args.last ? matches[matches.length - 1] : matches[0];
    if (!match) {
      continue;
    }
    const from = columns[match.start];
    const to = columns[match.end];
    found = {
      x: area.left + from * cell.width,
      y: area.top + y * cell.height,
      width: (to - from) * cell.width,
      height: cell.height,
    };
    if (!args.last) {
      break;
    }
  }
  return found;
}
