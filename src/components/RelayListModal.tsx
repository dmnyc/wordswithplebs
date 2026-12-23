import { useCallback, useEffect, useMemo, useState } from "react";
import Modal from "./Modal";
import {
  checkNip65RelayListStatus,
  normalizeRelayUrl,
  publishNip65RelayList,
} from "../nostr/client";
import { getGameRelays } from "../nostr/gameRelays";
import {
  STARTER_MAX,
  STARTER_MIN,
  starterPoolOrderedFor,
  starterRelaysFor,
} from "../nostr/relayPolicy";
import type { Nip65LookupResult } from "../types/nostr";
import "./RelayListModal.css";

interface RelayListModalProps {
  open: boolean;
  pubkey?: string;
  relays: string[];
  connectedRelays?: string[];
  gameId?: string;
  /** The other player in the open game. */
  opponentPubkey?: string;
  onRebroadcast?: (gameId: string) => Promise<number>;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
  onClose: () => void;
}

export function RelayListModal({
  open,
  pubkey,
  relays,
  connectedRelays = [],
  gameId,
  opponentPubkey,
  onRebroadcast,
  onToast,
  onClose,
}: RelayListModalProps) {
  const [isRebroadcasting, setIsRebroadcasting] = useState(false);
  const [nip65Loading, setNip65Loading] = useState(false);
  const [nip65Result, setNip65Result] = useState<Nip65LookupResult | null>(
    null,
  );
  const [selectedStarterRelays, setSelectedStarterRelays] = useState<string[]>(
    [],
  );
  const [isPublishingNip65, setIsPublishingNip65] = useState(false);
  const [nip65Error, setNip65Error] = useState<string | null>(null);

  const starterPoolOrder = useMemo(
    () => (pubkey ? starterPoolOrderedFor(pubkey) : []),
    [pubkey],
  );

  // Reset deterministic starter selection whenever pubkey changes
  useEffect(() => {
    if (pubkey) {
      setSelectedStarterRelays(starterRelaysFor(pubkey));
    } else {
      setSelectedStarterRelays([]);
    }
    setNip65Result(null);
    setNip65Error(null);
  }, [pubkey]);

  const loadNip65Status = useCallback(
    async (force: boolean = false) => {
      if (!pubkey) return;
      setNip65Loading(true);
      setNip65Error(null);
      try {
        const result = await checkNip65RelayListStatus(pubkey, { force });
        setNip65Result(result);
      } catch {
        setNip65Result({
          status: "unreachable",
          relays: { read: [], write: [], all: [] },
          respondedRelays: 0,
        });
      } finally {
        setNip65Loading(false);
      }
    },
    [pubkey],
  );

  useEffect(() => {
    if (!open || !pubkey) return;
    let canceled = false;

    setNip65Loading(true);
    setNip65Error(null);
    checkNip65RelayListStatus(pubkey)
      .then((result) => {
        if (!canceled) setNip65Result(result);
      })
      .catch(() => {
        if (!canceled) {
          setNip65Result({
            status: "unreachable",
            relays: { read: [], write: [], all: [] },
            respondedRelays: 0,
          });
        }
      })
      .finally(() => {
        if (!canceled) setNip65Loading(false);
      });

    return () => {
      canceled = true;
    };
  }, [open, pubkey]);

  // The few relays the open game is played on.
  const [gameRelays, setGameRelays] = useState<string[]>([]);
  useEffect(() => {
    setGameRelays([]);
    if (!open || !gameId || !pubkey || !opponentPubkey) return;
    let canceled = false;
    void getGameRelays([pubkey, opponentPubkey]).then((urls) => {
      if (!canceled) setGameRelays(urls);
    });
    return () => {
      canceled = true;
    };
  }, [open, gameId, pubkey, opponentPubkey]);

  const gameRelaySet = new Set(gameRelays.map(normalizeRelayUrl));
  const otherRelays = [...relays]
    .filter((relay) => !gameRelaySet.has(normalizeRelayUrl(relay)))
    .sort();
  const connectedSet = new Set(connectedRelays.map(normalizeRelayUrl));
  const nip65ReadSet = useMemo(
    () =>
      new Set((nip65Result?.relays.read ?? []).map(normalizeRelayUrl)),
    [nip65Result],
  );
  const nip65WriteSet = useMemo(
    () =>
      new Set((nip65Result?.relays.write ?? []).map(normalizeRelayUrl)),
    [nip65Result],
  );

  const handleToggleStarterRelay = (url: string) => {
    setNip65Error(null);
    setSelectedStarterRelays((prev) => {
      if (prev.includes(url)) {
        return prev.filter((u) => u !== url);
      }
      if (prev.length >= STARTER_MAX) {
        return prev;
      }
      return [...prev, url];
    });
  };

  const handlePublishStarterNip65 = async () => {
    if (!pubkey || isPublishingNip65) return;
    if (selectedStarterRelays.length < STARTER_MIN) {
      setNip65Error("Keep at least two relays.");
      return;
    }

    setIsPublishingNip65(true);
    setNip65Error(null);
    try {
      const result = await publishNip65RelayList(
        selectedStarterRelays.map((url) => ({ url, read: true, write: true })),
        {
          pubkey,
          minRelays: STARTER_MIN,
          maxRelays: STARTER_MAX,
        },
      );
      setNip65Result({
        status: "published",
        relays: result.relays,
        respondedRelays: Math.max(1, result.publishedTo.length),
      });
      onToast?.(
        `Published NIP-65 relay list (${result.relays.all.length} relays)`,
        "success",
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to publish relay list";
      setNip65Error(msg);
      onToast?.(`Relay list publish failed: ${msg}`, "error");
    } finally {
      setIsPublishingNip65(false);
    }
  };

  const handleRebroadcast = async () => {
    if (!gameId || !onRebroadcast || isRebroadcasting) return;
    setIsRebroadcasting(true);
    try {
      const count = await onRebroadcast(gameId);
      onToast?.(`Sent to ${count} relay${count === 1 ? "" : "s"}`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to rebroadcast";
      onToast?.(`Rebroadcast failed: ${msg}`, "error");
    } finally {
      setIsRebroadcasting(false);
    }
  };

  const renderRelays = (urls: string[]) => (
    <ul className="relay-list">
      {urls.map((relay) => {
        const normalized = normalizeRelayUrl(relay);
        const isConnected = connectedSet.has(normalized);
        const inRead = nip65ReadSet.has(normalized);
        const inWrite = nip65WriteSet.has(normalized);
        const nip65Badge =
          inRead && inWrite
            ? "NIP-65"
            : inRead
              ? "NIP-65 read"
              : inWrite
                ? "NIP-65 write"
                : null;
        return (
          <li
            key={relay}
            className={`relay-list-item ${isConnected ? "active" : "inactive"}`}
          >
            <span
              className="relay-status-dot"
              aria-label={isConnected ? "Active relay" : "Inactive relay"}
              title={isConnected ? "Active" : "Inactive"}
            />
            <span className="relay-url">{relay}</span>
            {nip65Badge && (
              <span className="relay-nip65-badge">{nip65Badge}</span>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <Modal open={open} onClose={onClose} title="Relays" expandKey="relays">
      {gameId && onRebroadcast && (
        <div className="relay-rebroadcast">
          <p className="relay-rebroadcast-hint">
            If your opponent can&apos;t find this game, try rebroadcasting to
            all relays.
          </p>
          <button
            type="button"
            className="relay-rebroadcast-btn"
            onClick={handleRebroadcast}
            disabled={isRebroadcasting}
          >
            {isRebroadcasting ? "Broadcasting..." : "Rebroadcast Game"}
          </button>
        </div>
      )}

      {pubkey && (
        <div className="relay-nip65-section">
          {nip65Loading && !nip65Result && (
            <div className="relay-nip65-status">
              Checking your NIP-65 relay list...
            </div>
          )}

          {nip65Result?.status === "published" && (
            <div className="relay-nip65-status ok">
              <span>
                NIP-65 relay list published ({nip65Result.relays.all.length}{" "}
                relay{nip65Result.relays.all.length === 1 ? "" : "s"})
              </span>
            </div>
          )}

          {nip65Result?.status === "unreachable" && (
            <div className="relay-nip65-status warn">
              <span>
                Could not verify your NIP-65 relay list — relays did not
                respond.
              </span>
              <button
                type="button"
                className="relay-nip65-retry-btn"
                onClick={() => loadNip65Status(true)}
                disabled={nip65Loading}
              >
                {nip65Loading ? "Checking..." : "Retry"}
              </button>
            </div>
          )}

          {nip65Result?.status === "none" && (
            <div className="relay-starter-card">
              <div className="relay-starter-title">
                Publish a Starter Relay List (NIP-65)
              </div>
              <p className="relay-starter-hint">
                No NIP-65 relay list was found for this account. Publishing one
                helps opponents and other Nostr apps find you reliably.
              </p>

              {nip65Error && (
                <div className="relay-starter-error">{nip65Error}</div>
              )}

              <div
                className="relay-starter-list"
                role="group"
                aria-label="Recommended starter relays"
              >
                {starterPoolOrder.map((relayUrl) => {
                  const checked = selectedStarterRelays.includes(relayUrl);
                  const disabled =
                    isPublishingNip65 ||
                    (!checked && selectedStarterRelays.length >= STARTER_MAX);
                  return (
                    <label
                      key={relayUrl}
                      className={`relay-starter-item${checked ? " selected" : ""}${disabled && !checked ? " disabled" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => handleToggleStarterRelay(relayUrl)}
                      />
                      <span
                        className="relay-starter-url"
                        dir="ltr"
                        title={relayUrl}
                      >
                        {relayUrl.replace(/^wss:\/\//, "")}
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="relay-starter-footer">
                <span
                  className={`relay-starter-count${selectedStarterRelays.length < STARTER_MIN ? " warn" : ""}`}
                >
                  {selectedStarterRelays.length < STARTER_MIN
                    ? "Keep at least two relays."
                    : `Choose ${STARTER_MIN}–${STARTER_MAX} relays (${selectedStarterRelays.length} selected).`}
                </span>
                <button
                  type="button"
                  className="relay-starter-publish-btn"
                  onClick={handlePublishStarterNip65}
                  disabled={
                    selectedStarterRelays.length < STARTER_MIN ||
                    isPublishingNip65
                  }
                >
                  {isPublishingNip65
                    ? "Publishing..."
                    : "Publish Relay List"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {gameRelays.length > 0 ? (
        <>
          <div className="relay-list-summary">
            This game: {gameRelays.length} relays
          </div>
          {renderRelays(gameRelays)}
          {otherRelays.length > 0 && (
            <details className="relay-others">
              <summary>Other connections ({otherRelays.length})</summary>
              <p className="relay-others-hint">
                Used for your lobby, profiles, zaps, and finding games that
                aren&apos;t on the relays above.
              </p>
              {renderRelays(otherRelays)}
            </details>
          )}
        </>
      ) : (
        <>
          <div className="relay-list-summary">
            {otherRelays.length} relay{otherRelays.length === 1 ? "" : "s"} in
            pool
          </div>
          {otherRelays.length === 0 ? (
            <div className="relay-list-empty">No relays connected.</div>
          ) : (
            renderRelays(otherRelays)
          )}
        </>
      )}
    </Modal>
  );
}

export default RelayListModal;
