export const MIN_VOLUME = 0;
export const MAX_VOLUME = 200;
export const DEFAULT_VOLUME = 100;
export const VOLUME_STEP = 1;

export const VOLUME_PRESETS = [0, 25, 50, 75, 100, 150] as const;

/** Time constant (seconds) for smooth GainNode transitions without clicks/pops. */
export const GAIN_SMOOTH_TIME_CONSTANT_SEC = 0.015;
