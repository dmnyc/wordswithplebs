// Detects the runtime browser and NIP-07 signer context so the login flow,
// status badges, menu labels, and error messages match what the user is
// actually running (e.g. Amethyst's in-app browser, Nostur/Keychat WebViews,
// iOS Safari extensions like Nostr Build Shack / Nostash, desktop extensions,
// or a regular mobile browser).

export interface SignerWindowLike {
  nostr?: {
    getPublicKey?: () => Promise<string>;
    onAccountChanged?: unknown;
    [key: string]: unknown;
  } | null;
  __amethystBrowserExtras?: unknown;
  __nappletNip07?: unknown;
  __nappletDirectBridge?: unknown;
  __nappletShimInstalled?: unknown;
  napplet?: unknown;
  flutter_inappwebview?: unknown;
  innerWidth?: number;
  matchMedia?: (query: string) => { matches: boolean };
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface SignerNavigatorLike {
  userAgent?: string;
}

export interface SignerEnvironment {
  hasNip07: boolean;
  isAmethyst: boolean;
  isNappletHost: boolean;
  isKeychat: boolean;
  isWebView: boolean;
  isMobile: boolean;
  isIosSafari: boolean;
  isInClientBrowser: boolean;
  isMobileBrowserSigner: boolean;
  clientName: string | null;
  nip07Title: string;
  nip07ShortLabel: string;
  nip07Subtitle: string;
  nip07ConnectingText: string;
  nip07ReadyBadgeText: string;
  nip07ReassuranceText: string;
  nip07Badge: "ready" | "detected";
  signerNoun: string;
  preferRemoteSigner: boolean;
  collapseAlternativeSigners: boolean;
}

const KNOWN_CLIENTS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /\bamethyst\b/i, name: "Amethyst" },
  { pattern: /\bkeychat\b/i, name: "Keychat" },
  { pattern: /\bprimal\b/i, name: "Primal" },
  { pattern: /\bdamus\b/i, name: "Damus" },
  { pattern: /\bnostur\b/i, name: "Nostur" },
  { pattern: /\byakihonne\b/i, name: "YakiHonne" },
  { pattern: /\bnostore\b/i, name: "Nostore" },
  { pattern: /\bcoracle\b/i, name: "Coracle" },
  { pattern: /\bfreefrom\b/i, name: "FreeFrom" },
  { pattern: /\bspring\b/i, name: "Spring" },
];

