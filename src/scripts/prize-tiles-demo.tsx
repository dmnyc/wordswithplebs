import { useMemo, useState } from "react";
import PrizeTilesCard from "../components/PrizeTilesCard";
import PrizeTilesModal from "../components/PrizeTilesModal";
import type { LedgerGame, PrizeLedger } from "../prizes/ledger";
import { awardPrizes } from "../prizes/rules";

// The prize tiles page with a made-up history: 12 finished games against
// 4 people, a few Zapathons and corners, some bonus words.
function game(i: number, extra: Partial<LedgerGame["totals"]> = {}, won = false): LedgerGame {
  return {
    source: "people",
    opponent: `opponent-${i % 4}`,
    moves: {},
    passOrSwapTurns: [],
    finish: "played-out",
    outcome: won ? "won" : "lost",
    endedAt: 1_700_000_000 + i,
    totals: { moves: 9, sevens: 0, best: 40, corners: 0, words: {}, passOrSwaps: 1, ...extra },
  };
}

function demoLedger(): PrizeLedger {
  const games: Record<string, LedgerGame> = {};
  for (let i = 0; i < 12; i++) games[`g${i}`] = game(i);
  games.g1 = game(1, { sevens: 1, best: 74, corners: 2, words: { SAT: 1, ZAP: 2 } });
  games.g5 = game(5, { sevens: 2, corners: 1, words: { HODL: 1, RELAY: 1, NOSTR: 1 } }, true);
  games.g7 = game(7, { words: { BLOCK: 1 }, passOrSwaps: 0 }, true);
  const empty: PrizeLedger = { v: 1, games, earned: {}, sent: [], unseen: [] };
  return awardPrizes(empty, 1_700_000_100, 0).ledger;
}

export default function PrizeTilesDemo() {
  const ledger = useMemo(demoLedger, []);
  const [open, setOpen] = useState(!new URLSearchParams(window.location.search).has("card"));
  return (
    <div style={{ minHeight: "100vh", background: "#111", padding: 16, maxWidth: 560 }}>
      <PrizeTilesCard ledger={ledger} onOpen={() => setOpen(true)} />
      <PrizeTilesCard ledger={{ v: 1, games: {}, earned: {}, sent: [], unseen: [] }} onOpen={() => setOpen(true)} />
      <PrizeTilesModal open={open} onClose={() => setOpen(false)} ledger={ledger} />
    </div>
  );
}
