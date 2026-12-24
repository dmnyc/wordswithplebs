/**
 * Has the signer confirmed who is signed in?
 *
 * After a reload the app shows the remembered account at once and asks the
 * browser signer for its public key in the background. Until it answers,
 * nothing may be decrypted: a signer that hasn't seen this site yet would be
 * asked to open a wallet or a private list for a stranger. Every other way of
 * signing in already has the answer, so no check is running and reads go ahead.
 *
 * Kept free of NDK so any store can use it.
 */

/** The signer declined to read something, or didn't answer. Don't ask again. */
export class SignerReadError extends Error {
  readonly cause?: unknown;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "SignerReadError";
    this.cause = options?.cause;
  }
}

interface Check {
  expected: string;
  /** "failed" can still become "confirmed" if the signer answers late. */
  phase: "waiting" | "confirmed" | "failed";
  /** The account the signer named. */
  answered: string | null;
  waiters: Set<() => void>;
}

let check: Check | null = null;
let lateAnswers = 0;
const lateListeners = new Set<() => void>();

function release(c: Check) {
  const waiting = [...c.waiters];
  c.waiters.clear();
  waiting.forEach((w) => w());
}

export interface SignerCheck {
  answer(pubkey: string): void;
  fail(): void;
}

/** Hold back reads until the signer names the account. Replaces any earlier check. */
export function beginSignerCheck(expected: string): SignerCheck {
  endSignerCheck();
  const mine: Check = { expected, phase: "waiting", answered: null, waiters: new Set() };
  check = mine;
  return {
    answer(pubkey) {
      if (check !== mine || mine.phase === "confirmed") return;
      const late = mine.phase === "failed";
      // Too late to switch accounts: the app has carried on with the old one.
      if (late && pubkey !== expected) return;
      mine.phase = "confirmed";
      mine.answered = pubkey;
      release(mine);
      if (late) {
        lateAnswers++;
        lateListeners.forEach((l) => l());
      }
    },
    fail() {
      if (check !== mine || mine.phase !== "waiting") return;
      mine.phase = "failed";
      release(mine);
    },
  };
}

/** Signed out, or signing in another way: nothing left to wait for. */
export function endSignerCheck(): void {
  const old = check;
  check = null;
  if (old?.phase === "waiting") {
    old.phase = "failed";
    release(old);
  }
}

/**
 * Whether the app may start reading `pubkey`'s encrypted data by itself. Waits
 * for a check in progress; false if it failed or named another account.
 */
export async function signerConfirmed(pubkey: string): Promise<boolean> {
  const c = check;
  if (!c) return true;
  if (c.phase === "waiting") await new Promise<void>((resolve) => c.waiters.add(resolve));
  return c.phase === "confirmed" && c.answered === pubkey;
}

/**
 * For every read, including ones the person asked for: wait out a check in
 * progress. Once it has failed, a read they ask for may still go to the signer.
 */
export async function waitForSignerCheck(): Promise<void> {
  const c = check;
  if (c?.phase !== "waiting") return;
  if (!(await signerConfirmed(c.expected))) {
    throw new SignerReadError("Your signer hasn't confirmed this account yet.");
  }
}

/** Counts answers that came after the app stopped waiting, so reads can start then. */
export function getLateSignerAnswers(): number {
  return lateAnswers;
}

export function subscribeToLateSignerAnswers(listener: () => void): () => void {
  lateListeners.add(listener);
  return () => lateListeners.delete(listener);
}