export function detectSignerEnvironment(
  win: SignerWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as SignerWindowLike)
    : undefined,
  nav: SignerNavigatorLike | undefined = typeof navigator !== "undefined"
    ? navigator
    : undefined,
): SignerEnvironment {
  const ua = String(nav?.userAgent || "");
  const hasNip07 = Boolean(
    win && typeof win.nostr !== "undefined" && win.nostr !== null,
  );

  // Amethyst's in-app browser injects window.__amethystBrowserExtras = true
  // alongside window.__nappletNip07 / __nappletDirectBridge at document start.
  const isAmethyst =
    Boolean(win?.__amethystBrowserExtras) || /\bamethyst\b/i.test(ua);
  const isNappletHost = Boolean(
    win?.__nappletNip07 ||
      win?.__nappletDirectBridge ||
      win?.__nappletShimInstalled ||
      win?.napplet,
  );

  // Keychat's Flutter InAppWebView bridge exposes window.flutter_inappwebview
  // and defines window.nostr.onAccountChanged alongside standard NIP-07 methods.
  const isKeychat =
    /\bkeychat\b/i.test(ua) ||
    Boolean(
      win?.flutter_inappwebview &&
        hasNip07 &&
        typeof win?.nostr?.onAccountChanged === "function",
    );

  let clientName: string | null = isAmethyst
    ? "Amethyst"
    : isKeychat
      ? "Keychat"
      : null;
  if (!clientName) {
    for (const entry of KNOWN_CLIENTS) {
      if (entry.pattern.test(ua)) {
        clientName = entry.name;
        break;
      }
    }
  }

  const isAndroidWebView =
    /Android/i.test(ua) &&
    (/;\s*wv\)/i.test(ua) || /\bVersion\/\d+\.\d+\s+Chrome\//i.test(ua));
  const isIosWebView =
    /(iPhone|iPod|iPad)/i.test(ua) &&
    /AppleWebKit/i.test(ua) &&
    !/Safari\//i.test(ua);
  const isIosSafari =
    /(iPhone|iPod|iPad)/i.test(ua) &&
    /Safari\//i.test(ua) &&
    !/(CriOS|FxiOS|EdgiOS|OPiOS)/i.test(ua);
  const isWebView =
    isAmethyst || isNappletHost || isKeychat || isAndroidWebView || isIosWebView;

  const coarsePointer = Boolean(
    win?.matchMedia?.("(pointer: coarse)")?.matches &&
      (win?.innerWidth ?? 9999) < 900,
  );
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || coarsePointer;

  // Embedded Nostr client browser (Amethyst, Nostur, Keychat, NIP-5D napplet host,
  // or another WebView/client browser).
  const isInClientBrowser = Boolean(
    isAmethyst || isNappletHost || isKeychat || clientName || isWebView,
  );

  // Mobile browser (e.g. iOS Safari with Nostr Build Shack / Nostash / NostrKey)
  // that has an injected NIP-07 signer extension rather than a native WebView.
  const isMobileBrowserSigner = Boolean(
    isMobile && hasNip07 && !isInClientBrowser,
  );

  const hasOneTapMobileOrClientSigner = Boolean(
    (isInClientBrowser || isMobileBrowserSigner) && hasNip07,
  );

  let nip07Title: string;
  if (isInClientBrowser && hasNip07) {
    nip07Title = clientName
      ? `Sign in with ${clientName}`
      : "Built-in Nostr signer";
  } else if (isMobileBrowserSigner) {
    nip07Title = isIosSafari
      ? "Sign in with Safari signer"
      : "Sign in with browser signer";
  } else if (isInClientBrowser) {
    nip07Title = clientName ? `${clientName} signer` : "Built-in Nostr signer";
  } else if (isMobile) {
    nip07Title = "Built-in / browser signer";
  } else {
    nip07Title = "Browser extension";
  }

  let nip07ShortLabel: string;
  if (isInClientBrowser) {
    nip07ShortLabel = clientName ? `${clientName} Signer` : "Built-in Signer";
  } else if (isMobileBrowserSigner) {
    nip07ShortLabel = isIosSafari ? "Safari Signer" : "Browser Signer";
  } else {
    nip07ShortLabel = "Extension";
  }

  let nip07Subtitle: string;
  if (isInClientBrowser && hasNip07) {
    nip07Subtitle = clientName
      ? `Uses ${clientName}'s built-in Nostr signer — tap to approve and connect`
      : "Uses this app's built-in NIP-07 signer — one tap to connect";
  } else if (isMobileBrowserSigner) {
    nip07Subtitle = isIosSafari
      ? "Uses your Safari NIP-07 extension — tap to approve and connect"
      : "Uses your browser's NIP-07 signer — one tap to connect";
  } else if (hasNip07) {
    nip07Subtitle = "One click to connect";
  } else if (isMobile) {
    nip07Subtitle =
      "Open in Amethyst, Nostur, or iOS Safari with Shack or Nostash";
  } else {
    nip07Subtitle = "Sidecar, Alby, and others";
  }

  const nip07ConnectingText = isInClientBrowser
    ? clientName
      ? `Approve the sign-in prompt in ${clientName}…`
      : "Approve the sign-in prompt in your app…"
    : isMobileBrowserSigner
      ? isIosSafari
        ? "Approve the sign-in prompt in your Safari signer…"
        : "Approve the sign-in prompt in your browser signer…"
      : "Approve the request in your extension…";

  const nip07ReadyBadgeText = isInClientBrowser
    ? clientName
      ? `${clientName} built-in signer ready`
      : "Built-in Nostr signer ready"
    : isIosSafari
      ? "Safari Nostr signer ready"
      : "Nostr signer ready";

  const nip07ReassuranceText = isInClientBrowser
    ? `No extension, bunker, or key pasting needed — your keys stay safely inside ${clientName || "your Nostr app"}.`
    : isIosSafari
      ? "No bunker or key pasting needed — your keys stay safely in your Safari signer extension."
      : "No bunker or key pasting needed — your keys stay safely in your browser signer.";

  const nip07Badge: "ready" | "detected" = hasOneTapMobileOrClientSigner
    ? "ready"
    : "detected";

  const signerNoun = isInClientBrowser
    ? clientName
      ? `${clientName}'s signer`
      : "your built-in Nostr signer"
    : isMobileBrowserSigner
      ? isIosSafari
        ? "your Safari signer"
        : "your browser signer"
      : "your Nostr extension";

  return {
    hasNip07,
    isAmethyst,
    isNappletHost,
    isKeychat,
    isWebView,
    isMobile,
    isIosSafari,
    isInClientBrowser,
    isMobileBrowserSigner,
    clientName,
    nip07Title,
    nip07ShortLabel,
    nip07Subtitle,
    nip07ConnectingText,
    nip07ReadyBadgeText,
    nip07ReassuranceText,
    nip07Badge,
    signerNoun,
    preferRemoteSigner: Boolean(isMobile && !hasNip07 && !isInClientBrowser),
    collapseAlternativeSigners: hasOneTapMobileOrClientSigner,
  };
}

