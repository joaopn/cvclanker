import {
  getJobActionBatchSnapshots,
  startJobActionBatch,
  subscribeToJobActionBatches,
  watchJobActionBatch,
} from "@client/lib/job-action-batches";
import {
  isJobActionProgressHidden,
  resetJobActionProgressVisibilityForTests,
  showJobActionProgress,
} from "@client/lib/job-action-progress-visibility";
import { createJob } from "@shared/testing/factories.js";
import type {
  JobActionBatchSnapshot,
  JobActionResponse,
} from "@shared/types.js";
import { act, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmTailor } from "./tailorCompanyConflicts";
import { useJobSelectionActions } from "./useJobSelectionActions";

vi.mock("@client/api", () => ({
  ApiClientError: class ApiClientError extends Error {},
}));

vi.mock("@client/lib/job-action-batches", () => ({
  startJobActionBatch: vi.fn(),
  watchJobActionBatch: vi.fn(),
  cancelJobActionBatch: vi.fn(),
  subscribeToJobActionBatches: vi.fn(() => () => {}),
  getJobActionBatchSnapshots: vi.fn(() => []),
}));

vi.mock("sonner", () => ({
  toast: {
    loading: vi.fn(),
    dismiss: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

/**
 * The batch API's counters-only view of a finished action. Derived from the
 * old response fixture so the existing expectations still describe the same
 * outcomes.
 */
const asBatchSnapshot = (
  response: JobActionResponse,
  batchId = "batch-1",
  status: JobActionBatchSnapshot["status"] = "completed",
): JobActionBatchSnapshot => {
  const failures = response.results.filter(
    (result): result is Extract<typeof result, { ok: false }> => !result.ok,
  );
  return {
    batchId,
    action: response.action,
    status,
    requested: response.requested,
    completed: response.results.length,
    succeeded: response.succeeded,
    failed: response.failed,
    startedAt: "2026-08-27T00:00:00.000Z",
    finishedAt: "2026-08-27T00:00:01.000Z",
    failedJobIds: failures.map((result) => result.jobId),
    firstFailureMessage: failures[0]?.error.message ?? null,
  };
};

const mockBatch = (
  response: JobActionResponse,
  waitForRelease?: Promise<void>,
  status: JobActionBatchSnapshot["status"] = "completed",
) => {
  vi.mocked(startJobActionBatch).mockResolvedValue("batch-1");
  vi.mocked(watchJobActionBatch).mockImplementation(async () => {
    if (waitForRelease) await waitForRelease;
    return asBatchSnapshot(response, "batch-1", status);
  });
};

/**
 * Approves everything — what the duplicate-application guard does with the
 * setting off, which is the default and what these fixtures exercise.
 */
const identityGuard = async (jobs: readonly { id: string }[]) =>
  jobs.map((job) => job.id);

describe("useJobSelectionActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(toast.loading).mockReturnValue("job-progress-toast");
  });

  it("caps select-all to the API max", () => {
    const activeJobs = Array.from({ length: 101 }, (_, index) =>
      createJob({ id: `job-${index + 1}`, status: "discovered" }),
    );
    const loadJobs = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectAll(true);
    });

    expect(result.current.selectedJobIds.size).toBe(100);
  });

  it("does not send action requests above the max selection size", async () => {
    const activeJobs = Array.from({ length: 101 }, (_, index) =>
      createJob({ id: `job-${index + 1}`, status: "discovered" }),
    );
    const loadJobs = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      for (const job of activeJobs) {
        result.current.toggleSelectJob(job.id);
      }
    });

    await act(async () => {
      await result.current.runJobAction("skip");
    });

    expect(startJobActionBatch).not.toHaveBeenCalled();
  });

  // A cancelled batch names the rows that FAILED but not the ones that
  // succeeded, so "which never ran" is unknowable here. The selection is left
  // untouched so the undispatched rows are still there to re-run, and no undo
  // is offered over a set it could only half-restore.
  it("keeps the selection and offers no undo when a batch is stopped", async () => {
    const activeJobs = [
      createJob({ id: "job-1", status: "discovered" }),
      createJob({ id: "job-2", status: "discovered" }),
    ];
    const pushUndo = vi.fn();
    mockBatch(
      {
        action: "skip",
        requested: 2,
        succeeded: 1,
        failed: 0,
        results: [
          {
            jobId: "job-1",
            ok: true,
            job: createJob({ id: "job-1", status: "skipped" }),
          },
        ],
      },
      undefined,
      "cancelled",
    );

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs: vi.fn().mockResolvedValue(undefined),
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
        pushUndo,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-1");
      result.current.toggleSelectJob("job-2");
    });

    await act(async () => {
      await result.current.runJobAction("skip");
    });

    expect(pushUndo).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalled();
    expect(Array.from(result.current.selectedJobIds).sort()).toEqual([
      "job-1",
      "job-2",
    ]);
  });

  // The POST answers immediately now. If the lock were released there, the bar
  // would re-enable mid-batch and a second press would dispatch the same rows
  // again — and rescore/rescrape/delete have no server-side guard against it.
  it("keeps the action bar locked until the batch itself finishes", async () => {
    const activeJobs = [createJob({ id: "job-1", status: "discovered" })];
    const release = deferred<void>();
    mockBatch(
      {
        action: "skip",
        requested: 1,
        succeeded: 1,
        failed: 0,
        results: [
          {
            jobId: "job-1",
            ok: true,
            job: createJob({ id: "job-1", status: "skipped" }),
          },
        ],
      },
      release.promise,
    );

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs: vi.fn().mockResolvedValue(undefined),
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-1");
    });

    let running!: Promise<void>;
    await act(async () => {
      running = result.current.runJobAction("skip");
      // Let the POST resolve; the batch is still going.
      await Promise.resolve();
    });
    await waitFor(() => expect(startJobActionBatch).toHaveBeenCalled());
    expect(result.current.jobActionInFlight).toBe("skip");

    await act(async () => {
      release.resolve();
      await running;
    });
    expect(result.current.jobActionInFlight).toBeNull();
  });

  it("reconciles failures with selection changes made during in-flight action", async () => {
    const activeJobs = [
      createJob({ id: "job-1", status: "discovered" }),
      createJob({ id: "job-2", status: "discovered" }),
      createJob({ id: "job-3", status: "discovered" }),
    ];
    const loadJobs = vi.fn().mockResolvedValue(undefined);
    const release = deferred<void>();
    mockBatch(
      {
        action: "skip",
        requested: 2,
        succeeded: 1,
        failed: 1,
        results: [
          {
            jobId: "job-1",
            ok: true,
            job: createJob({ id: "job-1", status: "skipped" }),
          },
          {
            jobId: "job-2",
            ok: false,
            error: { code: "INVALID_REQUEST", message: "bad status" },
          },
        ],
      },
      release.promise,
    );

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-1");
      result.current.toggleSelectJob("job-2");
    });

    let runPromise: Promise<void>;
    await act(async () => {
      runPromise = result.current.runJobAction("skip");
    });

    expect(toast.loading).toHaveBeenCalled();
    const firstLoadingCall = vi.mocked(toast.loading).mock.calls[0];
    expect(firstLoadingCall[1]).not.toHaveProperty("cancel");

    act(() => {
      result.current.toggleSelectJob("job-2");
      result.current.toggleSelectJob("job-3");
    });

    await act(async () => {
      release.resolve();
      await runPromise;
    });

    await waitFor(() => {
      expect(Array.from(result.current.selectedJobIds)).toEqual(["job-3"]);
    });
    expect(toast.dismiss).toHaveBeenCalled();
  });

  it("sends only the LinkedIn subset of a mixed selection to fetch_live_status", async () => {
    const activeJobs = [
      createJob({
        id: "job-li",
        status: "discovered",
        jobUrl: "https://www.linkedin.com/jobs/view/4441896971",
      }),
      createJob({
        id: "job-other",
        status: "discovered",
        jobUrl: "https://example.com/jobs/123456",
      }),
    ];
    const loadJobs = vi.fn().mockResolvedValue(undefined);
    mockBatch({
      action: "fetch_live_status",
      requested: 1,
      succeeded: 1,
      failed: 0,
      results: [
        {
          jobId: "job-li",
          ok: true,
          job: createJob({ id: "job-li", status: "discovered" }),
        },
      ],
    });

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-li");
      result.current.toggleSelectJob("job-other");
    });

    await act(async () => {
      await result.current.runFetchLiveStatusAction();
    });

    // The non-LinkedIn row is skipped, not sent to fail server-side.
    expect(startJobActionBatch).toHaveBeenCalledWith({
      action: "fetch_live_status",
      jobIds: ["job-li"],
    });
  });

  it("sends the tailored AND failed rows of a mixed selection, never the live one", async () => {
    const activeJobs = [
      createJob({ id: "job-ready", status: "ready" }),
      createJob({ id: "job-running", status: "processing" }),
      createJob({
        id: "job-failed",
        status: "processing",
        tailoringFailureReason: "tectonic exited 1",
      }),
    ];
    const loadJobs = vi.fn().mockResolvedValue(undefined);
    mockBatch({
      action: "retailor",
      requested: 2,
      succeeded: 2,
      failed: 0,
      results: [
        {
          jobId: "job-ready",
          ok: true,
          job: createJob({ id: "job-ready", status: "processing" }),
        },
        {
          jobId: "job-failed",
          ok: true,
          job: createJob({ id: "job-failed", status: "processing" }),
        },
      ],
    });

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "tailoring",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-ready");
      result.current.toggleSelectJob("job-running");
      result.current.toggleSelectJob("job-failed");
    });

    // The count the confirm dialog quotes is the subset, not the selection —
    // a dialog promising 3 jobs' worth of spend while firing 2 is a lie.
    expect(result.current.retailorableCount).toBe(2);
    expect(result.current.canRetailorSelected).toBe(true);

    await act(async () => {
      await result.current.runRetailorAction();
    });

    // The failed row is retried in the same press; the live one is dropped,
    // because a detached tailor is mid-write on it.
    expect(startJobActionBatch).toHaveBeenCalledWith({
      action: "retailor",
      jobIds: ["job-ready", "job-failed"],
    });
  });

  // Pins the OFFER, not the dispatch mechanism: an all-ineligible selection
  // must expose no button and spend nothing. It deliberately claims no more
  // than that — either early return alone would produce it: the dispatcher's
  // own empty check returns first, and runStreamingAction's would too if it
  // were reached, so no assertion here can tell them apart. The subset RULE is
  // pinned by the mixed-selection test above, which
  // is mutation-checked: point the dispatcher at the full selection and that
  // one fails.
  it("dispatches nothing and offers nothing when no selected row is tailored", async () => {
    // A LIVE tailor — the only thing Generate refuses on this tab.
    const activeJobs = [createJob({ id: "job-x", status: "processing" })];
    const loadJobs = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "tailoring",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-x");
    });

    expect(result.current.canRetailorSelected).toBe(false);
    expect(result.current.retailorableCount).toBe(0);

    await act(async () => {
      await result.current.runRetailorAction();
    });

    expect(startJobActionBatch).not.toHaveBeenCalled();
  });

  it("runs rescore and reports success copy", async () => {
    const activeJobs = [
      createJob({ id: "job-1", status: "ready" }),
      createJob({ id: "job-2", status: "ready" }),
    ];
    const loadJobs = vi.fn().mockResolvedValue(undefined);
    mockBatch({
      action: "rescore",
      requested: 2,
      succeeded: 2,
      failed: 0,
      results: [
        {
          jobId: "job-1",
          ok: true,
          job: createJob({ id: "job-1", status: "ready" }),
        },
        {
          jobId: "job-2",
          ok: true,
          job: createJob({ id: "job-2", status: "ready" }),
        },
      ],
    });

    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "tailoring",
        loadJobs,
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );

    act(() => {
      result.current.toggleSelectJob("job-1");
      result.current.toggleSelectJob("job-2");
    });

    await act(async () => {
      await result.current.runJobAction("rescore");
    });

    expect(startJobActionBatch).toHaveBeenCalledWith({
      action: "rescore",
      jobIds: ["job-1", "job-2"],
    });
    expect(toast.success).toHaveBeenCalledWith("2 matches recalculated");
  });
});

