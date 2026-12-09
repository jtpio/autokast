import type { PresetName, RenderOptions } from '../types.ts';

const PLAIN: RenderOptions = {
  frame: { padding: 0, chrome: 'none' },
  zoom: { enabled: false },
  captions: { enabled: false },
  keystrokes: { show: 'none' },
  spotlight: { enabled: true },
};

/**
 * Brisk motion: zooms on clicks and typing when the script has none, a faster camera that
 * travels with the cursor, with a spring landing and motion blur, and a cursor that fades
 * out when it does not move.
 */
const GLIDE: RenderOptions = {
  ...PLAIN,
  zoom: {
    enabled: true,
    auto: true,
    duration: 800,
    easing: 'snappy',
    follow: 'cursor',
    followSpeed: 1.5,
    motionBlur: 0.5,
  },
  cursor: { hideAfter: 1000 },
};

/**
 * Built-in render presets. Each one sets the options that make its look, so that it also
 * replaces the look that the script selects.
 */
export const RENDER_PRESETS: Record<PresetName, RenderOptions> = {
  plain: PLAIN,
  focus: { ...PLAIN, zoom: { enabled: true } },
  showcase: {
    frame: { padding: 0.07, chrome: 'browser' },
    zoom: { enabled: true },
    captions: { enabled: true },
    keystrokes: { show: 'shortcuts' },
    spotlight: { enabled: true },
  },
  glide: GLIDE,
  studio: {
    ...GLIDE,
    background: 'aurora',
    frame: { padding: 0.08, radius: 14, chrome: 'none' },
    keystrokes: { show: 'shortcuts' },
  },
};
