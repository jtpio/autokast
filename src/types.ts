import type { BrowserContextOptions, FrameLocator, LaunchOptions, Locator, Page } from 'playwright';

/**
 * A point in viewport CSS pixels, origin at the top-left corner.
 */
export interface Point {
  x: number;
  y: number;
}

/**
 * A size in pixels.
 */
export interface Size {
  width: number;
  height: number;
}

/**
 * A rectangle in viewport CSS pixels.
 */
export interface Rect extends Point, Size {}

/**
 * Named easing curves that the renderer knows.
 */
export type EasingName =
  | 'linear'
  | 'easeInOutCubic'
  | 'easeInOutQuart'
  | 'easeInOutQuint'
  | 'easeOutCubic'
  | 'easeOutQuart'
  | 'easeOutExpo'
  | 'smooth'
  | 'spring'
  | 'snappy'
  | 'gentle';

/**
 * Cursor shapes that the renderer can draw. Unknown CSS cursors map to `default`.
 */
export type CursorStyle =
  | 'default'
  | 'pointer'
  | 'text'
  | 'grab'
  | 'grabbing'
  | 'crosshair'
  | 'move'
  | 'ew-resize'
  | 'ns-resize'
  | 'nesw-resize'
  | 'nwse-resize'
  | 'not-allowed'
  | 'none';

export type MouseButton = 'left' | 'right' | 'middle';

/*
 * Session: the output of the recorder and the input of the renderer.
 * All times are milliseconds from the start of the recording ("record time").
 */

/**
 * A captured frame. `file` is relative to the session directory.
 */
export interface FrameRef {
  t: number;
  file: string;
}

/**
 * One cursor position sample.
 */
export interface CursorSample extends Point {
  t: number;
}

export interface CursorStyleEvent {
  type: 'cursorStyle';
  t: number;
  style: CursorStyle;
}

export interface MouseButtonEvent extends Point {
  type: 'mouseDown' | 'mouseUp';
  t: number;
  button: MouseButton;
  /**
   * True for a click on the browser frame, such as a tab: the page does not get it.
   */
  frame?: boolean;
}

/**
 * A key action. `shortcut` holds a combination such as `Shift+Enter`;
 * `text` holds a typed character.
 */
export interface KeyEvent {
  type: 'key';
  t: number;
  kind: 'shortcut' | 'text';
  key: string;
}

/**
 * How the camera reacts to the cursor during a zoomed shot.
 * `off`: the camera stays on its framing.
 * `edge`: the camera pans only when the cursor comes near the edge of the view.
 * `cursor`: the camera travels with the cursor and keeps it near the middle of the view.
 */
export type FollowMode = 'off' | 'edge' | 'cursor';

/**
 * A camera directive. `focus: null` returns to the full view.
 * The magnification is `scale`, or the named `level`, or else the scale that fits
 * `focus` plus `padding` into the view.
 */
export interface ZoomEvent {
  type: 'zoom';
  t: number;
  focus: Rect | null;
  scale?: number;
  /**
   * Name of a zoom level from the `zoom.levels` render option.
   */
  level?: string;
  padding?: number;
  duration?: number;
  easing?: EasingName;
  /**
   * Follow mode until the next zoom directive. Default: the `zoom.follow` render option.
   */
  follow?: FollowMode;
  /**
   * `cursor` marks a zoom on the cursor position with no target: the camera has no
   * framing to return to.
   */
  anchor?: 'cursor';
}

/**
 * Removes the record time range [t, end) from the output.
 */
export interface CutEvent {
  type: 'cut';
  t: number;
  end: number;
}

/**
 * Plays the record time range [t, end) at `rate` times the normal speed.
 */
export interface SpeedEvent {
  type: 'speed';
  t: number;
  end: number;
  rate: number;
}

/**
 * A text caption shown from `t` for `duration` milliseconds. `**` in the text starts and
 * ends the emphasis. `highlight` is the highlight color of this caption as subtitles.
 */
export interface CaptionEvent {
  type: 'caption';
  t: number;
  duration: number;
  text: string;
  highlight?: string;
}

/**
 * Dims everything except `rect` from `t` for `duration` milliseconds.
 */
export interface SpotlightEvent {
  type: 'spotlight';
  t: number;
  duration: number;
  rect: Rect;
  padding?: number;
  radius?: number;
}

/**
 * A named point in time, for chapters and for debugging.
 */
export interface MarkerEvent {
  type: 'marker';
  t: number;
  label: string;
}

/**
 * The address of the page from `t`. With `typing`, the address bar of the browser frame
 * shows the text as it is typed during that many milliseconds. With `show`, the address
 * bar is larger for that many milliseconds.
 */
export interface UrlEvent {
  type: 'url';
  t: number;
  url: string;
  typing?: number;
  show?: number;
}

