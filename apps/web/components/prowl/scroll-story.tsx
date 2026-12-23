"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { STORY_STEPS, storyFrame } from "@/lib/story";
import { cn } from "@/lib/utils";
import { STAGE_HEIGHT, StoryStage } from "./story-stage";

// Same query as the `still` variant in globals.css.
const STILL_QUERY =
  "(prefers-reduced-motion: reduce), (max-height: 30rem), (pointer: fine) and (max-height: 39.25rem), (pointer: coarse) and (max-device-height: 47.5rem)";
const START = -0.5;
/** How far into its step each still is taken: that step done, the next not begun. */
const STILL_AT = 0.85;

function subscribeStill(onChange: () => void) {
  const query = window.matchMedia(STILL_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * The hero and the demo below it. The stage stays pinned while the captions
 * scroll, and the scroll position drives everything on it. Visitors who asked
 * for less motion, or whose screen is too short, get one still picture per
 * caption instead.
 */
export function ScrollStory({ children }: { children: ReactNode }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const stepsRef = useRef<HTMLOListElement>(null);
  const [progress, setProgress] = useState(START);
  const still = useSyncExternalStore(subscribeStill, () => window.matchMedia(STILL_QUERY).matches, () => false);

  useEffect(() => {
    if (still) return;
    let queued = 0;
    const measure = () => {
      queued = 0;
      if (!stageRef.current || !stepsRef.current) return;
      const stage = stageRef.current.getBoundingClientRect();
      const steps = stepsRef.current.getBoundingClientRect();
      // Captions are read in the middle of the space the pinned stage leaves:
      // the whole height when it sits beside them, the part below it on a phone.
      const top = stage.left >= steps.right ? 0 : stage.bottom;
      const readingLine = (top + window.innerHeight) / 2;
      const next = ((readingLine - steps.top) / steps.height) * STORY_STEPS.length;
      const clamped = Math.min(STORY_STEPS.length, Math.max(START, next));
      setProgress(Math.round(clamped * 100) / 100);
    };
    const queue = () => {
      if (!queued) queued = requestAnimationFrame(measure);
    };
    queue();
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    return () => {
      cancelAnimationFrame(queued);
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
    };
  }, [still]);

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-x-14">
      <div className="flex flex-col justify-center py-12 sm:py-16 lg:min-h-[calc(100svh-4rem)]">{children}</div>

      {/* On a phone the wrapper steps aside, so the stage pins against the whole section. */}
      <div className="contents lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:block still:lg:row-span-1">
        <div
          ref={stageRef}
          className="sticky top-16 z-10 -mx-4 bg-background px-4 pt-3 pb-2 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex lg:h-[calc(100svh-4rem)] lg:items-center lg:bg-transparent lg:p-0 still:static still:max-lg:hidden"
        >
          <StoryStage frame={storyFrame(still ? START : progress)} />
        </div>
      </div>

      <ol ref={stepsRef} className="lg:col-start-1 still:space-y-16 still:pb-16 still:lg:col-span-2">
        {STORY_STEPS.map((step, i) => (
          <li
            key={step.title}
            className="flex min-h-[65svh] flex-col justify-center lg:min-h-svh still:min-h-0 still:gap-6 still:lg:min-h-0 still:lg:grid still:lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] still:lg:items-center still:lg:gap-x-14"
          >
            <div className="max-w-md">
              <h2 className="text-xl font-bold tracking-tight text-balance sm:text-2xl lg:text-4xl">{step.title}</h2>
              <p className="mt-2 text-[15px]/relaxed text-muted-foreground sm:text-base/relaxed lg:mt-3 lg:text-lg/relaxed">{step.body}</p>
            </div>
            {/* Holds the space until the browser says it wants stills, so nothing jumps. */}
            <div className={cn("hidden still:block", STAGE_HEIGHT)}>
              {still && <StoryStage frame={storyFrame(i + STILL_AT)} />}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
