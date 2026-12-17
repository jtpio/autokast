import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import * as prettier from 'prettier';
import { serve } from '../examples/terminal/serve.ts';
import { defineScreencast, recordScreencast, render } from '../src/index.ts';
import { BACKGROUND_PRESETS } from '../src/render/background.ts';
import type {
  Cast,
  Rect,
  RenderOptions,
  ScreencastDefinition,
  TerminalOptions,
} from '../src/index.ts';

/**
 * Makes the menu of effects, a web page in `out/menu` with a clip for each effect, and the
 * list of names in the skill: `npm run docs:menu`. It records short scenes of the demo app,
 * then renders each clip from one scene. Scene names as arguments limit the work to these
 * scenes. `--no-record` renders the recordings of an earlier run, and `--no-clips` keeps the
 * clips of an earlier run and writes only the page and the list.
 */

const root = path.join(import.meta.dirname, '..');
const sessions = path.join(root, '.autokast', 'menu');
const site = path.join(root, 'out', 'menu');
const clips = path.join(site, 'clips');
const MENU_URL = 'https://jtpio.github.io/autokast/';
const PORT = 4174;
const BASE = `http://localhost:${PORT}`;
const LIVE_PORT = 4175;
const liveApp = path.join(root, '.autokast', 'menu-app');
const TILE = { width: 960, height: 540 };
const FPS = 30;

/**
 * Waits for the app and its entry animations, so that each scene starts on a still page.
 */
async function ready(page: Page, view: 'board' | 'analytics'): Promise<void> {
  await page.getByTestId(view === 'board' ? 'card-ORB-118' : 'chart-bar-11').waitFor();
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
}

function scene(
  name: string,
  view: 'board' | 'analytics',
  run: (cast: Cast) => Promise<void>,
  options: Partial<ScreencastDefinition> = {},
): ScreencastDefinition {
  return defineScreencast({
    name,
    url: view === 'board' ? BASE : `${BASE}/#analytics`,
    colorScheme: 'light',
    sessionDir: path.join(sessions, name),
    pacing: { startDelay: 300, endDelay: 600 },
    setup: ({ page }) => ready(page, view),
    run,
    ...options,
  });
}

/**
 * Options of a scene that starts in a zoomed shot, so that the first frame is zoomed.
 */
const zoomed = (start: { x: number; y: number }, human = false): Partial<ScreencastDefinition> => ({
  cursor: { start, human },
  pacing: { startDelay: 0, endDelay: 600 },
});

const startIn = (cast: Cast, rect: Rect) => cast.zoomTo(rect, { duration: 0, follow: 'off' });

const card = (cast: Cast, id: string) => cast.page.getByTestId(`card-ORB-${id}`);
const region = (cast: Cast, name: string) => cast.page.getByRole('region', { name });

/**
 * Opens the command palette with a shortcut and goes to the analytics page.
 */
async function palette(cast: Cast): Promise<void> {
  const { page } = cast;
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await cast.caption('Open the palette with **Ctrl K**', { duration: 5000 });
  await cast.wait(900);
  await cast.press('Control+K');
  await cast.cut(() => dialog.waitFor());
  await cast.zoomTo(dialog, { scale: 1.6 });
  await cast.type('ana');
  await cast.wait(500);
  await cast.caption('Then jump to **Analytics**', { duration: 5000 });
  await cast.click(page.getByRole('option', { name: 'Go to Analytics' }));
  await cast.zoomOut();
  await cast.wait(1000);
}

type Side = NonNullable<TerminalOptions['side']>;

/**
 * A shell on one side of the demo app. Its command changes a file of the app, and the page
 * loads again.
 */
