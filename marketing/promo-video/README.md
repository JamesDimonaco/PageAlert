# PageAlert promo video and launch media

A Remotion project. It sits outside `apps/` and `packages/`, so the pnpm workspace and the Vercel build ignore it.

```sh
pnpm install
pnpm dev      # preview and edit
pnpm render   # writes every video and picture to out/. `render:teaser` and the like do one set
```

- `PromoWide` is 1920x1080. `PromoVertical` is 1080x1920 and leaves out the search and AI scenes.
- `src/Promo.tsx` sets the scene order. Each file in `src/scenes` holds one scene, its text and its timing.
- `RealDipVideo.tsx` is a true story from James's own monitor. Its facts live in `src/realDip.ts`. Do not add to them.
- `HutVideo.tsx` is a true story from a friend's monitor. Its facts live in `src/hut.ts`. Do not add to them.
- `sound/huts.mjs` makes that video's sound from nothing, so there is no licence to clear. It reads its timing from `src/hut.ts`. Run `pnpm sound` before `pnpm dev`.
- `Teaser.tsx` loops: its last frame runs into its first. `Thumbnail.tsx` is the Product Hunt icon.
- `src/stills` holds the Product Hunt gallery and the social pictures. Each still's id is its file name.
- Made-up shops use `.example` and carry the note "Example shops and prices". The real story shows its dates instead.
- Every app screen is a copy of a real one, in the app's own words. Each scene names the file it copies. If that file changes, change the scene.
- `src/theme.ts` copies the app's dark colours. Alert wording copies `productAlertText` in `apps/web/convex/scheduler.ts`.
- Every video is made to work muted. Only the hut video has sound.
