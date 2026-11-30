import { ImageResponse } from "next/og";
import { PRODUCT } from "@/core/constants/brand";
import { markSvg } from "@/core/constants/brand-mark";

export const runtime = "edge";
export const alt = `${PRODUCT.name} — ${PRODUCT.tagline}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The mark as a data URI (an <img> renders nested SVG reliably in Satori). */
function markDataUri(width: number, height: number, ring: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(markSvg({ width, height, ring }))}`;
}

/**
 * Dynamic OG image rendered at the edge. Avoids shipping a binary asset
 * (re-rendered on rebrand without checking a PNG into git) and reads its
 * wording from the brand constants.
 *
 * Layout: dark background, name + tagline left, the Doggybrain mark right.
 * Pure inline SVG + system fonts — no external font fetch (which would
 * occasionally fail and break OG previews on Twitter/Slack).
 */
export default async function OpengraphImage() {
  const host = PRODUCT.siteUrl.replace(/^https?:\/\//, "");
  const words = PRODUCT.tagline.split(" ");
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "linear-gradient(135deg, #17171C 0%, #1f1f26 60%, #3a1a0c 100%)",
        padding: "70px 80px",
        fontFamily: "system-ui, -apple-system, sans-serif",
        color: "#FAF9F7",
        position: "relative",
      }}
    >
      {/* Eyebrow: mark + name */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16,
          color: "#FF6B2C",
          fontSize: 28,
          fontWeight: 700,
          letterSpacing: 1,
          marginBottom: 36,
        }}
      >
        <img src={markDataUri(50, 56, "#FAF9F7")} width={50} height={56} alt="" />
        <span>{PRODUCT.name}</span>
      </div>

      {/* Main headline: the tagline, its last two words on a line of their own */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          fontSize: 76,
          fontWeight: 800,
          lineHeight: 1.05,
          letterSpacing: "-0.03em",
          maxWidth: 700,
          marginBottom: 28,
        }}
      >
        <span>{words.slice(0, -2).join(" ")}</span>
        <span style={{ color: "#FF6B2C" }}>{words.slice(-2).join(" ")}.</span>
      </div>

      {/* Subheadline */}
      <div
        style={{
          display: "flex",
          fontSize: 30,
          color: "#b4b0aa",
          maxWidth: 660,
          lineHeight: 1.3,
          marginBottom: "auto",
        }}
      >
        {PRODUCT.description}
      </div>

      {/* Footer row */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: 22,
          color: "#8a857e",
          fontFamily: "ui-monospace, SF Mono, Menlo, monospace",
        }}
      >
        <div style={{ display: "flex", gap: 28 }}>
          <span>Claude</span>
          <span>·</span>
          <span>ChatGPT</span>
          <span>·</span>
          <span>Claude Code</span>
          <span>·</span>
          <span>Codex</span>
          <span>·</span>
          <span>Cursor</span>
        </div>
        <span style={{ color: "#FF6B2C" }}>{host}</span>
      </div>

      {/* The mark, large, on the right */}
      <div
        style={{
          display: "flex",
          position: "absolute",
          top: 90,
          right: 90,
        }}
      >
        <img src={markDataUri(300, 336, "#FAF9F7")} width={300} height={336} alt="" />
      </div>
    </div>,
    { ...size }
  );
}
