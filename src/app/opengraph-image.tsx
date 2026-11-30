import { ImageResponse } from "next/og";

import { demoProfile } from "@/lib/demo-profile";

// The preview card for a forwarded link (Slack, LinkedIn, Teams). Next's
// built-in font only: no external font files.
export const alt = "Logbog: what does your AI cost, and is it paying off? Built by Nazar Taras.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "#fafaf9",
          color: "#1c1917",
          borderTop: "16px solid #1d4ed8",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 96, fontWeight: 700, letterSpacing: -2 }}>Logbog</div>
          <div style={{ fontSize: 40, color: "#1d4ed8", marginTop: 8 }}>What does your AI cost, and is it paying off?</div>
        </div>
        <div style={{ fontSize: 44, lineHeight: 1.3, maxWidth: 1000 }}>
          The monthly AI bill, the hours each project promised against the hours it saved, and who approved it.
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 28, color: "#57534e" }}>
          <span>{demoProfile().tagline}</span>
          <span>Nazar Taras</span>
        </div>
      </div>
    ),
    size,
  );
}
