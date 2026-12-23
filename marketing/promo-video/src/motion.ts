import { Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export const FPS = 60;
export const frames = (seconds: number) => Math.round(seconds * FPS);

export const ease = {
  enter: Easing.bezier(0.16, 1, 0.3, 1),
  move: Easing.bezier(0.65, 0, 0.35, 1),
  exit: Easing.bezier(0.6, 0, 0.9, 0.3),
  linear: Easing.linear,
} as const;

/** Seconds into the current sequence. */
export const useTime = () => useCurrentFrame() / FPS;

/** A value that goes from `from` to `to`, starting at `start` seconds and taking `length` seconds. */
export const tween = (
  t: number,
  start: number,
  length: number,
  from: number,
  to: number,
  easing: (n: number) => number = ease.enter,
) =>
  interpolate(t, [start, start + length], [from, to], {
    easing,
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

/** 0 to 1 on the way in at `start`, back to 0 on the way out at `end`. */
export const presence = (t: number, start: number, end: number, inLength = 0.7, outLength = 0.35) =>
  tween(t, start, inLength, 0, 1) * tween(t, end - outLength, outLength, 1, 0, ease.exit);

/** The part of `text` typed so far. */
export const typed = (text: string, t: number, start: number, length: number) =>
  text.slice(0, Math.round(tween(t, start, length, 0, text.length, ease.linear)));

export const useVertical = () => {
  const { width, height } = useVideoConfig();
  return height > width;
};

/** A button press at `at`: 0, up to 1, back to 0. */
export const click = (t: number, at: number) => tween(t, at - 0.07, 0.07, 0, 1) * tween(t, at + 0.05, 0.18, 1, 0);

/** Whether a text caret is in the lit half of its blink. */
export const caretOn = (t: number) => t % 1 < 0.6;
