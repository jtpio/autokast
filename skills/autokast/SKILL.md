---
name: autokast
description: Record polished, Screen Studio-style screencasts of web apps with the autokast library (smooth cursor, click effects, eased zooms, framed window). It also records a real terminal that runs a shell, a command-line tool or a coding agent, alone or beside a web app. Use when asked to record a screencast, demo video, GIF or feature showcase of a web app, of any site that opens in a browser, or of a program in a terminal.
---

# autokast

`autokast` turns a script into a finished screencast. You write what happens on the page and
where the camera looks. The library records the page with Playwright, then renders the cursor,
the click effects, the zooms and the framed window.

You cannot watch a video, so the workflow depends on two commands that show you the result:
`autokast inspect` (timeline as text plus a contact sheet image) and `autokast frame` (one
still). Look at their output with your image reader after every recording.

This skill has the workflow and the direction rules. The reference is the README of the
package, `node_modules/autokast/README.md` (`README.md` in a clone): every flag, option and
call option, with its default. Read only the section that you need: "Flags", "Recording
options", "Render options" or "Call options".

## Setup

```sh
npm install --save-dev autokast playwright     # needs Node.js 22.18 or later
npx playwright install chromium                # skip when Chromium is already installed
ffmpeg -version                                # must be on the PATH
```

Each Playwright version needs its own Chromium build. When you cannot run
`playwright install`, use the Playwright version that installed the browser, or pass
`browser: { executablePath }` in the script.

Run the commands as `npx autokast <command>`. Scripts import from `autokast`. In a clone
of the autokast repository, `node src/cli.ts <command>` runs from source.

## Workflow

1. **Explore the app first.** Open it with plain Playwright, take screenshots at the recording
   viewport (1280x720 by default), and find stable locators for everything you will touch.
   Run the whole flow once without autokast to learn what needs a wait.
2. **Write a storyboard.** Four to eight beats, one idea per beat, 30 to 90 seconds in total.
   For each beat: the action, what the viewer must read, and whether the camera zooms.
3. **Write the script** (template below). Put everything that must not be on video in `setup`.
4. **Record**: `autokast record script.ts --no-render`. A failure names the failing call and
   saves `error.png` in the session directory; look at it.
5. **Inspect**: `autokast inspect .autokast/<name> -o sheet.png`, then read `sheet.png`. Check
   the list in "Review" below. For a closer look at one moment:
   `autokast inspect .autokast/<name> --from 10 --to 14 --every 0.25 -o part.png` or
   `autokast frame .autokast/<name> --at 12.4 -o still.png`. Keep a sheet to 16 tiles or
   fewer so the tiles stay readable; `--tile-width 640 --cols 3` gives larger tiles.
6. **Adjust and repeat** from step 4 until the sheet is right. Look options (backdrop, cursor
   size, output size) need no new recording: pass them to `render` or `inspect`.
7. **Final recording and render**: record once more with
   `--set capture.mode=frame-perfect` (see "Capture modes"), and with the `deviceScaleFactor`
   of the soft-text warning if `inspect` printed one, then
   `autokast render .autokast/<name> -o demo.mp4`. Run `autokast inspect demo.mp4 -o final.png`
   and read it as the last check. `frame` reads a session only, not a video file.

## Script template

```ts
import { defineScreencast } from 'autokast';

export default defineScreencast({
  name: 'feature-demo',
  url: 'http://localhost:3000',
  viewport: { width: 1280, height: 720 },
  render: { background: 'dusk' },

  // Not recorded: wait for the app, log in, prepare data, reset state.
  async setup({ page }) {
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  },

  // Recorded. Use cast for every action the viewer must see.
  async run(cast) {
    const { page } = cast;

    await cast.click(page.getByRole('button', { name: 'New task' }));
    await cast.zoomTo(page.getByRole('dialog'), { padding: 40 });
    await cast.type('Write the release notes', { into: page.getByLabel('Title') });
    await cast.click(page.getByRole('button', { name: 'Create task' }));
    await cast.zoomOut();
  },
});
```

Scripts are TypeScript or `.mjs`, and Node runs them directly. In a project whose
`package.json` has no `"type": "module"`, name the script `.mts`: with `.ts`, Node prints a
module warning (it does no harm).

