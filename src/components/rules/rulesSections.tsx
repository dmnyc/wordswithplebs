/**
 * How to Play, one page per section. The modal renders these in order as
 * tabs and pages, so adding a rule set (practice mode, prize tiles) is a
 * matter of appending a section here.
 */
import type { ReactNode } from "react";
import {
  BINGO_BONUS,
  BONUS_WORD_MULTIPLIER,
  LETTER_VALUES,
  RACK_SIZE,
  TILE_DISTRIBUTION,
  ZAP_BONUS_POINTS,
} from "../../engine/constants";

export interface RulesSection {
  id: string;
  /** Short tab label. */
  label: string;
  /** Page heading. */
  title: string;
  /** One-line summary under the heading. */
  summary: string;
  body: () => ReactNode;
}

function Badge({ kind, children }: { kind: "dl" | "ql" | "dw" | "zap"; children: ReactNode }) {
  return <span className={`rules-badge rules-badge--${kind}`}>{children}</span>;
}

function Tile({ letter, points }: { letter: string; points?: number }) {
  return (
    <span className="rules-tile" aria-label={points === undefined ? letter : `${letter}, ${points} points`}>
      {letter}
      {points !== undefined && <sub>{points}</sub>}
    </span>
  );
}

const TOTAL_TILES = Object.values(TILE_DISTRIBUTION).reduce((a, b) => a + b, 0);

