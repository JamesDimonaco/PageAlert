# PageAlert promo video

A Remotion project. It sits outside `apps/` and `packages/`, so the pnpm workspace and the Vercel build ignore it.

```sh
pnpm install
pnpm dev      # preview and edit
pnpm render   # writes both MP4s and the poster to out/
```

- `PromoWide` is 1920x1080. `PromoVertical` is 1080x1920 and leaves out the target, search and AI scenes.
- `src/Promo.tsx` sets the scene order. Each file in `src/scenes` holds one scene, its text and its timing.
- `src/theme.ts` copies the app's dark colours. Alert wording copies `productAlertText` in `apps/web/convex/scheduler.ts`. Update both if the app changes.
- There is no soundtrack. The video is made to work muted.