function terminalScene(side: Side): ScreencastDefinition {
  const wide = side === 'top' || side === 'bottom';
  const start = {
    left: { x: 380, y: 600 },
    right: { x: 1150, y: 600 },
    top: { x: 1040, y: 170 },
    bottom: { x: 1040, y: 620 },
  }[side];
  return scene(
    `terminal-${side}`,
    'board',
    async (cast) => {
      const moved = cast.terminal.app.getByTestId('column-done').getByTestId('card-ORB-118');
      await cast.wait(500);
      await cast.type(`echo 'TASKS[0].status="done"' >> data.js`);
      await cast.press('Enter');
      await moved.waitFor();
      await cast.spotlight(moved, { duration: 1800, wait: true });
      await cast.wait(600);
    },
    {
      url: `http://localhost:${LIVE_PORT}`,
      terminal: {
        command: ['bash', '--norc', '--noprofile'],
        env: { PS1: '$ ' },
        cwd: liveApp,
        side,
        // The demo app needs more than half of the width.
        size: wide ? 0.32 : 0.4,
        fontSize: wide ? 28 : 18,
        theme: 'dark',
      },
      setup: async ({ terminal }) => {
        await terminal!.waitForText('$');
        await terminal!.app.getByTestId('card-ORB-118').waitFor();
      },
      cursor: { start },
    },
  );
}

const SCENES = {
  palette: scene('palette', 'board', palette, { cursor: { start: { x: 760, y: 560 } } }),
  'palette-dark': scene('palette-dark', 'board', palette, {
    colorScheme: 'dark',
    cursor: { start: { x: 760, y: 560 } },
  }),
  // The cursor crosses a zoomed shot from left to right, past its right edge.
  pan: scene(
    'pan',
    'board',
    async (cast) => {
      await cast.moveTo(card(cast, '118'));
      await cast.zoomTo(card(cast, '118'), { level: 'medium', wait: true });
      for (const id of ['112', '136', '104']) await cast.hover(card(cast, id), { hold: 350 });
      await cast.wait(400);
      await cast.zoomOut({ wait: true });
    },
    { cursor: { start: { x: 380, y: 420 } } },
  ),
  camera: scene(
    'camera',
    'analytics',
    async (cast) => {
      await cast.zoomTo(region(cast, 'Completed per week'), { follow: 'off', wait: true });
      await cast.wait(500);
      await cast.zoomTo(region(cast, 'Team'), { follow: 'off', wait: true });
      await cast.wait(500);
      await cast.zoomOut({ wait: true });
    },
    { cursor: { start: { x: 1180, y: 140 } } },
  ),
  // No zoom in the script, for the automatic zooms.
  clicks: scene(
    'clicks',
    'board',
    async (cast) => {
      const { page } = cast;
      await cast.click(page.getByRole('button', { name: 'New task' }), { afterClick: 0 });
      await cast.cut(() => page.getByRole('dialog', { name: 'New task' }).waitFor());
      await cast.type('Ship the tour', { into: page.getByLabel('Title') });
      await cast.click(page.getByRole('button', { name: 'Priority' }));
      await cast.click(page.getByRole('option', { name: 'High' }));
      await cast.click(page.getByRole('button', { name: 'Create task' }));
      await cast.wait(1200);
    },
    { cursor: { start: { x: 760, y: 560 } } },
  ),
  cursor: scene(
    'cursor',
    'board',
    async (cast) => {
      const nav = (name: string) => cast.page.getByRole('link', { name });
      await startIn(cast, { x: 0, y: 0, width: 640, height: 360 });
      await cast.click(nav('Analytics'));
      await cast.wait(1600);
      await cast.click(nav('Settings'));
      await cast.click(nav('Board'));
      await cast.wait(1000);
    },
    zoomed({ x: 560, y: 320 }),
  ),
  human: scene(
    'human',
    'board',
    async (cast) => {
      await startIn(cast, { x: 640, y: 0, width: 640, height: 360 });
      await cast.hover(cast.page.getByRole('button', { name: 'New task' }), { hold: 1400 });
      await cast.circle(card(cast, '136'));
      await cast.wait(1200);
    },
    zoomed({ x: 700, y: 320 }, true),
  ),
  spotlight: scene('spotlight', 'analytics', async (cast) => {
    await cast.spotlight(region(cast, 'Completed per week'), { duration: 1800, wait: true });
    await cast.spotlight(cast.page.getByTestId('stat-on-time'), { duration: 1800, wait: true });
  }),
  circle: scene(
    'circle',
    'analytics',
    async (cast) => {
      await startIn(cast, { x: 560, y: 120, width: 720, height: 405 });
      await cast.circle(cast.page.getByTestId('stat-on-time'));
      await cast.wait(1400);
    },
    zoomed({ x: 1180, y: 460 }, true),
  ),
  underline: scene(
    'underline',
    'analytics',
    async (cast) => {
      await startIn(cast, { x: 236, y: 40, width: 640, height: 360 });
      await cast.underline(cast.page.getByText('Twelve weeks of delivery'));
      await cast.wait(1400);
    },
    zoomed({ x: 760, y: 330 }, true),
  ),
  browser: scene(
    'browser',
    'board',
    async (cast) => {
      await cast.goto(`${BASE}/#analytics`, { typing: true, cut: true });
      await cast.cut(() => ready(cast.page, 'analytics'));
      await cast.hover(cast.page.getByTestId('chart-bar-11'), { hold: 1200 });
    },
    { cursor: { start: { x: 900, y: 560 } } },
  ),
  'terminal-left': terminalScene('left'),
  'terminal-right': terminalScene('right'),
  'terminal-top': terminalScene('top'),
  'terminal-bottom': terminalScene('bottom'),
} satisfies Record<string, ScreencastDefinition>;