/**
 * A change of the browser tabs. `open` adds the tab at `index` of the tab strip and selects
 * it, `select` selects it, `close` removes it, and `title` changes its title. `tab` is the
 * id of the tab: 0 for the first one, then one more for each new tab.
 */
export interface TabEvent {
  type: 'tab';
  t: number;
  action: 'open' | 'select' | 'close' | 'title';
  tab: number;
  index?: number;
  title?: string;
}

/**
 * A click on a control of the browser frame: a tab, the close button of a tab, or the
 * button that opens a new tab. The cursor goes to the control from `t` and is on it from
 * `at`, at `x`, `y`: viewport pixels, above the page, where the layout of the script draws
 * the control. The render moves the cursor to the place where its own layout draws it.
 */
export interface ChromeClickEvent {
  type: 'chromeClick';
  t: number;
  at: number;
  control: 'tab' | 'close' | 'new';
  tab?: number;
  x: number;
  y: number;
}

/**
 * One Cast call with its start and end time, for inspection and debugging.
 */
export interface ActionEvent {
  type: 'action';
  t: number;
  end: number;
  call: string;
}

export type TimelineEvent =
  | ActionEvent
  | CursorStyleEvent
  | MouseButtonEvent
  | KeyEvent
  | ZoomEvent
  | CutEvent
  | SpeedEvent
  | CaptionEvent
  | SpotlightEvent
  | MarkerEvent
  | UrlEvent
  | TabEvent
  | ChromeClickEvent;

/**
 * The content of `session.json`.
 */
export interface Session {
  version: 1;
  name: string;
  createdAt: string;
  viewport: Size;
  deviceScaleFactor: number;
  captureMode: CaptureMode;
  /**
   * Pixel size of the captured frames (viewport times device scale factor).
   */
  frameSize: Size;
  duration: number;
  frames: FrameRef[];
  cursor: CursorSample[];
  events: TimelineEvent[];
  /**
   * Render options that the script supplied. `render()` options override them.
   */
  render?: RenderOptions;
}

/*
 * Record options.
 */

export type CaptureMode = 'realtime' | 'frame-perfect';

export interface CaptureOptions {
  /**
   * `realtime` captures the page as it paints. `frame-perfect` controls the page clock and
   * captures one frame for each step of page time: the recording takes longer than real
   * time, but page motion is exact on any machine. Needs the headless shell of Chromium.
   */
  mode?: CaptureMode;
  /**
   * Frames per second of page time in `frame-perfect` mode. Default: 60.
   */
  fps?: number;
  /**
   * In `frame-perfect` mode, how far the page clock starts ahead of the real clock, in
   * milliseconds. The page clock runs slower than real time, so without a lead a time
   * stamp from a server can be in the page's future. Default: 600000.
   */
  clockLead?: number;
  format?: 'jpeg' | 'png';
  /**
   * JPEG quality, 0-100.
   */
  quality?: number;
}

/**
 * Playwright launch options, plus the options of the browser context.
 */
export interface BrowserOptions extends LaunchOptions {
  contextOptions?: BrowserContextOptions;
}

export interface CursorMotionOptions {
  /**
   * Start position. Default: the center of the viewport.
   */
  start?: Point;
  /**
   * Speed multiplier for cursor moves. 2 is twice as fast.
   */
  speed?: number;
  /**
   * Path curvature, 0 (straight) to 1.
   */
  curvature?: number;
  /**
   * Limits for the duration of one move, in milliseconds.
   */
  minDuration?: number;
  maxDuration?: number;
  /**
   * Moves the cursor as a person does in a live demo: a long move can go a little past
   * its target and come back, a path is less regular, and the cursor makes small moves
   * while the video waits. Default: false.
   */
  human?: boolean;
}

export interface TypingOptions {
  /**
   * Mean delay between characters, in milliseconds. Default: 45, which gives about
   * 16 characters per second with the pauses after spaces and punctuation.
   */
  delay?: number;
  /**
   * Random variation of the delay, 0 to 1.
   */
  variance?: number;
}

export interface PacingOptions {
  /**
   * Pause before the first action and after the last one, in milliseconds.
   */
  startDelay?: number;
  endDelay?: number;
  /**
   * Pause between the end of a cursor move and the button press.
   */
  beforeClick?: number;
  afterClick?: number;
  afterType?: number;
  /**
   * Time the mouse button stays down for a click.
   */
  pressDuration?: number;
}

