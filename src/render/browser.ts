import type { SKRSContext2D } from '@napi-rs/canvas';
import type {
  ChromeClickEvent,
  CursorSample,
  MouseButtonEvent,
  Point,
  Rect,
  TabEvent,
  TimelineEvent,
  UrlEvent,
} from '../types.ts';
import { clamp, easing, smoothstep } from './easing.ts';
import type { TimedEvent } from './timeline.ts';

/**
 * Height of the browser toolbar, and of the tab strip above it, in units.
 */
export const BROWSER_BAR = 52;
export const TAB_STRIP = 42;

/**
 * Space above the tabs in the tab strip, in units.
 */
export const TAB_INSET = 7;

/**
 * Time the typed address stays in the focused field before the page opens, and the time
 * the focus ring takes to appear, in milliseconds.
 */
const ENTER = 380;
const FOCUS = 260;

/**
 * What the address bar shows at one time. The host has the full tone and the rest of the
 * address a lower tone. `focus` is 0 to 1: the field is larger while a URL is typed in it
 * (with a `caret`) or while the script shows the URL.
 */
export interface Address {
  host: string;
  path: string;
  focus: number;
  caret?: boolean;
}

/**
 * Splits a URL into the host and the rest, without the scheme. `origin` replaces the
 * origin of the URL; it can have a path, as in `jupyterlite.github.io/demo`.
 */