describe("runTailorAction and the duplicate-application guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(toast.loading).mockReturnValue("job-progress-toast");
  });

  const activeJobs = [
    createJob({ id: "job-1", employer: "Acme", status: "discovered" }),
    createJob({ id: "job-2", employer: "Globex", status: "discovered" }),
  ];

  const setup = (confirmTailor: ConfirmTailor = identityGuard) =>
    renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs: vi.fn().mockResolvedValue(undefined),
        maxBulkActionJobs: 100,
        confirmTailor,
      }),
    );

  const selectBoth = (result: {
    current: { toggleSelectJob: (id: string) => void };
  }) => {
    act(() => {
      result.current.toggleSelectJob("job-1");
      result.current.toggleSelectJob("job-2");
    });
  };

  it("hands the guard the selected job objects, not just ids", async () => {
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    const confirmTailor = vi.fn().mockResolvedValue(["job-1", "job-2"]);
    const { result } = setup(confirmTailor);
    selectBoth(result);

    await act(async () => {
      await result.current.runTailorAction();
    });

    expect(confirmTailor).toHaveBeenCalledTimes(1);
    expect(confirmTailor.mock.calls[0][0]).toEqual([
      expect.objectContaining({ id: "job-1", employer: "Acme" }),
      expect.objectContaining({ id: "job-2", employer: "Globex" }),
    ]);
  });

  it("dispatches only the ids the guard approved", async () => {
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    const { result } = setup(vi.fn().mockResolvedValue(["job-2"]));
    selectBoth(result);

    await act(async () => {
      await result.current.runTailorAction();
    });

    await waitFor(() =>
      expect(startJobActionBatch).toHaveBeenCalledWith({
        action: "move_to_ready",
        jobIds: ["job-2"],
      }),
    );
  });

  it("dispatches nothing when the guard cancels", async () => {
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    const { result } = setup(vi.fn().mockResolvedValue(null));
    selectBoth(result);

    await act(async () => {
      await result.current.runTailorAction();
    });

    expect(startJobActionBatch).not.toHaveBeenCalled();
  });

  it("dispatches nothing when the guard approves an empty set", async () => {
    // "Tailor the other N" on an all-conflicting selection would otherwise
    // POST a batch of zero jobs.
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    const { result } = setup(vi.fn().mockResolvedValue([]));
    selectBoth(result);

    await act(async () => {
      await result.current.runTailorAction();
    });

    expect(startJobActionBatch).not.toHaveBeenCalled();
  });

  it("dispatches the whole selection when the guard approves it all", async () => {
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    const { result } = setup();
    selectBoth(result);

    await act(async () => {
      await result.current.runTailorAction();
    });

    await waitFor(() =>
      expect(startJobActionBatch).toHaveBeenCalledWith({
        action: "move_to_ready",
        jobIds: ["job-1", "job-2"],
      }),
    );
  });

  it("locks the whole action bar while the guard is deciding", async () => {
    // Not just the Tailor button: Delete/Skip/Close all key off the same flag,
    // and any of them landing during the round trip acts on rows a tailor is
    // about to claim.
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    let releaseGuard!: (ids: string[]) => void;
    const { result } = setup(
      () =>
        new Promise<string[]>((resolve) => {
          releaseGuard = resolve;
        }),
    );
    selectBoth(result);

    expect(result.current.jobActionInFlight).toBeNull();

    await act(async () => {
      void result.current.runTailorAction();
      await Promise.resolve();
    });

    expect(result.current.jobActionInFlight).toBe("move_to_ready");

    await act(async () => {
      releaseGuard(["job-1", "job-2"]);
    });

    await waitFor(() => expect(result.current.jobActionInFlight).toBeNull());
  });

  it("releases the bar when the guard cancels", async () => {
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    const { result } = setup(vi.fn().mockResolvedValue(null));
    selectBoth(result);

    await act(async () => {
      await result.current.runTailorAction();
    });

    expect(result.current.jobActionInFlight).toBeNull();
  });

  it("cannot dispatch twice from two presses across the guard's round trip", async () => {
    // The Tailor button's disabled state comes from `jobActionInFlight`, which
    // runStreamingAction only sets AFTER the guard resolves — so without a
    // synchronous latch the button is live for a whole round trip and a second
    // press starts a second batch on the same rows.
    mockBatch({ results: [], updated: 0 } as unknown as JobActionResponse);
    let releaseGuard!: (ids: string[]) => void;
    const confirmTailor = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          releaseGuard = resolve;
        }),
    );
    const { result } = setup(confirmTailor);
    selectBoth(result);

    await act(async () => {
      void result.current.runTailorAction();
      void result.current.runTailorAction();
      await Promise.resolve();
      releaseGuard(["job-1", "job-2"]);
    });

    expect(confirmTailor).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(startJobActionBatch).toHaveBeenCalledTimes(1));
  });
});

