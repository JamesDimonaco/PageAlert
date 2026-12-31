import { useVertical } from "../motion";
import { HUT } from "../hut";
import { REAL_DIP } from "../realDip";
import { DEMO } from "../theme";
import { GraphicsCard } from "../ui/GraphicsCard";
import { MemoryKit } from "../ui/MemoryKit";
import { HutEmail } from "../ui/HutEmail";
import { MonitorCard } from "../ui/MonitorCard";
import { NightCalendar } from "../ui/NightCalendar";
import { DipSpan, RealAlert, RealChart } from "../ui/RealDip";
import { SignOff } from "../ui/SignOff";
import { EXAMPLE } from "../ui/SmallPrint";
import { At, Headline, Print, Slide } from "./Slide";

const MEMORY = { name: "32GB DDR5-6000 kit", prompt: "32GB DDR5-6000 kit under £400, in stock" };

export function RamAndGpu() {
  const tall = useVertical();
  const cards = tall ? { left: 64, width: 952, zoom: 2.15, gpu: 528, memory: 924 } : { left: 566, width: 584, zoom: 1.3, gpu: 170, memory: 442 };
  const art = tall ? { left: 500, gpu: { width: 440, top: 318 }, memory: { width: 440, top: 798 } } : { left: 790, gpu: { width: 300, top: 32 }, memory: { width: 300, top: 356 } };
  return (
    <Slide>
      <Headline
        style={tall ? { left: 64, top: 48 } : { left: 50, top: 92, width: 470 }}
        size={tall ? 124 : 72}
        lines={tall ? ["Stop refreshing.", "Set your price."] : ["Stop", "refreshing.", "Set your", "price."]}
        note={tall ? undefined : "Alerts for graphics cards and memory."}
      />
      <div style={{ position: "absolute", left: art.left, top: art.gpu.top }}>
        <GraphicsCard width={art.gpu.width} spin={12} />
      </div>
      <At {...cards} top={cards.gpu}>
        <MonitorCard name={DEMO.name} prompt={DEMO.prompt} />
      </At>
      <div style={{ position: "absolute", left: art.left, top: art.memory.top }}>
        <MemoryKit width={art.memory.width} />
      </div>
      <At {...cards} top={cards.memory}>
        <MonitorCard {...MEMORY} />
      </At>
      <SignOff size={tall ? 84 : 58} address="pagealert.io/pc-parts" style={{ position: "absolute", left: tall ? 64 : 50, bottom: tall ? 48 : 44 }} />
      <Print style={tall ? { right: 64, bottom: 72, fontSize: 24 } : { right: 50, bottom: 14, fontSize: 18 }}>{EXAMPLE}</Print>
    </Slide>
  );
}

export function RealDipPicture() {
  const tall = useVertical();
  return (
    <Slide>
      <Headline
        style={tall ? { left: 60, top: 60 } : { left: 56, top: 40 }}
        size={tall ? 120 : 68}
        noteSize={tall ? 33 : 25}
        lines={tall ? ["The dip lasted", "four days."] : ["The dip lasted four days."]}
        note={`${REAL_DIP.product},${tall ? "\n" : " "}${REAL_DIP.shop}, ${REAL_DIP.dates}`}
      />
      <At {...(tall ? { left: 60, top: 448, width: 960, zoom: 2.35 } : { left: 56, top: 186, width: 1088, zoom: 2 })}>
        <RealChart>
          <DipSpan drawn={1} size={15} />
        </RealChart>
      </At>
      <At {...(tall ? { left: 60, top: 966, width: 960, zoom: 2.05 } : { left: 100, top: 338, width: 490, zoom: 1.28 })}>
        <RealAlert change={REAL_DIP.second} was={REAL_DIP.first} />
      </At>
      <SignOff size={tall ? 84 : 58} style={{ position: "absolute", left: tall ? 60 : 56, bottom: tall ? 48 : 22 }} />
      <Print style={tall ? { right: 60, bottom: 72, fontSize: 26 } : { right: 56, bottom: 38, fontSize: 24 }}>{tall ? "From my campervan build" : "From my campervan build. PageAlert told me about both drops."}</Print>
    </Slide>
  );
}

export function HutPicture() {
  const tall = useVertical();
  return (
    <Slide>
      <Headline
        style={tall ? { left: 60, top: 52 } : { left: 56, top: 36 }}
        size={tall ? 120 : 64}
        noteSize={tall ? 33 : 24}
        lines={tall ? ["Every date is full.", "Then one isn't."] : ["Every date is full. Then one isn't."]}
        note={`${HUT.name}, two huts in a row, two people`}
      />
      <div style={{ position: "absolute", left: tall ? 60 : 56, top: tall ? 420 : 176 }}>
        <NightCalendar {...(tall ? { width: 960, row: 40, gap: 6, fontSize: 23, layout: "weeks" } : { width: 1088, row: 44, gap: 5, fontSize: 18, layout: "months" })} opened={1} />
      </div>
      <At {...(tall ? { left: 180, top: 860, width: 780, zoom: 2 } : { left: 640, top: 474, width: 500, zoom: 1.35 })}>
        <div style={{ borderRadius: 22, boxShadow: "0 12px 40px rgb(0 0 0 / 60%)" }}>
          <HutEmail />
        </div>
      </At>
      <SignOff size={tall ? 84 : 58} style={{ position: "absolute", left: tall ? 60 : 56, bottom: tall ? 100 : 48 }} />
      <Print style={tall ? { left: 60, bottom: 40, fontSize: 20, whiteSpace: "nowrap" } : { left: 56, bottom: 14, fontSize: 17 }}>{HUT.print}</Print>
    </Slide>
  );
}
