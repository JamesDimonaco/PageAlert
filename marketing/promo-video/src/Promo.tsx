import type { ComponentType } from "react";
import { AbsoluteFill, Sequence, useCurrentFrame } from "remotion";
import { frames, FPS, tween, useVertical } from "./motion";
import { ASK_SECONDS, AskScene } from "./scenes/AskScene";
import { DESCRIBE_SECONDS, DescribeScene } from "./scenes/DescribeScene";
import { END_SECONDS, EndScene } from "./scenes/EndScene";
import { FIND_SECONDS, FindScene } from "./scenes/FindScene";
import { PHONE_SECONDS, PhoneScene } from "./scenes/PhoneScene";
import { REFRESH_SECONDS, RefreshScene } from "./scenes/RefreshScene";
import { TARGET_SECONDS, TargetScene } from "./scenes/TargetScene";
import { WATCH_SECONDS, WatchScene } from "./scenes/WatchScene";
import { C, FONT } from "./theme";

interface Scene {
  name: string;
  seconds: number;
  component: ComponentType;
  /** Starts while the scene before is still leaving, because one moves into the other. */
  joins?: boolean;
}

const refresh: Scene = { name: "Refresh", seconds: REFRESH_SECONDS, component: RefreshScene };
const describe: Scene = { name: "Describe", seconds: DESCRIBE_SECONDS, component: DescribeScene, joins: true };
const target: Scene = { name: "Target", seconds: TARGET_SECONDS, component: TargetScene };
const watch: Scene = { name: "Watch", seconds: WATCH_SECONDS, component: WatchScene };
const phone: Scene = { name: "Phone", seconds: PHONE_SECONDS, component: PhoneScene, joins: true };
const find: Scene = { name: "Find", seconds: FIND_SECONDS, component: FindScene };
const ask: Scene = { name: "Ask", seconds: ASK_SECONDS, component: AskScene };
const end: Scene = { name: "End", seconds: END_SECONDS, component: EndScene };

export const WIDE = [refresh, describe, target, watch, phone, find, ask, end];
export const VERTICAL = [refresh, describe, target, watch, phone, end];

const overlap = (scene: Scene | undefined) => (scene?.joins ? 0.35 : 0);

const startOf = (scenes: Scene[], index: number) =>
  scenes.slice(0, index).reduce((sum, scene, i) => sum + scene.seconds - overlap(scenes[i + 1]), 0);

export const promoFrames = (scenes: Scene[]) => {
  const last = scenes.length - 1;
  return frames(startOf(scenes, last) + (scenes[last]?.seconds ?? 0));
};

export function Promo({ scenes }: { scenes: Scene[] }) {
  return (
    <AbsoluteFill style={{ background: C.background }}>
      {scenes.map(({ name, seconds, component: Component }, i) => (
        <Sequence key={name} name={name} from={frames(startOf(scenes, i))} durationInFrames={frames(seconds)}>
          <Component />
        </Sequence>
      ))}
      <ExampleNote until={startOf(scenes, scenes.length - 1)} />
    </AbsoluteFill>
  );
}

/** The shops and prices are made up, so the video says so. */
function ExampleNote({ until }: { until: number }) {
  const t = useCurrentFrame() / FPS;
  const vertical = useVertical();
  return (
    <div
      style={{
        position: "absolute",
        left: vertical ? 80 : 120,
        ...(vertical ? { top: 120 } : { bottom: 56 }),
        fontFamily: FONT,
        fontSize: vertical ? 30 : 24,
        color: C.mutedForeground,
        opacity: tween(t, until, 0.3, 1, 0),
      }}
    >
      Example shops and prices
    </div>
  );
}
