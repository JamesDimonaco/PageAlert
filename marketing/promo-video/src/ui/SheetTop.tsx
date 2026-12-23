import { Radar } from "lucide-react";
import { alpha, C } from "../theme";
import { Badge, Tabs } from "./kit";

const TEXT = {
  find: "Type a product name and we'll find shops that sell it.",
  url: "Paste a URL and describe what you're looking for.",
} as const;

/** The top of the "New monitor" sheet, from create-monitor-sheet.tsx. */
export function SheetTop({ tab }: { tab: keyof typeof TEXT }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 16, fontWeight: 500 }}>
          <span style={{ width: 32, height: 32, borderRadius: 12, background: alpha(C.primary, 10), display: "grid", placeItems: "center" }}>
            <Radar size={16} color={C.primary} />
          </span>
          New monitor
        </div>
        <div style={{ marginTop: 2, color: C.mutedForeground }}>{TEXT[tab]}</div>
      </div>
      <Tabs active={tab === "find" ? 0 : 1} height={36} fill>
        {[
          <>
            Find a product <Badge style={{ fontSize: 10, fontWeight: 400 }}>Beta</Badge>
          </>,
          "Paste a URL",
        ]}
      </Tabs>
    </div>
  );
}
