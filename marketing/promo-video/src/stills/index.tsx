import { Still } from "remotion";
import { FindProduct, GALLERY, PlainEnglish, RuledOut, TargetPrice, WhatItIs } from "./Gallery";
import { HutPicture, RamAndGpu, RealDipPicture } from "./Social";

const WIDE = { width: 1200, height: 675 };
const TALL = { width: 1080, height: 1350 };

/** Each id is also the file's name. */
export function Stills() {
  return (
    <>
      <Still id="ph-1-what-it-is" component={WhatItIs} {...GALLERY} />
      <Still id="ph-2-plain-english" component={PlainEnglish} {...GALLERY} />
      <Still id="ph-3-ruled-out" component={RuledOut} {...GALLERY} />
      <Still id="ph-4-target-price" component={TargetPrice} {...GALLERY} />
      <Still id="ph-5-find-a-product" component={FindProduct} {...GALLERY} />
      <Still id="social-ram-gpu-1200x675" component={RamAndGpu} {...WIDE} />
      <Still id="social-ram-gpu-1080x1350" component={RamAndGpu} {...TALL} />
      <Still id="social-huts-1200x675" component={HutPicture} {...WIDE} />
      <Still id="social-huts-1080x1350" component={HutPicture} {...TALL} />
      <Still id="social-real-dip-1200x675" component={RealDipPicture} {...WIDE} />
      <Still id="social-real-dip-1080x1350" component={RealDipPicture} {...TALL} />
    </>
  );
}