export interface RecordOptions {
  /**
   * Name of the screencast. Used for the session directory and the default output.
   */
  name?: string;
  url?: string;
  viewport?: Size;
  /**
   * Records for a vertical video: the viewport turns so that its long side is vertical
   * (1280x720 gives 720x1280), and the render does the same with the output size.
   * Default: false.
   */
  vertical?: boolean;
  /**
   * Device pixels per CSS pixel of the capture. Default: 2. Set 3 for sharp text in deep
   * zooms: the render warns when a zoom needs it.
   */
  deviceScaleFactor?: number;
  colorScheme?: 'light' | 'dark';
  /**
   * CSS selectors of the elements to blur, to hide data such as a name or an email
   * address. The blur is active for the whole recording, in every frame of the page.
   * Default: none.
   */
  blur?: string[];
  /**
   * Directory for the session. Default: `.autokast/<name>`.
   */
  sessionDir?: string;
  browser?: BrowserOptions;
  capture?: CaptureOptions;
  cursor?: CursorMotionOptions;
  typing?: TypingOptions;
  pacing?: PacingOptions;
  /**
   * How an off-screen target comes into view before an action. Default: `smooth`.
   */
  scrollBehavior?: 'smooth' | 'instant';
  /**
   * Default time limit for one Cast call, in milliseconds.
   */
  timeout?: number;
  /**
   * Seed for the random variations (path curvature, typing rhythm).
   */
  seed?: number;
  /**
   * Shows a terminal that runs a program. Without `url`, the terminal fills the page. With
   * `url`, the page of the URL shows beside the terminal. The script gets the terminal as
   * `cast.terminal`.
   */
  terminal?: TerminalOptions;
  /**
   * Render options stored in the session as its defaults.
   */
  render?: RenderOptions;
}

/**
 * Colors of a terminal, as CSS colors: the background, the text, the cursor, the selection
 * and the 16 ANSI colors.
 */
