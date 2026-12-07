// @vitest-environment node
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, stopServer } from "./test-utils";

describe("POST /api/jobs/actions — 5g action variants", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  beforeEach(async () => {
    ({ server, baseUrl, closeDb, tempDir } = await startServer());
  });

  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });

  async function seedJob(overrides: {
    id: string;
    status: string;
    outcome?: string | null;
    closedAt?: number | null;
    jobUrl?: string;
    tailoringFailureReason?: string | null;
    liveEasyApply?: boolean | null;
    appliedAt?: string | null;
  }) {
    const { db, schema } = await import("@server/db/index");
    await db.insert(schema.jobs).values({
      id: overrides.id,
      source: "linkedin",
      title: "Backend Engineer",
      employer: "Acme",
      jobUrl: overrides.jobUrl ?? `https://example.com/${overrides.id}`,
      status: overrides.status as
        | "discovered"
        | "selected"
        | "processing"
        | "ready"
        | "applied"
        | "in_progress"
        | "backlog"
        | "stale"
        | "skipped"
        | "closed",
      outcome: (overrides.outcome ?? null) as
        | "rejected"
        | "withdrawn"
        | "ghosted"
        | "other"
        | null,
      closedAt: overrides.closedAt ?? null,
      tailoringFailureReason: overrides.tailoringFailureReason ?? null,
      liveEasyApply: overrides.liveEasyApply ?? null,
      appliedAt: overrides.appliedAt ?? null,
    });
  }

  async function postAction(body: unknown) {
    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  it("move_to_backlog accepts discovered + stale", async () => {
    await seedJob({ id: "job-5a", status: "discovered" });
    await seedJob({ id: "job-5b", status: "stale" });

    const { body } = await postAction({
      action: "move_to_backlog",
      jobIds: ["job-5a", "job-5b"],
    });

    expect(body.data.succeeded).toBe(2);
    for (const result of body.data.results) {
      expect(result.job.status).toBe("backlog");
    }
  });

  it("mark_closed sets status, outcome, closedAt", async () => {
    await seedJob({ id: "job-6", status: "applied" });

    const { body } = await postAction({
      action: "mark_closed",
      jobIds: ["job-6"],
      options: { outcome: "rejected" },
    });

    expect(body.data.results[0].job.status).toBe("closed");
    expect(body.data.results[0].job.outcome).toBe("rejected");
    expect(body.data.results[0].job.closedAt).toBeGreaterThan(0);
  });

  it("mark_closed rejects without an outcome", async () => {
    await seedJob({ id: "job-7", status: "applied" });

    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "mark_closed",
        jobIds: ["job-7"],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("mark_closed rejects pre-applied statuses", async () => {
    await seedJob({ id: "job-8", status: "ready" });

    const { body } = await postAction({
      action: "mark_closed",
      jobIds: ["job-8"],
      options: { outcome: "withdrawn" },
    });

    expect(body.data.failed).toBe(1);
  });

  it("mark_duplicated closes active rows with the duplicated outcome", async () => {
    await seedJob({ id: "job-dup-1", status: "discovered" });
    await seedJob({ id: "job-dup-2", status: "ready" });

    const { body } = await postAction({
      action: "mark_duplicated",
      jobIds: ["job-dup-1", "job-dup-2"],
    });

    expect(body.data.succeeded).toBe(2);
    for (const result of body.data.results) {
      expect(result.job.status).toBe("closed");
      expect(result.job.outcome).toBe("duplicated");
      expect(result.job.closedAt).toBeGreaterThan(0);
    }
  });

  it("mark_duplicated rejects terminal statuses", async () => {
    await seedJob({ id: "job-dup-3", status: "closed", outcome: "rejected" });

    const { body } = await postAction({
      action: "mark_duplicated",
      jobIds: ["job-dup-3"],
    });

    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].error.code).toBe("INVALID_REQUEST");
  });

  it("reopen rotates skipped/closed back to the inbox and clears outcome", async () => {
    await seedJob({
      id: "job-9a",
      status: "closed",
      outcome: "rejected",
      closedAt: 1700000000,
    });
    await seedJob({ id: "job-9b", status: "skipped" });

    const { body } = await postAction({
      action: "reopen",
      jobIds: ["job-9a", "job-9b"],
    });

    expect(body.data.succeeded).toBe(2);
    for (const result of body.data.results) {
      expect(result.job.status).toBe("discovered");
      expect(result.job.outcome).toBeNull();
      expect(result.job.closedAt).toBeNull();
    }
  });

  it("skip is allowed from stale and backlog (not just discovered/ready)", async () => {
    await seedJob({ id: "job-10a", status: "stale" });
    await seedJob({ id: "job-10b", status: "backlog" });

    const { body } = await postAction({
      action: "skip",
      jobIds: ["job-10a", "job-10b"],
    });

    expect(body.data.succeeded).toBe(2);
    for (const result of body.data.results) {
      expect(result.job.status).toBe("skipped");
    }
  });

  it("move_to_stale accepts discovered + backlog", async () => {
    await seedJob({ id: "stale-1", status: "discovered" });
    await seedJob({ id: "stale-3", status: "backlog" });

    const { body } = await postAction({
      action: "move_to_stale",
      jobIds: ["stale-1", "stale-3"],
    });

    expect(body.data.succeeded).toBe(2);
    for (const result of body.data.results) {
      expect(result.job.status).toBe("stale");
    }
  });

  it("move_to_stale rejects from non-source statuses", async () => {
    await seedJob({ id: "stale-4", status: "applied" });

    const { body } = await postAction({
      action: "move_to_stale",
      jobIds: ["stale-4"],
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].error.code).toBe("INVALID_REQUEST");
  });

  it("close_stale ghosts a stale row that was applied to and skips the rest", async () => {
    await seedJob({
      id: "close-stale-applied",
      status: "stale",
      appliedAt: "2026-04-02T00:00:00.000Z",
    });
    await seedJob({
      id: "close-stale-shelf",
      status: "stale",
      outcome: "other",
      closedAt: 1700000000,
    });

    const { body } = await postAction({
      action: "close_stale",
      jobIds: ["close-stale-applied", "close-stale-shelf"],
    });

    expect(body.data.succeeded).toBe(2);
    const [applied, shelf] = body.data.results;
    expect(applied.job.status).toBe("closed");
    expect(applied.job.outcome).toBe("ghosted");
    expect(typeof applied.job.closedAt).toBe("number");
    expect(applied.job.appliedAt).toBe("2026-04-02T00:00:00.000Z");
    expect(shelf.job.status).toBe("skipped");
    expect(shelf.job.outcome).toBeNull();
    expect(shelf.job.closedAt).toBeNull();
  });

  it("close_stale rejects rows that are not stale", async () => {
    await seedJob({
      id: "close-stale-live",
      status: "applied",
      appliedAt: "2026-04-02T00:00:00.000Z",
    });
    await seedJob({ id: "close-stale-backlog", status: "backlog" });

    const { body } = await postAction({
      action: "close_stale",
      jobIds: ["close-stale-live", "close-stale-backlog"],
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(2);
    for (const result of body.data.results) {
      expect(result.error.code).toBe("INVALID_REQUEST");
    }
  });

  it("move_to_inbox promotes a stale row to discovered", async () => {
    await seedJob({ id: "stale-5", status: "stale" });

    const { body } = await postAction({
      action: "move_to_inbox",
      jobIds: ["stale-5"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.results[0].job.status).toBe("discovered");
  });

  it("move_to_inbox rejects from non-stale statuses", async () => {
    await seedJob({ id: "stale-6", status: "backlog" });

    const { body } = await postAction({
      action: "move_to_inbox",
      jobIds: ["stale-6"],
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(1);
  });

  it("skip is allowed from stale", async () => {
    await seedJob({ id: "stale-7", status: "stale" });

    const { body } = await postAction({
      action: "skip",
      jobIds: ["stale-7"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.results[0].job.status).toBe("skipped");
  });

  it("sweep-stale moves matching rows and reports per-source breakdown", async () => {
    const { db, schema } = await import("@server/db/index");
    const { sql } = await import("drizzle-orm");
    // Old rows that should be swept.
    await seedJob({ id: "sweep-old-discovered", status: "discovered" });
    await seedJob({ id: "sweep-old-backlog", status: "backlog" });
    // Fresh row that should NOT be swept.
    await seedJob({ id: "sweep-fresh", status: "discovered" });
    // Ready row should never be swept regardless of age.
    await seedJob({ id: "sweep-ready-old", status: "ready" });

    await db
      .update(schema.jobs)
      .set({ discoveredAt: sql`datetime('now', '-30 days')` })
      .where(
        sql`${schema.jobs.id} IN ('sweep-old-discovered', 'sweep-old-backlog', 'sweep-ready-old')`,
      );

    const res = await fetch(`${baseUrl}/api/jobs/sweep-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thresholdDays: 14 }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: {
        moved: number;
        breakdown: { discovered: number; backlog: number };
      };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.moved).toBe(2);
    expect(payload.data.breakdown).toEqual({
      discovered: 1,
      backlog: 1,
    });

    // Verify the actual table state.
    const rows = await db
      .select({ id: schema.jobs.id, status: schema.jobs.status })
      .from(schema.jobs);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId["sweep-old-discovered"]).toBe("stale");
    expect(byId["sweep-old-backlog"]).toBe("stale");
    expect(byId["sweep-fresh"]).toBe("discovered");
    expect(byId["sweep-ready-old"]).toBe("ready");
  });

  it("sweep-live-closed moves shelf rows whose posting closed, leaves everything else", async () => {
    const { db, schema } = await import("@server/db/index");
    const { sql } = await import("drizzle-orm");
    // Closed postings that should be swept.
    await seedJob({ id: "lc-discovered", status: "discovered" });
    await seedJob({ id: "lc-backlog", status: "backlog" });
    // Closed posting on an ACTIVE status — never swept.
    await seedJob({ id: "lc-applied", status: "applied" });
    // Open posting and a never-checked row — neither moves.
    await seedJob({ id: "lc-open", status: "discovered" });
    await seedJob({ id: "lc-unchecked", status: "discovered" });

    await db
      .update(schema.jobs)
      .set({ liveClosed: true })
      .where(
        sql`${schema.jobs.id} IN ('lc-discovered', 'lc-backlog', 'lc-applied')`,
      );
    await db
      .update(schema.jobs)
      .set({ liveClosed: false })
      .where(sql`${schema.jobs.id} = 'lc-open'`);

    const res = await fetch(`${baseUrl}/api/jobs/sweep-live-closed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: {
        moved: number;
        breakdown: Partial<Record<string, number>>;
      };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.moved).toBe(2);
    expect(payload.data.breakdown).toEqual({ discovered: 1, backlog: 1 });

    const rows = await db
      .select({ id: schema.jobs.id, status: schema.jobs.status })
      .from(schema.jobs);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId["lc-discovered"]).toBe("stale");
    expect(byId["lc-backlog"]).toBe("stale");
    expect(byId["lc-applied"]).toBe("applied");
    expect(byId["lc-open"]).toBe("discovered");
    expect(byId["lc-unchecked"]).toBe("discovered");
  });

  it("sweep-live-closed is a no-op on an empty match", async () => {
    await seedJob({ id: "lc-none", status: "discovered" });

    const res = await fetch(`${baseUrl}/api/jobs/sweep-live-closed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: { moved: number };
    };
    expect(payload.data.moved).toBe(0);
  });

  it("sweep-stale scope=tailoring sweeps aged ready rows only", async () => {
    const { db, schema } = await import("@server/db/index");
    const { sql } = await import("drizzle-orm");
    await seedJob({ id: "sweep-tailoring-ready", status: "ready" });
    // Live/Interviewing rows are out of every sweep scope, and a `processing`
    // row is a tailor in flight — neither may move.
    await seedJob({ id: "sweep-tailoring-applied", status: "applied" });
    await seedJob({ id: "sweep-tailoring-inprogress", status: "in_progress" });
    await seedJob({ id: "sweep-tailoring-processing", status: "processing" });
    // Shelf row must NOT be swept under the tailoring scope.
    await seedJob({ id: "sweep-tailoring-discovered", status: "discovered" });

    await db
      .update(schema.jobs)
      .set({ discoveredAt: sql`datetime('now', '-30 days')` })
      .where(
        sql`${schema.jobs.id} IN ('sweep-tailoring-ready', 'sweep-tailoring-applied', 'sweep-tailoring-inprogress', 'sweep-tailoring-processing', 'sweep-tailoring-discovered')`,
      );

    const res = await fetch(`${baseUrl}/api/jobs/sweep-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thresholdDays: 14, scope: "tailoring" }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: { moved: number; breakdown: Record<string, number> };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.moved).toBe(1);
    expect(payload.data.breakdown).toEqual({ ready: 1 });

    const rows = await db
      .select({ id: schema.jobs.id, status: schema.jobs.status })
      .from(schema.jobs);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId["sweep-tailoring-ready"]).toBe("stale");
    expect(byId["sweep-tailoring-applied"]).toBe("applied");
    expect(byId["sweep-tailoring-inprogress"]).toBe("in_progress");
    expect(byId["sweep-tailoring-processing"]).toBe("processing");
    expect(byId["sweep-tailoring-discovered"]).toBe("discovered");
  });

  it("sweep-stale scope=applied sweeps Live/Interviewing rows by application age", async () => {
    const { db, schema } = await import("@server/db/index");
    const { sql } = await import("drizzle-orm");
    await seedJob({ id: "sweep-applied-old", status: "applied" });
    await seedJob({ id: "sweep-applied-inprogress", status: "in_progress" });
    // Old posting, recent application: the application date decides.
    await seedJob({ id: "sweep-applied-recent", status: "applied" });
    // No stamp: falls back to the posting age.
    await seedJob({ id: "sweep-applied-unstamped", status: "applied" });
    // Other scopes' statuses stay put, even aged.
    await seedJob({ id: "sweep-applied-ready", status: "ready" });
    await seedJob({ id: "sweep-applied-discovered", status: "discovered" });

    await db
      .update(schema.jobs)
      .set({ discoveredAt: sql`datetime('now', '-30 days')` });
    await db
      .update(schema.jobs)
      .set({
        appliedAt: sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-20 days')`,
      })
      .where(
        sql`${schema.jobs.id} IN ('sweep-applied-old', 'sweep-applied-inprogress')`,
      );
    await db
      .update(schema.jobs)
      .set({
        appliedAt: sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')`,
      })
      .where(sql`${schema.jobs.id} = 'sweep-applied-recent'`);

    const res = await fetch(`${baseUrl}/api/jobs/sweep-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thresholdDays: 14, scope: "applied" }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: { moved: number; breakdown: Record<string, number> };
    };
    expect(payload.data.moved).toBe(3);
    expect(payload.data.breakdown).toEqual({ applied: 2, in_progress: 1 });

    const rows = await db
      .select({ id: schema.jobs.id, status: schema.jobs.status })
      .from(schema.jobs);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId["sweep-applied-old"]).toBe("stale");
    expect(byId["sweep-applied-inprogress"]).toBe("stale");
    expect(byId["sweep-applied-unstamped"]).toBe("stale");
    expect(byId["sweep-applied-recent"]).toBe("applied");
    expect(byId["sweep-applied-ready"]).toBe("ready");
    expect(byId["sweep-applied-discovered"]).toBe("discovered");
  });

  it("sweep-stale rejects the retired active scope", async () => {
    const res = await fetch(`${baseUrl}/api/jobs/sweep-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thresholdDays: 14, scope: "active" }),
    });
    expect(res.status).toBe(400);
  });

  it("sweep-stale prefers date_posted over discovered_at and handles Unix-ms strings", async () => {
    const { db, schema } = await import("@server/db/index");
    const { sql } = await import("drizzle-orm");
    // Old posting, fresh discovery (the typical repost-redeposit case) — SHOULD sweep.
    await seedJob({ id: "sweep-posted-old-iso", status: "discovered" });
    // Jobspy-style Unix-ms numeric string, old — SHOULD sweep.
    await seedJob({ id: "sweep-posted-old-msec", status: "discovered" });
    // Fresh date_posted but old discovered_at — should NOT sweep (date_posted wins).
    await seedJob({ id: "sweep-posted-fresh", status: "discovered" });

    await db
      .update(schema.jobs)
      .set({
        datePosted: sql`strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-30 days')`,
        discoveredAt: sql`datetime('now', '-2 days')`,
      })
      .where(sql`${schema.jobs.id} = 'sweep-posted-old-iso'`);

    // Unix-ms 30 days ago, stringified.
    const msecCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    await db
      .update(schema.jobs)
      .set({
        datePosted: String(msecCutoff),
        discoveredAt: sql`datetime('now', '-2 days')`,
      })
      .where(sql`${schema.jobs.id} = 'sweep-posted-old-msec'`);

    await db
      .update(schema.jobs)
      .set({
        datePosted: sql`strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-3 days')`,
        discoveredAt: sql`datetime('now', '-60 days')`,
      })
      .where(sql`${schema.jobs.id} = 'sweep-posted-fresh'`);

    const res = await fetch(`${baseUrl}/api/jobs/sweep-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thresholdDays: 14 }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: { moved: number };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.moved).toBe(2);

    const rows = await db
      .select({ id: schema.jobs.id, status: schema.jobs.status })
      .from(schema.jobs);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId["sweep-posted-old-iso"]).toBe("stale");
    expect(byId["sweep-posted-old-msec"]).toBe("stale");
    expect(byId["sweep-posted-fresh"]).toBe("discovered");
  });

  it("sweep-stale rejects invalid thresholdDays", async () => {
    const res = await fetch(`${baseUrl}/api/jobs/sweep-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thresholdDays: 0 }),
    });
    expect(res.status).toBe(400);
  });

  it("PATCH rejects with 422 when jobDescription exceeds maxJobDescriptionChars", async () => {
    await seedJob({ id: "job-jd", status: "discovered" });
    const oversized = "x".repeat(100_001);
    const res = await fetch(`${baseUrl}/api/jobs/job-jd`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobDescription: oversized }),
    });
    expect(res.status).toBe(422);
    const payload = (await res.json()) as {
      error: {
        code: string;
        details: { field: string; observed: number; max: number };
      };
    };
    expect(payload.error.code).toBe("UNPROCESSABLE_ENTITY");
    expect(payload.error.details.field).toBe("jobDescription");
    expect(payload.error.details.max).toBe(100_000);
  });

  it("PATCH rejects with 422 when coverLetterDraft exceeds maxCoverLetterChars", async () => {
    await seedJob({ id: "job-cl", status: "ready" });
    const oversized = "x".repeat(50_001);
    const res = await fetch(`${baseUrl}/api/jobs/job-cl`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coverLetterDraft: oversized }),
    });
    expect(res.status).toBe(422);
    const payload = (await res.json()) as {
      error: {
        code: string;
        details: { field: string; observed: number; max: number };
      };
    };
    expect(payload.error.code).toBe("UNPROCESSABLE_ENTITY");
    expect(payload.error.details.field).toBe("coverLetterDraft");
    expect(payload.error.details.max).toBe(50_000);
  });

  it("PATCH accepts great_fit and it survives the migrated DB's CHECK", async () => {
    await seedJob({ id: "job-great", status: "discovered" });
    const res = await fetch(`${baseUrl}/api/jobs/job-great`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ suitabilityCategory: "great_fit" }),
    });
    expect(res.status).toBe(200);

    const { db, schema } = await import("@server/db/index");
    const rows = await db
      .select({
        id: schema.jobs.id,
        suitabilityCategory: schema.jobs.suitabilityCategory,
      })
      .from(schema.jobs);
    const stored = rows.find((r) => r.id === "job-great");
    expect(stored?.suitabilityCategory).toBe("great_fit");
  });

  it("PATCH with no body answers like an empty JSON object", async () => {
    await seedJob({ id: "job-nobody", status: "discovered" });
    const empty = await fetch(`${baseUrl}/api/jobs/job-nobody`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(empty.status).toBe(200);
    const none = await fetch(`${baseUrl}/api/jobs/job-nobody`, {
      method: "PATCH",
    });
    expect(none.status).toBe(200);
  });

  it("GET /duplicates groups active-triage jobs by the board's posting id", async () => {
    // Grouping is on the board's own id, so the URLs carry it — one posting
    // seen under a country subdomain and bare. seedJob's default
    // example.com URL has no board identity and would form no group at all,
    // which is the point of the rule.
    await seedJob({
      id: "dups-a",
      status: "discovered",
      jobUrl: "https://www.linkedin.com/jobs/view/2000003915",
    });
    await seedJob({
      id: "dups-b",
      status: "ready",
      jobUrl: "https://uk.linkedin.com/jobs/view/data-engineer-2000003915",
    });
    // A terminal row with the same identity must NOT join the group.
    await seedJob({
      id: "dups-c",
      status: "closed",
      outcome: "rejected",
      jobUrl: "https://ie.linkedin.com/jobs/view/de-2000003915",
    });

    const res = await fetch(`${baseUrl}/api/jobs/duplicates`);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      data: { groups: Array<{ jobs: Array<{ id: string }> }> };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.groups).toHaveLength(1);
    expect(payload.data.groups[0].jobs.map((j) => j.id).sort()).toEqual([
      "dups-a",
      "dups-b",
    ]);
  });

  // Rescrape: only the two guard paths are unit-tested here. Both short-circuit
  // BEFORE fetchJobDraft (status check, then URL check), so no network/browser
  // is touched and this vi.mock-free harness stays hermetic. Do NOT add a
  // happy-path rescrape test here — a non-processing, http-URL job would run the
  // real fetchAndExtractJobContent → live network. The happy path is browser
  // smoke only.
  it("rescrape rejects a processing job before any fetch", async () => {
    await seedJob({ id: "rescrape-proc", status: "processing" });

    const { body } = await postAction({
      action: "rescrape",
      jobIds: ["rescrape-proc"],
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].error.code).toBe("INVALID_REQUEST");
  });

  it("rescrape rejects a non-http (manual://) URL before any fetch", async () => {
    await seedJob({
      id: "rescrape-manual",
      status: "discovered",
      jobUrl: "manual://11111111-1111-1111-1111-111111111111",
    });

    const { body } = await postAction({
      action: "rescrape",
      jobIds: ["rescrape-manual"],
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].error.code).toBe("INVALID_REQUEST");
  });

  it("fetch_live_status rejects a job with no LinkedIn posting id before any fetch", async () => {
    // seedJob's default URL is example.com — no LinkedIn id, so the arm
    // short-circuits on the id guard and never touches the fetch tiers.
    await seedJob({ id: "live-guard", status: "discovered" });

    const { body } = await postAction({
      action: "fetch_live_status",
      jobIds: ["live-guard"],
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].error.code).toBe("INVALID_REQUEST");
  });

  it("fetch_live_status stores the parsed live status off fixture HTML", async () => {
    // Hermetic happy path: test-utils factory-mocks the whole manualJob
    // module, so services/live-status resolves its fetch tiers against
    // vi.fn()s — no network, no browser.
    await seedJob({
      id: "live-ok",
      status: "discovered",
      jobUrl: "https://www.linkedin.com/jobs/view/4441896971",
      // Pre-stamped so the assertion below is about the check CLEARING a
      // stored verdict, not about a column that was already null.
      liveEasyApply: true,
    });
    const manualJob = await import("@server/services/manualJob");
    vi.mocked(manualJob.tryStaticFetch).mockResolvedValue({
      html: `<html><body>
        <h2 class="top-card-layout__title topcard__title">AI Developer</h2>
        <figure class="closed-job closed-job__flavor topcard__flavor-row">
          <figcaption class="closed-job__flavor--closed">No longer accepting applications</figcaption>
        </figure>
        <figcaption class="num-applicants__caption">Be among the first 25 applicants</figcaption>
      </body></html>`,
      finalUrl:
        "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4441896971",
    });

    const { body } = await postAction({
      action: "fetch_live_status",
      jobIds: ["live-ok"],
    });

    expect(body.data.succeeded).toBe(1);
    const job = body.data.results[0].job;
    expect(job.liveClosed).toBe(true);
    // The caption on a closed posting is LinkedIn's reset value — stored null.
    expect(job.liveApplicants).toBeNull();
    expect(job.liveStatusCheckedAt).toBeTruthy();
    // A closed posting renders no Apply button, so there is no Easy-Apply
    // verdict to store — false would claim an offsite posting never seen, and
    // the previously stored `true` must not survive the re-check.
    expect(job.liveEasyApply).toBeNull();
    // The check must not move the job or touch its score.
    expect(job.status).toBe("discovered");
  });

  it("fetch_live_status stores the Easy-Apply flag off an onsite posting", async () => {
    await seedJob({
      id: "live-easy",
      status: "discovered",
      jobUrl: "https://www.linkedin.com/jobs/view/4458701238",
    });
    const manualJob = await import("@server/services/manualJob");
    // Live-captured onsite CTA: `apply-button`, no data-modal. The Save
    // outlet shares the container and carries a data-modal of its own.
    vi.mocked(manualJob.tryStaticFetch).mockResolvedValue({
      html: `<html><body>
        <h2 class="top-card-layout__title topcard__title">AI Developer</h2>
        <div class="contextual-sign-in-modal"></div>
        <div class="top-card-layout__cta-container flex flex-wrap">
          <button class="apply-button apply-button--default top-card-layout__cta btn-md btn-primary" data-reference-id="idN64ZZ4Tp==">Apply</button>
          <button class="top-card-layout__cta btn-md btn-secondary sign-up-modal__outlet" data-modal="job-details-topcard-save-modal">Save</button>
        </div>
        <figcaption class="num-applicants__caption">20 applicants</figcaption>
      </body></html>`,
      finalUrl:
        "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4458701238",
    });

    const { body } = await postAction({
      action: "fetch_live_status",
      jobIds: ["live-easy"],
    });

    expect(body.data.succeeded).toBe(1);
    const job = body.data.results[0].job;
    expect(job.liveClosed).toBe(false);
    expect(job.liveEasyApply).toBe(true);
    expect(job.liveApplicants).toBe("20 applicants");
  });

  it("clear_score drops the stored suitability without moving the job", async () => {
    const { db, schema } = await import("@server/db/index");
    await seedJob({ id: "job-cs1", status: "discovered" });
    await seedJob({ id: "job-cs2", status: "backlog" });
    const { eq } = await import("drizzle-orm");
    for (const id of ["job-cs1", "job-cs2"]) {
      await db
        .update(schema.jobs)
        .set({ suitabilityCategory: "good_fit", suitabilityReason: "why" })
        .where(eq(schema.jobs.id, id));
    }

    const { body } = await postAction({
      action: "clear_score",
      jobIds: ["job-cs1", "job-cs2"],
    });

    expect(body.data.succeeded).toBe(2);
    for (const result of body.data.results) {
      expect(result.job.suitabilityCategory).toBeNull();
      // The reason has to go too, or the row reads as unscored while still
      // showing the old explanation.
      expect(result.job.suitabilityReason).toBeNull();
    }
    // The job keeps its status and its place in the list.
    expect(body.data.results[0].job.status).toBe("discovered");
    expect(body.data.results[1].job.status).toBe("backlog");
  });

  it("clear_score is a no-op on an already-unscored job, not an error", async () => {
    await seedJob({ id: "job-cs3", status: "discovered" });

    const { body } = await postAction({
      action: "clear_score",
      jobIds: ["job-cs3"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.results[0].job.suitabilityCategory).toBeNull();
  });

  it("clear_score refuses a job that is mid-tailor", async () => {
    await seedJob({ id: "job-cs4", status: "processing" });

    const { body } = await postAction({
      action: "clear_score",
      jobIds: ["job-cs4"],
    });

    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].ok).toBe(false);
    expect(body.data.results[0].error.message).toMatch(/not clearable/i);
  });

  it("delete removes the row outright, from any status", async () => {
    await seedJob({ id: "job-del-1", status: "discovered" });
    await seedJob({ id: "job-del-2", status: "applied" });

    const { body } = await postAction({
      action: "delete",
      jobIds: ["job-del-1", "job-del-2"],
    });

    expect(body.data.succeeded).toBe(2);
    const { db, schema } = await import("@server/db/index");
    const rows = await db.select({ id: schema.jobs.id }).from(schema.jobs);
    expect(rows).toHaveLength(0);
  });

  it("delete sweeps the rows hanging off the job", async () => {
    // PRAGMA foreign_keys is never enabled, so nothing cascades — if these are
    // not swept by hand they become unreachable rows no later delete can find.
    await seedJob({ id: "job-del-3", status: "discovered" });
    const { db, schema } = await import("@server/db/index");
    await db.insert(schema.jobNotes).values({
      id: "note-1",
      jobId: "job-del-3",
      title: "Note",
      content: "Body",
    });
    await db.insert(schema.jobChatThreads).values({
      id: "thread-1",
      jobId: "job-del-3",
    });
    await db.insert(schema.jobChatMessages).values({
      id: "msg-1",
      threadId: "thread-1",
      jobId: "job-del-3",
      role: "user",
      content: "hi",
    });
    await db.insert(schema.jobPdfs).values({
      jobId: "job-del-3",
      kind: "resume",
      data: Buffer.from("pdf"),
    });

    const { body } = await postAction({
      action: "delete",
      jobIds: ["job-del-3"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(await db.select().from(schema.jobNotes)).toHaveLength(0);
    expect(await db.select().from(schema.jobChatThreads)).toHaveLength(0);
    expect(await db.select().from(schema.jobChatMessages)).toHaveLength(0);
    expect(await db.select().from(schema.jobPdfs)).toHaveLength(0);
  });

  it("delete refuses a job that is actively being tailored", async () => {
    await seedJob({ id: "job-del-4", status: "processing" });

    const { body } = await postAction({
      action: "delete",
      jobIds: ["job-del-4"],
    });

    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].ok).toBe(false);
    expect(body.data.results[0].error.message).toMatch(/being tailored/i);
    const { db, schema } = await import("@server/db/index");
    expect(await db.select().from(schema.jobs)).toHaveLength(1);
  });

  it("delete accepts a FAILED tailor, which sits at the same status", async () => {
    await seedJob({
      id: "job-del-5",
      status: "processing",
      tailoringFailureReason: "tectonic exited 1",
    });

    const { body } = await postAction({
      action: "delete",
      jobIds: ["job-del-5"],
    });

    expect(body.data.succeeded).toBe(1);
  });

  it("retailor flips a tailored row to processing and schedules the tailor", async () => {
    await seedJob({ id: "job-rt-1", status: "ready" });

    const { body } = await postAction({
      action: "retailor",
      jobIds: ["job-rt-1"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.results[0].job.status).toBe("processing");
    // Cleared so the Tailoring tab reads the row as actively running rather
    // than as a previous failure.
    expect(body.data.results[0].job.tailoringFailureReason).toBeNull();

    // Pins BOTH halves of the options object. The key set is asserted
    // explicitly rather than via toHaveBeenCalledWith, whose toEqual semantics
    // ignore undefined-valued keys — a copy-pasted `force: options?.force`
    // would slip through that and plant the dead plumbing this guards against.
    // The origin proves the PLAIN handler's requestOrigin gate covers retailor
    // (gate it back out and this is null); the streaming twin is pinned
    // separately below, since that is the route the UI actually uses.
    const { processJob } = await import("@server/pipeline/index");
    const call = vi
      .mocked(processJob)
      .mock.calls.find(([id]) => id === "job-rt-1");
    expect(call).toBeDefined();
    expect(Object.keys(call?.[1] ?? {})).toEqual(["requestOrigin"]);
    expect(call?.[1]?.requestOrigin).toMatch(/^https?:\/\//);
  });

  it("retailor clears a stale failure reason on the row it re-runs", async () => {
    await seedJob({
      id: "job-rt-2",
      status: "ready",
      tailoringFailureReason: "tectonic exited 1",
    });

    const { body } = await postAction({
      action: "retailor",
      jobIds: ["job-rt-2"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.results[0].job.tailoringFailureReason).toBeNull();
  });

  // A FAILED tailor is not tailored, so Generate retries it in the same press.
  it("retailor retries a FAILED tailor, clearing its reason", async () => {
    await seedJob({
      id: "job-rt-failed",
      status: "processing",
      tailoringFailureReason: "tectonic exited 1",
    });

    const { body } = await postAction({
      action: "retailor",
      jobIds: ["job-rt-failed"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.results[0].job.status).toBe("processing");
    expect(body.data.results[0].job.tailoringFailureReason).toBeNull();

    const { processJob } = await import("@server/pipeline/index");
    expect(
      vi.mocked(processJob).mock.calls.some(([id]) => id === "job-rt-failed"),
    ).toBe(true);
  });

  // The one row Generate must never touch: a detached tailor is mid-write on
  // it, so re-entering would run two tailors against one row. This is also what
  // keeps a second press on an in-flight batch a no-op.
  it("retailor refuses a LIVE tailor and never schedules a second run", async () => {
    await seedJob({ id: "job-rt-live", status: "processing" });

    const { body } = await postAction({
      action: "retailor",
      jobIds: ["job-rt-live"],
    });

    expect(body.data.failed).toBe(1);
    expect(body.data.results[0].ok).toBe(false);
    expect(body.data.results[0].error.message).toMatch(
      /already being tailored/i,
    );

    const { processJob } = await import("@server/pipeline/index");
    expect(
      vi.mocked(processJob).mock.calls.some(([id]) => id === "job-rt-live"),
    ).toBe(false);
  });

  // Off-tab statuses stay refused: applied/in_progress/closed hold the PDF that
  // was actually sent, and the untailored shelves belong to move_to_ready.
  it("retailor refuses every status off the Tailoring tab", async () => {
    const cases: Array<{ id: string; status: string }> = [
      { id: "job-rt-3", status: "discovered" },
      { id: "job-rt-6", status: "applied" },
      { id: "job-rt-7", status: "in_progress" },
      { id: "job-rt-8", status: "closed" },
      { id: "job-rt-9", status: "backlog" },
      { id: "job-rt-10", status: "stale" },
    ];
    for (const c of cases) {
      await seedJob({ id: c.id, status: c.status });
    }

    const { body } = await postAction({
      action: "retailor",
      jobIds: cases.map((c) => c.id),
    });

    expect(body.data.succeeded).toBe(0);
    expect(body.data.failed).toBe(cases.length);
    expect(body.data.results[0].error.message).toMatch(/not re-tailorable/i);
    // The message must name the status, not the generic in-flight refusal —
    // those are different causes and a user reading the toast needs to know
    // which one they hit.
    expect(body.data.results[0].error.message).not.toMatch(
      /already being tailored/i,
    );

    const { db, schema } = await import("@server/db/index");
    const rows = await db.select().from(schema.jobs);
    for (const c of cases) {
      const row = rows.find((r) => r.id === c.id);
      expect(row?.status).toBe(c.status);
    }
  });

  it("delete reports a missing job without failing its siblings", async () => {
    await seedJob({ id: "job-del-6", status: "discovered" });

    const { body } = await postAction({
      action: "delete",
      jobIds: ["job-del-6", "job-does-not-exist"],
    });

    expect(body.data.succeeded).toBe(1);
    expect(body.data.failed).toBe(1);
  });

  // `failureForClient`: an API error message is toasted verbatim, so the
  // composed reason's detail block must not ride out on it.
  it("re-tailor returns the failure SUMMARY, never the detail block", async () => {
    await seedJob({ id: "job-rt-detail", status: "ready" });

    const { processJob } = await import("@server/pipeline/index");
    vi.mocked(processJob).mockResolvedValueOnce({
      success: false,
      error:
        'Tailoring failed: The model returned the list of changes in an unexpected shape.\n\nParsed value was a string.\npatchesJson (2554 chars) was:\n"[{...}]"',
    });

    const res = await fetch(`${baseUrl}/api/jobs/job-rt-detail/re-tailor`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const body = (await res.json()) as {
      error: { message: string };
    };

    expect(res.status).toBe(400);
    expect(body.error.message).toBe(
      "Tailoring failed: The model returned the list of changes in an unexpected shape.",
    );
    expect(body.error.message).not.toContain("patchesJson");
  });

  it("generate-pdf returns the summary alone when the compile log rides along", async () => {
    await seedJob({ id: "job-gp-detail", status: "ready" });

    const { generateFinalPdf } = await import("@server/pipeline/index");
    vi.mocked(generateFinalPdf).mockResolvedValueOnce({
      success: false,
      error:
        "LaTeX compile failed: tectonic exited with code 1.\n\n! Undefined control sequence.\nl.42 \\badmacro",
    });

    const res = await fetch(`${baseUrl}/api/jobs/job-gp-detail/generate-pdf`, {
      method: "POST",
    });
    const body = (await res.json()) as { error: { message: string } };

    expect(res.status).toBe(400);
    expect(body.error.message).toBe(
      "LaTeX compile failed: tectonic exited with code 1.",
    );
    expect(body.error.message).not.toContain("Undefined control sequence");
  });

  describe("rescore screening", () => {
    async function scorerMock() {
      const scorer = await import("@server/services/scorer");
      return vi.mocked(scorer.scoreJobSuitability);
    }

    it("goes straight to the scoring model by default", async () => {
      await seedJob({ id: "job-rs-1", status: "discovered" });
      const scoreJobSuitability = await scorerMock();
      scoreJobSuitability.mockResolvedValue({
        category: "good_fit",
        reason: "fine",
        model: "big-model",
        effort: null,
      });

      await postAction({ action: "rescore", jobIds: ["job-rs-1"] });

      // The whole point of the default: a manual rescore is the second opinion
      // on anything the screen removed, so it must not screen.
      expect(scoreJobSuitability).toHaveBeenCalledWith(
        expect.objectContaining({ id: "job-rs-1" }),
        expect.any(String),
        { prefilter: false },
      );
    });

    it("opts into the screen when the request asks for it", async () => {
      await seedJob({ id: "job-rs-2", status: "discovered" });
      const scoreJobSuitability = await scorerMock();
      scoreJobSuitability.mockResolvedValue({
        category: "bad_fit",
        reason: "screened out",
        model: "cheap-model",
        effort: null,
      });

      const { body } = await postAction({
        action: "rescore",
        jobIds: ["job-rs-2"],
        options: { prefilter: true },
      });

      expect(scoreJobSuitability).toHaveBeenCalledWith(
        expect.objectContaining({ id: "job-rs-2" }),
        expect.any(String),
        { prefilter: true },
      );
      // A screened rescore may write bad_fit, but it never moves the job —
      // auto-skip lives in the pipeline's scoring step alone.
      expect(body.data.results[0].job.status).toBe("discovered");
      expect(body.data.results[0].job.suitabilityCategory).toBe("bad_fit");
    });

    it("rejects a non-boolean prefilter", async () => {
      const res = await fetch(`${baseUrl}/api/jobs/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rescore",
          jobIds: ["job-rs-3"],
          options: { prefilter: "yes" },
        }),
      });
      expect(res.status).toBe(400);
    });
  });
});

describe("detached job action batches", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  beforeEach(async () => {
    ({ server, baseUrl, closeDb, tempDir } = await startServer());
    const { resetJobActionBatchesForTests } = await import(
      "@server/services/job-actions/batch-store"
    );
    resetJobActionBatchesForTests();
  });

  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });

  async function seedReadyJob(id: string) {
    const { db, schema } = await import("@server/db/index");
    await db.insert(schema.jobs).values({
      id,
      source: "linkedin",
      title: "Backend Engineer",
      employer: "Acme",
      jobUrl: `https://example.com/${id}`,
      status: "ready",
    });
  }

  async function startBatch(body: unknown): Promise<Response> {
    return fetch(`${baseUrl}/api/jobs/actions/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function waitForTerminal(batchId: string) {
    return vi.waitFor(async () => {
      const res = await fetch(`${baseUrl}/api/jobs/actions/batches`);
      const payload = await res.json();
      const batch = payload.data.batches.find(
        (entry: { batchId: string }) => entry.batchId === batchId,
      );
      expect(batch).toBeDefined();
      expect(batch.status).not.toBe("running");
      return batch;
    });
  }

  // The batch route is the successor to /actions/stream, and the gate that
  // route pins is per-handler: `requestOrigin` is threaded only for specific
  // action literals, in a block each handler carries separately, so reverting
  // one alone is silent. Same assertion, new handler.
  it("retailor over the batch route flips the row and threads the origin", async () => {
    await seedReadyJob("job-batch-rt");

    const res = await startBatch({
      action: "retailor",
      jobIds: ["job-batch-rt"],
    });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(typeof data.batchId).toBe("string");

    const batch = await waitForTerminal(data.batchId);
    expect(batch.status).toBe("completed");
    expect(batch.succeeded).toBe(1);

    const { db, schema } = await import("@server/db/index");
    const rows = await db.select().from(schema.jobs);
    expect(rows.find((r) => r.id === "job-batch-rt")?.status).toBe(
      "processing",
    );

    const { processJob } = await import("@server/pipeline/index");
    const call = vi
      .mocked(processJob)
      .mock.calls.find(([id]) => id === "job-batch-rt");
    expect(call).toBeDefined();
    expect(call?.[1]?.requestOrigin).toMatch(/^https?:\/\//);
  });

  it("answers with the batch id alone, carrying no results", async () => {
    await seedReadyJob("job-batch-fast");
    const res = await startBatch({
      action: "retailor",
      jobIds: ["job-batch-fast"],
    });
    const { data } = await res.json();
    // The response carries the id and nothing else — no results, no counters.
    expect(Object.keys(data)).toEqual(["batchId"]);
    await waitForTerminal(data.batchId);
  });

  it("still enforces the bulk cap synchronously, before any batch exists", async () => {
    const { setSetting } = await import("@server/repositories/settings");
    await setSetting("maxBulkActionJobs", "2");

    const res = await startBatch({
      action: "skip",
      jobIds: ["a", "b", "c"],
    });
    expect(res.status).toBe(400);

    const listRes = await fetch(`${baseUrl}/api/jobs/actions/batches`);
    const listed = await listRes.json();
    expect(listed.data.batches).toEqual([]);
  });

  it("reports a failed job on the batch without failing the batch", async () => {
    const res = await startBatch({
      action: "retailor",
      jobIds: ["job-does-not-exist"],
    });
    const { data } = await res.json();
    const batch = await waitForTerminal(data.batchId);

    expect(batch.status).toBe("completed");
    expect(batch.failed).toBe(1);
    expect(batch.failedJobIds).toEqual(["job-does-not-exist"]);
    expect(batch.firstFailureMessage).toBeTruthy();
  });

  // Nothing else pins this: deleting the conjunct is silent to types, tests
  // and biome, and the failure it re-opens is a phone's batch resuming spend
  // against a limit it had already hit.
  it("never clears the account-wide rate-limit latch while an LLM batch runs", async () => {
    const { consumeRateLimitRetry, isRateLimitStopped, resetRateLimitBudget } =
      await import("@server/services/llm/rate-limit-budget");
    const { resetJobActionBatchesForTests, startJobActionBatch } = await import(
      "@server/services/job-actions/batch-store"
    );

    const latch = () => {
      resetRateLimitBudget(0);
      consumeRateLimitRetry("session limit reached");
      expect(isRateLimitStopped()).toBe(true);
    };

    // With nothing running, a user-triggered LLM action IS a fresh attempt and
    // must clear a limit that has since reset.
    await seedReadyJob("job-latch-a");
    latch();
    const first = await startBatch({
      action: "rescore",
      jobIds: ["job-latch-a"],
    });
    await waitForTerminal((await first.json()).data.batchId);
    expect(isRateLimitStopped()).toBe(false);

    // Hold an LLM batch open. The latch is account-wide, so clearing it now
    // would send the running batch straight back into the same wall.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = startJobActionBatch({
      action: "rescore",
      jobIds: ["job-held"],
      concurrency: 1,
      runJob: async (jobId) => {
        await gate;
        return { jobId, ok: false, error: { code: "X", message: "x" } };
      },
    });

    try {
      latch();
      const second = await startBatch({
        action: "rescore",
        jobIds: ["job-latch-b"],
      });
      const secondId = (await second.json()).data.batchId;
      await waitForTerminal(secondId);
      expect(isRateLimitStopped()).toBe(true);
    } finally {
      release();
      await held.done;
      resetJobActionBatchesForTests();
    }
  });

  // A URL import infers each row through the LLM and scores what it creates,
  // so it hits the same account-wide limit a rescore would. Without this the
  // desktop's rescore unlatches a stop the phone's IMPORT just hit.
  it("never clears the rate-limit latch while a URL import runs", async () => {
    const { consumeRateLimitRetry, isRateLimitStopped, resetRateLimitBudget } =
      await import("@server/services/llm/rate-limit-budget");
    const { startUrlImportBatch, resetUrlImportBatchForTests } = await import(
      "@server/services/url-import/batch-store"
    );

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = startUrlImportBatch({
      urls: ["https://example.com/held"],
      concurrency: 1,
      importUrl: async (url) => {
        await gate;
        return {
          result: { ok: false, status: "failed", url, code: "X", message: "x" },
        };
      },
    });

    try {
      resetRateLimitBudget(0);
      consumeRateLimitRetry("session limit reached");
      expect(isRateLimitStopped()).toBe(true);

      await startBatch({ action: "rescore", jobIds: ["job-latch-import"] });
      expect(isRateLimitStopped()).toBe(true);
    } finally {
      release();
      await started?.done;
      resetUrlImportBatchForTests();
    }
  });

  it("streams progress for each job and exactly one terminal at the end", async () => {
    const { startJobActionBatch } = await import(
      "@server/services/job-actions/batch-store"
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batch = startJobActionBatch({
      action: "rescore",
      jobIds: ["sse-a", "sse-b"],
      concurrency: 1,
      runJob: async (jobId) => {
        await gate;
        return { jobId, ok: true, job: { id: jobId } } as never;
      },
    });

    const res = await fetch(`${baseUrl}/api/jobs/actions/batches/stream`);
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    // The snapshot lands first, before any work is released.
    while (reader && !text.includes('"snapshot"')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }

    release();
    await batch.done;
    while (reader && !text.includes('"terminal"')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader?.cancel();

    const types = [...text.matchAll(/"type":"(\w+)"/g)].map((m) => m[1]);
    expect(types).toEqual(["snapshot", "progress", "progress", "terminal"]);
  });

  it("cancel refuses an id with no running batch", async () => {
    const res = await fetch(`${baseUrl}/api/jobs/actions/batches/nope/cancel`, {
      method: "POST",
    });
    expect(res.status).toBe(404);
  });

  it("streams a snapshot of retained batches on connect", async () => {
    await seedReadyJob("job-batch-sse");
    const started = await startBatch({
      action: "retailor",
      jobIds: ["job-batch-sse"],
    });
    const { data } = await started.json();
    await waitForTerminal(data.batchId);

    const res = await fetch(`${baseUrl}/api/jobs/actions/batches/stream`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const reader = res.body?.getReader();
    let text = "";
    if (reader) {
      const decoder = new TextDecoder();
      while (!text.includes('"snapshot"')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      await reader.cancel();
    }
    expect(text).toContain('"snapshot"');
    expect(text).toContain(data.batchId);
  });
});

describe("GET /api/jobs — company in-flight hydration", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  beforeEach(async () => {
    ({ server, baseUrl, closeDb, tempDir } = await startServer());
  });

  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });

  async function seed(
    rows: Array<{ id: string; employer: string; status: string }>,
  ) {
    const { db, schema } = await import("@server/db/index");
    for (const row of rows) {
      await db.insert(schema.jobs).values({
        id: row.id,
        source: "linkedin",
        title: "Backend Engineer",
        employer: row.employer,
        jobUrl: `https://example.com/${row.id}`,
        status: row.status as "discovered",
        discoveredAt: new Date().toISOString(),
      });
    }
  }

  const listJobs = async (query = "") => {
    const res = await fetch(`${baseUrl}/api/jobs${query}`);
    const body = await res.json();
    const byId = new Map<string, number | undefined>();
    for (const job of body.data.jobs) {
      byId.set(job.id, job.companyInFlightCount);
    }
    return byId;
  };

  it("counts the employer's in-flight jobs on an untouched row", async () => {
    await seed([
      { id: "inbox", employer: "Acme", status: "discovered" },
      { id: "tailoring", employer: "Acme", status: "processing" },
      { id: "live", employer: "Acme", status: "applied" },
    ]);

    expect((await listJobs()).get("inbox")).toBe(2);
  });

  it("never counts the row itself", async () => {
    await seed([
      { id: "only", employer: "Acme", status: "applied" },
      { id: "elsewhere", employer: "Globex", status: "applied" },
    ]);

    const counts = await listJobs();
    expect(counts.get("only")).toBe(0);
    expect(counts.get("elsewhere")).toBe(0);
  });

  it("still flags two in-flight jobs at one employer, each about the other", async () => {
    await seed([
      { id: "a", employer: "Acme", status: "ready" },
      { id: "b", employer: "Acme", status: "in_progress" },
    ]);

    const counts = await listJobs();
    expect(counts.get("a")).toBe(1);
    expect(counts.get("b")).toBe(1);
  });

  it("ignores the shelves and the concluded statuses", async () => {
    await seed([
      { id: "inbox", employer: "Acme", status: "discovered" },
      { id: "shelved", employer: "Acme", status: "backlog" },
      { id: "gone", employer: "Acme", status: "skipped" },
      { id: "done", employer: "Acme", status: "closed" },
    ]);

    expect((await listJobs()).get("inbox")).toBe(0);
  });

  it("matches the employer exactly, ignoring case and surrounding space", async () => {
    await seed([
      { id: "inbox", employer: "acme labs", status: "discovered" },
      { id: "live", employer: "  Acme Labs ", status: "applied" },
      { id: "nearmiss", employer: "Acme Labs Ltd", status: "applied" },
    ]);

    // The Ltd row is a different company by this rule, deliberately.
    expect((await listJobs()).get("inbox")).toBe(1);
  });

  it("matches a NON-ASCII employer, which SQL lowercasing cannot", async () => {
    // SQLite's lower() is ASCII-only, so grouping the key in SQL made these
    // rows unmatchable for ever AND drove the in-flight row's own count
    // negative. Three of 347 employers on the dev DB were in this shape.
    // The UPPERCASE non-ASCII must sit on the IN-FLIGHT row: that is the side
    // a SQL `lower()` fold would fail to lowercase, so putting it on the inbox
    // row instead lets the bug through with the test green.
    await seed([
      {
        id: "inbox",
        employer: "österreichische post ag",
        status: "discovered",
      },
      { id: "live", employer: "Österreichische Post AG", status: "applied" },
    ]);

    const counts = await listJobs();
    expect(counts.get("inbox")).toBe(1);
    expect(counts.get("live")).toBe(0);
  });

  it("folds whitespace SQLite's trim() would not", async () => {
    // JS .trim() strips all Unicode whitespace; SQLite's one-arg trim() strips
    // U+0020 only.
    await seed([
      { id: "inbox", employer: "Acme", status: "discovered" },
      { id: "live", employer: "\u00a0Acme\t", status: "applied" },
    ]);

    expect((await listJobs()).get("inbox")).toBe(1);
  });

  it("never groups rows on a blank employer, and never goes negative", async () => {
    await seed([
      { id: "inbox", employer: "   ", status: "discovered" },
      { id: "live", employer: "", status: "applied" },
    ]);

    const counts = await listJobs();
    expect(counts.get("inbox")).toBe(0);
    // The in-flight row is in no bucket, so the self-exclusion must not take
    // it below zero — the field is documented as a count.
    expect(counts.get("live")).toBe(0);
  });

  it("annotates every row even when nothing is in flight anywhere", async () => {
    // Otherwise the same endpoint answers with the key present on one request
    // and absent on the next, depending on state elsewhere in the database.
    await seed([{ id: "inbox", employer: "Acme", status: "discovered" }]);

    // `has` cannot fail here — the helper sets a key for every returned row —
    // so read the raw payload to prove the FIELD is present, not the map entry.
    const res = await fetch(`${baseUrl}/api/jobs`);
    const body = await res.json();
    expect(body.data.jobs[0]).toHaveProperty("companyInFlightCount");
    expect(body.data.jobs[0].companyInFlightCount).toBe(0);
  });

  it("annotates a status-scoped request too", async () => {
    await seed([
      { id: "inbox", employer: "Acme", status: "discovered" },
      { id: "live", employer: "Acme", status: "applied" },
    ]);

    const counts = await listJobs("?status=discovered");
    expect(counts.size).toBe(1);
    // The candidate is OUTSIDE the requested scope — the count must not be
    // limited to the rows the request happens to return.
    expect(counts.get("inbox")).toBe(1);
  });
});
