import { SettingsSectionFrame } from "@client/pages/settings/components/SettingsSectionFrame";
import type { PipelineSettingsValues } from "@client/pages/settings/types";
import {
  MAX_LATEX_COMPILE_TIMEOUT_MS,
  MAX_LIVE_STATUS_REFRESH_LIMIT,
  MAX_LIVE_STATUS_REFRESH_MIN_AGE_HOURS,
  MAX_LLM_REQUEST_TIMEOUT_MS,
  MAX_POOL_CONCURRENCY,
  MIN_LATEX_COMPILE_TIMEOUT_MS,
  MIN_LLM_REQUEST_TIMEOUT_MS,
} from "@shared/settings-registry";
import type { UpdateSettingsInput } from "@shared/settings-schema.js";
import { MAX_TERM_STOP_MIN_MATCHES, TERM_STOP_WINDOW } from "@shared/term-stop";
import {
  SUITABILITY_CATEGORIES,
  SUITABILITY_CATEGORY_LABELS,
  SUITABILITY_CATEGORY_RANK,
  type SuitabilityCategory,
} from "@shared/types.js";
import type React from "react";
import { Controller, useFormContext } from "react-hook-form";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type PipelineSettingsSectionProps = {
  values: PipelineSettingsValues;
  isLoading: boolean;
  isSaving: boolean;
  layoutMode?: "accordion" | "panel";
};

const ONE_MB = 1024 * 1024;
const MAX_BYTE_CAP = 500 * ONE_MB;

type ByteFieldKey =
  | "maxCvUploadBytes"
  | "maxCoverLetterUploadBytes"
  | "maxExpandedLatexBytes";

type ByteField = {
  key: ByteFieldKey;
  label: string;
  description: string;
};

const BYTE_FIELDS: ByteField[] = [
  {
    key: "maxCvUploadBytes",
    label: "CV upload size (MB)",
    description:
      "Caps the multipart upload accepted by /api/cv and /api/cv/upload-template. A larger archive returns 422.",
  },
  {
    key: "maxCoverLetterUploadBytes",
    label: "Cover-letter upload size (MB)",
    description:
      "Caps the multipart upload accepted by /api/coverletter/upload-template.",
  },
  {
    key: "maxExpandedLatexBytes",
    label: "Expanded LaTeX size (MB)",
    description:
      "Caps the size of the flattened tex (after `\\input{}` resolution). Triggered before tectonic compile.",
  },
];

const bytesToMb = (bytes: number): number =>
  Math.round((bytes / ONE_MB) * 100) / 100;
const mbToBytes = (mb: number): number => Math.round(mb * ONE_MB);

// Mirrors the asyncPool hard clamp — a higher value would silently not
// apply, so the form refuses it upfront. See MAX_POOL_CONCURRENCY for why a
// ceiling exists at all (subprocess/browser blast containment, not tuning).
const MAX_CONCURRENCY = MAX_POOL_CONCURRENCY;

/** Sentinel for "no auto-skip": Radix Select rejects an empty item value. */
const AUTO_SKIP_OFF = "off";

// Worst-first, derived rather than hand-listed so a future tier can't go
// silently missing from the control. The TOP tier is dropped on purpose:
// auto-skipping your best matches is never what someone means.
const AUTO_SKIP_CATEGORIES: SuitabilityCategory[] = [...SUITABILITY_CATEGORIES]
  .sort((a, b) => SUITABILITY_CATEGORY_RANK[a] - SUITABILITY_CATEGORY_RANK[b])
  .slice(0, -1);

// Mirrors the registry's z.string().max(16000) on scoringInstructions — a
// longer value would 400 on save, so the form refuses it upfront.
const MAX_SCORING_INSTRUCTIONS_CHARS = 16000;

type ConcurrencyFieldKey =
  | "discoveryConcurrency"
  | "scoringConcurrency"
  | "tailoringConcurrency"
  | "bulkActionConcurrency"
  | "batchUrlImportConcurrency"
  | "apifyTermRunConcurrency";

type ConcurrencyField = {
  key: ConcurrencyFieldKey;
  label: string;
  description: string;
};