export const RULES_SECTIONS: RulesSection[] = [
  {
    id: "basics",
    label: "Basics",
    title: "The basics",
    summary: "Build crossword-style words. Highest score wins.",
    body: () => (
      <>
        <ol className="rules-steps">
          <li>
            <strong>Place tiles in one line.</strong> Use tiles from your rack of {RACK_SIZE}, all in a single
            row or column.
          </li>
          <li>
            <strong>Connect to the board.</strong> The first word covers the glowing center bolt. After that,
            your tiles must touch tiles already played, and every word they form must be valid.
          </li>
          <li>
            <strong>Play your move.</strong> Every new word you made scores, and your rack refills from the
            bag.
          </li>
        </ol>
        <div className="rules-callout">
          <span className="rules-callout-icon">
            <img src="/assets/volatility.svg" alt="" aria-hidden="true" width={20} height={20} />
          </span>
          <p>
            <strong>Like bitcoin, scoring is volatile on purpose.</strong> Expect bigger swings than in an
            ordinary crossword game.
          </p>
        </div>
      </>
    ),
  },
  {
    id: "scoring",
    label: "Scoring",
    title: "Scoring",
    summary: "Add up your letters, then apply any special squares you covered.",
    body: () => (
      <>
        <div className="rules-example">
          <Tile letter="Z" points={LETTER_VALUES.Z} />
          <Tile letter="A" points={LETTER_VALUES.A} />
          <Tile letter="P" points={LETTER_VALUES.P} />
          <span className="rules-example-total">
            = {LETTER_VALUES.Z + LETTER_VALUES.A + LETTER_VALUES.P} points
          </span>
        </div>
        <p className="rules-text">Each tile shows its point value in the corner.</p>
        <h4 className="rules-subhead">Special squares</h4>
        <ul className="rules-legend">
          <li>
            <Badge kind="dl">DL</Badge>
            <span>
              <strong>Double letter.</strong> That tile counts twice.
            </span>
          </li>
          <li>
            <Badge kind="ql">QL</Badge>
            <span>
              <strong>Quad letter.</strong> That tile counts four times.
            </span>
          </li>
          <li>
            <Badge kind="dw">DW</Badge>
            <span>
              <strong>Double word.</strong> The whole word counts twice.
            </span>
          </li>
          <li>
            <Badge kind="zap">
              <img src="/assets/bolt-yellow.svg" alt="" aria-hidden="true" className="rules-badge-bolt" />
            </Badge>
            <span>
              <strong>Bolt.</strong> +{ZAP_BONUS_POINTS} for each word that uses a tile you just placed on a bolt.
            </span>
          </li>
        </ul>
        <p className="rules-note">Special squares only count on the turn a tile is first placed on them.</p>
      </>
    ),
  },
  {
    id: "bonuses",
    label: "Bonuses",
    title: "Bonuses",
    summary: "Extra points on top of your word score.",
    body: () => (
      <ul className="rules-cards">
        <li className="rules-card rules-card--zapathon">
          <div className="rules-card-head">
            <span className="rules-card-title">Zapathon</span>
            <span className="rules-card-value">+{BINGO_BONUS}</span>
          </div>
          <p>Play all {RACK_SIZE} tiles from your rack in one turn.</p>
        </li>
        <li className="rules-card rules-card--bonus-word">
          <div className="rules-card-head">
            <span className="rules-card-title">Bonus words</span>
            <span className="rules-card-value">{BONUS_WORD_MULTIPLIER}×</span>
          </div>
          <p>Some Bitcoin and Nostr words score double. Their tiles light up on the board.</p>
          <div className="rules-word-chips">
            <span className="rules-word-chip rules-word-chip--bitcoin">BITCOIN</span>
            <span className="rules-word-chip rules-word-chip--bitcoin">SATS</span>
            <span className="rules-word-chip rules-word-chip--nostr">NOSTR</span>
            <span className="rules-word-chip rules-word-chip--nostr">ZAP</span>
            <span className="rules-word-chip rules-word-chip--more">and more…</span>
          </div>
          <p className="rules-note">Orange for Bitcoin words, purple for Nostr words.</p>
        </li>
      </ul>
    ),
  },
  {
    id: "moves",
    label: "Moves",
    title: "Other moves",
    summary: "When you can't, or don't want to, play a word.",
    body: () => (
      <ul className="rules-cards">
        <li className="rules-card">
          <div className="rules-card-head">
            <span className="rules-card-title">Pass</span>
          </div>
          <p>Skip your turn. Two passes in a row end the game.</p>
        </li>
        <li className="rules-card">
          <div className="rules-card-head">
            <span className="rules-card-title">Exchange</span>
          </div>
          <p>
            Swap 1 to {RACK_SIZE} tiles for new ones from the bag. The bag needs at least as many tiles as you
            swap. This uses your turn.
          </p>
        </li>
        <li className="rules-card">
          <div className="rules-card-head">
            <span className="rules-card-title">Blank tiles</span>
            <Tile letter="?" points={0} />
          </div>
          <p>A blank can be any letter you choose. It’s worth 0 points, and its letter is locked once played.</p>
        </li>
      </ul>
    ),
  },
  {
    id: "ending",
    label: "Ending",
    title: "Ending the game",
    summary: "The game ends in one of three ways.",
    body: () => (
      <>
        <ul className="rules-legend rules-legend--plain">
          <li>
            <span className="rules-dot" aria-hidden="true" />
            <span>
              <strong>A player runs out.</strong> The bag is empty and one player has played every tile.
            </span>
          </li>
          <li>
            <span className="rules-dot" aria-hidden="true" />
            <span>
              <strong>Two passes in a row.</strong> Both players pass back to back.
            </span>
          </li>
          <li>
            <span className="rules-dot" aria-hidden="true" />
            <span>
              <strong>A forfeit.</strong> A player gives up the game.
            </span>
          </li>
        </ul>
        <h4 className="rules-subhead">Final scores</h4>
        <ul className="rules-cards">
          <li className="rules-card">
            <p>
              <strong>If someone runs out,</strong> the points left on the other rack are subtracted from that
              player and added to the player who went out.
            </p>
          </li>
          <li className="rules-card">
            <p>
              <strong>If the game ends on passes,</strong> both players lose the points left on their own rack.
            </p>
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "tiles",
    label: "Tiles",
    title: "Tiles",
    summary: `${TOTAL_TILES} tiles in the bag: how many of each, and what they're worth.`,
    body: () => (
      <div className="rules-tile-grid">
        {Object.entries(TILE_DISTRIBUTION).map(([letter, count]) => {
          const blank = letter === "BLANK";
          return (
            <div key={letter} className="rules-tile-cell">
              <Tile letter={blank ? "?" : letter} points={blank ? 0 : LETTER_VALUES[letter]} />
              <span className="rules-tile-count">×{count}</span>
            </div>
          );
        })}
      </div>
    ),
  },
];
