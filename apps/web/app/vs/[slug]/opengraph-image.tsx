import { ImageResponse } from "next/og";
import { COMPARISONS } from "@/lib/comparisons";

export const alt = "PageAlert compared with another website monitor";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const name = COMPARISONS.find((c) => c.slug === slug)?.name ?? "other monitors";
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
          {`${name} alternative`}
        </span>
        <span style={{ fontSize: "76px", fontWeight: 800, color: "#fafafa", letterSpacing: "-0.03em" }}>
          {`PageAlert vs ${name}`}
        </span>
        <span style={{ fontSize: "26px", color: "#a1a1aa", marginTop: "32px", maxWidth: "820px", textAlign: "center", lineHeight: 1.5 }}>
          Describe what you want in plain English. AI reads the page. No CSS selectors.
        </span>
      </div>
    ),
    { ...size }
  );
}