export interface TerminalTheme {
  background?: string;
  foreground?: string;
  cursor?: string;
  cursorAccent?: string;
  selectionBackground?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

export interface TerminalOptions {
  /**
   * The program to run. A string runs through the system shell (`/bin/sh`, or `cmd.exe` on
   * Windows); a list is the program and its arguments. Default: the shell of the user.
   * Needs the `node-pty` package.
   */
  command?: string | string[];
  /**
   * Working directory of the program. Default: the working directory of the recording.
   */
  cwd?: string;
  /**
   * Environment variables for the program, added to those of the recording. `undefined`
   * removes a variable.
   */
  env?: Record<string, string | undefined>;
  /**
   * An asciicast file to play in the place of a program, such as the `terminal.cast` of
   * an earlier recording. The output shows at its recorded times, and at each input of the
   * recording it waits for the input of the script: the script of the recording plays it.
   */
  replay?: string;
  /**
   * With `url`: the side of the terminal. The page of the URL has the other side.
   * Default: `left`.
   */
  side?: 'left' | 'right' | 'top' | 'bottom';
  /**
   * With `url`: the part of the viewport for the terminal, from 0.1 to 0.9. Default: 0.5.
   */
  size?: number;
  /**
   * Font size in CSS pixels. Default: 14. A replay selects the largest size that shows
   * all the columns and rows of the recording.
   */
  fontSize?: number;
  fontFamily?: string;
  /**
   * Height of a row as a multiple of the natural height of the font. Default: 1.
   */
  lineHeight?: number;
  /**
   * Space around the text, in CSS pixels. Default: 12.
   */
  padding?: number;
  /**
   * Colors: `dark`, `light`, or an object with the colors to change. Default: the
   * `colorScheme` of the script, or `dark`.
   */
  theme?: 'dark' | 'light' | TerminalTheme;
}

export interface TerminalWaitOptions {
  /**
   * Time limit in milliseconds. Default: the `timeout` of the script.
   */
  timeout?: number;
}

/**
 * What `terminal.waitFor` waits for: the first of these that comes.
 */
export interface TerminalEvents {
  /**
   * A text on the screen.
   */
  text?: string | RegExp;
  /**
   * No output of the program for this time, in milliseconds.
   */
  idle?: number;
  /**
   * The program stops.
   */
  exit?: boolean;
}

export interface TerminalFindOptions extends TerminalWaitOptions {
  /**
   * Gives the last match on the screen, not the first one.
   */
  last?: boolean;
}

/**
 * The terminal of a script with the `terminal` option. Type and press keys with the Cast
 * calls: the terminal has the keyboard focus when the recording starts.
 */
export interface Terminal {
  /**
   * The pane of the terminal: a target for `cast.click`, `cast.zoomTo` and `cast.spotlight`.
   */
  readonly locator: Locator;
  /**
   * The page beside the terminal, when the script has a `url`. Make the targets in that
   * page from it: `terminal.app.getByRole('button')`.
   */
  readonly app: FrameLocator;
  /**
   * The text on the screen of the terminal now, one line for each row, without the spaces
   * at the end of a row.
   */
  text(): Promise<string>;
  /**
   * Waits until the screen shows a text. A regular expression gets the text of the full
   * screen, as `text()` gives it.
   */
  waitForText(pattern: string | RegExp, options?: TerminalWaitOptions): Promise<void>;
  /**
   * Waits until the program gives no output for `ms` (default: 1000). Use it to wait for
   * a program that shows activity while it works, such as an agent. A program that blinks
   * or animates while it waits for the user is never idle: wait for a text then.
   */
  waitForIdle(ms?: number, options?: TerminalWaitOptions): Promise<void>;
  /**
   * Waits until the program stops. Resolves with its exit code.
   */
  waitForExit(options?: TerminalWaitOptions): Promise<number>;
  /**
   * Waits for the first of a text, an idle time and the stop of the program, and resolves
   * with its name. Use it for a program that can stop to ask a question while it works:
   * `waitFor({ text: 'Proceed?', idle: 2000 })`.
   */
  waitFor(events: TerminalEvents, options?: TerminalWaitOptions): Promise<'text' | 'idle' | 'exit'>;
  /**
   * Waits for a text on the screen and gives its rectangle: a target for `cast.zoomTo`,
   * `cast.spotlight` or `cast.underline`. The text must be in one row: a regular
   * expression gets one row at a time.
   */
  find(pattern: string | RegExp, options?: TerminalFindOptions): Promise<Rect>;
  /**
   * Sends input to the program without keys in the video.
   */
  write(data: string): void;
  /**
   * Gives the keyboard focus to the terminal without a click.
   */
  focus(): Promise<void>;
}

/*
 * The Cast API: what a screencast script calls.
 */

/**
 * Something on the page: a Playwright locator, a selector, a point or a rectangle.
 */
export type Target = Locator | string | Point | Rect;

export interface MoveOptions {
  /**
   * Duration in milliseconds. Default: computed from the distance.
   */
  duration?: number;
  /**
   * Position relative to the target, as fractions of its size: 0.5 is the middle, and
   * values below 0 or above 1 are outside the target. Default: near the center.
   */
  position?: { x: number; y: number };
  timeout?: number;
}

export interface DragOptions extends MoveOptions {
  /**
   * Position relative to the destination. `position` is for the source.
   */
  toPosition?: { x: number; y: number };
  /**
   * Duration of the move while the button is down. Default: computed, slower than a free move.
   */
  dragDuration?: number;
}

export interface ClickOptions extends MoveOptions {
  button?: MouseButton;
  clickCount?: number;
  modifiers?: Array<'Alt' | 'Control' | 'Meta' | 'Shift'>;
  /**
   * Skips the Playwright actionability check.
   */
  force?: boolean;
  /**
   * Pause after the press, in milliseconds. Default: `pacing.afterClick`. Use 0 before a
   * `cut` so that a loading state does not show.
   */
  afterClick?: number;
}

export interface TypeOptions extends TypingOptions {
  /**
   * Clicks this target first to focus it, at `position` (fractions of its size) when given.
   */
  into?: Target;
  position?: { x: number; y: number };
  /**
   * `auto` makes each line start at the indentation given in the text, also in
   * editors that indent by themselves. `raw` sends the characters as they are.
   */
  indent?: 'auto' | 'raw';
}

export interface ScrollOptions {
  /**
   * Moves the cursor to this target before the scroll.
   */
  at?: Target;
  duration?: number;
}

export interface ScrollToOptions {
  /**
   * Where the target ends in its scroll container. Default: `center`.
   */
  block?: 'start' | 'center' | 'end' | 'nearest';
  duration?: number;
  timeout?: number;
}

export interface CircleOptions {
  /**
   * Number of turns around the target. Default: about 1.3.
   */
  turns?: number;
  /**
   * Space between the target and the circle, in CSS pixels. Default: 10.
   */
  padding?: number;
  /**
   * Duration of the circle in milliseconds. Default: computed from its size.
   */
  duration?: number;
  timeout?: number;
}

export interface UnderlineOptions {
  /**
   * Number of passes below the target: 1 goes from left to right, 2 comes back.
   * Default: 2.
   */
  passes?: number;
  /**
   * Duration of all the passes in milliseconds. Default: computed from the width.
   */
  duration?: number;
  timeout?: number;
}

export interface ZoomToOptions {
  /**
   * Magnification of the page relative to the full view: 2 shows the page twice as large.
   * Without `scale` and `level`, the camera fits the target plus `padding` in the output.
   */
  scale?: number;
  /**
   * A named zoom level: `wide`, `medium`, `close`, or a name from the `zoom.levels` render
   * option. A render can change what each level means without a new recording.
   */
  level?: string;
  padding?: number;
  /**
   * How the camera reacts to the cursor during this shot: `off`, `edge` or `cursor`.
   * Default: the `zoom.follow` render option.
   */
  follow?: FollowMode;
  duration?: number;
  easing?: EasingName;
  /**
   * How long the call waits before the next action: `true` for the whole camera move,
   * `false` for no wait, or a number of milliseconds. Default: about a third of the move,
   * so the next action overlaps the camera move.
   */
  wait?: boolean | number;
}

export interface CaptionOptions {
  /**
   * Default: computed from the text length.
   */
  duration?: number;
  /**
   * Waits for the caption to end. Default: false.
   */
  wait?: boolean;
  /**
   * Highlight color of this caption with the `subtitles` style. Default: the
   * `captions.highlight` render option.
   */
  highlight?: string;
}

export interface GotoOptions {
  /**
   * Shows the URL as typed text in the address bar before the page opens. Default: true
   * when the script selects the browser frame, false otherwise.
   */
  typing?: boolean;
  /**
   * Removes the load of the page from the video. Default: false, the video shows the load.
   */
  cut?: boolean;
}

export interface ShowUrlOptions {
  /**
   * Default: 2000 ms.
   */
  duration?: number;
  /**
   * Waits for the end. Default: true.
   */
  wait?: boolean;
}

export interface NewTabOptions {
  /**
   * Time limit for the new tab to open and load, in milliseconds.
   */
  timeout?: number;
  /**
   * With a URL: shows the URL as typed text in the address bar before the page opens.
   * Default: true when the script selects the browser frame, false otherwise.
   */
  typing?: boolean;
  /**
   * Removes the load of the page from the video. Default: false, the video shows the load.
   */
  cut?: boolean;
}

export interface SpotlightOptions {
  duration?: number;
  padding?: number;
  radius?: number;
  wait?: boolean;
}

/**
 * The director that a script uses to act on the page and to control the camera.
 * Every method adds to the timeline at the current record time.
 */
export interface Cast {
  /**
   * The page of the active tab.
   */
  readonly page: Page;
  readonly viewport: Size;