type SceneName = keyof typeof SCENES;

interface Item {
  /**
   * The words to ask for the effect.
   */
  name: string;
  text: string;
  /**
   * What the agent sets: options as `path=value`, flags or calls.
   */
  options: string[];
  scene: SceneName;
  render?: RenderOptions;
}

interface Section {
  title: string;
  intro: string;
  items: Item[];
  /**
   * More things to ask for, without a clip: name, text and options.
   */
  more?: [string, string, string[]][];
  backdrops?: string[];
}

const SECTIONS: Section[] = [
  {
    title: 'Looks',
    intro:
      'A look sets many options at one time. Select a look first, then add or remove one effect at a time.',
    items: [
      {
        name: 'Default look',
        text: 'A backdrop around the window, with the zooms, the captions and the spotlights of the script.',
        options: ['no preset'],
        scene: 'palette',
      },
      {
        name: 'Plain',
        text: 'The page fills the video. No backdrop, no zoom, no caption.',
        options: ['--preset plain'],
        scene: 'palette',
        render: { preset: 'plain' },
      },
      {
        name: 'Focus',
        text: 'Plain, with the zooms of the script.',
        options: ['--preset focus'],
        scene: 'palette',
        render: { preset: 'focus' },
      },
      {
        name: 'Glide',
        text: 'Focus, with a fast camera that moves with the cursor. The cursor hides when it stops.',
        options: ['--preset glide'],
        scene: 'palette',
        render: { preset: 'glide' },
      },
      {
        name: 'Studio',
        text: 'Glide on the aurora backdrop, with keycaps for the shortcuts.',
        options: ['--preset studio'],
        scene: 'palette',
        render: { preset: 'studio' },
      },
      {
        name: 'Showcase',
        text: 'All the effects: a backdrop, the browser frame, captions and keycaps.',
        options: ['--preset showcase'],
        scene: 'palette',
        render: { preset: 'showcase' },
      },
    ],
  },
  {
    title: 'Camera',
    intro:
      'The script tells where the camera looks. These options tell how the camera moves. The default look and focus use the zooms of the script.',
    items: [
      {
        name: 'Camera follows the cursor',
        text: 'In a zoomed shot, the camera moves with the cursor.',
        options: ['zoom.follow=cursor'],
        scene: 'pan',
        render: { zoom: { follow: 'cursor' } },
      },
      {
        name: 'Camera pans at the edges',
        text: 'The camera moves only when the cursor comes near an edge. This is the default.',
        options: ['zoom.follow=edge'],
        scene: 'pan',
      },
      {
        name: 'Camera stays still',
        text: 'The camera does not move until the next shot, also when the cursor goes out.',
        options: ['zoom.follow=off'],
        scene: 'pan',
        render: { zoom: { follow: 'off' } },
      },
      {
        name: 'Smooth landing',
        text: 'A quick start and a long, soft stop. This is the default.',
        options: ['zoom.easing=smooth'],
        scene: 'camera',
      },
      {
        name: 'Spring landing',
        text: 'The camera goes a little past its target and comes back.',
        options: ['zoom.easing=spring'],
        scene: 'camera',
        render: { zoom: { easing: 'spring' } },
      },
      {
        name: 'Snappy landing',
        text: 'A fast spring that stops without going past its target.',
        options: ['zoom.easing=snappy'],
        scene: 'camera',
        render: { zoom: { easing: 'snappy' } },
      },
      {
        name: 'Gentle camera',
        text: 'A slow, even start and stop.',
        options: ['zoom.easing=gentle', 'zoom.duration=1400'],
        scene: 'camera',
        render: { zoom: { easing: 'gentle', duration: 1400 } },
      },
      {
        name: 'Zoom inside the window',
        text: 'The window does not move. The zoom is inside it.',
        options: ['zoom.mode=crop'],
        scene: 'camera',
        render: { zoom: { mode: 'crop' } },
      },
      {
        name: 'Zoom on each click',
        text: 'For a script without zooms: the camera zooms in on the clicks and the typing.',
        options: ['zoom.auto=true'],
        scene: 'clicks',
        render: { zoom: { auto: true } },
      },
    ],
    more: [
      ['Faster camera', 'Each camera move takes less time.', ['zoom.duration=500']],
      ['Motion blur on the camera', 'Fast camera moves are blurred.', ['zoom.motionBlur=0.5']],
      ['Closer zooms', 'Larger named zoom levels.', ['zoom.levels={"close":2.8}']],
      ['No zoom', 'The camera stays on the full view.', ['zoom.enabled=false']],
    ],
  },
  {
    title: 'Cursor',
    intro: 'The cursor is drawn on the video, so its look can change after the recording.',
    items: [
      {
        name: 'Human cursor',
        text: 'The cursor moves as the hand of a person: it can go past its target, and it moves a little while it waits.',
        options: ['cursor.human=true'],
        scene: 'human',
        render: { preset: 'focus' },
      },
      {
        name: 'Cursor hides when it stops',
        text: 'The cursor fades out after 1 s without a move, and comes back before its next move.',
        options: ['cursor.hideAfter=1000'],
        scene: 'cursor',
        render: { preset: 'focus', cursor: { hideAfter: 1000 } },
      },
      {
        name: 'Big cursor',
        text: 'A larger cursor. 1 is the size of a system cursor.',
        options: ['cursor.size=2.8'],
        scene: 'cursor',
        render: { preset: 'focus', cursor: { size: 2.8 } },
      },
      {
        name: 'Ring on click',
        text: 'A ring in place of the ripple. `none` removes the effect.',
        options: ['cursor.click.type=ring'],
        scene: 'cursor',
        render: { preset: 'focus', cursor: { click: { type: 'ring' } } },
      },
      {
        name: 'Steady cursor',
        text: 'The cursor does not lean into its moves, and has no motion blur.',
        options: ['cursor.tilt=0', 'cursor.motionBlur=0'],
        scene: 'cursor',
        render: { preset: 'focus', cursor: { tilt: 0, motionBlur: 0 } },
      },
      {
        name: 'No cursor',
        text: 'The video shows the clicks and the page, but not the cursor.',
        options: ['cursor.visible=false'],
        scene: 'cursor',
        render: { preset: 'focus', cursor: { visible: false } },
      },
    ],
    more: [
      ['Faster cursor', 'The cursor moves faster. 2 is twice as fast.', ['cursor.speed=1.5']],
      ['Faster typing', 'Less time between two characters.', ['typing.delay=30']],
    ],
  },
  {
    title: 'Show one element',
    intro: 'Calls of the script that point at one element, without a zoom.',
    items: [
      {
        name: 'Spotlight',
        text: 'The page becomes dark around one element for a moment.',
        options: ['cast.spotlight(target)'],
        scene: 'spotlight',
      },
      {
        name: 'Circle it',
        text: 'The cursor draws a loose circle around an element, as a person does.',
        options: ['cast.circle(target)'],
        scene: 'circle',
        render: { preset: 'focus' },
      },
      {
        name: 'Underline it',
        text: 'The cursor moves below a line of text.',
        options: ['cast.underline(target)'],
        scene: 'underline',
        render: { preset: 'focus' },
      },
    ],
  },
  {
    title: 'Text on the video',
    intro:
      'Captions come from `cast.caption(text)` in the script. Words between `**` are bright. The plain, focus, glide and studio looks hide the captions.',
    items: [
      {
        name: 'Captions',
        text: 'One line of text on the backdrop, below the window.',
        options: ['cast.caption(text)'],
        scene: 'palette',
      },
      {
        name: 'Captions at the top',
        text: 'The captions are above the window.',
        options: ['captions.position=top'],
        scene: 'palette',
        render: { captions: { position: 'top' } },
      },
      {
        name: 'Keycaps',
        text: 'The shortcuts that the script presses show as keys.',
        options: ['keystrokes.show=shortcuts'],
        scene: 'palette',
        render: { keystrokes: { show: 'shortcuts' } },
      },
      {
        name: 'Subtitles',
        text: 'Large words over the video. A color moves from word to word, at the speed of speech.',
        options: ['captions.style=subtitles'],
        scene: 'palette',
        render: { captions: { style: 'subtitles' } },
      },
      {
        name: 'Subtitles in a color',
        text: 'Another color for the words that are said.',
        options: ['captions.style=subtitles', 'captions.highlight=#5fe08a'],
        scene: 'palette',
        render: { captions: { style: 'subtitles', highlight: '#5fe08a' } },
      },
      {
        name: 'Subtitles on a phone',
        text: 'A vertical video, with subtitles and large keycaps.',
        options: ['--vertical', 'captions.style=subtitles', 'keystrokes.size=1.5'],
        scene: 'palette',
        render: {
          vertical: true,
          captions: { style: 'subtitles' },
          keystrokes: { show: 'shortcuts', size: 1.5 },
        },
      },
    ],
  },
  {
    title: 'Window and backdrop',
    intro: 'The frame around the page, and what shows behind it.',
    backdrops: BACKGROUND_PRESETS,
    items: [
      {
        name: 'Browser frame',
        text: 'A browser toolbar. The address bar follows the page, and types each new URL.',
        options: ['frame.chrome=browser'],
        scene: 'browser',
        render: { frame: { chrome: 'browser', origin: 'orbit.example' } },
      },
      {
        name: 'Dark browser frame',
        text: 'The same toolbar, dark.',
        options: ['frame.chrome=browser', 'frame.chromeTheme=dark'],
        scene: 'browser',
        render: {
          background: 'ink',
          frame: { chrome: 'browser', chromeTheme: 'dark', origin: 'orbit.example' },
        },
      },
      {
        name: 'Title bar',
        text: 'A window with a title bar and its text.',
        options: ['frame.chrome=window', 'frame.title=Orbit'],
        scene: 'palette',
        render: { background: 'sage', frame: { chrome: 'window', title: 'Orbit' } },
      },
      {
        name: 'Dark app',
        text: 'The page gets the dark color scheme, for an app that has one.',
        options: ['colorScheme=dark'],
        scene: 'palette-dark',
        render: { background: 'graphite' },
      },
      {
        name: 'Gradient backdrop',
        text: 'A gradient of your colors. A CSS color or an image file also works.',
        options: ['background={"type":"gradient","colors":["#2b5876","#d98a6a"]}'],
        scene: 'palette',
        render: {
          background: { type: 'gradient', colors: ['#2b5876', '#d98a6a'], angle: 135 },
        },
      },
      {
        name: 'More space around the window',
        text: 'A larger padding: more backdrop, a smaller window.',
        options: ['frame.padding=0.14'],
        scene: 'palette',
        render: { background: 'clay', frame: { padding: 0.14 } },
      },
    ],
  },
  {
    title: 'Terminal',
    intro:
      'A terminal in the video, alone or beside the page. It runs a real program: a shell, your tests or a coding agent.',
    items: [
      {
        name: 'Terminal on the left',
        text: 'The page and the terminal use the full height. This is the default.',
        options: ['terminal.side=left'],
        scene: 'terminal-left',
      },
      {
        name: 'Terminal on the right',
        text: 'The page and the terminal use the full height.',
        options: ['terminal.side=right'],
        scene: 'terminal-right',
      },
      {
        name: 'Terminal at the top',
        text: 'The page and the terminal use the full width.',
        options: ['terminal.side=top'],
        scene: 'terminal-top',
      },
      {
        name: 'Terminal at the bottom',
        text: 'The page and the terminal use the full width.',
        options: ['terminal.side=bottom'],
        scene: 'terminal-bottom',
      },
    ],
    more: [
      [
        'Shell in the terminal',
        'The terminal runs a shell. This is the default.',
        ['terminal.command=bash'],
      ],
      ['Agent in the terminal', 'The terminal runs a coding agent.', ['terminal.command=claude']],
      [
        'Terminal replay',
        'The terminal plays a saved recording. The program does not run again.',
        ['terminal.replay=demo.cast'],
      ],
    ],
  },
  {
    title: 'Video format',
    intro: 'The size, the format and the part of the video.',
    items: [],
    more: [
      ['A video for a phone', 'A vertical video, 1080x1920.', ['--vertical']],
      ['A GIF', 'An animated image, for a pull request or a chat.', ['-o demo.gif']],
      ['A 4K video', 'Any size and any frame rate.', ['--size 3840x2160', '--fps 30']],
      ['Only a part of the video', 'The time range in seconds.', ['--range 5:12']],
      [
        'Exact page motion',
        'Scrolls and animations of the page are smooth on any machine. Use it for the final video.',
        ['capture.mode=frame-perfect'],
      ],
    ],
  },
  {
    title: 'Sound',
    intro:
      'The clips of this page have no sound. The vertical video of the [README](https://github.com/jtpio/autokast#demos) has a voice.',
    items: [],
    more: [
      ['A voice', 'A voice says the captions. It needs an ElevenLabs key.', ['--voice']],
      [
        'My own voice',
        'You read the captions, and the video follows your speech.',
        ['--voice-file'],
      ],
      ['Music', 'Your audio file, or a description of the music.', ['--music calm.mp3']],
      ['Click and key sounds', 'A sound for each click and each key.', ['--sounds']],
    ],
  },
  {
    title: 'Script',
    intro: 'Calls and options of the script that change what the video shows.',
    items: [],
    more: [
      [
        'Skip the waits',
        'The video does not show the time that the app loads.',
        ['cast.cut(fn)', 'cast.goto(url, { cut: true })'],
      ],
      ['Fast forward', 'A part of the video plays faster.', ['cast.speed(3, fn)']],
      ['Hide private data', 'A blur on some elements, for all the video.', ['blur=[".email"]']],
      ['Browser tabs', 'The cursor opens, selects and closes tabs.', ['cast.newTab(fn)']],
    ],
  },
];

