import { ApiClientError } from "@client/api";
import { JobActionProgressToast } from "@client/components/JobActionProgressToast";
import {
  cancelJobActionBatch,
  getJobActionBatchSnapshots,
  startJobActionBatch,
  subscribeToJobActionBatches,
  watchJobActionBatch,
} from "@client/lib/job-action-batches";
import { jobActionLabel } from "@client/lib/job-action-labels";
import {
  forgetJobActionProgress,
  hideJobActionProgress,
  isJobActionProgressHidden,
  subscribeToJobActionProgressVisibility,
} from "@client/lib/job-action-progress-visibility";
import { toast } from "@client/lib/toast";
import {
  type JobStateSnapshot,
  restoreJobStates,
  snapshotJob,
} from "@client/lib/undo";
import type {
  JobAction,
  JobActionRequest,
  JobListItem,
  JobOutcome,
} from "@shared/types.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FilterTab } from "./constants";
import {
  canClearScore,
  canCloseStale,
  canDelete,
  canFetchLiveStatus,
  canMarkClosed,
  canMoveToBacklog,
  canMoveToInbox,
  canMoveToReady,
  canMoveToStale,
  canReopen,
  canRescore,
  canRescrape,
  canRetailor,
  canSkip,
  hasLinkedinPostingId,
  isRetailorable,
} from "./jobActions";
import type { ConfirmTailor } from "./tailorCompanyConflicts";
import { clampNumber } from "./utils";

const jobActionSuccessLabel: Record<JobAction, string> = {
  move_to_ready: "jobs sent to Tailoring",
  skip: "jobs skipped",
  rescore: "matches recalculated",
  clear_score: "matches cleared",
  rescrape: "jobs rescraped",
  move_to_backlog: "jobs moved to Backlog",
  move_to_stale: "jobs moved to Stale",
  move_to_inbox: "jobs moved to Inbox",
  mark_closed: "applications closed",
  mark_duplicated: "duplicates closed",
  reopen: "jobs reopened",
  fetch_live_status: "live statuses checked",
  delete: "jobs deleted",
  retailor: "jobs sent for re-tailoring",
  close_stale: "jobs closed",
};

// Triage status moves whose prior {status, outcome, closedAt} can be restored.
// `delete` is excluded because nothing can restore it — a PATCH cannot recreate
// a row, so listing it would render an Undo button that silently does nothing.
// Tailor (move_to_ready), Generate (retailor), rescore and clear_score are
// excluded — they create or destroy PDFs/scores that a status-revert can't
// cleanly undo (clear_score drops the suitability reason, which nothing here
// retains; retailor overwrites tailoredFields, of which no prior copy is kept).
const undoActionLabel: Partial<Record<JobAction, string>> = {
  skip: "Skip",
  move_to_backlog: "Move to Backlog",
  move_to_stale: "Move to Stale",
  move_to_inbox: "Move to Inbox",
  mark_closed: "Close application",
  reopen: "Reopen",
  close_stale: "Close",
};

interface UseJobSelectionActionsArgs {
  activeJobs: JobListItem[];
  activeTab: FilterTab;
  loadJobs: () => Promise<void>;
  maxBulkActionJobs: number;
  pushUndo?: (entry: { label: string; restore: () => Promise<void> }) => void;
  undo?: () => void;
  /**
   * The duplicate-application guard. Passed in rather than read from context
   * because this hook is called by OrchestratorPage itself, which sits ABOVE
   * its own provider.
   */
  confirmTailor: ConfirmTailor;
}

/** Provider messages can be arbitrarily long; a toast cannot. */
function truncateFailure(message: string | null): string | null {
  const detail = message?.trim();
  if (!detail) return null;
  return detail.length > 200 ? `${detail.slice(0, 200)}…` : detail;
}