const CONCURRENCY_FIELDS: ConcurrencyField[] = [
  {
    key: "discoveryConcurrency",
    label: "Discovery concurrency",
    description:
      "How many job sources scrape in parallel during a pipeline run. Raising this multiplies simultaneous scraper/actor traffic — mind rate limits and per-actor cost.",
  },
  {
    key: "scoringConcurrency",
    label: "Scoring concurrency",
    description:
      "How many jobs the pipeline's scoring step scores in parallel (one LLM call each).",
  },
  {
    key: "tailoringConcurrency",
    label: "Tailoring concurrency",
    description:
      "How many jobs tailor in parallel (LLM + PDF render). Applies to both the pipeline's processing step and background Tailor actions.",
  },
  {
    key: "bulkActionConcurrency",
    label: "Bulk action concurrency",
    description:
      "How many jobs a multi-select action (rescore, rescrape, move, …) processes in parallel.",
  },
  {
    key: "batchUrlImportConcurrency",
    label: "Batch URL import concurrency",
    description:
      "How many pasted URLs the batch import fetches and infers in parallel.",
  },
  {
    key: "apifyTermRunConcurrency",
    label: "Apify term-run concurrency",
    description:
      "How many actor runs an Apify source that searches each term separately may have going at once (currently the valig LinkedIn actor, one run per search term and city, 1 GB each). Runs beyond your Apify plan's memory limit wait in Apify's queue, and a run that waits there too long is cut off and its search term reported as failed.",
  },
];

export const PipelineSettingsSection: React.FC<
  PipelineSettingsSectionProps