/**
 * File name of the clip of an item: its name in lowercase, with dashes.
 */
function slug(item: Item): string {
  return item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Data of the page, for its script element: each section with the name, the text, the
 * options and the clip of its items.
 */
function data(): string {
  const sections = SECTIONS.map(({ title, intro, items, more = [], backdrops = [] }) => ({
    title,
    intro,
    cards: items.map((item) => ({
      ...item,
      clip: slug(item),
      scene: undefined,
      render: undefined,
    })),
    more: more.map(([name, text, options]) => ({ name, text, options })),
    backdrops,
  }));
  return JSON.stringify(sections).replace(/<\//g, '<\\/');
}

/**
 * The list of names for the skill: the agent finds the options of a name there.
 */
function reference(): string {
  const rows = SECTIONS.flatMap((section) => [
    ...section.items.map((item): [string, string[]] => [item.name, item.options]),
    ...(section.more ?? []).map(([name, , options]): [string, string[]] => [name, options]),
  ]);
  const lines = rows.map(([name, options]) => {
    const value = options.map((option) => `\`${option}\``).join(', ');
    return `| ${name} | ${value} |`;
  });
  return `<!-- Made by docs/menu.ts: run \`npm run docs:menu\` to change this page. -->

# Menu

The menu, ${MENU_URL}, shows the effects of autokast as short clips, each with a name.
Users ask for effects with these names, or paste a prompt that the menu writes. This table
gives the options of each name.

An option such as \`zoom.follow=cursor\` is a render option: give it to \`--set\` of
\`render\`, or put it in the \`render\` field of the script. \`record\` needs the prefix:
\`--set render.zoom.follow=cursor\`. The recording options are \`cursor.human\`,
\`cursor.speed\`, \`typing.delay\`, \`colorScheme\`, \`blur\`, \`capture.mode\` and the
\`terminal\` options. Read [terminal.md](terminal.md) before a script with a terminal.

| Name | Options |
| --- | --- |
${lines.join('\n')}
`;
}

let live = false;

/**
 * Puts back the files of the live copy of the demo app, and serves the copy with live
 * reload. The command of a terminal scene changes a file of this copy.
 */
async function resetLiveApp(): Promise<void> {
  await cp(path.join(root, 'examples', 'demo-app'), liveApp, { recursive: true });
  if (!live) {
    await serve(liveApp, LIVE_PORT);
    live = true;
  }
}

function startServer(): Promise<() => void> {
  const server = spawn(
    process.execPath,
    [path.join(root, 'examples', 'demo-app', 'serve.mjs'), `${PORT}`],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return new Promise((resolve, reject) => {
    server.stdout.once('data', () => resolve(() => server.kill()));
    server.once('exit', (code) => reject(new Error(`The demo app stopped with code ${code}`)));
  });
}

async function renderClip(item: Item): Promise<void> {
  const video = path.join(clips, `${slug(item)}.mp4`);
  await render(path.join(sessions, item.scene), {
    ...item.render,
    // The first frame of a scene shows the full view, before the first zoom.
    range: { start: 100 },
    size: TILE,
    fps: FPS,
    output: video,
    encode: { crf: 23, preset: 'slow' },
  });
  execFileSync(process.env.AUTOKAST_FFMPEG ?? 'ffmpeg', [
    ...['-y', '-v', 'error', '-ss', '1', '-i', video, '-frames:v', '1', '-q:v', '4'],
    path.join(clips, `${slug(item)}.jpg`),
  ]);
}

const args = process.argv.slice(2);
const only = args.filter((arg) => !arg.startsWith('--')) as SceneName[];
const scenes = only.length > 0 ? only : (Object.keys(SCENES) as SceneName[]);
const withClips = !args.includes('--no-clips');

if (withClips && !args.includes('--no-record')) {
  const stop = await startServer();
  try {
    for (const name of scenes) {
      console.log(`Recording ${name}`);
      if (name.startsWith('terminal-')) await resetLiveApp();
      await recordScreencast(SCENES[name]);
    }
  } finally {
    stop();
  }
}

if (withClips) {
  // A full run removes the clips of items that do not exist anymore.
  if (only.length === 0) await rm(clips, { recursive: true, force: true });
  await mkdir(clips, { recursive: true });
  for (const item of SECTIONS.flatMap((section) => section.items)) {
    if (!scenes.includes(item.scene)) continue;
    console.log(`Rendering ${item.name}`);
    await renderClip(item);
  }
}

const template = await readFile(path.join(import.meta.dirname, 'menu.html'), 'utf8');
const slot = '<script type="application/json" id="data"></script>';
const page = template.replace(slot, () => slot.replace('></', `>${data()}</`));
await writeFile(path.join(site, 'index.html'), page);
await cp(path.join(import.meta.dirname, 'images', 'backdrops'), path.join(site, 'backdrops'), {
  recursive: true,
});
const file = path.join(root, 'skills', 'autokast', 'reference', 'menu.md');
const config = await prettier.resolveConfig(file);
await writeFile(file, await prettier.format(reference(), { ...config, filepath: file }));
console.log(`Menu: ${path.join(site, 'index.html')}`);
