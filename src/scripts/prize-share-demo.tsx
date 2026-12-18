import { useEffect, useState, type CSSProperties } from "react";
import { PrizeTile } from "../components/PrizeTile";
import { renderPrizeCard } from "../utils/prizeCard";
import { PRIZE_FAMILIES, PRIZE_FAMILY_BY_ID, type PrizeFamilyId } from "../prizes/catalog";

// The image posted with a shared prize tile, at the real 1200×630 size: the
// canvas PNG that gets posted, above the same layout built with the CSS tile,
// to check the canvas tile against it. Pick a tile and level at the top.

const FONT = '"Space Grotesk", "IBM Plex Sans", system-ui, sans-serif';
const W = 1200;
const H = 630;

const card: CSSProperties = {
  position: "relative",
  width: W,
  height: H,
  background: "#121212",
  fontFamily: FONT,
  overflow: "hidden",
  flex: "none",
};

const footer: CSSProperties = {
  position: "absolute",
  bottom: 30,
  color: "#8a8a8a",
  font: `500 16px ${FONT}`,
};

/** The PNG that gets posted, drawn on a canvas by renderPrizeCard. */
function CanvasCard({ family, level, player }: { family: PrizeFamilyId; level: number; player: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let canceled = false;
    renderPrizeCard({ family, level, playerName: player }).then((png) => {
      if (canceled) return;
      url = URL.createObjectURL(png);
      setSrc(url);
    });
    return () => {
      canceled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [family, level, player]);
  return <div style={card}>{src && <img src={src} alt="" width={W} height={H} />}</div>;
}

function CardB({ family, level, player }: { family: PrizeFamilyId; level: number; player: string }) {
  const fam = PRIZE_FAMILY_BY_ID[family];
  const lvl = fam.levels[level - 1];
  // Get Good levels have their own names (Shuffler, Word Nerd, Genius).
  const title = family === "get-good" ? lvl.name : fam.name;
  return (
    <div style={card}>
      <div style={{ position: "absolute", left: 45, top: (H - 540) / 2, width: 540, height: 540, display: "grid", placeItems: "center" }}>
        <PrizeTile family={family} level={level} size={500} />
      </div>
      <div style={{ position: "absolute", left: 655, right: 50, top: 52 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16, height: 40 }}>
          <img src="/assets/wwz_logo_abbr_horiz.png" alt="" style={{ height: 40 }} />
          <span style={{ color: "#f5f5f5", font: `700 26px ${FONT}` }}>Words With Zaps</span>
        </div>
        <div style={{ marginTop: 52, color: "#8a8a8a", font: `600 18px ${FONT}`, letterSpacing: 0.5 }}>
          {player.toUpperCase()} EARNED
        </div>
        <div style={{ marginTop: 10, color: fam.color.a, font: `700 72px/1 ${FONT}` }}>
          {title}
        </div>
        <div style={{ marginTop: 14, color: "#ffcc00", font: `700 44px/1 ${FONT}` }}>Level {level}</div>
        <div style={{ marginTop: 28, color: "#d0d0d0", font: `500 26px/1.3 ${FONT}` }}>{lvl.goal}</div>
      </div>
      <span style={{ ...footer, left: 655 }}>#WordsWithZaps</span>
      <span style={{ ...footer, right: 50 }}>wordswithzaps.top</span>
    </div>
  );
}

export default function PrizeShareDemo() {
  const [family, setFamily] = useState<PrizeFamilyId>("challenger");
  const [level, setLevel] = useState(2);
  const fam = PRIZE_FAMILY_BY_ID[family];
  const lvl = Math.min(level, fam.levels.length);
  const button = (active: boolean): CSSProperties => ({
    padding: "6px 10px",
    borderRadius: 8,
    border: "1px solid #444",
    background: active ? "#ffcc00" : "#222",
    color: active ? "#111" : "#ddd",
    cursor: "pointer",
  });
  return (
    <div style={{ minHeight: "100vh", background: "#000", color: "#ccc", padding: 24, fontFamily: FONT }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        {PRIZE_FAMILIES.map((f) => (
          <button key={f.id} type="button" style={button(f.id === family)} onClick={() => setFamily(f.id)}>
            {f.name}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, marginBottom: 24 }}>
        {fam.levels.map((_, i) => (
          <button key={i} type="button" style={button(i + 1 === lvl)} onClick={() => setLevel(i + 1)}>
            Level {i + 1}
          </button>
        ))}
      </div>
      <h2 style={{ color: "#fff", font: `700 20px ${FONT}` }}>Posted image (canvas)</h2>
      <CanvasCard family={family} level={lvl} player="Daniel" />
      <h2 style={{ color: "#fff", font: `700 20px ${FONT}`, marginTop: 32 }}>Reference (CSS tile)</h2>
      <CardB family={family} level={lvl} player="Daniel" />
    </div>
  );
}