export function getSignerDisplayLabel(
  signingMethod: "nip07" | "private-key" | "nip46" | null | undefined,
  env: SignerEnvironment = detectSignerEnvironment(),
): string {
  if (signingMethod === "nip07") return env.nip07ShortLabel;
  if (signingMethod === "nip46") return "Remote Signer";
  if (signingMethod === "private-key") return "Private Key";
  return "—";
}

export function formatNip07UiError(
  message: string,
  env: SignerEnvironment = detectSignerEnvironment(),
): string {
  const lower = message.toLowerCase();

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return `Sign-in timed out. Make sure ${env.signerNoun} is unlocked and responding, then tap to try again.`;
  }
  if (lower.includes("denied") || lower.includes("rejected")) {
    return `Connection was denied. Tap again and approve the permission prompt in ${env.signerNoun}.`;
  }
  if (
    lower.includes("no nip-07") ||
    lower.includes("no nostr extension") ||
    lower.includes("no nostr signer")
  ) {
    if (env.isInClientBrowser) {
      return `No built-in Nostr signer responded in ${env.clientName || "this app"}. Check site permissions and try again.`;
    }
    if (env.isMobile) {
      return "No built-in Nostr signer found in this browser. Open this page in Amethyst (Android), Nostur or Safari with Shack/Nostash (iOS), or use Signer app.";
    }
    return "No NIP-07 extension found.\nPlease install Sidecar or Alby.";
  }

  return message;
}

/**
 * Waits briefly for a late-injecting NIP-07 provider (such as iOS Safari
 * extensions like Nostr Build Shack / Nostash on page reload, or WebViews
 * that dispatch `nostr:ready`). Resolves immediately if `window.nostr` is
 * already present.
 */
export function waitForNip07(
  timeoutMs = 1500,
  win: SignerWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as SignerWindowLike)
    : undefined,
): Promise<boolean> {
  if (!win) return Promise.resolve(false);
  if (typeof win.nostr !== "undefined" && win.nostr !== null) {
    return Promise.resolve(true);
  }
  if (timeoutMs <= 0) return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (found: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(stopTimer);
      win.removeEventListener?.("nostr:ready", onReady);
      resolve(found);
    };

    const check = () => {
      if (typeof win.nostr !== "undefined" && win.nostr !== null) {
        finish(true);
      }
    };

    const onReady = () => check();
    win.addEventListener?.("nostr:ready", onReady);

    const pollTimer = setInterval(check, 50);
    const stopTimer = setTimeout(() => {
      finish(typeof win.nostr !== "undefined" && win.nostr !== null);
    }, timeoutMs);
  });
}
