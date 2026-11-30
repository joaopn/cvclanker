import type { JobAction } from "@shared/types.js";

export const jobActionLabel: Record<JobAction, string> = {
  move_to_ready: "Tailoring selected jobs...",
  skip: "Skipping selected jobs...",
  rescore: "Calculating match scores...",
  clear_score: "Clearing match scores...",
  rescrape: "Re-fetching from URL...",
  move_to_backlog: "Moving to Backlog...",
  move_to_stale: "Moving to Stale...",
  move_to_inbox: "Moving to Inbox...",
  mark_closed: "Closing applications...",
  mark_duplicated: "Marking duplicates...",
  reopen: "Reopening...",
  fetch_live_status: "Checking LinkedIn status...",
  delete: "Deleting jobs...",
  retailor: "Re-tailoring selected jobs...",
  close_stale: "Closing selected jobs...",
};