describe("hiding the progress toast", () => {
  let emitBatches: () => void;

  beforeEach(() => {
    vi.clearAllMocks();
    resetJobActionProgressVisibilityForTests();
    vi.mocked(toast.loading).mockReturnValue("job-progress-toast");
    vi.mocked(subscribeToJobActionBatches).mockImplementation((listener) => {
      emitBatches = listener;
      return () => {};
    });
  });

  afterEach(() => {
    vi.mocked(subscribeToJobActionBatches).mockImplementation(() => () => {});
    vi.mocked(getJobActionBatchSnapshots).mockReturnValue([]);
  });

  const progressAt = (completed: number) =>
    vi.mocked(getJobActionBatchSnapshots).mockReturnValue([
      {
        batchId: "batch-1",
        action: "skip",
        status: "running",
        requested: 3,
        completed,
        succeeded: completed,
        failed: 0,
        startedAt: "2026-08-27T00:00:00.000Z",
        finishedAt: null,
        failedJobIds: [],
        firstFailureMessage: null,
      },
    ]);

  const startRunning = async () => {
    const activeJobs = ["job-1", "job-2", "job-3"].map((id) =>
      createJob({ id, status: "discovered" }),
    );
    const release = deferred<void>();
    mockBatch(
      {
        action: "skip",
        requested: 3,
        succeeded: 3,
        failed: 0,
        results: activeJobs.map((job) => ({
          jobId: job.id,
          ok: true as const,
          job: createJob({ id: job.id, status: "skipped" }),
        })),
      },
      release.promise,
    );
    const { result } = renderHook(() =>
      useJobSelectionActions({
        activeJobs,
        activeTab: "inbox",
        loadJobs: vi.fn().mockResolvedValue(undefined),
        maxBulkActionJobs: 100,
        confirmTailor: identityGuard,
      }),
    );
    act(() => {
      for (const job of activeJobs) result.current.toggleSelectJob(job.id);
    });
    let running!: Promise<void>;
    await act(async () => {
      running = result.current.runJobAction("skip");
    });
    await waitFor(() => expect(watchJobActionBatch).toHaveBeenCalled());
    const finish = async () => {
      await act(async () => {
        release.resolve();
        await running;
      });
    };
    return { finish };
  };

  const lastLoadingOptions = () =>
    vi.mocked(toast.loading).mock.calls.at(-1)?.[1] as {
      id?: string | number;
      action?: { label: string; onClick: (event: unknown) => void };
    };

  it("offers Hide once the batch has an id", async () => {
    const { finish } = await startRunning();
    expect(lastLoadingOptions().action?.label).toBe("Hide");
    await finish();
  });

  it("stops repainting a hidden batch and dismisses its toast", async () => {
    const { finish } = await startRunning();
    act(() => {
      lastLoadingOptions().action?.onClick({});
    });
    expect(isJobActionProgressHidden("batch-1")).toBe(true);
    expect(toast.dismiss).toHaveBeenCalledWith("job-progress-toast");
    vi.mocked(toast.loading).mockClear();

    progressAt(2);
    act(() => emitBatches());
    expect(toast.loading).not.toHaveBeenCalled();
    await finish();
  });

  it("raises a fresh toast when the batch is shown again", async () => {
    const { finish } = await startRunning();
    act(() => {
      lastLoadingOptions().action?.onClick({});
    });
    expect(isJobActionProgressHidden("batch-1")).toBe(true);
    progressAt(2);
    act(() => emitBatches());
    vi.mocked(toast.loading).mockClear();

    act(() => showJobActionProgress("batch-1"));
    expect(toast.loading).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.loading).mock.calls[0][0]).toBe(
      "2/3 Skipping selected jobs...",
    );
    expect(lastLoadingOptions()).not.toHaveProperty("id");
    await finish();
  });
});
