import { Check, LoaderCircle } from "lucide-react";
import { Captions } from "../ui/Captions";
import { Panel } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { ease, tween, useTime, useVertical } from "../motion";
import { alpha, C, DEMO, MONO, pounds, PRICE } from "../theme";

export const ASK_SECONDS = 4.9;

const TOOL = 1.3;
const DONE = 2.1;

/** An AI chat calling the real create_monitor tool from app/api/mcp/route.ts. */
export function AskScene() {
  const t = useTime();
  const vertical = useVertical();
  const leave = tween(t, ASK_SECONDS - 0.45, 0.45, 0, 1, ease.exit);
  const pop = (at: number) => {
    const show = tween(t, at, 0.55, 0, 1);
    return { opacity: show, transform: `translateY(${(1 - show) * 26}px)` };
  };

  return (
    <>
      <Captions items={[{ from: 0.1, to: 4.6, lines: ["Or just ask", "your AI."], note: "Connect Claude or Cursor with the PageAlert MCP server." }]} />
      <MockArea>
        <Panel
          width={430}
          zoom={vertical ? 2.15 : 2.1}
          style={{ gap: 14, padding: 22, fontSize: 17, lineHeight: 1.4, transform: `translateY(${-leave * 60}px)`, opacity: tween(t, 0, 0.4, 0, 1) * (1 - leave) }}
        >
          <div style={{ alignSelf: "flex-end", maxWidth: 360, padding: "12px 16px", borderRadius: "18px 18px 5px 18px", background: alpha(C.primary, 24), ...pop(0.25) }}>
            Tell me when this drops under {pounds(PRICE.target)}
            <div style={{ marginTop: 4, fontFamily: MONO, fontSize: 13.5, color: C.info }}>{DEMO.shop}/rtx-5080</div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "10px 14px",
              borderRadius: 12,
              border: `1px solid ${C.border}`,
              fontSize: 14.5,
              color: C.mutedForeground,
              ...pop(TOOL),
            }}
          >
            {t < DONE ? <LoaderCircle size={17} color={C.primary} style={{ transform: `rotate(${t * 400}deg)` }} /> : <Check size={17} strokeWidth={2.6} color={C.success} />}
            PageAlert <span style={{ fontFamily: MONO, fontSize: 13.5, color: C.foreground }}>create_monitor</span>
          </div>
          <div style={pop(DONE + 0.15)}>Done. PageAlert is watching that page. It will alert you when the price is under {pounds(PRICE.target)}.</div>
        </Panel>
      </MockArea>
    </>
  );
}
