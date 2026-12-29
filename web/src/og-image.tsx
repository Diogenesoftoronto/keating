const OPENS = [
  { label: "A topic", example: "How does bread rise?" },
  { label: "A codebase", example: "github.com/pallets/flask" },
  { label: "A paper", example: "arxiv.org/abs/2201.11903" },
];

/**
 * Open Graph image for Keating, 1200×630px, in the colors of the website's paper.
 * For Satori: inline styles only, flexbox only (no grid), no pseudo-elements.
 */
export default function OgImage() {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundColor: "#f1ece0",
        borderTop: "12px solid #1e9b50",
        color: "#1c211b",
        fontFamily: "Inter",
        padding: "56px 72px 52px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ color: "#14743c", fontSize: 36 }}>Keating</span>
        <span style={{ color: "#4a5247", fontSize: 22 }}>v4.2.28</span>
      </div>

      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", flexDirection: "column", fontSize: 92, lineHeight: 1.04, letterSpacing: "-0.03em" }}>
          <span>What do you</span>
          <span style={{ color: "#14743c" }}>keep looking up?</span>
        </div>
        <span style={{ marginTop: 26, color: "#4a5247", fontSize: 34 }}>An AI tutor that asks before it explains.</span>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between" }}>
        {OPENS.map(({ label, example }) => (
          <div
            key={label}
            style={{
              display: "flex",
              flexDirection: "column",
              width: 338,
              padding: "18px 22px 20px",
              backgroundColor: "#f6f2e8",
              border: "2px solid #1c211b",
              borderRadius: 8,
            }}
          >
            <span style={{ fontSize: 28 }}>{label}</span>
            <span style={{ marginTop: 6, color: "#4a5247", fontSize: 22 }}>{example}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