The script takes more options at its top level, such as `colorScheme` (`light` or `dark`),
`pacing` (the pauses around clicks and keys), `cursor.speed` and `timeout`: see "Recording
options" in the README.

## Cast calls

A target is a Playwright locator, a selector string, a point `{ x, y }` or a rectangle
`{ x, y, width, height }` (viewport pixels). Locators are strict: a locator that matches two
elements fails, so narrow it.

| Call                                                                | Use                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cast.click(target)` / `dblclick` / `rightClick`                    | Cursor moves to the target, then presses. Options: `position: { x, y }` as fractions of the target, `modifiers`, `force`.                                                                                                                                                                       |
| `cast.moveTo(target)` / `cast.hover(target, { hold: 800 })`         | Cursor move without a press. `position` may go outside 0..1, for example `{ x: 0.5, y: -0.2 }` to arrive from above a target without crossing its neighbours.                                                                                                                                   |
| `cast.circle(target)` / `cast.underline(target)`                    | Gestures that show an element: a loose circle around it, or a move back and forth below a line of text. See "Human cursor".                                                                                                                                                                     |
| `cast.select(target, values)`                                       | Clicks a native `<select>` and chooses options by value or label. The list does not open: the browser draws it outside the page, where the video cannot show it.                                                                                                                                |
| `cast.drag(from, to)`                                               | Press on `from`, move, release on `to`. Options: `position` (source), `toPosition` (destination), `dragDuration`.                                                                                                                                                                               |
| `cast.scrollTo(target)` / `cast.scroll({ y: 400 }, { at: target })` | Smooth scroll. Targets off screen scroll into view by themselves before an action.                                                                                                                                                                                                              |
| `cast.type(text, { into: target })`                                 | Human typing. Multi-line code keeps its indentation, also in editors that indent by themselves.                                                                                                                                                                                                 |
| `cast.press('Shift+Enter')`                                         | Key combination (Playwright key names).                                                                                                                                                                                                                                                         |
| `cast.goto(url)`                                                    | Opens a URL. The video shows the load; `{ cut: true }` removes it. With the browser frame, the address bar first shows the URL as typed text.                                                                                                                                                   |
| `cast.showUrl({ duration })`                                        | Browser frame only: makes the address bar larger for a moment (default 2 s), so that the viewer can read the URL.                                                                                                                                                                               |
| `cast.newTab(fn)` / `cast.newTab(url)`                              | Opens a tab and continues in it: `fn` makes the page open it (a click on a `target="_blank"` link), or the cursor clicks the new tab button and the URL is typed in the address bar. The video shows the load; `{ cut: true }` removes it. Resolves with the page of the tab.                   |
| `cast.switchTab(0)` / `cast.closeTab()`                             | The cursor clicks a tab (its position in the tab strip, or its page), or the close button of a tab (default: the active one; the tab that was active before it is then active). `cast.tabs` lists the pages of the tabs.                                                                        |
| `cast.zoomTo(target, { level, scale, padding, follow })`            | Frames a target. `level` is a named zoom level (`wide`, `medium`, `close`), `scale` a number; with neither, the target plus `padding` fills the view. `follow` is `off`, `edge` or `cursor`. The next action overlaps the move; `wait: true` waits for its end.                                 |
| `cast.zoom(level)`                                                  | Zooms on the cursor, to a level name or a number, and the camera then travels with the cursor. Use it to guide the eye across the interface without a fixed target.                                                                                                                             |
| `cast.zoomOut()`                                                    | Back to the full view.                                                                                                                                                                                                                                                                          |
| `cast.wait(ms)`                                                     | Hold the shot.                                                                                                                                                                                                                                                                                  |
| `cast.cut(fn)`                                                      | Run `fn` and remove that time from the video. Only when the user asks for it.                                                                                                                                                                                                                   |
| `cast.speed(rate, fn)`                                              | Run `fn` and play that time `rate` times faster.                                                                                                                                                                                                                                                |
| `cast.spotlight(target, { duration, padding, radius })`             | Dims the page around the target for `duration` (default 2 s), to point at one element without a zoom. `padding` and `radius` shape the lit area; `wait: true` waits for the end.                                                                                                                |
| `cast.caption(text, { duration, highlight })`                       | Optional caption on the backdrop below the window (above it with `captions.position`). `**` around words gives them the emphasis. Use only when asked for text in the video. The `captions.style` render option shows the captions as animated subtitles (see "Vertical videos and subtitles"). |
| `cast.marker(label)`                                                | Name a point in time; shown by `inspect`.                                                                                                                                                                                                                                                       |

Most calls take more options, such as `duration`, `wait` or `timeout`: see "Call options" in
the README.

`cast.page` is the Playwright page. Use it to wait and to read state
(`await page.getByText('Done').waitFor()`). Never click, type or scroll through
`cast.page` inside `run`: the page would change but the cursor in the video would not move.

`cast.terminal` is the terminal of a script with the `terminal` option. That option shows a
real terminal that runs a program, alone or beside the page of the `url`. Before you record a
shell, a command-line tool or a coding agent, read
[reference/terminal.md](reference/terminal.md).

## Direction

Good screencasts are calm but never idle. The viewer follows one thing at a time, and every
moment has motion or something new to read.

**Structure**

- Open on the full view and end on the full view (`zoomOut`). The recording already holds
  0.4 s before the first call and 0.9 s after the last one; do not add more at the start.
- The cursor starts at the center of the viewport. If that puts it on top of something
  distracting, set `cursor: { start: { x, y } }` to an empty spot.
- One idea per beat. Show the result of each action before the next action starts.
- Hold on a result only as long as a reader needs: about 1.2 s for one fact, up to 2 s for a
  table or a plot.

**Camera**

- Zoom when the viewer must read small text, watch typing, or see a small control. Do not zoom
  for large layout changes or navigation.
- Scale 1.3 to 1.6 for a panel, 1.6 to 2.2 for a control or a few lines. Above 2.5 is rare.
  `scale` is how much larger the page looks than in the full view. Without `scale`, the target
  plus `padding` fills the video exactly; use that to frame one panel or one output.
- Call `zoomTo` just before the action. The call returns after about a third of the camera
  move, so the cursor or the typing starts while the camera still travels. Pass
  `{ wait: true }` only when the viewer must see the shot settle before something happens.
- Go from one zoomed shot to the next with one `zoomTo`: the camera pans and rescales in one
  move, and a target below the fold scrolls into view by itself. Do not zoom out between two
  shots unless the next action needs the full layout.
- Choose how the camera reacts to the cursor for each shot, with `follow`:
  `edge` (default for `zoomTo`) keeps your framing and pans only when the cursor comes near
  the edge; `cursor` (default for `cast.zoom`) travels with the cursor; `off` never moves.
  Use `off` for a shot that must stay still, and `cursor` when the action crosses the page.
  The `glide` and `studio` presets make `cursor` the default for `zoomTo` too: set
  `follow: 'edge'` on a shot that must keep its framing.
- Use the named levels so that shots of the same kind have the same size: `wide` (1.3) for a
  panel, `medium` (1.6) for a group of controls, `close` (2.2) for one control or a few
  lines. A render can change these values with `zoom.levels`.

**Time**

- No dead time. Do not put `cast.wait` between actions: the built-in pauses after a click or
  a key are enough. Use `cast.wait` only to hold on a result. A video that feels slow has too
  many waits.
- Cut only when the user asks for it. autokast removes no time by itself, and the video shows
  the waits for the app (page loads, kernels, network) as they are: wait with
  `await locator.waitFor()` before the next action. When the user asks to skip the waits
  ("Skip the waits" in the menu) or to cut a part, wrap the wait:
  `await cast.cut(() => locator.waitFor())`, and pass `{ afterClick: 0 }` to the click before
  the cut, so that no loading state shows.
- Typing runs at about 16 characters per second. For code, use `typing: { delay: 30 }` (about
  25 characters per second) and keep cells short; 40 seconds of typing in a one-minute video
  is too much.
- To show another URL, call `cast.goto(url)`: it opens the page, and the video shows the
  load. Then wait for the content: `await locator.waitFor()`. To skip the waits, pass
  `{ cut: true }` to remove the load, and cut the wait for the content:
  `await cast.cut(() => locator.waitFor())`. For a click that reloads the page, start
  `const loaded = page.waitForEvent('load')` before the click and `await loaded` inside the
  cut. A camera move continues across a cut, so go to the full view first with
  `cast.zoomOut({ wait: true })`.
- When the URL is part of the story, set `render: { frame: { chrome: 'browser' } }`. The
  address bar follows the page, and `cast.goto` shows the URL as typed text, in a larger
  field, before the page opens. When the page changes its own URL (a redirect, a new query),
  call `cast.showUrl()` to make the address bar larger for a moment. A zoomed shot hides the
  toolbar, so stay in the full view while the viewer must read the URL.
- A page that the app opens in a new tab stays out of the video unless the action is wrapped
  in `cast.newTab(fn)`:
  `const docs = await cast.newTab(() => cast.click(link))`. The video shows the new tab and
  its load, and `cast.page` is then `docs`. Then wait for the content, as after `cast.goto`.
  To skip the waits, pass `{ cut: true }` as the second argument of `cast.newTab`. A locator
  of a page that is not in the active tab fails: make targets from `cast.page`, not from a
  `page` variable of an earlier tab.
- With the browser frame, a tab strip shows the tabs, and the cursor clicks it as a person
  does: `cast.switchTab(0)` clicks the first tab, `cast.closeTab()` clicks the close button
  of the active tab, and `cast.newTab(url)` clicks the new tab button, then types the URL.
  The tab strip is above the page: call `cast.zoomOut({ wait: true })` first in a zoomed
  shot. Without the browser frame, these calls change the tab at once.

**Captions**

- Use captions for a tour of several features: one caption for each feature. Put `**` around
  the words that name the feature: `cast.caption('**Site Drive** shows the site files')`.
  These words keep the full tone and the other words are dimmed.
- A new caption replaces the one on screen, so give each caption a `duration` longer than its
  part, and let the last one stay until the end: a `duration` longer than the rest of the
  video is correct.
- A caption shows one line: write one short sentence of about 60 characters. Do not number
  the captions ("1.", "Step 2"). For more text, use several captions. Text that is too
  long for one line shows as several lines, one at a time, and the lines share the
  `duration`.
- A viewer needs about 3 s to read a caption and see the action. Make each part at least
  that long; the limit of one fifth for holds does not apply to a captioned tour.
- While a caption shows, the view above the caption is wider than the video: about 2:1 for
  a 16:9 video. A `zoomTo` without `scale` or `level` keeps the whole target in that view,
  so a 16:9 target shows more of the page at its sides. Give the target the shape of the
  view, for example `{ x: 0, y: 28, width: 960, height: 472 }` with `padding: 0`, or use a
  `level`.
- With `frame.padding: 0`, which the `plain` and `focus` presets set, the window fills the
  video and does not move for a caption: the caption is over the bottom fifth of the page, on
  a shade. Keep the subject of a captioned shot above that part.

**Vertical videos and subtitles**

Use these only when asked for a vertical video (a short, a reel, a video for a phone) or for
subtitles.

- Set `vertical: true` in the script: the page is then 720x1280. Explore the app at that
  viewport first: the layout of a narrow window is different. Close the side panels that the
  beat does not need.
- At rest, the text is small on a phone. Zoom for everything the viewer must read. A target
  no wider than about 450 pixels gives text of a good size: for a wide element, give
  `zoomTo` a rectangle of the part that matters, for example the left part of a code cell.
  Keep typed lines below 40 characters.
- For subtitles, set `render: { captions: { style: 'subtitles' } }`. Write the captions as
  short spoken sentences of about 30 characters, one for each action, and do not set
  `duration`: a subtitle goes away when it is said. Keep one highlight color for the full
  video, unless the user asks for more.
- The subtitles are at about 72% of the height of a vertical video (82% of a wide one). A
  zoomed shot puts its target above them. In the full view they cover that part of the
  page.
- The interface of a video platform covers about the bottom fifth of a vertical video and a
  strip on the right. Keep the subject away from these parts.
- Set `keystrokes.size` to 1.5 when the keycaps show: they are small on a phone otherwise.

**Human cursor**

Use it only when asked for a human, casual or natural cursor, such as the cursor of a person
who presents a screen while they talk.

- Set `cursor: { human: true }` at the top level of the script. A long move then goes a
  little past its target and comes back, a path is less regular, and the cursor makes small
  moves in a wait of 0.9 s or more. Clicks stay exact.
- The small moves are real mouse moves. In a `cast.wait`, they can close a menu that is
  open on hover, or show a tooltip. To keep the cursor on an element, use
  `cast.hover(target, { hold })`: the cursor then stays in that element.
- When the narration names an element, show it with a gesture: `cast.circle(target)` for an
  area such as a table or a chart, `cast.underline(target)` for a line of text or a row. For
  a line that is wider than its text, give a rectangle of the text.
- Use at most one gesture for each caption, and none while the script types: the hand is on
  the keyboard then. A gesture takes 1 to 2 s.
- The contact sheet does not show motion. To check a gesture, look at tiles with a short
  step: `autokast inspect .autokast/<name> --from 12 --to 14 --every 0.25`.

**Voice**

Use it only when asked for a voice, a narration or sound.

- Render with `--voice`, or set `render: { voice: { enabled: true } }`: a voice then says
  each caption. It needs an ElevenLabs API key in the `ELEVENLABS_API_KEY` environment
  variable: when it is not set, ask for it.
- Write each caption as a sentence to say: full words, no symbols, no abbreviations.
- A voice says about 15 characters each second. The next caption must come after the voice
  ends: put enough action or a `cast.wait` between two captions, and end the video after the
  last voice. The render prints a warning for each voice that starts late or ends after the
  video: fix these in the script and record again.
- For a voice that talks during the whole video, write a narration: one sentence for each
  action, as long as the action. Where an action is shorter than its sentence, add a
  `cast.wait`. A long caption shows as several subtitle pages, and a page ends at the end of
  a sentence or at a comma.
- The speech clips stay in the session directory, so a new render calls the API only for a
  changed caption. For a different voice or speed, see the `voice` options in the README.

**Voice of the user**

Use it when the user wants their own voice in the video. The user reads the captions into an
audio file, and the video follows the pace of that speech.

1. Write the captions as a narration: one sentence for each action, with full words and no
   symbols. Do not add a `cast.wait` for the voice. Record and review the script as usual:
   `autokast record script.ts --no-render`.
2. Run `autokast narration .autokast/<name>` and give its lines to the user. Ask for one audio
   file in which they read the lines in sequence, with the words of the text and a short
   pause between two lines. All common audio formats are accepted.
3. Record again with the file: `autokast record script.ts --voice-file narration.m4a`. Each
   caption then waits until the voice of the caption before it ends, and the video ends after
   the last voice. This needs the `ELEVENLABS_API_KEY` variable, as the voice does: its key
   must have the permission for forced alignment.
4. Read the warnings of the render. For a line that the audio does not say, ask the user to
   record the voice again, or change the caption to the words that they said. For a voice
   that starts late, record the script again.
5. Make the final recording with the same flag and `--set capture.mode=frame-perfect`. After
   a change of a caption, do steps 1 to 3 again, with a new audio file.

**Music and sounds**

Use them only when asked for music, for sounds or for sound effects.

- Music: render with `--music <file>`, with a track that the user gives. Do not use a track
  from the web unless the user agrees: its licence must permit the use. Tell the user the
  title, the author and the licence of a track that you select.
- For music that does not exist yet, give a description in the place of a file:
  `--music "calm electronic music for a product demo"`. ElevenLabs then makes an instrumental
  track with the length of the video. This needs the `ELEVENLABS_API_KEY` variable and a paid
  ElevenLabs plan. The track stays in the session directory.
- Sounds: render with `--sounds`. Each click and each key then has a built-in sound, which
  needs no file and no key. For other sounds, set `sounds.click` and `sounds.key`: see the
  README.
- The music goes down while a voice speaks. `music.volume` is the level of the music: the
  default is 0.5, and 0.3 is music far in the background.
- You cannot hear the result. Check that the video has an audio stream
  (`ffprobe -v error -show_streams video.mp4`), tell the user which track and levels you used,
  and ask them to listen.
- Music and sounds are render options: `autokast render` adds or changes them, and a new
  recording is not necessary. A GIF has no sound.

**State**

- A recording must start from the same state every time. Reset the app in `setup` (URL
  parameters, API calls, deleting files from an earlier run).
- Choose the theme, window size and data so the feature is the most visible thing on screen.
- Only when asked to hide or blur data: set `blur: ['.user-email']` at the top level of the
  script, a list of CSS selectors. Check on the contact sheet that each element is blurred.
  For a secret such as a token, put fake data in the page instead.

## Review

Read the contact sheet and check:

- The first and last tiles show the full view, with no loading state and no leftover dialog.
- In each zoomed tile, the target is inside the view and its text is large enough to read.
- The cursor is on the control that the timeline says was clicked.
- When the user asked to skip the waits: no tile shows a spinner, an empty panel or a
  half-loaded page (add a `cut` around the wait). Otherwise these tiles are correct.
- Add up the `wait` and `hold` times in the timeline. More than about a fifth of the video is
  too slow: trim them. A result that the viewer cannot read in time needs a longer hold.
- Total length matches the storyboard.

## Look and quality

The look is decided at render time. Pass these options to `render`, `frame` or `inspect`: none
of them needs a new recording.

```sh
autokast render .autokast/demo -o demo.mp4 --background harbor
autokast render .autokast/demo -o demo.mp4 --background wallpaper.jpg --padding 0.12
autokast render .autokast/demo -o demo-4k.mp4 --size 3840x2160 --set encode.quality=high
autokast render .autokast/demo -o demo.gif --size 1280x720 --fps 20
autokast render .autokast/demo -o plain.mp4 --preset plain
autokast render .autokast/demo -o part.mp4 --range 10:14
autokast render .autokast/demo --preview -o quick.mp4
```

With `record`, `--set` changes a field of the script, so a render option needs the `render.`
prefix: `--set render.background=ink`. Without the prefix, `record` ignores the option and
gives no error.

A preset sets a full look: `plain` (the page fills the video, and only the spotlights stay),
`focus` (`plain` with the zooms), `showcase` (all the effects, with a backdrop and the
browser frame), `glide` (`focus` with automatic zooms when the script has none, a faster
camera that travels with the cursor, and an idle cursor that fades out) or `studio` (`glide`
on the `aurora` backdrop, with shortcut keycaps). Options from the same source override the preset: the other fields of
`render` in the script, or `--set` next to `--preset` for `render`. The `--preset` flag of
`record` overrides the `render` options of the script. To record with a preset and one more
option, use `--set render.preset=plain --set render.captions.enabled=true`.

The options that you set most:

| Option                                                  | Values                                                                                                                                                                                                                 |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `size`, `fps`                                           | Default 1920x1080 at 60. A GIF has at most 25 fps and a width of 1280 pixels.                                                                                                                                          |
| `background`                                            | A backdrop name (see below), a CSS color or an image file.                                                                                                                                                             |
| `frame.padding`                                         | Space around the window, also `--padding`. With 0, the page fills the video.                                                                                                                                           |
| `frame.chrome`                                          | `window` (a title bar: set `frame.title`) or `browser` (a toolbar with an address bar that follows the page URL, and a tab strip when the script opens a tab: `frame.tabs`). `frame.chromeTheme` is `light` or `dark`. |
| `zoom.levels`                                           | Scale of each named level, for example `--set 'zoom.levels={"close":2.6}'`. A new name adds a level.                                                                                                                   |
| `zoom.enabled`, `captions.enabled`, `spotlight.enabled` | `false` ignores the zooms, the captions or the spotlights of the script.                                                                                                                                               |
| `cursor.hideAfter`                                      | Use 1000 when asked to hide the idle cursor.                                                                                                                                                                           |
| `keystrokes.show`                                       | `shortcuts` shows the key combinations of `cast.press` as keycaps.                                                                                                                                                     |
| `encode.quality`                                        | `draft`, `standard` (default), `high`, `max`.                                                                                                                                                                          |

All the other options and the defaults are in "Render options" in the README.

Backdrops, light to dark: `paper` (warm white), `fog` (cool gray), `sage` (muted green), `dune`
(sand), `clay` (terracotta), `dusk` (slate blue with a warm corner), `harbor` (deep teal),
`graphite` (dark gray), `ink` (blue-black), `ember` (dark brown). Vivid: `bloom` (peach, pink
and lilac), `aurora` (violet with cyan and pink). Pick one that does not fight the app's own
colors, and check it with `autokast frame <session> --at 1 --background <name>`.

The capture scale (`deviceScaleFactor`) is 2 by default. When a zoom needs a higher scale,
`render` and `inspect` print a warning with the scale to record at, such as 3 for the `close`
level in a 1920x1080 video. A higher scale makes realtime capture drop frames, so record it in
frame-perfect mode, which drops none but takes longer.

Camera moves across a page with much text make most of the file size. When a file must be
below an upload limit (GitHub accepts 10 MB), render with a higher `encode.crf`:
`--set encode.crf=23` gives about half the size of `standard`, and text stays sharp.

To change a camera move without a new recording, edit the `zoom` events in
`.autokast/<name>/session.json` (`focus` rectangle, `scale`, `t` in milliseconds) and render
again.

## Capture modes

- `realtime` (default): the recording takes as long as the video. The page is captured as fast
  as it paints. On a machine without a GPU, a heavy page paints only 20 to 25 frames per
  second while it scrolls or animates.
- `frame-perfect`: the library controls the page clock and captures one frame for each 1/60 s
  of page time. Scrolls, drags and animations are exact at 60 fps on any machine, and the
  result does not change with the machine load. The recording takes 3 to 4 times longer.

Work in `realtime` while you write and adjust the script. Make the final recording with
`--set capture.mode=frame-perfect` (or `capture: { mode: 'frame-perfect' }` in the script).

Rules for `frame-perfect`:

- It needs the default headless Chromium: no `--headed`, no `browser.channel`.
- Only the page of the active tab gets frames: the clock of a background tab stops until the
  tab is active again. Do not open a second tab in `setup`.
- A native popup, such as a date or color picker, stops the capture: the recording fails
  after 30 s. For a `<select>`, use `cast.select`.
- `cast.wait` and all Cast pauses are page time. `page.waitForTimeout` is real time.
- Waits inside `cast.cut` cost little: no frames are captured there.
- Answers from a server arrive early in page time, so a loading state can be very short.

## Problems

| Symptom                                   | Fix                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| `strict mode violation`                   | The locator matches several elements. Narrow it or use `.first()`.                      |
| `intercepts pointer events`               | Something covers the target (dialog, toast). Close it or wait.                          |
| Timeout on a Cast call                    | The target is not visible. Look at `error.png`. Wait for it before the call.            |
| Cursor does not move but the page changes | The script uses `page.click` or `page.keyboard`. Use `cast`.                            |
| Blurry text when zoomed                   | Record with the `deviceScaleFactor` that the warning gives, or lower the zoom scale.    |
| Choppy scroll, drag or page animation     | The page paints slowly on this machine. Record with `--set capture.mode=frame-perfect`. |
| A `--set` of `record` has no effect       | It is a render option: add the `render.` prefix, or set it in the script.               |

## More

- [reference/jupyterlab.md](reference/jupyterlab.md): server setup and known problems of
  JupyterLab, Notebook and JupyterLite. Read it only for these apps.
- [reference/terminal.md](reference/terminal.md): how to record a program in a terminal,
  alone or beside a web app: the waits, a coding agent, and the replay of a saved session.
  Read it when the video shows a terminal.
- [reference/menu.md](reference/menu.md): the names of the effects in the screencast menu,
  with their options. Users ask for effects with these names, for example "camera follows the
  cursor" or "steady cursor", or paste a prompt that the menu writes. Read it when the user
  names an effect or a look. When the user asks what autokast can do, give them the link to
  the menu: https://jtpio.github.io/autokast/.
- `README.md` in the autokast package: the reference of every flag, option and call option.
  `dist/types.d.ts` has the types.
