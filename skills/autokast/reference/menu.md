<!-- Made by docs/menu.ts: run `npm run docs:menu` to change this page. -->

# Menu

The menu, https://jtpio.github.io/autokast/, shows the effects of autokast as short clips, each with a name.
Users ask for effects with these names, or paste a prompt that the menu writes. This table
gives the options of each name.

An option such as `zoom.follow=cursor` is a render option: give it to `--set` of
`render`, or put it in the `render` field of the script. `record` needs the prefix:
`--set render.zoom.follow=cursor`. The recording options are `cursor.human`,
`cursor.speed`, `typing.delay`, `colorScheme`, `blur`, `capture.mode` and the
`terminal` options. Read [terminal.md](terminal.md) before a script with a terminal.

| Name                         | Options                                                         |
| ---------------------------- | --------------------------------------------------------------- |
| Default look                 | `no preset`                                                     |
| Plain                        | `--preset plain`                                                |
| Focus                        | `--preset focus`                                                |
| Glide                        | `--preset glide`                                                |
| Studio                       | `--preset studio`                                               |
| Showcase                     | `--preset showcase`                                             |
| Camera follows the cursor    | `zoom.follow=cursor`                                            |
| Camera pans at the edges     | `zoom.follow=edge`                                              |
| Camera stays still           | `zoom.follow=off`                                               |
| Smooth landing               | `zoom.easing=smooth`                                            |
| Spring landing               | `zoom.easing=spring`                                            |
| Snappy landing               | `zoom.easing=snappy`                                            |
| Gentle camera                | `zoom.easing=gentle`, `zoom.duration=1400`                      |
| Zoom inside the window       | `zoom.mode=crop`                                                |
| Zoom on each click           | `zoom.auto=true`                                                |
| Faster camera                | `zoom.duration=500`                                             |
| Motion blur on the camera    | `zoom.motionBlur=0.5`                                           |
| Closer zooms                 | `zoom.levels={"close":2.8}`                                     |
| No zoom                      | `zoom.enabled=false`                                            |
| Human cursor                 | `cursor.human=true`                                             |
| Cursor hides when it stops   | `cursor.hideAfter=1000`                                         |
| Big cursor                   | `cursor.size=2.8`                                               |
| Ring on click                | `cursor.click.type=ring`                                        |
| Steady cursor                | `cursor.tilt=0`, `cursor.motionBlur=0`                          |
| No cursor                    | `cursor.visible=false`                                          |
| Faster cursor                | `cursor.speed=1.5`                                              |
| Faster typing                | `typing.delay=30`                                               |
| Spotlight                    | `cast.spotlight(target)`                                        |
| Circle it                    | `cast.circle(target)`                                           |
| Underline it                 | `cast.underline(target)`                                        |
| Captions                     | `cast.caption(text)`                                            |
| Captions at the top          | `captions.position=top`                                         |
| Keycaps                      | `keystrokes.show=shortcuts`                                     |
| Subtitles                    | `captions.style=subtitles`                                      |
| Subtitles in a color         | `captions.style=subtitles`, `captions.highlight=#5fe08a`        |
| Subtitles on a phone         | `--vertical`, `captions.style=subtitles`, `keystrokes.size=1.5` |
| Browser frame                | `frame.chrome=browser`                                          |
| Dark browser frame           | `frame.chrome=browser`, `frame.chromeTheme=dark`                |
| Title bar                    | `frame.chrome=window`, `frame.title=Orbit`                      |
| Dark app                     | `colorScheme=dark`                                              |
| Gradient backdrop            | `background={"type":"gradient","colors":["#2b5876","#d98a6a"]}` |
| More space around the window | `frame.padding=0.14`                                            |
| Terminal on the left         | `terminal.side=left`                                            |
| Terminal on the right        | `terminal.side=right`                                           |
| Terminal at the top          | `terminal.side=top`                                             |
| Terminal at the bottom       | `terminal.side=bottom`                                          |
| Shell in the terminal        | `terminal.command=bash`                                         |
| Agent in the terminal        | `terminal.command=claude`                                       |
| Terminal replay              | `terminal.replay=demo.cast`                                     |
| A video for a phone          | `--vertical`                                                    |
| A GIF                        | `-o demo.gif`                                                   |
| A 4K video                   | `--size 3840x2160`, `--fps 30`                                  |
| Only a part of the video     | `--range 5:12`                                                  |
| Exact page motion            | `capture.mode=frame-perfect`                                    |
| A voice                      | `--voice`                                                       |
| My own voice                 | `--voice-file`                                                  |
| Music                        | `--music calm.mp3`                                              |
| Click and key sounds         | `--sounds`                                                      |
| Skip the waits               | `cast.cut(fn)`, `cast.goto(url, { cut: true })`                 |
| Fast forward                 | `cast.speed(3, fn)`                                             |
| Hide private data            | `blur=[".email"]`                                               |
| Browser tabs                 | `cast.newTab(fn)`                                               |