export function splitAddress(url: string, origin = ''): { host: string; path: string } {
  let host = url;
  let path = '';
  // Text such as `example.org/docs` has no scheme: read it as a web address.
  const plain = !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^about:|\s/.test(url);
  try {
    const parsed = new URL(plain ? `https://${url}` : url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      host = parsed.host;
      path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // Not a URL: show the text as it is.
  }
  const base = origin.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (base) {
    const slash = base.indexOf('/');
    host = slash < 0 ? base : base.slice(0, slash);
    path = `${slash < 0 ? '' : base.slice(slash)}${path}`;
  }
  return { host, path: path === '/' ? '' : path };
}

/**
 * The address bar at output time `t`: the latest address of the page, as typed text while
 * a `cast.goto` types it. `urls` are in output time order.
 */
export function addressAt(
  urls: TimedEvent<UrlEvent>[],
  t: number,
  options: { address: boolean | string; origin: string },
): Address {
  if (options.address === false) return { host: '', path: '', focus: 0 };
  if (typeof options.address === 'string') return { ...splitAddress(options.address), focus: 0 };
  const event = urls.findLast((e) => e.out <= t);
  const full = splitAddress(event?.url ?? '', options.origin);
  const typing = event?.typing ?? 0;
  const show = event?.show ?? 0;
  const age = event ? t - event.out : 0;
  if (show > 0 && age < show) {
    return {
      ...full,
      focus: Math.min(smoothstep(0, FOCUS, age), smoothstep(show, show - FOCUS, age)),
    };
  }
  if (typing <= 0 || age >= typing + ENTER) return { ...full, focus: 0 };
  const length = full.host.length + full.path.length;
  const shown = Math.min(length, Math.ceil((age / typing) * length));
  return {
    host: full.host.slice(0, shown),
    path: full.path.slice(0, Math.max(0, shown - full.host.length)),
    focus: smoothstep(0, FOCUS, age),
    caret: true,
  };
}

const THEMES = {
  light: {
    strip: '#e2e2e0',
    toolbar: '#f7f7f6',
    tabText: '#1d1d21',
    tabTextDim: '#5d5d63',
    tabLine: 'rgba(0, 0, 0, 0.16)',
    icon: '#6a6a70',
    field: 'rgba(0, 0, 0, 0.055)',
    fieldFocus: '#ffffff',
    host: '#1d1d21',
    path: '#77777d',
    ring: '59, 130, 246',
  },
  dark: {
    strip: '#1d1d20',
    toolbar: '#2e2e32',
    tabText: '#ededf1',
    tabTextDim: '#a4a4ab',
    tabLine: 'rgba(255, 255, 255, 0.14)',
    icon: '#a3a3aa',
    field: 'rgba(255, 255, 255, 0.075)',
    fieldFocus: '#1a1a1d',
    host: '#ededf1',
    path: '#9a9aa2',
    ring: '96, 165, 250',
  },
};

/**
 * How much larger the address field is while a URL is typed in it. The text must be easy
 * to read in a video that shows the whole window.
 */
const LENS = 1.55;

type Theme = (typeof THEMES)['light'];

/**
 * Colors of the tab strip and of the toolbar below it.
 */
export function tabColors(dark: boolean): { strip: string; toolbar: string } {
  const { strip, toolbar } = THEMES[dark ? 'dark' : 'light'];
  return { strip, toolbar };
}

/**
 * Place of the address field on the toolbar `row`: in the middle of the window, clear of
 * the buttons on the left. `left` is the first free x after the window buttons.
 */
function fieldBox(row: Rect, unit: number, left: number): Rect {
  const height = 34 * unit;
  const controls = left + 110 * unit - row.x;
  const width = Math.max(
    40 * unit,
    Math.min(760 * unit, row.width * 0.56, row.width - 2 * controls),
  );
  return {
    x: row.x + (row.width - width) / 2,
    y: row.y + (row.height - height) / 2,
    width,
    height,
  };
}

/**
 * Draws the address field with its text. With `focus`, the field has the focus colors and
 * a ring, and a caret after the text while a URL is typed.
 */
function drawField(
  ctx: SKRSContext2D,
  box: Rect,
  unit: number,
  theme: Theme,
  address: Address,
  focus: number,
): void {
  const u = unit;
  const cy = box.y + box.height / 2;
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.width, box.height, box.height / 2);
  if (focus > 0) {
    ctx.fillStyle = theme.fieldFocus;
    ctx.fill();
    ctx.lineWidth = 1.4 * u;
    ctx.strokeStyle = `rgba(${theme.ring}, 0.95)`;
    ctx.stroke();
  } else {
    ctx.fillStyle = theme.field;
    ctx.fill();
  }
  ctx.font = `500 ${15 * u}px Inter, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const pad = 17 * u;
  const room = box.width - 2 * pad;
  let { host, path } = address;
  const measure = (text: string) => ctx.measureText(text).width;
  while (path.length > 1 && measure(`${host}${path}`) > room) path = `${path.slice(0, -2)}…`;
  while (host.length > 1 && measure(`${host}${path}`) > room) host = `${host.slice(0, -2)}…`;
  const ty = cy + 0.5 * u;
  ctx.fillStyle = theme.host;
  ctx.fillText(host, box.x + pad, ty);
  ctx.fillStyle = theme.path;
  ctx.fillText(path, box.x + pad + measure(host), ty);
  if (focus > 0 && address.caret) {
    ctx.fillStyle = theme.host;
    const caret = box.x + pad + measure(`${host}${path}`) + 1.5 * u;
    ctx.fillRect(caret, cy - 9.5 * u, 1.5 * u, 19 * u);
  }
}

/**
 * Draws the controls of the browser toolbar in `row`: back, forward and reload, and the
 * address field in the middle. The caller draws the bar and the window buttons. `left` is
 * the first free x after the window buttons.
 */
export function drawBrowserBar(
  ctx: SKRSContext2D,
  row: Rect,
  unit: number,
  dark: boolean,
  left: number,
  address: Address,
): void {
  const u = unit;
  const theme = THEMES[dark ? 'dark' : 'light'];
  const cy = row.y + row.height / 2;
  ctx.save();
  ctx.lineWidth = 1.7 * u;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = theme.icon;
  const chevron = (x: number, direction: 1 | -1) => {
    ctx.beginPath();
    ctx.moveTo(x + direction * 3 * u, cy - 5.5 * u);
    ctx.lineTo(x - direction * 3 * u, cy);
    ctx.lineTo(x + direction * 3 * u, cy + 5.5 * u);
    ctx.stroke();
  };
  const x0 = left + 22 * u;
  chevron(x0, 1);
  ctx.globalAlpha = 0.4;
  chevron(x0 + 30 * u, -1);
  ctx.globalAlpha = 1;
  // Reload: an arc that is open at the top right, and ends in the corner of an arrow head.
  const rx = x0 + 62 * u;
  const r = 6.2 * u;
  const corner = { x: rx + 1.22 * r, y: cy - 0.22 * r };
  const head = 0.66 * r;
  ctx.beginPath();
  ctx.arc(rx, cy, r, 0.11 * Math.PI, 1.75 * Math.PI);
  ctx.lineTo(corner.x, corner.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(corner.x, corner.y - head);
  ctx.lineTo(corner.x, corner.y);
  ctx.lineTo(corner.x - head, corner.y);
  ctx.stroke();
  drawField(ctx, fieldBox(row, u, left), u, theme, address, 0);
  ctx.restore();
}

/**
 * Draws the address field larger, above the toolbar `row`, while a URL is typed in it.
 * Call it after the page content: the larger field covers the edge of the bar.
 */
export function drawAddressLens(
  ctx: SKRSContext2D,
  row: Rect,
  unit: number,
  dark: boolean,
  left: number,
  address: Address,
): void {
  if (address.focus <= 0) return;
  const box = fieldBox(row, unit, left);
  // The larger field must stay clear of the buttons on the left.
  const room = row.width - 2 * (left + 118 * unit - row.x);
  const width = Math.min(box.width, room / LENS);
  box.x += (box.width - width) / 2;
  box.width = width;
  const grow = 1 - (1 - address.focus) ** 3;
  const scale = 1 + (LENS - 1) * grow;
  ctx.save();
  ctx.translate(box.x + box.width / 2, box.y + box.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-box.x - box.width / 2, -box.y - box.height / 2);
  ctx.shadowColor = `rgba(0, 0, 0, ${(dark ? 0.5 : 0.22) * grow})`;
  ctx.shadowBlur = 22 * unit;
  ctx.shadowOffsetY = 6 * unit;
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.width, box.height, box.height / 2);
  ctx.fillStyle = THEMES[dark ? 'dark' : 'light'].fieldFocus;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  drawField(ctx, box, unit, THEMES[dark ? 'dark' : 'light'], address, 1);
  ctx.restore();
}

/**
 * Times of the tab animations, in milliseconds: a new tab grows to its width, a closed
 * tab shrinks, and the active look moves to the selected tab.
 */
const TAB_OPEN = 280;
const TAB_CLOSE = 220;
const TAB_SELECT = 150;

const easeOut = easing('easeOutCubic');

/**
 * One tab of the tab strip at one time. `size` is 0 to 1 while the tab opens or closes,
 * and `active` is 0 to 1 while the tab becomes active or stops being active.
 */
export interface TabView {
  id: number;
  title: string;
  size: number;
  active: number;
}

/**
 * The tabs of the tab strip at output time `t`, in the order of the strip. `events` are in
 * output time order. The tabs open at time 0 or before are there from the start.
 */
export function tabsAt(events: TimedEvent<TabEvent>[], t: number): TabView[] {
  const order: { id: number; title: string; open: number; close?: number }[] = [];
  const selects: { id: number; out: number }[] = [];
  for (const e of events) {
    if (e.out > t) break;
    const tab = order.find((item) => item.id === e.tab && item.close === undefined);
    if (e.action === 'open') {
      const live = order.filter((item) => item.close === undefined);
      const before = live[(e.index ?? live.length) - 1];
      const at = before ? order.indexOf(before) + 1 : 0;
      order.splice(at, 0, { id: e.tab, title: e.title ?? '', open: e.out });
      selects.push({ id: e.tab, out: e.out });
    } else if (!tab) {
      continue;
    } else if (e.action === 'select') {
      selects.push({ id: e.tab, out: e.out });
    } else if (e.action === 'close') {
      tab.close = e.out;
    } else if (e.action === 'title') {
      tab.title = e.title ?? '';
    }
  }
  const current = selects.at(-1);
  const previous = selects.findLast((item) => item.id !== current?.id);
  const mix =
    !current || current.out <= 0 ? 1 : smoothstep(current.out, current.out + TAB_SELECT, t);
  return order
    .filter((tab) => tab.close === undefined || t < tab.close + TAB_CLOSE)
    .map((tab) => {
      const grown = tab.open <= 0 ? 1 : easeOut((t - tab.open) / TAB_OPEN);
      const shrunk = tab.close === undefined ? 1 : 1 - easeOut((t - tab.close) / TAB_CLOSE);
      const active =
        tab.id === current?.id
          ? mix
          : tab.id === previous?.id && tab.close === undefined
            ? 1 - mix
            : 0;
      return { id: tab.id, title: tab.title, size: Math.min(grown, shrunk), active };
    });
}

/**
 * A control of the tab strip: a tab, the close button of a tab, or the new tab button.
 */
export type TabControl = Pick<ChromeClickEvent, 'control' | 'tab'>;

/**
 * Places in the tab strip `row`, from `left`: the x and width of each tab, the x of the
 * button that opens a new tab, and the top, bottom and middle of the tabs.
 */
interface StripPlaces {
  tabs: { x: number; width: number }[];
  plus: number;
  top: number;
  bottom: number;
  cy: number;
}

function stripPlaces(row: Rect, unit: number, left: number, tabs: TabView[]): StripPlaces {
  const u = unit;
  const top = row.y + TAB_INSET * u;
  const bottom = row.y + row.height;
  const start = left + 10 * u;
  const room = row.x + row.width - start - 56 * u;
  // A tab has the width of a browser tab, and less when many tabs share the strip.
  const count = tabs.reduce((sum, tab) => sum + tab.size, 0);
  const full = clamp(room / Math.max(1, count), 72 * u, 256 * u);
  const places: StripPlaces['tabs'] = [];
  let x = start;
  for (const tab of tabs) {
    places.push({ x, width: full * tab.size });
    x += full * tab.size;
  }
  return { tabs: places, plus: x + 20 * u, top, bottom, cy: (top + bottom) / 2 };
}

/**
 * True when a tab shows its close button: the active tab, and a tab that is wide enough.
 */
function showsClose(width: number, active: number, unit: number): boolean {
  return width > 110 * unit || (active >= 0.5 && width > 48 * unit);
}

/**
 * Middle of a control of the tab strip, in the units of `row`. Undefined when the strip
 * does not show the control.
 */
export function tabControlPoint(
  row: Rect,
  unit: number,
  left: number,
  tabs: TabView[],
  control: TabControl,
): { x: number; y: number } | undefined {
  const places = stripPlaces(row, unit, left, tabs);
  if (control.control === 'new') {
    return { x: places.plus, y: places.cy };
  }
  const i = tabs.findIndex((tab) => tab.id === control.tab);
  if (i < 0) {
    return undefined;
  }
  const { x, width } = places.tabs[i];
  if (control.control === 'tab') {
    return { x: x + width / 2, y: places.cy };
  }
  return showsClose(width, tabs[i].active, unit)
    ? { x: x + width - 18 * unit, y: places.cy }
    : undefined;
}

/**
 * The shape of the active tab: round top corners, and curves at the bottom that join the
 * toolbar below.
 */
function tabShape(
  ctx: SKRSContext2D,
  x: number,
  top: number,
  width: number,
  bottom: number,
  u: number,
): void {
  const r = Math.min(9 * u, width / 2);
  const flare = 7 * u;
  ctx.beginPath();
  ctx.moveTo(x - flare, bottom);
  ctx.arc(x - flare, bottom - flare, flare, Math.PI / 2, 0, true);
  ctx.lineTo(x, top + r);
  ctx.arcTo(x, top, x + r, top, r);
  ctx.lineTo(x + width - r, top);
  ctx.arcTo(x + width, top, x + width, top + r, r);
  ctx.lineTo(x + width, bottom - flare);
  ctx.arc(x + width + flare, bottom - flare, flare, Math.PI, Math.PI / 2, true);
  ctx.closePath();
}

/**
 * `text`, cut with an ellipsis when it is wider than `room`. The search halves the length
 * at each step: a title can be a long address.
 */
function fitText(ctx: SKRSContext2D, text: string, room: number): string {
  if (ctx.measureText(text).width <= room) return text;
  const cut = (length: number) => `${text.slice(0, length).trimEnd()}…`;
  let low = 1;
  let high = text.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (ctx.measureText(cut(middle)).width <= room) low = middle;
    else high = middle - 1;
  }
  return cut(low);
}

/**
 * A plain page icon for a tab: a globe.
 */
function drawGlobe(ctx: SKRSContext2D, cx: number, cy: number, u: number, color: string): void {
  const r = 7 * u;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3 * u;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(cx, cy, r * 0.42, r, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx + r, cy);
  ctx.stroke();
}

/**
 * Draws the tabs in the tab strip `row`, from `left`, and the button that opens a new tab
 * after them. The caller fills the strip; the active tab has the color of the toolbar.
 */
export function drawTabStrip(
  ctx: SKRSContext2D,
  row: Rect,
  unit: number,
  dark: boolean,
  left: number,
  tabs: TabView[],
): void {
  const u = unit;
  const theme = THEMES[dark ? 'dark' : 'light'];
  const { tabs: places, plus, top, bottom, cy } = stripPlaces(row, u, left, tabs);
  ctx.save();
  // Separators between two tabs that do not look active.
  ctx.fillStyle = theme.tabLine;
  tabs.forEach((tab, i) => {
    const next = tabs[i + 1];
    if (!next) return;
    const alpha = (1 - tab.active) * (1 - next.active) * Math.min(tab.size, next.size);
    if (alpha <= 0) return;
    ctx.globalAlpha = alpha;
    ctx.fillRect(places[i + 1].x - 0.5 * u, top + 8 * u, u, bottom - top - 16 * u);
  });
  ctx.globalAlpha = 1;
  tabs.forEach((tab, i) => {
    const { x: x0, width } = places[i];
    if (width < 1) return;
    if (tab.active > 0) {
      ctx.globalAlpha = tab.active;
      ctx.fillStyle = theme.toolbar;
      tabShape(ctx, x0, top, width, bottom, u);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, top, width, bottom - top);
    ctx.clip();
    ctx.globalAlpha = smoothstep(0.35, 1, tab.size);
    drawGlobe(ctx, x0 + 22 * u, cy, u, theme.icon);
    const close = showsClose(width, tab.active, u);
    ctx.font = `500 ${13 * u}px Inter, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const textX = x0 + 38 * u;
    const textRoom = x0 + width - textX - (close ? 30 : 10) * u;
    const title = fitText(ctx, tab.title, textRoom);
    ctx.fillStyle = tab.active >= 0.5 ? theme.tabText : theme.tabTextDim;
    if (textRoom > 8 * u) ctx.fillText(title, textX, cy + 0.5 * u);
    if (close) {
      const cx = x0 + width - 18 * u;
      const arm = 4 * u;
      ctx.strokeStyle = theme.icon;
      ctx.lineWidth = 1.4 * u;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy - arm);
      ctx.lineTo(cx + arm, cy + arm);
      ctx.moveTo(cx + arm, cy - arm);
      ctx.lineTo(cx - arm, cy + arm);
      ctx.stroke();
    }
    ctx.restore();
  });
  // The button that opens a new tab.
  const px = plus;
  const py = cy;
  const arm = 6.5 * u;
  ctx.strokeStyle = theme.icon;
  ctx.lineWidth = 1.6 * u;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(px - arm, py);
  ctx.lineTo(px + arm, py);
  ctx.moveTo(px, py - arm);
  ctx.lineTo(px, py + arm);
  ctx.stroke();
  ctx.restore();
}