  moveTo(target: Target, options?: MoveOptions): Promise<void>;
  click(target: Target, options?: ClickOptions): Promise<void>;
  dblclick(target: Target, options?: ClickOptions): Promise<void>;
  rightClick(target: Target, options?: ClickOptions): Promise<void>;
  hover(target: Target, options?: MoveOptions & { hold?: number }): Promise<void>;
  /**
   * Moves the cursor in a loose circle around the target, as a presenter does to show
   * an element while they talk about it.
   */
  circle(target: Target, options?: CircleOptions): Promise<void>;
  /**
   * Moves the cursor back and forth below the target, to show a line of text or a row.
   */
  underline(target: Target, options?: UnderlineOptions): Promise<void>;
  drag(from: Target, to: Target, options?: DragOptions): Promise<void>;
  /**
   * Clicks a native `<select>` and chooses options by value or label. The list does not
   * open: the browser draws it outside the page, so the video could not show it.
   */
  select(
    target: Locator | string,
    values: string | string[],
    options?: ClickOptions,
  ): Promise<void>;
  scroll(delta: { x?: number; y?: number }, options?: ScrollOptions): Promise<void>;
  /**
   * Scrolls smoothly until the target is in view.
   */
  scrollTo(target: Target, options?: ScrollToOptions): Promise<void>;

  type(text: string, options?: TypeOptions): Promise<void>;
  press(keys: string, options?: { hold?: number }): Promise<void>;
  /**
   * Opens a URL. The video shows the load, unless `cut: true` removes it. With the browser
   * frame (`render.frame.chrome: 'browser'`), the address bar first shows the URL as it is
   * typed.
   */
  goto(url: string, options?: GotoOptions): Promise<void>;
  /**
   * Makes the address bar of the browser frame larger for a moment, so that the viewer can
   * read the URL of the page. Does nothing when the script does not select the browser
   * frame.
   */
  showUrl(options?: ShowUrlOptions): Promise<void>;
  /**
   * Opens a new tab and continues in it: `cast.page` is then the page of that tab. With a
   * function, the page opens the tab (`fn` clicks a link with `target="_blank"`, for
   * example). With a URL, the tab opens empty, and the URL is typed in the address bar
   * as with `cast.goto`. The video shows the load of the page, unless `cut: true` removes
   * it. Resolves with the page of the new tab.
   */
  newTab(open: string | (() => Promise<unknown>), options?: NewTabOptions): Promise<Page>;
  /**
   * Selects a tab: its position in the tab strip (0 is the first tab) or its page.
   */
  switchTab(tab: number | Page): Promise<void>;
  /**
   * Closes a tab, by default the active one. The tab that was active before it is then
   * the active tab.
   */
  closeTab(tab?: number | Page): Promise<void>;
  /**
   * The pages of the open tabs, in the order of the tab strip.
   */
  readonly tabs: Page[];

  zoomTo(target: Target, options?: ZoomToOptions): Promise<void>;
  /**
   * Zooms on the cursor position, to a named level or a scale, and lets the camera travel
   * with the cursor (`follow: 'cursor'` unless the options say otherwise).
   */
  zoom(
    level: string | number,
    options?: Omit<ZoomToOptions, 'scale' | 'level' | 'padding'>,
  ): Promise<void>;
  zoomOut(options?: Omit<ZoomToOptions, 'scale' | 'level' | 'padding' | 'follow'>): Promise<void>;

