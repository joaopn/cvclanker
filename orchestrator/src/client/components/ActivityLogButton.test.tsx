import {
  hideJobActionProgress,
  isJobActionProgressHidden,
  resetJobActionProgressVisibilityForTests,
} from "@client/lib/job-action-progress-visibility";
import type { JobActionBatchSnapshot } from "@shared/types";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const snapshotsMock = vi.fn<() => JobActionBatchSnapshot[]>();
let notifyBatches: () => void = () => {};

vi.mock("@client/lib/job-action-batches", () => ({
  getJobActionBatchSnapshots: () => snapshotsMock(),
  subscribeToJobActionBatches: (listener: () => void) => {
    notifyBatches = listener;
    return () => {};
  },
}));

import { ActivityLogButton } from "./ActivityLogButton";

const batch = (
  overrides: Partial<JobActionBatchSnapshot> = {},
): JobActionBatchSnapshot => ({
  batchId: "b1",
  action: "fetch_live_status",
  status: "running",
  requested: 139,
  completed: 86,
  succeeded: 80,
  failed: 6,
  startedAt: "2026-11-30T00:00:00.000Z",
  finishedAt: null,
  failedJobIds: [],
  firstFailureMessage: null,
  ...overrides,
});

const openSheet = () => {
  fireEvent.click(screen.getByRole("button", { name: "Activity log" }));
};

beforeEach(() => {
  resetJobActionProgressVisibilityForTests();
  snapshotsMock.mockReset();
  snapshotsMock.mockReturnValue([]);
  notifyBatches = () => {};
});

describe("ActivityLogButton running batches", () => {
  it("lists a running bulk action with its label and progress count", () => {
    snapshotsMock.mockReturnValue([batch()]);
    render(<ActivityLogButton />);
    openSheet();

    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.getByText("Checking LinkedIn status...")).toBeInTheDocument();
    expect(screen.getByText("86/139")).toBeInTheDocument();
  });

  it("brings a hidden progress box back and closes the sheet when its row is clicked", async () => {
    snapshotsMock.mockReturnValue([batch()]);
    hideJobActionProgress("b1");
    render(<ActivityLogButton />);
    openSheet();

    fireEvent.click(
      screen.getByRole("button", { name: /Checking LinkedIn status/ }),
    );

    expect(isJobActionProgressHidden("b1")).toBe(false);
    await waitFor(() => {
      expect(screen.queryByText("Running")).not.toBeInTheDocument();
    });
    expect(
      screen.queryByText("Checking LinkedIn status..."),
    ).not.toBeInTheDocument();
  });

  it("drops the Running section once the batch is no longer running", () => {
    snapshotsMock.mockReturnValue([batch()]);
    render(<ActivityLogButton />);
    openSheet();
    expect(screen.getByText("Running")).toBeInTheDocument();

    snapshotsMock.mockReturnValue([
      batch({
        status: "completed",
        completed: 139,
        finishedAt: "2026-11-30T00:05:00.000Z",
      }),
    ]);
    act(() => notifyBatches());

    expect(screen.queryByText("Running")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Checking LinkedIn status..."),
    ).not.toBeInTheDocument();
  });

  it("shows no Running section when nothing runs", () => {
    snapshotsMock.mockReturnValue([
      batch({ status: "completed", finishedAt: "2026-11-30T00:05:00.000Z" }),
    ]);
    render(<ActivityLogButton />);
    openSheet();

    expect(screen.getByText(/No activity yet/)).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });
});
