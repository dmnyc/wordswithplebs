import React, { useState, useEffect, useCallback, useRef } from "react";
import type { WalletState, ZapParams, Wallet } from "../types/wallet";
import { WalletKind } from "../types/wallet";
import {
  initializeWalletManager,
  connectWallet,
  connectNwc,
  disconnectWallet,
  forgetWallet,
  suspendWalletSession,
  restoreWalletForUser,
  setWalletPreference,
  refreshBalance,
  setStableBalance as walletSetStableBalance,
  zapUser as walletZapUser,
  isWalletReady,
  getWalletStoreState,
  subscribeToWalletStore,
  hasSparkMnemonic,
  hasNwcUri,
} from "../wallet/walletManager";
import {
  disableBitcoinConnect,
  connectBitcoinConnect,
  getBitcoinConnectState,
  subscribeToBitcoinConnectState,
} from "../wallet/bitcoinConnect";
import {
  createAndConnectWallet as createSparkWallet,
  importAndConnectWallet as importSparkWallet,
  getSparkState,
  subscribeToSparkState,
} from "../wallet/spark";
import {
  getNwcState,
  subscribeToNwcState,
  type NwcCapabilities,
} from "../wallet/nwc";
import { getCurrentUser } from "../nostr/client";

export interface UseWalletReturn {
  // State
  state: WalletState;
  wallets: Wallet[];
  activeWallet: Wallet | null;

  // Spark
  createSparkWallet: () => Promise<string>; // returns mnemonic
  importSparkWallet: (mnemonic: string) => Promise<void>;
  reconnectSparkWallet: () => Promise<void>;
  hasSparkWallet: boolean;
  sparkLightningAddress: string | null;
  setStableBalance: (enabled: boolean) => Promise<boolean>;

  // NWC (Bring Your Own NWC)
  connectNwcWallet: (
    uri: string,
    options?: { name?: string; ciphertext?: string },
  ) => Promise<{ saved: boolean }>;
  reconnectNwcWallet: () => Promise<void>;
  hasNwcWallet: boolean;
  nwcCapabilities: NwcCapabilities;
  nwcLightningAddress: string | null;

  // Bitcoin Connect
  bitcoinConnectEnabled: boolean;
  bitcoinConnectConnected: boolean;
  bitcoinConnectCapabilities: {
    history: boolean;
    receive: boolean;
  };
  bitcoinConnectLightningAddress: string | null;
  connectBitcoinConnect: () => Promise<void>;
  disconnectBitcoinConnect: () => Promise<void>;

  // General
  disconnect: (
    walletId?: string,
    options?: { clearFromBrowser?: boolean },
  ) => Promise<void>;
  /** Remove the saved wallet of this kind, open or not. */
  forgetWallet: (kind: WalletKind) => Promise<void>;
  suspendSession: (pubkey?: string) => Promise<void>;
  restoreWalletForUser: (pubkey: string) => Promise<boolean>;
  setActiveWallet: (walletId: string) => Promise<void>;
  zapUser: (params: ZapParams) => Promise<string>;
  refreshBalance: (forceSync?: boolean) => Promise<void>;
  isReady: boolean;
}

function mapToWalletState(
  storeState: ReturnType<typeof getWalletStoreState>,
  bcState: ReturnType<typeof getBitcoinConnectState>,
): WalletState {
  // If no embedded wallet but BC is connected, surface BC balance
  const balance = storeState.activeWallet
    ? (storeState.balance ?? undefined)
    : bcState.connected && bcState.balance != null
      ? bcState.balance
      : undefined;

  const isSpark = storeState.activeWallet?.kind === WalletKind.SPARK;
  const isNwc = storeState.activeWallet?.kind === WalletKind.NWC;

  const providerType = isSpark
    ? "spark"
    : isNwc
      ? "nwc"
      : bcState.connected
        ? "bitcoin-connect"
        : "none";

  return {
    connected: storeState.connected || bcState.connected,
    providerType,
    balance,
    usdbBalanceRaw: isSpark ? storeState.usdbBalanceRaw : null,
    usdbBalanceFormatted: isSpark ? storeState.usdbBalanceFormatted : null,
    stableBalanceActive: isSpark ? storeState.stableBalanceActive : false,
    loading: storeState.loading,
    unreachable: storeState.unreachable,
    activeWallet: storeState.activeWallet,
    wallets: storeState.wallets,
  };
}

