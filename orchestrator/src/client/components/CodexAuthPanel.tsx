import * as api from "@client/api";
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type CodexAuthPanelProps = {
  isBusy: boolean;
  onStatusChange?: (status: api.CodexAuthStatusResponse) => void;
};

const TWO_MINUTES_MS = 2 * 60 * 1000;

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export const CodexAuthPanel: React.FC<CodexAuthPanelProps> = ({
  isBusy,
  onStatusChange,
}) => {
  const [codexAuthStatus, setCodexAuthStatus] = useState<Awaited<
    ReturnType<typeof api.getCodexAuthStatus>
  > | null>(null);
  const [isLoadingCodexAuthStatus, setIsLoadingCodexAuthStatus] =
    useState(false);
  const [isStartingCodexAuth, setIsStartingCodexAuth] = useState(false);
  const [isDisconnectingCodexAuth, setIsDisconnectingCodexAuth] =
    useState(false);
  const [codexAuthError, setCodexAuthError] = useState<string | null>(null);
  const [hasCopiedCode, setHasCopiedCode] = useState(false);
  const [isInstallingCodex, setIsInstallingCodex] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refreshCodexAuthStatus = useCallback(async (showLoading = true) => {
    if (showLoading) {
      setIsLoadingCodexAuthStatus(true);
    }
    setCodexAuthError(null);
    try {
      const status = await api.getCodexAuthStatus();
      setCodexAuthStatus(status);
    } catch (error) {
      setCodexAuthError(
        error instanceof Error
          ? error.message
          : "Failed to load Codex sign-in status.",
      );
    } finally {
      if (showLoading) {
        setIsLoadingCodexAuthStatus(false);
      }
    }
  }, []);

  const startCodexAuth = useCallback(async (forceRestart = false) => {
    setIsStartingCodexAuth(true);
    setCodexAuthError(null);
    setHasCopiedCode(false);
    try {
      const status = await api.startCodexAuth({ forceRestart });
      setCodexAuthStatus(status);
    } catch (error) {
      setCodexAuthError(
        error instanceof Error
          ? error.message
          : "Failed to start Codex sign-in.",
      );
    } finally {
      setIsStartingCodexAuth(false);
    }
  }, []);

  const copyCode = useCallback(async () => {
    const code = codexAuthStatus?.userCode;
    if (!code) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setCodexAuthError("Copy is not available in this browser.");
      return;
    }

    try {
      await navigator.clipboard.writeText(code);
      setHasCopiedCode(true);
      window.setTimeout(() => setHasCopiedCode(false), 1800);
    } catch (error) {
      setCodexAuthError(
        error instanceof Error ? error.message : "Failed to copy code.",
      );
    }
  }, [codexAuthStatus?.userCode]);

  const disconnectCodex = useCallback(async () => {
    setIsDisconnectingCodexAuth(true);
    setCodexAuthError(null);
    setHasCopiedCode(false);
    try {
      const status = await api.disconnectCodexAuth();
      setCodexAuthStatus(status);
    } catch (error) {
      setCodexAuthError(
        error instanceof Error ? error.message : "Failed to disconnect Codex.",
      );
    } finally {
      setIsDisconnectingCodexAuth(false);
    }
  }, []);

  const installCodex = useCallback(async () => {
    setIsInstallingCodex(true);
    setCodexAuthError(null);
    try {
      const status = await api.installCodexCli();
      setCodexAuthStatus(status);
    } catch (error) {
      // An aborted/failed request's install may still be running (or have
      // partially landed) — re-probe so the panel never shows stale state.
      // Await it BEFORE setting the error: the refresh clears the error
      // state, so the other order silently wipes the failure message.
      await refreshCodexAuthStatus(false);
      setCodexAuthError(
        error instanceof Error
          ? error.message
          : "Failed to install the Codex CLI.",
      );
    } finally {
      setIsInstallingCodex(false);
    }
  }, [refreshCodexAuthStatus]);

  useEffect(() => {
    void refreshCodexAuthStatus();
  }, [refreshCodexAuthStatus]);

  useEffect(() => {
    if (codexAuthStatus) onStatusChange?.(codexAuthStatus);
  }, [codexAuthStatus, onStatusChange]);

  useEffect(() => {
    if (!codexAuthStatus?.loginInProgress || codexAuthStatus.authenticated) {
      return;
    }

    const timer = window.setInterval(() => {
      void refreshCodexAuthStatus(false);
    }, 4_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    codexAuthStatus?.authenticated,
    codexAuthStatus?.loginInProgress,
    refreshCodexAuthStatus,
  ]);

  const expirationMs = useMemo(() => {
    if (!codexAuthStatus?.expiresAt) return null;
    const parsed = Date.parse(codexAuthStatus.expiresAt);
    return Number.isFinite(parsed) ? parsed : null;
  }, [codexAuthStatus?.expiresAt]);

  useEffect(() => {
    if (!expirationMs || codexAuthStatus?.authenticated) return;
    setNowMs(Date.now());

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [codexAuthStatus?.authenticated, expirationMs]);

  const remainingMs = expirationMs ? expirationMs - nowMs : null;
  const showExpiryCountdown =
    remainingMs !== null && remainingMs > 0 && remainingMs <= TWO_MINUTES_MS;

  const hasCode = Boolean(codexAuthStatus?.userCode);
  const hasVerificationUrl = Boolean(codexAuthStatus?.verificationUrl);
  const hasDevicePayload = hasCode && hasVerificationUrl;
  const isAuthenticated = Boolean(codexAuthStatus?.authenticated);
  const isWaitingForApproval =
    Boolean(codexAuthStatus?.loginInProgress) && !isAuthenticated;
  const displayUsername = codexAuthStatus?.username?.trim() || "your account";

  // Default to "installed" until the server says otherwise — hiding a working
  // Codex behind a load gap is the failure mode, not the reverse.
  const isInstalled = codexAuthStatus?.installed ?? true;
  const installedVersion = codexAuthStatus?.installedVersion ?? null;
  const pinnedVersion = codexAuthStatus?.pinnedVersion ?? null;

  // Tracking latest with a concrete installed version is a designed steady
  // state — never render that pair as "out of date".
  const versionRow = installedVersion ? (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/60 px-3 py-2">
      <span className="text-xs text-muted-foreground">
        CLI v{installedVersion} ·{" "}
        {pinnedVersion ? `pinned ${pinnedVersion}` : "tracking latest"}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => void installCodex()}
        disabled={isBusy || isInstallingCodex}
      >
        {isInstallingCodex ? "Updating..." : "Update"}
      </Button>
    </div>
  ) : null;

  const installingNotice = isInstallingCodex ? (
    <p className="text-xs text-muted-foreground">
      Installing the Codex CLI — this can take a few minutes on a slow
      connection. Leave this page open.
    </p>
  ) : null;

  if (isAuthenticated) {
    return (
      <div className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium">Codex Sign-In</div>
          <Badge
            className="gap-1 border-status-good/30 bg-status-good/15 text-status-good-text"
            variant="outline"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Authenticated
          </Badge>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-md border border-status-good/60 bg-status-good/10 px-3 py-2">
          <p className="text-sm text-foreground">
            <span className="font-medium">Connected as </span>
            <span className="font-mono">{displayUsername}</span>
          </p>
          <button
            type="button"
            className="text-xs font-medium text-destructive underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => void disconnectCodex()}
            disabled={isBusy || isDisconnectingCodexAuth}
          >
            {isDisconnectingCodexAuth ? "Disconnecting..." : "Disconnect"}
          </button>
        </div>

        {versionRow}
        {installingNotice}
        {codexAuthError ? (
          <p className="text-xs text-destructive">{codexAuthError}</p>
        ) : null}
      </div>
    );
  }

  if (!isInstalled) {
    return (
      <div className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium">Codex CLI</div>
          <Badge variant="outline">Not installed</Badge>
        </div>

        <div className="rounded-md border border-dashed border-border/70 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
          Codex is installed into your data volume, at the version this app was
          released with. Set{" "}
          <span className="font-mono">CODEX_CLI_VERSION</span> to another
          version, or to <span className="font-mono">latest</span> for the
          newest release.
        </div>

        <Button
          type="button"
          size="sm"
          onClick={() => void installCodex()}
          disabled={isBusy || isInstallingCodex}
        >
          <Download className="h-3.5 w-3.5" />
          {isInstallingCodex
            ? "Installing..."
            : pinnedVersion
              ? `Install Codex ${pinnedVersion}`
              : "Install Codex"}
        </Button>

        {installingNotice}
        {codexAuthError ? (
          <p className="text-xs text-destructive">{codexAuthError}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium">Codex Sign-In</div>
        {isWaitingForApproval ? (
          <div className="inline-flex items-center gap-1 text-xs text-status-warn-text">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Waiting for approval
          </div>
        ) : null}
      </div>

      <div className="rounded-md border border-dashed border-border/70 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
        Start sign-in to generate a one-time code. After approval in your
        browser, click{" "}
        <span className="font-medium text-foreground">Check Status</span>.
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          {hasDevicePayload || isAuthenticated ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-status-good-text" />
          ) : (
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border text-[10px]">
              1
            </span>
          )}
          <span>Start sign-in</span>
        </div>
        <div className="flex items-center gap-2">
          {hasCopiedCode || isAuthenticated ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-status-good-text" />
          ) : (
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border text-[10px]">
              2
            </span>
          )}
          <span>Copy code and open verification page</span>
        </div>
        <div className="flex items-center gap-2">
          {isAuthenticated ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-status-good-text" />
          ) : isWaitingForApproval ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-status-warn-text" />
          ) : (
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border text-[10px]">
              3
            </span>
          )}
          <span>Approve and return to CV Clanker</span>
        </div>
      </div>

      {hasDevicePayload ? (
        <div className="space-y-2 rounded-lg border border-border bg-background/70 p-3">
          <div className="text-center text-[11px] uppercase tracking-wide text-muted-foreground">
            One-time code
          </div>
          <div className="text-center font-mono text-2xl font-semibold tracking-widest text-foreground">
            {codexAuthStatus?.userCode}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void copyCode()}
              disabled={isBusy}
            >
              <Copy className="h-3.5 w-3.5" />
              {hasCopiedCode ? "Copied" : "Copy code"}
            </Button>
            <Button type="button" size="sm" variant="outline" asChild>
              <a
                href={codexAuthStatus?.verificationUrl ?? "#"}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open verification page
              </a>
            </Button>
          </div>
          {showExpiryCountdown ? (
            <div className="text-center text-[11px] text-status-warn-text">
              Code expires in {formatRemaining(remainingMs)}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {hasDevicePayload && !isAuthenticated ? (
          <>
            <Button
              type="button"
              size="sm"
              onClick={() => void refreshCodexAuthStatus()}
              disabled={isBusy || isLoadingCodexAuthStatus}
            >
              {isLoadingCodexAuthStatus ? "Checking..." : "Check Status"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void startCodexAuth(true)}
              disabled={isBusy || isStartingCodexAuth}
            >
              {isStartingCodexAuth ? "Starting..." : "Start New Sign-In"}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={() => void startCodexAuth()}
            disabled={isBusy || isStartingCodexAuth}
          >
            {isStartingCodexAuth ? "Starting..." : "Start Sign-In"}
          </Button>
        )}
      </div>

      {versionRow}
      {installingNotice}
      {codexAuthError ? (
        <p className="text-xs text-destructive">{codexAuthError}</p>
      ) : null}
      {codexAuthStatus?.flowMessage && !isAuthenticated ? (
        <p className="text-xs text-muted-foreground">
          {codexAuthStatus.flowMessage}
        </p>
      ) : null}
    </div>
  );
};