  wait(ms: number): Promise<void>;
  /**
   * Runs `fn` and removes that time from the video.
   */
  cut<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Runs `fn` and plays that time at `rate` times the normal speed.
   */
  speed<T>(rate: number, fn: () => Promise<T>): Promise<T>;

  /**
   * Shows a caption on the backdrop, one line at a time: text that is too long for one
   * line shows as several lines in sequence. Words between `**` get the emphasis: they
   * keep the full tone and the other words are dimmed. When the window fills the video
   * (`frame.padding: 0`), the caption is over the page, on a shade. The `captions.style`
   * render option can show the captions as animated subtitles.
   */
  caption(text: string, options?: CaptionOptions): Promise<void>;
  spotlight(target: Target, options?: SpotlightOptions): Promise<void>;
  marker(label: string): void;

  /**
   * The terminal of the `terminal` option. Without that option, reading it is an error.
   */
  readonly terminal: Terminal;
}

/*
 * Render options.
 */

/**
 * What shows behind the window. An image covers the output and keeps its aspect ratio;
 * `path` is relative to the working directory of the render, and `blur` is in pixels of a
 * 1080-pixel output. `angle` of a gradient is a CSS angle in degrees (default: 135).
 */
export type BackgroundOptions =
  | { type: 'solid'; color: string }
  | { type: 'gradient'; colors: string[]; angle?: number }
  | { type: 'image'; path: string; blur?: number }
  | { type: 'preset'; name: string };

export interface ShadowOptions {
  color?: string;
  blur?: number;
  offsetY?: number;
}

export interface FrameOptions {
  /**
   * Space between the window and the edges of the video, which is how much of the
   * background shows. Below 1: a fraction of the short side of the output. Otherwise
   * pixels of a 1080-pixel output. With 0 and a viewport that has the aspect ratio of the
   * output, the window fills the video: square corners and no background. Captions and
   * keycaps are then over the page. Default: 0.07.
   */
  padding?: number;
  radius?: number;
  shadow?: ShadowOptions | false;
  /**
   * `window` adds a title bar above the content. `browser` adds a browser toolbar with an
   * address bar that follows the URL of the page.
   */
  chrome?: 'none' | 'window' | 'browser';
  title?: string;
  chromeTheme?: 'light' | 'dark';
  /**
   * Text of the address bar. `true` (default) shows the URL of the page, a string shows
   * that text for the whole video, and `false` leaves the address bar empty.
   */
  address?: boolean | string;
  /**
   * Replaces the origin of the page URL in the address bar, for example
   * `jupyterlite.github.io/demo` for a site that was recorded on `localhost:8000`.
   */
  origin?: string;
  /**
   * Shows a tab strip above the toolbar of the browser frame, with the title of each tab.
   * Default: true when the recording opens a second tab, false otherwise.
   */
  tabs?: boolean;
}

export interface ClickEffectOptions {
  type?: 'ripple' | 'ring' | 'none';
  color?: string;
  /**
   * Final radius in output pixels at scale 1.
   */
  size?: number;
  duration?: number;
}

export interface CursorRenderOptions {
  visible?: boolean;
  /**
   * Size multiplier. 1 is the size of a system cursor at the capture scale.
   */
  size?: number;
  /**
   * Position smoothing with a spring, 0 (off) to 1.
   */
  smoothing?: number;
  /**
   * Scale of the cursor while a button is down.
   */
  pressScale?: number;
  /**
   * Hides the cursor after this many milliseconds without a move or a button press. The
   * cursor fades out, and fades in again just before its next move. Default: 0, which
   * keeps it visible.
   */
  hideAfter?: number;
  /**
   * Motion blur of the cursor during fast moves, 0 (off) to 1 (a full frame of blur).
   */
  motionBlur?: number;
  /**
   * How much the cursor leans into its travel, as if it had weight: 0 (off) to 1 and
   * above. It swings back upright when the cursor stops.
   */
  tilt?: number;
  click?: ClickEffectOptions;
}

export interface AutoZoomOptions {
  scale?: number;
  /**
   * Time the camera stays on a click after the last activity near it.
   */
  hold?: number;
  /**
   * Clicks closer in time than this join into one zoom.
   */
  mergeWindow?: number;
}

export interface ZoomRenderOptions {
  /**
   * `false` ignores the zoom directives of the script and the auto zoom: the camera stays
   * on the full view. Default: true.
   */
  enabled?: boolean;
  /**
   * Generates zooms from clicks and typing when the script gives no zoom directives.
   */
  auto?: boolean | AutoZoomOptions;
  /**
   * `camera` scales the full frame past the output edges; `crop` zooms inside a fixed frame.
   */
  mode?: 'camera' | 'crop';
  /**
   * In `camera` mode, what a zoomed shot shows at an edge of the page: `fill` covers the
   * output with the page, `keep` keeps the window edge and the backdrop in view.
   */
  edges?: 'fill' | 'keep';
  maxScale?: number;
  duration?: number;
  easing?: EasingName;
  /**
   * How the camera reacts to the cursor while zoomed, for shots that do not set it.
   * Default: `edge`.
   */
  follow?: FollowMode;
  /**
   * How fast the camera catches up with the cursor. 1 is the default; 2 is twice as fast.
   */
  followSpeed?: number;
  /**
   * Named zoom levels. Defaults: `wide` 1.3, `medium` 1.6, `close` 2.2.
   */
  levels?: Record<string, number>;
  motionBlur?: number;
}

export interface KeystrokeOptions {
  /**
   * `shortcuts` shows the key combinations of `cast.press` as keycaps. Default: `none`.
   */
  show?: 'none' | 'shortcuts';
  position?: 'bottom' | 'top';
  /**
   * Size multiplier of the keycaps. Default: 1. A vertical video needs about 1.5 for a
   * phone screen.
   */
  size?: number;
  /**
   * Key names on the caps: `mac` (⌘ Cmd, ⌥ Opt) or `pc` (Ctrl, Alt). Default: `mac` when
   * the render runs on macOS, else `pc`.
   */
  labels?: 'mac' | 'pc';
}

export interface CaptionRenderOptions {
  /**
   * `false` hides the captions of the script. Default: true.
   */
  enabled?: boolean;
  /**
   * `line` (default) shows a caption as one line on the backdrop. `subtitles` shows it
   * as large words over the video, as on a short vertical video: a sentence shows at
   * once, then the highlight color goes from word to word at the pace of speech. Words
   * between `**` have the highlight color all the time. Long text shows as several
   * pages in sequence, and a page ends where a speaker pauses.
   */
  style?: 'line' | 'subtitles';
  position?: 'bottom' | 'top';
  /**
   * Default: 40 for `line`, 64 for `subtitles`.
   */
  fontSize?: number;
  fontFamily?: string;
  /**
   * Highlight color of the subtitles. The `highlight` option of `cast.caption` gives one
   * caption a different color. Default: `#ffd84a` (yellow).
   */
  highlight?: string;
}

export interface VoiceOptions {
  /**
   * `true` adds a voice that says the captions of the script, made with the ElevenLabs
   * API. The key of the API comes from the `ELEVENLABS_API_KEY` environment variable.
   * With the `subtitles` caption style, the highlight follows the voice. Each speech clip
   * is made once and kept in the session directory. Default: false, or true with `file`.
   */
  enabled?: boolean;
  /**
   * An audio file in which a person reads the captions of the script, in the sequence of
   * the video. It replaces the ElevenLabs voice: the ElevenLabs API only finds each word
   * in the audio. The recording then gives each caption the time of its speech. The path
   * is relative to the working directory. Default: none.
   */
  file?: string;
  /**
   * Id of the ElevenLabs voice. Default: `TX3LPaxmHKxFdv7VOQHJ` (Liam), one of the
   * default voices of ElevenLabs. ElevenLabs can remove its default voices: the render
   * then asks for the id of a voice of your account.
   */
  voiceId?: string;
  /**
   * Id of the ElevenLabs model. Default: `eleven_multilingual_v2`.
   */
  model?: string;
  /**
   * Speed of the speech: 1 is the speed of the voice. Default: 1.
   */
  speed?: number;
}

export interface MusicOptions {
  /**
   * `false` removes the music. Default: true with `file` or `prompt`.
   */
  enabled?: boolean;
  /**
   * An audio file with the music: a format that ffmpeg reads, such as MP3, WAV, M4A, OGG
   * or FLAC. Make sure that its licence lets you use it. The path is relative to the
   * working directory. Default: none.
   */
  file?: string;
  /**
   * A description of the music, which the ElevenLabs API then makes: an instrumental
   * track with the length of the video. The key of the API comes from the
   * `ELEVENLABS_API_KEY` environment variable, and the API needs a paid plan. The track is
   * made once and kept in the session directory. `file` replaces it. Default: none.
   */
  prompt?: string;
  /**
   * Level of the music, 0 to 1. The render first gives each track the same loudness, so a
   * value sounds the same with each track. 1 is the level of the voice. Default: 0.5.
   */
  volume?: number;
  /**
   * Share of the volume that the music keeps while the voice speaks, 0 to 1. 1 does not
   * change the music. Default: 0.25.
   */
  duck?: number;
  /**
   * Time of the fade at the start and at the end of the video, in milliseconds.
   * Defaults: 500 and 1500.
   */
  fadeIn?: number;
  fadeOut?: number;
  /**
   * Starts the music again when the track is shorter than the video. Default: true.
   */
  loop?: boolean;
  /**
   * Time in the track where the music starts, in milliseconds. Default: 0.
   */
  start?: number;
  /**
   * Id of the ElevenLabs music model, for `prompt`. Default: the default model of the API.
   */
  model?: string;
}

/**
 * Where a sound comes from. `true` is the built-in sound and `false` is no sound. A string
 * is an audio file, and a list has files that the render uses in turn. An object with a
 * `prompt` is a description of the sound, which the ElevenLabs API then makes.
 */
export type SoundSource = boolean | string | string[] | { prompt: string };

export interface SoundOptions {
  /**
   * `true` adds a sound to each click and each key of the script. Default: false, or true
   * with `click` or `key`.
   */
  enabled?: boolean;
  /**
   * Level of the sounds, 0 to 1. Default: 0.5.
   */
  volume?: number;
  /**
   * Sound of a mouse click. The built-in sound, a recording of a mouse, has two parts: the
   * button goes down, then up. A file or a prompt gives the full click. Default: true.
   */
  click?: SoundSource;
  /**
   * Sound of a key: each character that the script types, and each shortcut. The built-in
   * sounds are recordings of a mechanical keyboard. Default: true.
   */
  key?: SoundSource;
}

export interface SpotlightRenderOptions {
  /**
   * `false` ignores the spotlights of the script. Default: true.
   */
  enabled?: boolean;
}

/**
 * Names of the built-in render presets.
 * `plain`: the page fills the video, with no zoom, caption or keycap.
 * `focus`: `plain` with the zooms of the script.
 * `showcase`: a backdrop, the browser frame, zooms, captions and shortcut keycaps.
 * `glide`: `focus` with automatic zooms, a faster camera that travels with the cursor, and
 * an idle cursor that fades out.
 * `studio`: `glide` on the `aurora` backdrop, with shortcut keycaps.
 */
export type PresetName = 'plain' | 'focus' | 'showcase' | 'glide' | 'studio';

export interface EncodeOptions {
  /**
   * `draft` renders fast for iteration; `max` is visually lossless and gives large files.
   */
  quality?: 'draft' | 'standard' | 'high' | 'max';
  /**
   * Overrides for the encoder: constant rate factor, speed preset, pixel format.
   */
  crf?: number;
  preset?: string;
  pixelFormat?: string;
  ffmpegPath?: string;
}

export interface RenderOptions {
  /**
   * A named set of render options. The other options at the same level (the script's
   * `render`, or the options of a render call) override it.
   */
  preset?: PresetName;
  /**
   * Output file. The extension selects the format: `.mp4`, `.webm` or `.gif`.
   */
  output?: string;
  size?: Size;
  /**
   * Turns the output size so that its long side is vertical: 1920x1080 gives 1080x1920.
   * Default: false.
   */
  vertical?: boolean;
  fps?: number;
  /**
   * A string is a preset name, the path of an image file, or a CSS color.
   */
  background?: BackgroundOptions | string;
  frame?: FrameOptions;
  cursor?: CursorRenderOptions;
  zoom?: ZoomRenderOptions;
  keystrokes?: KeystrokeOptions;
  captions?: CaptionRenderOptions;
  voice?: VoiceOptions;
  /**
   * Music behind the video. A string is an audio file when it has the extension of one,
   * and else a description of the music for the ElevenLabs API.
   */
  music?: MusicOptions | string;
  /**
   * Sounds of the clicks and the keys. `true` uses the built-in sounds.
   */
  sounds?: SoundOptions | boolean;
  spotlight?: SpotlightRenderOptions;
  encode?: EncodeOptions;
  /**
   * Renders only this output time range, in milliseconds.
   */
  range?: { start?: number; end?: number };
  onProgress?: (done: number, total: number) => void;
}

export interface RenderResult {
  output: string;
  duration: number;
  frames: number;
  size: Size;
  fps: number;
  /**
   * Problems that do not stop the render, such as soft text in a deep zoom.
   */
  warnings: string[];
}

/**
 * Handle to a recorded session on disk.
 */
export interface RecordedSession {
  dir: string;
  session: Session;
  /**
   * Problems of the recording that did not stop it.
   */
  warnings: string[];
  render(options?: RenderOptions): Promise<RenderResult>;
}

/**
 * Context for the `setup` step, which runs before the recording starts.
 */
export interface SetupContext {
  page: Page;
  /**
   * The terminal of the `terminal` option.
   */
  terminal?: Terminal;
}

/**
 * A screencast definition: the default export of a script for the CLI.
 */
export interface ScreencastDefinition extends RecordOptions {
  setup?: (context: SetupContext) => Promise<void>;
  run: (cast: Cast) => Promise<void>;
}