> = ({ values, isLoading, isSaving, layoutMode }) => {
  const {
    autoTailoringEnabled,
    enableJobScoring,
    liveStatusRefreshEnabled,
    rescrapeUnscoreableJobs,
    liveStatusRefreshLimit,
    liveStatusRefreshMinAgeHours,
    linkedinTermStopMinMatches,
    autoSkipCategory,
    scoringInstructions,
    inboxStaleThresholdDays,
    maxBulkActionJobs,
    llmRateLimitRetries,
    llmRequestTimeoutMs,
    latexCompileTimeoutMs,
    discoveryConcurrency,
    scoringConcurrency,
    tailoringConcurrency,
    bulkActionConcurrency,
    batchUrlImportConcurrency,
    apifyTermRunConcurrency,
    manualJobFetchTimeoutMs,
    manualJobFetchMinExtractedChars,
    manualJobFetchBrowserSettleMs,
    maxCvUploadBytes,
    maxCoverLetterUploadBytes,
    maxExpandedLatexBytes,
  } = values;
  const byteValues: Record<
    ByteFieldKey,
    { effective: number; default: number }
  > = {
    maxCvUploadBytes,
    maxCoverLetterUploadBytes,
    maxExpandedLatexBytes,
  };
  const concurrencyValues: Record<
    ConcurrencyFieldKey,
    { effective: number; default: number }
  > = {
    discoveryConcurrency,
    scoringConcurrency,
    tailoringConcurrency,
    bulkActionConcurrency,
    batchUrlImportConcurrency,
    apifyTermRunConcurrency,
  };
  const {
    control,
    formState: { errors },
  } = useFormContext<UpdateSettingsInput>();

  return (
    <SettingsSectionFrame
      mode={layoutMode}
      title="Pipeline Behavior"
      value="pipeline"
    >
      <div className="space-y-4">
        <div className="flex items-start space-x-3">
          <Controller
            name="autoTailoringEnabled"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="autoTailoringEnabled"
                checked={field.value ?? autoTailoringEnabled.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="autoTailoringEnabled"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Auto-tailor selected jobs after each pipeline run
            </label>
            <p className="text-xs text-muted-foreground">
              When off (default), the pipeline ranks jobs but does not tailor
              them. Use the Tailor button on selected jobs from the ranked list.
              When on, the pipeline tailors the top N jobs above the score
              threshold automatically.
            </p>
          </div>
        </div>

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs text-muted-foreground">
              Auto-tailor effective
            </div>
            <div className="break-words font-mono text-xs">
              {autoTailoringEnabled.effective ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Auto-tailor default
            </div>
            <div className="break-words font-mono text-xs font-semibold">
              {autoTailoringEnabled.default ? "Enabled" : "Disabled"}
            </div>
          </div>
        </div>

        <div className="flex items-start space-x-3">
          <Controller
            name="enableJobScoring"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="enableJobScoring"
                checked={field.value ?? enableJobScoring.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="enableJobScoring"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Score discovered jobs with the LLM
            </label>
            <p className="text-xs text-muted-foreground">
              When on (default), each new job is classified as a great / very
              good / good / bad fit and gets a one-line reason. Turn off to skip
              the LLM scoring step entirely; jobs land in the inbox unscored and
              you triage them manually.
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <label htmlFor="autoSkipCategory" className="text-sm font-medium">
            Auto-skip jobs scoring at or below
          </label>
          <Controller
            name="autoSkipCategory"
            control={control}
            render={({ field }) => (
              <Select
                // Radix has no empty-string item value, so "off" is a sentinel
                // that maps to null — the stored value that disables the rule.
                value={field.value ?? AUTO_SKIP_OFF}
                onValueChange={(value) =>
                  field.onChange(
                    value === AUTO_SKIP_OFF
                      ? null
                      : (value as SuitabilityCategory),
                  )
                }
                disabled={isLoading || isSaving}
              >
                <SelectTrigger
                  id="autoSkipCategory"
                  aria-label="Auto-skip jobs scoring at or below"
                >
                  <SelectValue placeholder="Off" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO_SKIP_OFF}>
                    Off — every scored job lands in the Inbox
                  </SelectItem>
                  {AUTO_SKIP_CATEGORIES.map((category) => (
                    <SelectItem key={category} value={category}>
                      {SUITABILITY_CATEGORY_LABELS[category]} and worse
                    </SelectItem>
                  ))}
                  {/* The API accepts any tier, including the top one this
                      control deliberately doesn't offer. Without an item to
                      match, the trigger would render blank and misreport a
                      rule that IS in force. */}
                  {field.value &&
                    !AUTO_SKIP_CATEGORIES.includes(field.value) && (
                      <SelectItem value={field.value}>
                        {SUITABILITY_CATEGORY_LABELS[field.value]} and worse
                      </SelectItem>
                    )}
                </SelectContent>
              </Select>
            )}
          />
          <div className="text-xs text-muted-foreground">
            Off by default. When set, a job scoring at or below this tier is
            sent straight to Skipped instead of the Inbox, and you never see it
            during triage — so a mis-scored job disappears silently. Only the
            pipeline's scoring step auto-skips: Recalculate match never does,
            and this has no effect while LLM scoring is off above.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {autoSkipCategory.effective
                ? `${SUITABILITY_CATEGORY_LABELS[autoSkipCategory.effective]} and worse`
                : "Off"}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label htmlFor="scoringInstructions" className="text-sm font-medium">
            Scoring policy
          </label>
          <Controller
            name="scoringInstructions"
            control={control}
            rules={{
              validate: (v) =>
                v == null ||
                (typeof v === "string" &&
                  v.length <= MAX_SCORING_INSTRUCTIONS_CHARS) ||
                `Must be at most ${MAX_SCORING_INSTRUCTIONS_CHARS} characters`,
            }}
            render={({ field }) => (
              <Textarea
                id="scoringInstructions"
                rows={8}
                placeholder={scoringInstructions.default}
                disabled={isLoading || isSaving}
                value={typeof field.value === "string" ? field.value : ""}
                onChange={(e) => field.onChange(e.target.value)}
              />
            )}
          />
          {errors.scoringInstructions && (
            <div className="text-xs text-destructive">
              {errors.scoringInstructions.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            The complete scoring policy sent with every scoring call — how to
            read a job ad, what each fit category means, and the calibration
            examples. The job-score prompt is just the structural shell around
            it, so this text is the one place scoring behavior is tuned. It
            rides along on each scored job, so keep it dense. The pre-filled
            text is the built-in default: edit it to make it yours; clearing the
            field restores the default on save.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {scoringInstructions.effective
                ? `${scoringInstructions.effective.length} chars${scoringInstructions.effective === scoringInstructions.default ? " (built-in default)" : " (custom)"}`
                : "none"}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="inboxStaleThresholdDays"
            className="text-sm font-medium"
          >
            Inbox stale threshold (days)
          </label>
          <Controller
            name="inboxStaleThresholdDays"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) && v >= 0 && v <= 365) ||
                "Must be between 0 and 365",
            }}
            render={({ field }) => (
              <Input
                id="inboxStaleThresholdDays"
                type="number"
                min={0}
                max={365}
                step={1}
                placeholder={String(inboxStaleThresholdDays.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.inboxStaleThresholdDays && (
            <div className="text-xs text-destructive">
              {errors.inboxStaleThresholdDays.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            Inbox rows older than this are dimmed as stale. 0 disables visual
            staling.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {inboxStaleThresholdDays.effective}
            </span>
          </div>
        </div>

        <div className="flex items-start space-x-3">
          <Controller
            name="liveStatusRefreshEnabled"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="liveStatusRefreshEnabled"
                checked={field.value ?? liveStatusRefreshEnabled.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="liveStatusRefreshEnabled"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Refresh LinkedIn live status during a pipeline run
            </label>
            <p className="text-xs text-muted-foreground">
              After scoring, re-reads whether LinkedIn postings are still
              accepting applications and how many applicants they have, starting
              with the ones never checked. Off by default: each check is a
              request to LinkedIn from this machine and they are sent one at a
              time, so the step adds real time to a run — a second or two per
              posting when LinkedIn answers, and longer when it does not. The
              Run button's menu can turn it on or off for a single run.
              Per-source retries never do it.
            </p>
          </div>
        </div>

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs text-muted-foreground">
              Live status effective
            </div>
            <div className="break-words font-mono text-xs">
              {liveStatusRefreshEnabled.effective ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Live status default
            </div>
            <div className="break-words font-mono text-xs font-semibold">
              {liveStatusRefreshEnabled.default ? "Enabled" : "Disabled"}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="liveStatusRefreshLimit"
            className="text-sm font-medium"
          >
            Live-status postings per run
          </label>
          <Controller
            name="liveStatusRefreshLimit"
            control={control}
            render={({ field }) => (
              <Input
                id="liveStatusRefreshLimit"
                type="number"
                min={1}
                max={MAX_LIVE_STATUS_REFRESH_LIMIT}
                step={1}
                placeholder={String(liveStatusRefreshLimit.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          <div className="text-xs text-muted-foreground">
            The most postings one run may re-check. This is a time budget:
            roughly a second per posting when LinkedIn answers normally, and up
            to the manual-fetch timeout for one that needs the browser fallback.
            A multi-profile run spends it once per profile.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {liveStatusRefreshLimit.effective}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="liveStatusRefreshMinAgeHours"
            className="text-sm font-medium"
          >
            Live-status recheck interval (hours)
          </label>
          <Controller
            name="liveStatusRefreshMinAgeHours"
            control={control}
            render={({ field }) => (
              <Input
                id="liveStatusRefreshMinAgeHours"
                type="number"
                min={0}
                max={MAX_LIVE_STATUS_REFRESH_MIN_AGE_HOURS}
                step={1}
                placeholder={String(liveStatusRefreshMinAgeHours.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          <div className="text-xs text-muted-foreground">
            How long a check stays fresh. A run skips postings checked more
            recently than this, so the budget above goes to ones that have
            actually gone stale. Without it, runs only avoid repeating
            themselves while there are more eligible postings than the budget
            above — once the backlog is smaller than that, every run re-reads
            the same rows, and so does every profile of a multi-profile run.
            Postings never checked are always eligible. 0 disables the interval.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {liveStatusRefreshMinAgeHours.effective}
            </span>
          </div>
        </div>

        <div className="flex items-start space-x-3">
          <Controller
            name="rescrapeUnscoreableJobs"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="rescrapeUnscoreableJobs"
                checked={field.value ?? rescrapeUnscoreableJobs.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="rescrapeUnscoreableJobs"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Re-fetch jobs with a missing description
            </label>
            <p className="text-xs text-muted-foreground">
              After scoring, each run opens the posting page of the jobs it just
              found but could not score because the source gave too little
              description, and scores them from the page. Costs a page fetch and
              a few LLM calls per job.
            </p>
          </div>
        </div>

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs text-muted-foreground">
              Re-fetch effective
            </div>
            <div className="break-words font-mono text-xs">
              {rescrapeUnscoreableJobs.effective ? "Enabled" : "Disabled"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Re-fetch default
            </div>
            <div className="break-words font-mono text-xs font-semibold">
              {rescrapeUnscoreableJobs.default ? "Enabled" : "Disabled"}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="linkedinTermStopMinMatches"
            className="text-sm font-medium"
          >
            Stop a LinkedIn search term early
          </label>
          <Controller
            name="linkedinTermStopMinMatches"
            control={control}
            render={({ field }) => (
              <Input
                id="linkedinTermStopMinMatches"
                type="number"
                min={0}
                max={MAX_TERM_STOP_MIN_MATCHES}
                step={1}
                placeholder={String(linkedinTermStopMinMatches.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          <div className="text-xs text-muted-foreground">
            LinkedIn ranks a search by relevance and keeps returning postings
            long after the ones that match. The LinkedIn Jobs Scraper
            (curious_coder) stops a term's run, short of its job budget, once
            fewer than this many of each city search's last {TERM_STOP_WINDOW}{" "}
            results have the term in their title; a city that has run out of
            results or reached its share of the budget counts as done, but one
            that has returned nothing yet does not, so a city with no results at
            all keeps the term going to its budget. It only saves anything when
            a term's share per city is well above {TERM_STOP_WINDOW}. 0 never
            stops early. The cheap_scraper actor never stops early.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {linkedinTermStopMinMatches.effective}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label htmlFor="llmRateLimitRetries" className="text-sm font-medium">
            LLM rate-limit retries
          </label>
          <Controller
            name="llmRateLimitRetries"
            control={control}
            render={({ field }) => (
              <Input
                id="llmRateLimitRetries"
                type="number"
                min={0}
                step={1}
                placeholder={String(llmRateLimitRetries.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          <div className="text-xs text-muted-foreground">
            How many rate-limited LLM calls ("you've hit your session limit")
            are retried in total — one shared budget across every call, not per
            call — before all LLM work stops: scoring, tailoring, and any
            remaining search profiles in a multi-profile run. Jobs are left
            unscored rather than guessed at. 0 stops at the first rate limit.
            Starting a run or a rescore clears the stop.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">{llmRateLimitRetries.effective}</span>
          </div>
        </div>

        <div className="space-y-2">
          <label htmlFor="llmRequestTimeoutMs" className="text-sm font-medium">
            LLM request timeout (ms)
          </label>
          <Controller
            name="llmRequestTimeoutMs"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) &&
                  v >= MIN_LLM_REQUEST_TIMEOUT_MS &&
                  v <= MAX_LLM_REQUEST_TIMEOUT_MS) ||
                `Must be between ${MIN_LLM_REQUEST_TIMEOUT_MS} and ${MAX_LLM_REQUEST_TIMEOUT_MS}`,
            }}
            render={({ field }) => (
              <Input
                id="llmRequestTimeoutMs"
                type="number"
                min={MIN_LLM_REQUEST_TIMEOUT_MS}
                max={MAX_LLM_REQUEST_TIMEOUT_MS}
                step={1000}
                placeholder={String(llmRequestTimeoutMs.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.llmRequestTimeoutMs && (
            <div className="text-xs text-destructive">
              {errors.llmRequestTimeoutMs.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            How long a single LLM request may run before it is abandoned and the
            job is left unscored (or the tailor left failed) rather than waiting
            forever. Without it a provider that stalls mid-request can hold a
            pipeline run in its scoring step until the app restarts. Applies per
            attempt, so a call that retries can take a multiple of this. Raise
            it if a slow local model legitimately needs longer.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">{llmRequestTimeoutMs.effective}</span>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="latexCompileTimeoutMs"
            className="text-sm font-medium"
          >
            LaTeX compile timeout (ms)
          </label>
          <Controller
            name="latexCompileTimeoutMs"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) &&
                  v >= MIN_LATEX_COMPILE_TIMEOUT_MS &&
                  v <= MAX_LATEX_COMPILE_TIMEOUT_MS) ||
                `Must be between ${MIN_LATEX_COMPILE_TIMEOUT_MS} and ${MAX_LATEX_COMPILE_TIMEOUT_MS}`,
            }}
            render={({ field }) => (
              <Input
                id="latexCompileTimeoutMs"
                type="number"
                min={MIN_LATEX_COMPILE_TIMEOUT_MS}
                max={MAX_LATEX_COMPILE_TIMEOUT_MS}
                step={1000}
                placeholder={String(latexCompileTimeoutMs.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.latexCompileTimeoutMs && (
            <div className="text-xs text-destructive">
              {errors.latexCompileTimeoutMs.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            How long one tectonic run may take before it is killed. On a LaTeX
            profile the CV uploads, per-job renders and previews all spawn it; a
            Word CV converts through LibreOffice instead, and an HTML CV prints
            through Chromium. Cover letters are LaTeX on every profile, so their
            uploads, renders and previews are always bounded by this. The first
            compile on a fresh container also downloads any LaTeX package the
            document pulls in beyond a plain article or letter, so it is far
            slower than every one after it — raise this if a cold upload fails
            with a timeout rather than a LaTeX error. Applies per spawn, and a
            gated upload compiles once for the original plus once per extraction
            attempt.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">{latexCompileTimeoutMs.effective}</span>
          </div>
        </div>

        <div className="space-y-2">
          <label htmlFor="maxBulkActionJobs" className="text-sm font-medium">
            Max jobs per bulk action
          </label>
          <Controller
            name="maxBulkActionJobs"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) && v >= 1) ||
                "Must be a whole number of at least 1",
            }}
            render={({ field }) => (
              <Input
                id="maxBulkActionJobs"
                type="number"
                min={1}
                step={1}
                placeholder={String(maxBulkActionJobs.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.maxBulkActionJobs && (
            <div className="text-xs text-destructive">
              {errors.maxBulkActionJobs.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            The most jobs a single multi-select action (tailor, skip, move,
            rescrape, …) may run at once.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">{maxBulkActionJobs.effective}</span>
          </div>
        </div>

        {CONCURRENCY_FIELDS.map((field) => {
          const value = concurrencyValues[field.key];
          const error = errors[field.key as keyof typeof errors];
          return (
            <div className="space-y-2" key={field.key}>
              <label htmlFor={field.key} className="text-sm font-medium">
                {field.label}
              </label>
              <Controller
                name={field.key}
                control={control}
                rules={{
                  validate: (v) =>
                    v === null ||
                    v === undefined ||
                    (Number.isInteger(v) && v >= 1 && v <= MAX_CONCURRENCY) ||
                    `Must be between 1 and ${MAX_CONCURRENCY}`,
                }}
                render={({ field: controllerField }) => (
                  <Input
                    id={field.key}
                    type="number"
                    min={1}
                    max={MAX_CONCURRENCY}
                    step={1}
                    placeholder={String(value.default)}
                    disabled={isLoading || isSaving}
                    value={
                      typeof controllerField.value === "number"
                        ? controllerField.value
                        : ""
                    }
                    onChange={(e) => {
                      const raw = e.target.valueAsNumber;
                      controllerField.onChange(
                        Number.isFinite(raw) ? raw : null,
                      );
                    }}
                  />
                )}
              />
              {error && (
                <div className="text-xs text-destructive">
                  {(error as { message?: string }).message}
                </div>
              )}
              <div className="text-xs text-muted-foreground">
                {field.description}
              </div>
              <div className="text-xs text-muted-foreground">
                Current: <span className="font-mono">{value.effective}</span>
                {" — "}Default:{" "}
                <span className="font-mono">{value.default}</span>
              </div>
            </div>
          );
        })}

        <div className="space-y-2">
          <label
            htmlFor="manualJobFetchTimeoutMs"
            className="text-sm font-medium"
          >
            Manual-fetch timeout (ms)
          </label>
          <Controller
            name="manualJobFetchTimeoutMs"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) && v >= 1000 && v <= 120_000) ||
                "Must be between 1000 and 120000",
            }}
            render={({ field }) => (
              <Input
                id="manualJobFetchTimeoutMs"
                type="number"
                min={1000}
                max={120_000}
                step={500}
                placeholder={String(manualJobFetchTimeoutMs.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.manualJobFetchTimeoutMs && (
            <div className="text-xs text-destructive">
              {errors.manualJobFetchTimeoutMs.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            Outer wall on POST /api/manual-jobs/fetch. Applies to both the
            static fetch and the browser-rendered fallback. Pages slower than
            this fail with a 408.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {manualJobFetchTimeoutMs.effective}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="manualJobFetchMinExtractedChars"
            className="text-sm font-medium"
          >
            Manual-fetch min extracted chars
          </label>
          <Controller
            name="manualJobFetchMinExtractedChars"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) && v >= 0 && v <= 100_000) ||
                "Must be between 0 and 100000",
            }}
            render={({ field }) => (
              <Input
                id="manualJobFetchMinExtractedChars"
                type="number"
                min={0}
                max={100_000}
                step={50}
                placeholder={String(manualJobFetchMinExtractedChars.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.manualJobFetchMinExtractedChars && (
            <div className="text-xs text-destructive">
              {errors.manualJobFetchMinExtractedChars.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            If the static fetch extracts fewer than this many chars (SPA shell
            pages return ~0), fall through to the in-process Playwright browser.
            Set to 0 to disable the browser fallback entirely.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {manualJobFetchMinExtractedChars.effective}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="manualJobFetchBrowserSettleMs"
            className="text-sm font-medium"
          >
            Manual-fetch browser settle (ms)
          </label>
          <Controller
            name="manualJobFetchBrowserSettleMs"
            control={control}
            rules={{
              validate: (v) =>
                v === null ||
                v === undefined ||
                (Number.isInteger(v) && v >= 0 && v <= 60_000) ||
                "Must be between 0 and 60000",
            }}
            render={({ field }) => (
              <Input
                id="manualJobFetchBrowserSettleMs"
                type="number"
                min={0}
                max={60_000}
                step={500}
                placeholder={String(manualJobFetchBrowserSettleMs.default)}
                disabled={isLoading || isSaving}
                value={field.value ?? ""}
                onChange={(e) => {
                  const value = e.target.valueAsNumber;
                  field.onChange(Number.isFinite(value) ? value : null);
                }}
              />
            )}
          />
          {errors.manualJobFetchBrowserSettleMs && (
            <div className="text-xs text-destructive">
              {errors.manualJobFetchBrowserSettleMs.message as string}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            After the browser fallback navigates, wait up to this many ms for
            the page's network to go idle (SPA hydration). Returns sooner if the
            network settles. Bump for slow SPAs; 0 reads the DOM as soon as goto
            resolves.
          </div>
          <div className="text-xs text-muted-foreground">
            Current:{" "}
            <span className="font-mono">
              {manualJobFetchBrowserSettleMs.effective}
            </span>
          </div>
        </div>

        {BYTE_FIELDS.map((field) => {
          const value = byteValues[field.key];
          const error = errors[field.key as keyof typeof errors];
          return (
            <div className="space-y-2" key={field.key}>
              <label htmlFor={field.key} className="text-sm font-medium">
                {field.label}
              </label>
              <Controller
                name={field.key}
                control={control}
                rules={{
                  validate: (v) => {
                    if (v === null || v === undefined) return true;
                    if (typeof v !== "number" || !Number.isFinite(v))
                      return "Invalid value";
                    if (v < ONE_MB || v > MAX_BYTE_CAP)
                      return `Must be between 1 MB and ${MAX_BYTE_CAP / ONE_MB} MB`;
                    return true;
                  },
                }}
                render={({ field: controllerField }) => (
                  <Input
                    id={field.key}
                    type="number"
                    min={1}
                    max={MAX_BYTE_CAP / ONE_MB}
                    step={1}
                    placeholder={String(bytesToMb(value.default))}
                    disabled={isLoading || isSaving}
                    value={
                      typeof controllerField.value === "number"
                        ? bytesToMb(controllerField.value)
                        : ""
                    }
                    onChange={(e) => {
                      const raw = e.target.valueAsNumber;
                      controllerField.onChange(
                        Number.isFinite(raw) ? mbToBytes(raw) : null,
                      );
                    }}
                  />
                )}
              />
              {error && (
                <div className="text-xs text-destructive">
                  {(error as { message?: string }).message}
                </div>
              )}
              <div className="text-xs text-muted-foreground">
                {field.description}
              </div>
              <div className="text-xs text-muted-foreground">
                Current:{" "}
                <span className="font-mono">
                  {bytesToMb(value.effective)} MB
                </span>
                {" — "}Default:{" "}
                <span className="font-mono">{bytesToMb(value.default)} MB</span>
              </div>
            </div>
          );
        })}
      </div>
    </SettingsSectionFrame>
  );
};