/**
 * Longest time between two cursor samples of one move, in milliseconds.
 */
const MOVE_GAP = 60;

/**
 * Moves the clicks on the browser frame to the place where this render draws each control
 * (`place`). The recording put the cursor where the layout of the script draws it: another
 * output size or padding moves the controls. The correction grows while the cursor comes
 * to the control and goes away during its next move. Times are record times.
 */
export function placeChromeClicks(
  cursor: CursorSample[],
  events: TimelineEvent[],
  place: (event: ChromeClickEvent) => Point,
): { cursor: CursorSample[]; events: TimelineEvent[] } {
  const clicks = events.filter((e): e is ChromeClickEvent => e.type === 'chromeClick');
  const shifts = clicks
    .map((click) => {
      const to = place(click);
      return { click, dx: to.x - click.x, dy: to.y - click.y };
    })
    .filter(({ dx, dy }) => Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01);
  if (shifts.length === 0) return { cursor, events };
  const samples = cursor.map((sample) => ({ ...sample }));
  const moved = events.map((e) => ({ ...e }));
  for (const { click, dx, dy } of shifts) {
    const away = (p: Point) => Math.hypot(p.x - click.x, p.y - click.y);
    const weights = new Map<number, number>();
    // The way in: the share of the distance to the control that the cursor has done.
    const from = cursor.findLast((s) => s.t <= click.t) ?? cursor.find((s) => s.t >= click.t);
    const reach = from ? away(from) : 0;
    cursor.forEach((s, i) => {
      if (s.t >= click.t && s.t <= click.at) {
        weights.set(i, reach > 0 ? clamp(1 - away(s) / reach, 0, 1) : 1);
      }
    });
    // On the control, then the way out: the next move, until the cursor stops.
    const leave = cursor.findIndex((s) => s.t > click.at && away(s) > 0.5);
    let stop = leave;
    while (
      stop >= 0 &&
      stop + 1 < cursor.length &&
      cursor[stop + 1].t - cursor[stop].t <= MOVE_GAP
    ) {
      stop++;
    }
    const exit = stop >= 0 ? away(cursor[stop]) : 0;
    cursor.forEach((s, i) => {
      if (s.t > click.at && (leave < 0 || i < leave)) weights.set(i, 1);
      else if (leave >= 0 && i >= leave && i <= stop) {
        weights.set(i, exit > 0 ? clamp(1 - away(s) / exit, 0, 1) : 0);
      }
    });
    for (const [i, w] of weights) {
      samples[i].x += dx * w;
      samples[i].y += dy * w;
    }
    const until = leave >= 0 ? cursor[leave].t : Infinity;
    moved.forEach((e, i) => {
      const button = events[i] as MouseButtonEvent;
      if (
        (button.type === 'mouseDown' || button.type === 'mouseUp') &&
        button.frame &&
        button.t >= click.at &&
        button.t < until
      ) {
        (e as MouseButtonEvent).x += dx;
        (e as MouseButtonEvent).y += dy;
      }
    });
  }
  return { cursor: samples, events: moved };
}
