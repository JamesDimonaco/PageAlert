import { Composition } from "remotion";
import { HUT_FRAMES, HutVideo } from "./HutVideo";
import { FPS } from "./motion";
import { REAL_DIP_FRAMES, RealDipVideo } from "./RealDipVideo";
import { Stills } from "./stills";
import { Teaser, TEASER_FRAMES } from "./Teaser";
import { Thumbnail, THUMBNAIL_FRAMES } from "./Thumbnail";
import { Promo, promoFrames, VERTICAL, WIDE } from "./Promo";

const PromoWide = () => <Promo scenes={WIDE} />;
const PromoVertical = () => <Promo scenes={VERTICAL} />;

export function Root() {
  return (
    <>
      <Composition id="PromoWide" component={PromoWide} durationInFrames={promoFrames(WIDE)} fps={FPS} width={1920} height={1080} />
      <Composition id="PromoVertical" component={PromoVertical} durationInFrames={promoFrames(VERTICAL)} fps={FPS} width={1080} height={1920} />
      <Composition id="RealDipWide" component={RealDipVideo} durationInFrames={REAL_DIP_FRAMES} fps={FPS} width={1920} height={1080} />
      <Composition id="RealDipSquare" component={RealDipVideo} durationInFrames={REAL_DIP_FRAMES} fps={FPS} width={1080} height={1080} />
      <Composition id="RealDipVertical" component={RealDipVideo} durationInFrames={REAL_DIP_FRAMES} fps={FPS} width={1080} height={1920} />
      <Composition id="HutWide" component={HutVideo} durationInFrames={HUT_FRAMES} fps={FPS} width={1920} height={1080} />
      <Composition id="HutSquare" component={HutVideo} durationInFrames={HUT_FRAMES} fps={FPS} width={1080} height={1080} />
      <Composition id="HutVertical" component={HutVideo} durationInFrames={HUT_FRAMES} fps={FPS} width={1080} height={1920} />
      <Composition id="TeaserWide" component={Teaser} durationInFrames={TEASER_FRAMES} fps={FPS} width={1920} height={1080} />
      <Composition id="TeaserSquare" component={Teaser} durationInFrames={TEASER_FRAMES} fps={FPS} width={1080} height={1080} />
      <Composition id="Thumbnail" component={Thumbnail} durationInFrames={THUMBNAIL_FRAMES} fps={FPS} width={240} height={240} />
      <Stills />
    </>
  );
}
