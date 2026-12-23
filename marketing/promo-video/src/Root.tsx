import { Composition } from "remotion";
import { FPS } from "./motion";
import { Promo, promoFrames, VERTICAL, WIDE } from "./Promo";

const PromoWide = () => <Promo scenes={WIDE} />;
const PromoVertical = () => <Promo scenes={VERTICAL} />;

export function Root() {
  return (
    <>
      <Composition id="PromoWide" component={PromoWide} durationInFrames={promoFrames(WIDE)} fps={FPS} width={1920} height={1080} />
      <Composition id="PromoVertical" component={PromoVertical} durationInFrames={promoFrames(VERTICAL)} fps={FPS} width={1080} height={1920} />
    </>
  );
}