export function useWallet(): UseWalletReturn {
  const [walletStoreState, setWalletStoreState] = useState(() =>
    getWalletStoreState(),
  );
  const [sparkState, setSparkState] = useState(() => getSparkState());
  const [bcState, setBcState] = useState(() => getBitcoinConnectState());
  const [nwcState, setNwcState] = useState(() => getNwcState());
  const initialized = useRef(false);

  // Initialize wallet manager on mount
  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      initializeWalletManager().catch(console.error);
    }
  }, []);

  // Subscribe to wallet store changes
  useEffect(() => {
    const unsubscribe = subscribeToWalletStore(() => {
      setWalletStoreState(getWalletStoreState());
    });
    return unsubscribe;
  }, []);

  // Subscribe to Spark state changes (updates wallet store state and lightning address)
  useEffect(() => {
    const unsubscribe = subscribeToSparkState(() => {
      setSparkState(getSparkState());
      setWalletStoreState(getWalletStoreState());
    });
    return unsubscribe;
  }, []);

  // Subscribe to NWC state changes
  useEffect(() => {
    const unsubscribe = subscribeToNwcState(() => {
      setNwcState(getNwcState());
      setWalletStoreState(getWalletStoreState());
    });
    return unsubscribe;
  }, []);

  // Subscribe to Bitcoin Connect state changes
  useEffect(() => {
    const unsubscribe = subscribeToBitcoinConnectState(() => {
      setBcState(getBitcoinConnectState());
    });
    return unsubscribe;
  }, []);

  const handleCreateSparkWallet = useCallback(async (): Promise<string> => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      throw new Error("Must be logged in to create Spark wallet");
    }
    const apiKey = import.meta.env?.VITE_BREEZ_SPARK_API_KEY || "";
    if (!apiKey) {
      throw new Error("Breez API key not configured");
    }
    const mnemonic = await createSparkWallet(currentUser.pubkey, apiKey);

    // Add to wallet store
    const result = await connectWallet(WalletKind.SPARK);
    if (!result.success) {
      throw new Error(result.error || "Failed to register Spark wallet");
    }

    return mnemonic;
  }, []);

  const handleImportSparkWallet = useCallback(async (mnemonic: string) => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      throw new Error("Must be logged in to import Spark wallet");
    }
    const apiKey = import.meta.env?.VITE_BREEZ_SPARK_API_KEY || "";
    if (!apiKey) {
      throw new Error("Breez API key not configured");
    }
    await importSparkWallet(currentUser.pubkey, mnemonic, apiKey);

    // Add to wallet store
    const result = await connectWallet(WalletKind.SPARK);
    if (!result.success) {
      throw new Error(result.error || "Failed to register Spark wallet");
    }
  }, []);

  const handleReconnectSparkWallet = useCallback(async () => {
    const result = await connectWallet(WalletKind.SPARK);
    if (!result.success) {
      throw new Error(result.error || "Failed to reconnect Spark wallet");
    }
  }, []);

  const handleConnectNwcWallet = useCallback(
    async (uri: string, options?: { name?: string; ciphertext?: string }) => {
      const result = await connectNwc(uri, options);
      if (!result.success) {
        throw new Error(result.error || "Failed to connect NWC wallet");
      }
      return { saved: result.saved !== false };
    },
    [],
  );

  const handleReconnectNwcWallet = useCallback(async () => {
    const result = await connectWallet(WalletKind.NWC);
    if (!result.success) {
      throw new Error(result.error || "Failed to reconnect NWC wallet");
    }
  }, []);

  const handleSetStableBalance = useCallback(async (enabled: boolean) => {
    return walletSetStableBalance(enabled);
  }, []);

  const handleConnectBitcoinConnect = useCallback(async () => {
    const currentUser = getCurrentUser();
    await connectBitcoinConnect(currentUser?.pubkey);
    if (currentUser?.pubkey) {
      setWalletPreference(currentUser.pubkey, "bitcoin-connect");
    }
  }, []);

  const handleDisconnectBitcoinConnect = useCallback(async () => {
    const currentUser = getCurrentUser();
    await disableBitcoinConnect(currentUser?.pubkey);
    if (currentUser?.pubkey) {
      setWalletPreference(currentUser.pubkey, "none");
    }
  }, []);

  const handleDisconnect = useCallback(
    async (walletId?: string, options?: { clearFromBrowser?: boolean }) => {
      await disconnectWallet(walletId, options);
    },
    [],
  );

  const handleSuspendSession = useCallback(async (pubkey?: string) => {
    await suspendWalletSession(pubkey);
  }, []);

  const handleRestoreWalletForUser = useCallback(
    async (pubkey: string): Promise<boolean> => {
      return restoreWalletForUser(pubkey);
    },
    [],
  );

  const handleSetActiveWallet = useCallback(async (walletId: string) => {
    const { setActiveWallet: setActive } =
      await import("../wallet/walletStore");
    setActive(walletId);
  }, []);

  const handleZapUser = useCallback(
    async (params: ZapParams): Promise<string> => {
      return walletZapUser(params);
    },
    [],
  );

  const handleRefreshBalance = useCallback(async (forceSync = false) => {
    await refreshBalance(forceSync);
  }, []);

  // Check if user has a Spark wallet mnemonic or NWC URI stored
  // Re-check whenever wallet store state changes (e.g., after disconnect)
  const currentUser = getCurrentUser();
  const hasSparkWallet = React.useMemo(() => {
    void walletStoreState;
    return currentUser?.pubkey ? hasSparkMnemonic(currentUser.pubkey) : false;
  }, [currentUser?.pubkey, walletStoreState]);

  const hasNwcWallet = React.useMemo(() => {
    void walletStoreState;
    return currentUser?.pubkey ? hasNwcUri(currentUser.pubkey) : false;
  }, [currentUser?.pubkey, walletStoreState]);

  const nwcCapabilities: NwcCapabilities = nwcState.connected
    ? nwcState.capabilities
    : walletStoreState.activeWallet?.kind === WalletKind.NWC &&
        walletStoreState.activeWallet.data?.capabilities
      ? walletStoreState.activeWallet.data.capabilities
      : { pay: true, balance: true, receive: false, history: false };

  const nwcLightningAddress =
    nwcState.lightningAddress ??
    (walletStoreState.activeWallet?.kind === WalletKind.NWC
      ? (walletStoreState.activeWallet.data?.lud16 ?? null)
      : null);

  return {
    state: mapToWalletState(walletStoreState, bcState),
    wallets: walletStoreState.wallets,
    activeWallet: walletStoreState.activeWallet,

    createSparkWallet: handleCreateSparkWallet,
    importSparkWallet: handleImportSparkWallet,
    reconnectSparkWallet: handleReconnectSparkWallet,
    hasSparkWallet,
    sparkLightningAddress: sparkState.lightningAddress ?? null,
    setStableBalance: handleSetStableBalance,

    connectNwcWallet: handleConnectNwcWallet,
    reconnectNwcWallet: handleReconnectNwcWallet,
    hasNwcWallet,
    nwcCapabilities,
    nwcLightningAddress,

    bitcoinConnectEnabled: bcState.enabled,
    bitcoinConnectConnected: bcState.connected,
    bitcoinConnectCapabilities: bcState.capabilities ?? {
      history: false,
      receive: false,
    },
    bitcoinConnectLightningAddress: bcState.lightningAddress ?? null,
    connectBitcoinConnect: handleConnectBitcoinConnect,
    disconnectBitcoinConnect: handleDisconnectBitcoinConnect,

    disconnect: handleDisconnect,
    forgetWallet,
    suspendSession: handleSuspendSession,
    restoreWalletForUser: handleRestoreWalletForUser,
    setActiveWallet: handleSetActiveWallet,
    zapUser: handleZapUser,
    refreshBalance: handleRefreshBalance,
    isReady: isWalletReady(),
  };
}

export default useWallet;
