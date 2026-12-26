import { ImageResponse } from "next/og";

export const alt = "Ask Claude to watch a page for you with PageAlert";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          background: "linear-gradient(135deg, #09090b 0%, #0c0c14 50%, #09090b 100%)",
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <span style={{ fontSize: "30px", fontWeight: 700, color: "#3b82f6", marginBottom: "32px" }}>
          PageAlert for Claude, ChatGPT and Cursor
        </span>
        <span style={{ fontSize: "76px", fontWeight: 800, color: "#fafafa", letterSpacing: "-0.03em" }}>
          Ask Claude to watch it
        </span>
        <span style={{ fontSize: "26px", color: "#a1a1aa", marginTop: "32px", maxWidth: "860px", textAlign: "center", lineHeight: 1.5 }}>
          Connect once, then ask in your chat. PageAlert keeps checking the page and alerts you by email, push or
          Telegram.
        </span>
      </div>
    ),
    { ...size }
  );
}
