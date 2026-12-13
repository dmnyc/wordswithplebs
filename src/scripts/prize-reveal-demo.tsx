import { useState } from "react";
import PrizeReveal from "../components/PrizeReveal";
import "../components/Modal.css";
import "../components/GameOverModal.css";

// The end screen's "New prize tile" section with fake earned IDs.
// Replay restarts the animation.
const SCENARIOS: { label: string; ids: string[] }[] = [
  { label: "One", ids: ["wordsmith-1"] },
  { label: "Level up", ids: ["wordsmith-1", "wordsmith-2"] },
  { label: "Three", ids: ["challenger-1", "zapathon-2", "orange-pilled-1"] },
  {
    label: "First game in a test build",
    ids: [
      "wordsmith-1",
      "wordsmith-2",
      "challenger-1",
      "zapathon-1",
      "big-if-true-1",
      "cornered-1",
      "purple-pilled-1",
      "rack-star-1",
    ],
  },
];

export default function PrizeRevealDemo() {
  const [index, setIndex] = useState(0);
  const [run, setRun] = useState(0);
  const scenario = SCENARIOS[index];
  return (
    <div style={{ minHeight: "100vh", background: "#111", color: "#ccc", padding: 24 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        {SCENARIOS.map((s, i) => (
          <button
            key={s.label}
            type="button"
            onClick={() => {
              setIndex(i);
              setRun((r) => r + 1);
            }}
            style={{ fontWeight: i === index ? 700 : 400 }}
          >
            {s.label}
          </button>
        ))}
        <button type="button" onClick={() => setRun((r) => r + 1)}>
          Replay
        </button>
      </div>
      <div
        style={{
          maxWidth: 420,
          padding: 20,
          borderRadius: 16,
          background: "#1c1c1c",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 12,
        }}
      >
        <PrizeReveal key={run} ids={scenario.ids} />
      </div>
    </div>
  );
}
