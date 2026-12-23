import { Check, LoaderCircle } from "lucide-react";
import { Captions } from "../ui/Captions";
import { MockArea } from "../ui/MockArea";
import { ease, tween, useTime, useVertical } from "../motion";
import { alpha, C, DEMO, FONT, MONO, pounds, PRICE } from "../theme";

export const ASK_SECONDS = 4.9;

const TOOL = 1.3;
const DONE = 2.1;

/**
 * An AI chat calling the real create_monitor tool from app/api/mcp/route.ts. The tool reads the
 * page before it answers, so the reply can give the price and stock, and it takes the target from the prompt.
 */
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
        <div
          style={{
            width: 430,
            zoom: vertical ? 2.15 : 2.1,
            display: "flex",
            flexDirection: "column",
            gap: 14,
            padding: 22,
            fontFamily: FONT,
            fontSize: 17,
            lineHeight: 1.4,
            color: C.foreground,
            background: C.card,
            borderRadius: 14,
            boxShadow: `0 0 0 1px ${C.border}, 0 24px 60px -12px rgb(0 0 0 / 55%)`,
            transform: `translateY(${-leave * 60}px)`,
            opacity: tween(t, 0, 0.4, 0, 1) * (1 - leave),
          }}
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
          <div style={pop(DONE + 0.15)}>Done. It's {pounds(PRICE.old)} and in stock now. PageAlert will alert you when it's under {pounds(PRICE.target)}.</div>
        </div>
      </MockArea>
    </>
  );
}
