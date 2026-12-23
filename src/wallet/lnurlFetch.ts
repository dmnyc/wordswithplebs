const LNURL_TIMEOUT_MS = 20000; // Long enough for slow mobile networks.
const NOT_SENT = "No sats were sent.";

/**
 * Asks the recipient's wallet service for its zap details or an invoice. Both
 * happen before anything is paid, so every error here says no sats were sent.
 * Errors name the service, never the full URL: an invoice URL holds the whole
 * signed zap request.
 */
export async function fetchLnurl<T>(
  input: string | URL,
  timeoutMs: number = LNURL_TIMEOUT_MS,
): Promise<T> {
  const url = new URL(input);
  const service = url.host;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let ok: boolean;
  let body: string;
  try {
    const response = await fetch(url.toString(), { signal: controller.signal });
    ok = response.ok;
    body = await response.text();
  } catch {
    throw new Error(
      controller.signal.aborted
        ? `The recipient's wallet service (${service}) took too long to answer. ${NOT_SENT} Try again in a bit.`
        : `Couldn't reach the recipient's wallet service (${service}). ${NOT_SENT} Check your connection and try again.`,
    );
  } finally {
    clearTimeout(timer);
  }

  let data: { status?: string; reason?: unknown } | null = null;
  try {
    data = JSON.parse(body);
  } catch {
    // Not JSON, like an error page. Handled below.
  }
  if (!ok || !data || typeof data !== "object" || data.status === "ERROR") {
    const reason =
      typeof data?.reason === "string" ? data.reason.trim().slice(0, 140) : "";
    throw new Error(
      reason
        ? `The recipient's wallet service (${service}) said: "${reason}". ${NOT_SENT}`
        : `The recipient's wallet service (${service}) has a problem. ${NOT_SENT} Try again in a bit.`,
    );
  }
  return data as T;
}
