import { Activity, Clock, EllipsisVertical, Globe, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { alpha, C, DEMO, FONT } from "../theme";
import { Badge, Button } from "./kit";

/** One monitor on the dashboard, from monitor-card.tsx. */
export function MonitorCard({ name, prompt }: { name: string; prompt: string }) {
  return (
    <div style={{ display: "flex", gap: 16, padding: 16, borderRadius: 16.8, background: C.card, boxShadow: `0 0 0 1px ${alpha(C.foreground, 10)}, 0 20px 40px -8px rgb(0 0 0 / 60%)`, fontFamily: FONT, fontSize: 14, lineHeight: "20px", color: C.foreground }}>
      <div style={{ flex: 1 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10, fontSize: 16, lineHeight: "24px", fontWeight: 600 }}>
          {name}
          <Badge color={C.success} icon={Activity}>Active</Badge>
        </div>
        <div style={{ marginBottom: 16, color: C.mutedForeground }}>&ldquo;{prompt}&rdquo;</div>
        <div style={{ display: "flex", gap: 20, fontSize: 12, lineHeight: "16px", whiteSpace: "nowrap", color: C.mutedForeground }}>
          <Meta><Globe size={14} /> {DEMO.shop}</Meta>
          <Meta><Clock size={14} /> Every 6 hours</Meta>
          <Meta><Zap size={14} /> Checked 2h ago</Meta>
        </div>
      </div>
      <Button variant="outline" style={{ width: 36, padding: 0, background: "none", borderColor: C.border }}><EllipsisVertical size={16} /></Button>
    </div>
  );
}

const Meta = ({ children }: { children: ReactNode }) => <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>{children}</span>;
