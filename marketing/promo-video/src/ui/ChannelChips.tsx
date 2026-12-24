import { Bell, Hash, Mail, MessageCircle } from "lucide-react";
import { Chip } from "./kit";

/** The free plan's alert channels, from channel-selector.tsx. */
export function ChannelChips({ height }: { height: number }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <Chip icon={Mail} height={height} active>Email</Chip>
      <Chip icon={Bell} height={height} active>Browser</Chip>
      <Chip icon={MessageCircle} height={height} active>Telegram</Chip>
      <Chip icon={Hash} height={height} soon>Discord</Chip>
    </div>
  );
}