export function useJobSelectionActions({
  activeJobs,
  activeTab,
  loadJobs,
  maxBulkActionJobs,
  pushUndo,
  undo,
  confirmTailor,
}: UseJobSelectionActionsArgs) {
  // Always-fresh view of the list so the streaming callback (whose useCallback
  // deps deliberately omit activeJobs) can snapshot pre-action state.
  const activeJobsRef = useRef(activeJobs);
  activeJobsRef.current = activeJobs;
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [jobActionInFlight, setJobActionInFlight] = useState<null | JobAction>(
    null,
  );
  const previousActiveTabRef = useRef<FilterTab>(activeTab);
  // Anchor for shift-click range selection. Tracks the last single-toggled
  // row; the next shift-click extends the selection from the anchor to the
  // target (additive — never deselects).
  const rangeAnchorRef = useRef<string | null>(null);
  // Synchronous companion to `jobActionInFlight` for the guard's round trip:
  // state cannot be read back within the same tick. See runTailorAction.
  const tailorInFlightRef = useRef(false);

  const selectedJobs = useMemo(
    () => activeJobs.filter((job) => selectedJobIds.has(job.id)),
    [activeJobs, selectedJobIds],
  );

  const canSkipSelected = useMemo(() => canSkip(selectedJobs), [selectedJobs]);
  const canCloseStaleSelected = useMemo(
    () => canCloseStale(selectedJobs),
    [selectedJobs],
  );
  const canMoveSelected = useMemo(
    () => canMoveToReady(selectedJobs),
    [selectedJobs],
  );
  const canRescoreSelected = useMemo(
    () => canRescore(selectedJobs),
    [selectedJobs],
  );
  const canClearScoreSelected = useMemo(
    () => canClearScore(selectedJobs),
    [selectedJobs],
  );
  const canRescrapeSelected = useMemo(
    () => canRescrape(selectedJobs),
    [selectedJobs],
  );
  const canMoveToBacklogSelected = useMemo(
    () => canMoveToBacklog(selectedJobs),
    [selectedJobs],
  );
  const canMoveToStaleSelected = useMemo(
    () => canMoveToStale(selectedJobs),
    [selectedJobs],
  );
  const canMoveToInboxSelected = useMemo(
    () => canMoveToInbox(selectedJobs),
    [selectedJobs],
  );
  const canMarkClosedSelected = useMemo(
    () => canMarkClosed(selectedJobs),
    [selectedJobs],
  );
  const canReopenSelected = useMemo(
    () => canReopen(selectedJobs),
    [selectedJobs],
  );
  const canDeleteSelected = useMemo(
    () => canDelete(selectedJobs),
    [selectedJobs],
  );
  const canFetchLiveStatusSelected = useMemo(
    () => canFetchLiveStatus(selectedJobs),
    [selectedJobs],
  );
  const retailorableJobIds = useMemo(
    () => selectedJobs.filter(isRetailorable).map((job) => job.id),
    [selectedJobs],
  );
  const canRetailorSelected = useMemo(
    () => canRetailor(selectedJobs),
    [selectedJobs],
  );

  useEffect(() => {
    if (previousActiveTabRef.current === activeTab) return;
    previousActiveTabRef.current = activeTab;
    setSelectedJobIds(new Set());
    rangeAnchorRef.current = null;
  }, [activeTab]);

  useEffect(() => {
    const activeJobIdSet = new Set(activeJobs.map((job) => job.id));
    setSelectedJobIds((previous) => {
      if (previous.size === 0) return previous;
      const next = new Set(
        Array.from(previous).filter((jobId) => activeJobIdSet.has(jobId)),
      );
      return next.size === previous.size ? previous : next;
    });
  }, [activeJobs]);

  const toggleSelectJob = useCallback(
    (jobId: string, options?: { range?: boolean }) => {
      const anchor = rangeAnchorRef.current;
      const canRange = options?.range === true && anchor !== null;
      if (canRange) {
        const ids = activeJobs.map((job) => job.id);
        const anchorIndex = ids.indexOf(anchor as string);
        const targetIndex = ids.indexOf(jobId);
        if (anchorIndex !== -1 && targetIndex !== -1) {
          const [lo, hi] =
            anchorIndex < targetIndex
              ? [anchorIndex, targetIndex]
              : [targetIndex, anchorIndex];
          const sliceIds = ids.slice(lo, hi + 1);
          setSelectedJobIds((previous) => {
            const next = new Set(previous);
            for (const id of sliceIds) next.add(id);
            return next;
          });
          // Keep the anchor where it was so successive shift-clicks extend
          // from the original starting point, matching Gmail / Finder UX.
          return;
        }
        // Anchor no longer in the active view — fall through to single toggle.
      }

      setSelectedJobIds((previous) => {
        const next = new Set(previous);
        if (next.has(jobId)) {
          next.delete(jobId);
        } else {
          next.add(jobId);
        }
        return next;
      });
      rangeAnchorRef.current = jobId;
    },
    [activeJobs],
  );

  const toggleSelectAll = useCallback(
    (checked: boolean) => {
      setSelectedJobIds(() => {
        if (!checked) return new Set();
        const allIds = activeJobs.map((job) => job.id);
        if (allIds.length <= maxBulkActionJobs) {
          return new Set(allIds);
        }
        toast.error(
          `Select all is limited to ${maxBulkActionJobs} jobs per action.`,
        );
        return new Set(allIds.slice(0, maxBulkActionJobs));
      });
    },
    [activeJobs, maxBulkActionJobs],
  );

  const clearSelection = useCallback(() => {
    setSelectedJobIds(new Set());
    rangeAnchorRef.current = null;
  }, []);

  const runStreamingAction = useCallback(
    async (request: JobActionRequest) => {
      const action = request.action;
      const selectedAtStart = request.jobIds;
      if (selectedAtStart.length === 0) return;
      if (selectedAtStart.length > maxBulkActionJobs) {
        toast.error(
          `You can run job actions on up to ${maxBulkActionJobs} jobs at a time.`,
        );
        return;
      }

      const selectedAtStartSet = new Set(selectedAtStart);
      // Snapshot pre-action state for undoable triage moves (before the action
      // mutates the rows), keyed off the always-fresh list ref.
      const undoLabel = undoActionLabel[action];
      const preSnapshots: JobStateSnapshot[] = undoLabel
        ? activeJobsRef.current
            .filter((job) => selectedAtStartSet.has(job.id))
            .map(snapshotJob)
        : [];
      let progressToastId: string | number | undefined;
      let latestProgress = {
        requested: selectedAtStart.length,
        completed: 0,
        succeeded: 0,
        failed: 0,
      };
      let batchId: string | null = null;

      const getProgressTitle = () => {
        const safeRequested = Math.max(latestProgress.requested, 1);
        const safeCompleted = clampNumber(
          latestProgress.completed,
          0,
          safeRequested,
        );
        return `${safeCompleted}/${safeRequested} ${jobActionLabel[action]}`;
      };

      const upsertProgressToast = () => {
        if (batchId && isJobActionProgressHidden(batchId)) {
          if (progressToastId !== undefined) {
            toast.dismiss(progressToastId);
            progressToastId = undefined;
          }
          return;
        }
        progressToastId = toast.loading(getProgressTitle(), {
          description: (
            <JobActionProgressToast
              requested={latestProgress.requested}
              completed={latestProgress.completed}
              succeeded={latestProgress.succeeded}
              failed={latestProgress.failed}
            />
          ),
          ...(progressToastId !== undefined ? { id: progressToastId } : {}),
          duration: Number.POSITIVE_INFINITY,
          // The work outlives this page now, so the only way to stop a runaway
          // sweep used to be closing the tab. This is its replacement. Spread
          // conditionally rather than set to undefined: a present-but-undefined
          // key is still a present key to an object matcher.
          ...(batchId
            ? {
                cancel: {
                  label: "Stop",
                  onClick: () => {
                    const id = batchId;
                    if (!id) return;
                    void cancelJobActionBatch(id).catch((error: unknown) => {
                      // It finished in the moment before the press; that is
                      // the outcome the user wanted, not a failure.
                      const status =
                        error instanceof ApiClientError ? error.status : null;
                      if (status === 404) return;
                      toast.error("Couldn't stop the batch");
                    });
                  },
                },
                action: {
                  label: "Hide",
                  onClick: () => {
                    if (batchId) hideJobActionProgress(batchId);
                  },
                },
              }
            : {}),
        });
      };

      // Repaint the toast from whatever the server last said about OUR batch.
      const unsubscribe = subscribeToJobActionBatches(() => {
        if (!batchId) return;
        const batch = getJobActionBatchSnapshots().find(
          (entry) => entry.batchId === batchId,
        );
        if (!batch) return;
        latestProgress = {
          requested: batch.requested,
          completed: batch.completed,
          succeeded: batch.succeeded,
          failed: batch.failed,
        };
        upsertProgressToast();
      });
      const unsubscribeVisibility = subscribeToJobActionProgressVisibility(
        (changed) => {
          if (changed === batchId) upsertProgressToast();
        },
      );

      try {
        setJobActionInFlight(action);
        upsertProgressToast();
        batchId = await startJobActionBatch(request);
        // Re-rendered so the Stop button appears now that there is an id.
        upsertProgressToast();

        const final = await watchJobActionBatch(batchId);

        const failedIds = new Set(final.failedJobIds);
        const successLabel = jobActionSuccessLabel[action];
        // Anything that is not a clean completion — a user Stop, or a batch the
        // server could not finish. Neither reports which rows SUCCEEDED, only
        // which failed, so "what actually changed" is unknowable here: undo is
        // skipped rather than offered over a set it would half-restore, and the
        // selection is left exactly as it was so the rows that never ran are
        // still there to re-run, at the cost of keeping the successful ones
        // selected too.
        const stopped = final.status !== "completed";

        // Register undo for the rows that actually changed.
        const undoSnapshots = stopped
          ? []
          : preSnapshots.filter((snap) => !failedIds.has(snap.jobId));
        const undoAction =
          undoLabel && undoSnapshots.length > 0
            ? { label: "Undo", onClick: () => undo?.() }
            : undefined;
        if (pushUndo && undoLabel && undoSnapshots.length > 0) {
          pushUndo({
            label: `${undoLabel} (${undoSnapshots.length})`,
            restore: async () => {
              await restoreJobStates(undoSnapshots);
            },
          });
        }

        // A batch-level exception lands here, and those messages have no length
        // discipline at all — truncated like the per-job ones below.
        const failureDetail = truncateFailure(final.firstFailureMessage);
        if (stopped) {
          toast.warning(
            `${final.status === "cancelled" ? "Stopped" : "Interrupted"} after ${final.completed} of ${final.requested}. ${final.succeeded} ${successLabel}.${
              failureDetail ? ` First error: ${failureDetail}` : ""
            }`,
          );
        } else if (final.failed === 0) {
          toast.success(
            `${final.succeeded} ${successLabel}`,
            undoAction ? { action: undoAction } : undefined,
          );
        } else {
          toast.error(
            `${final.succeeded} succeeded, ${final.failed} failed.${
              failureDetail ? ` First error: ${failureDetail}` : ""
            }`,
            undoAction ? { action: undoAction } : undefined,
          );
        }

        await loadJobs();
        if (stopped) return;
        setSelectedJobIds((current) => {
          const addedDuringRequest = Array.from(current).filter(
            (jobId) => !selectedAtStartSet.has(jobId),
          );
          const removedDuringRequest = Array.from(selectedAtStartSet).filter(
            (jobId) => !current.has(jobId),
          );
          const next = new Set([
            ...Array.from(failedIds),
            ...addedDuringRequest,
          ]);
          for (const jobId of removedDuringRequest) next.delete(jobId);
          return next;
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to run job action";
        toast.error(message);
      } finally {
        unsubscribe();
        unsubscribeVisibility();
        if (batchId) forgetJobActionProgress(batchId);
        if (progressToastId !== undefined) {
          toast.dismiss(progressToastId);
        }
        // Held until the BATCH is terminal, not until the POST returns: the
        // request answers immediately now, and re-enabling the bar mid-batch
        // would let a second press dispatch the same rows again.
        setJobActionInFlight(null);
      }
    },
    [loadJobs, maxBulkActionJobs, pushUndo, undo],
  );

  // Option-less variants that always dispatch the WHOLE selection. mark_closed
  // needs an outcome and goes through runMarkClosedAction below;
  // fetch_live_status, retailor and move_to_ready must go through their own
  // dispatchers, which send only the LinkedIn / eligible / guard-approved
  // subset — a bare dispatch would spray per-job failures on the mixed
  // selections the first two are designed for, and would ignore the
  // duplicate-application guard's answer on the third.
  /**
   * Tailoring the selection, behind the duplicate-application guard. Its own
   * dispatcher for the same reason as `runRetailorAction`: the guard can answer
   * with a SUBSET of the selection ("tailor the ones that don't clash"), and
   * the bare `runJobAction` only ever dispatches the whole thing.
   */
  const runTailorAction = useCallback(async () => {
    // `runStreamingAction` sets `jobActionInFlight` — which disables the WHOLE
    // action bar — only once the guard has resolved. With the check on that is
    // a network round trip during which every button stays live: a second
    // Tailor press dispatches a second batch for the same rows (react-query
    // dedupes the guard's fetch, so both see no conflict, and
    // `scheduleBackgroundTailor` has no per-job dedupe — one row, two tailors
    // racing on its PDF), and Delete/Skip/Close land on rows a tailor is about
    // to claim. So the bar is locked here, before the first await, and the ref
    // is its synchronous twin because state cannot be read back in the same
    // tick. Mirrors `shortcutActionInFlight`, which is why the keyboard arm
    // never had this window.
    if (tailorInFlightRef.current) return;
    const selected = activeJobsRef.current.filter((job) =>
      selectedJobIds.has(job.id),
    );
    if (selected.length === 0) return;
    tailorInFlightRef.current = true;
    setJobActionInFlight("move_to_ready");
    try {
      const approved = await confirmTailor(selected);
      if (approved === null || approved.length === 0) return;
      await runStreamingAction({ action: "move_to_ready", jobIds: approved });
    } finally {
      tailorInFlightRef.current = false;
      // runStreamingAction's own finally has already nulled this when it ran;
      // this covers the paths where it never did (cancel, empty, a throw).
      setJobActionInFlight(null);
    }
  }, [selectedJobIds, confirmTailor, runStreamingAction]);

  const runJobAction = useCallback(
    async (
      action: Exclude<
        JobAction,
        "mark_closed" | "fetch_live_status" | "retailor" | "move_to_ready"
      >,
    ) => {
      const jobIds = Array.from(selectedJobIds);
      if (jobIds.length === 0) return;
      await runStreamingAction({ action, jobIds } as JobActionRequest);
    },
    [selectedJobIds, runStreamingAction],
  );

  /**
   * The screened variant of `rescore`. Its own dispatcher rather than an
   * argument on `runJobAction`, which builds a bare `{action, jobIds}` — and
   * because screening is something the user picks by name, never a default.
   */
  const runScreenedRescoreAction = useCallback(async () => {
    const jobIds = Array.from(selectedJobIds);
    if (jobIds.length === 0) return;
    await runStreamingAction({
      action: "rescore",
      jobIds,
      options: { prefilter: true },
    });
  }, [selectedJobIds, runStreamingAction]);

  /**
   * Live-status checks act on the LinkedIn SUBSET of the selection: a
   * dedicated dispatcher (same pattern as the screened rescore) filters out
   * rows with no LinkedIn posting id, so a mixed selection works instead of
   * spraying per-job "no LinkedIn id" failures into the toast.
   */
  const runFetchLiveStatusAction = useCallback(async () => {
    const jobIds = selectedJobs
      .filter(hasLinkedinPostingId)
      .map((job) => job.id);
    if (jobIds.length === 0) return;
    await runStreamingAction({ action: "fetch_live_status", jobIds });
  }, [selectedJobs, runStreamingAction]);

  /**
   * The bulk "Generate": re-tailor the eligible subset of the selection
   * against the active CV — tailored rows, plus failed tailors it retries in
   * the same press. Subset-dispatched for the same reason as live status: the
   * Tailoring tab also holds rows a tailor is running on right now, which must
   * not be re-entered, so select-all is mixed by construction.
   */
  const runRetailorAction = useCallback(async () => {
    if (retailorableJobIds.length === 0) return;
    await runStreamingAction({
      action: "retailor",
      jobIds: retailorableJobIds,
    });
  }, [retailorableJobIds, runStreamingAction]);

  const runMarkClosedAction = useCallback(
    async (outcome: JobOutcome) => {
      const jobIds = Array.from(selectedJobIds);
      if (jobIds.length === 0) return;
      await runStreamingAction({
        action: "mark_closed",
        jobIds,
        options: { outcome },
      });
    },
    [selectedJobIds, runStreamingAction],
  );

  return {
    selectedJobIds,
    canSkipSelected,
    canCloseStaleSelected,
    canMoveSelected,
    canRescoreSelected,
    canClearScoreSelected,
    canRescrapeSelected,
    canMoveToBacklogSelected,
    canMoveToStaleSelected,
    canMoveToInboxSelected,
    canMarkClosedSelected,
    canReopenSelected,
    canDeleteSelected,
    canFetchLiveStatusSelected,
    canRetailorSelected,
    retailorableCount: retailorableJobIds.length,
    jobActionInFlight,
    toggleSelectJob,
    toggleSelectAll,
    clearSelection,
    runJobAction,
    runTailorAction,
    runScreenedRescoreAction,
    runFetchLiveStatusAction,
    runRetailorAction,
    runMarkClosedAction,
  };
}
