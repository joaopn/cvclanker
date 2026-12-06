import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const BASE = "http://localhost:3001";
const TIMEOUT_MS = 30_000;
const [profileId, knownIssuesPath] = process.argv.slice(2);
const knownIssues = JSON.parse(readFileSync(knownIssuesPath, "utf8"));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(TIMEOUT_MS);

const problems = [];
const known = [];
const pending = new Set();
const sameOrigin = (url) => url.startsWith(`${BASE}/`);

function knownIssue(text, source) {
  const status = Number(text.match(/status of (\d+)/)?.[1]);
  const path = URL.canParse(source) ? new URL(source).pathname : null;
  const issues = knownIssues[new URL(page.url()).pathname] ?? [];
  return issues.find((issue) => issue.status === status && issue.path === path);
}

page.on("console", (message) => {
  if (message.type() !== "error") return;
  const text = message.text().split("\n")[0];
  const source = message.location().url;
  const issue = knownIssue(text, source);
  if (issue) {
    known.push({ bug: issue.bug, line: `${text} (${source})` });
  } else {
    problems.push(`console.error: ${text} (${source})`);
  }
});
page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
page.on("request", (request) => {
  if (sameOrigin(request.url())) pending.add(request);
});
page.on("requestfinished", (request) => pending.delete(request));
page.on("requestfailed", (request) => {
  pending.delete(request);
  const reason = request.failure()?.errorText;
  if (sameOrigin(request.url()) && reason !== "net::ERR_ABORTED") {
    problems.push(
      `request failed: ${request.method()} ${request.url()} ${reason}`,
    );
  }
});
page.on("response", (response) => {
  if (response.headers()["content-type"]?.startsWith("text/event-stream")) {
    pending.delete(response.request());
  }
  if (sameOrigin(response.url()) && response.status() >= 500) {
    problems.push(
      `HTTP ${response.status()}: ${response.request().method()} ${response.url()}`,
    );
  }
});

async function settle() {
  const deadline = Date.now() + TIMEOUT_MS;
  while (pending.size > 0) {
    if (Date.now() > deadline) {
      const urls = [...pending].map((request) => request.url());
      throw new Error(`requests still open: ${urls.join(" ")}`);
    }
    await page.waitForTimeout(50);
  }
}

let failures = 0;

async function check(name, run) {
  try {
    await run();
    await settle();
  } catch (error) {
    problems.push(String(error.message).split("\n")[0]);
  }
  const reasons = problems.splice(0);
  const notes = known.splice(0);
  if (reasons.length === 0) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}`);
    for (const reason of reasons) console.log(`  ${reason}`);
  }
  for (const { bug, line } of notes)
    console.log(`KNOWN ISSUE (${bug}): ${line}`);
  const pageIssues = knownIssues[name.replace(/^page /, "")] ?? [];
  for (const { bug } of pageIssues) {
    if (reasons.length === 0 && !notes.some((note) => note.bug === bug)) {
      console.log(`FIXED: ${bug} — remove from known issues`);
    }
  }
}

async function visit(path) {
  await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
}

const shown = (locator) => locator.waitFor({ state: "visible" });
const gone = (locator) => locator.waitFor({ state: "hidden" });
const role = (name, options) => page.getByRole(name, options);

await check("page /onboarding", async () => {
  await visit("/onboarding");
  await shown(page.getByText(/^\d+ of \d+ complete$/));
});

const onboarded = await fetch(`${BASE}/api/settings`, {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    llmProvider: "claude_code",
    claudeCodeOauthToken: "smoke-placeholder-token",
    onboardingBasicAuthDecision: "skipped",
  }),
});
if (!onboarded.ok) throw new Error(`PATCH /api/settings: ${onboarded.status}`);

const jobTabs = [
  ["inbox", "Data Engineer"],
  ["tailoring", "Analytics Engineer"],
  ["live", "Machine Learning Engineer"],
  ["interviewing", "Staff Engineer"],
  ["backlog", "Junior Developer"],
  ["stale", "QA Engineer"],
  ["closed", "DevOps Engineer"],
  ["all", "Backend Developer"],
];

for (const [index, [tab, title]] of jobTabs.entries()) {
  await check(`page /jobs/${tab}`, async () => {
    await visit(`/jobs/${tab}`);
    if (index === 0) {
      const shortcuts = role("dialog", { name: "Keyboard Shortcuts" });
      await shown(shortcuts);
      await page.keyboard.press("Escape");
      await gone(shortcuts);
    }
    await shown(role("checkbox", { name: `Select ${title}` }));
  });
}

await check("page /", async () => {
  await visit("/");
  await page.waitForURL(/\/jobs\/tailoring(\/|$)/);
  await shown(role("checkbox", { name: "Select Analytics Engineer" }));
});

const pages = [
  ["/swipe", () => role("heading", { name: "Backend Developer" })],
  ["/cv", () => role("button", { name: "Delete CV" })],
  ["/cover-letter", () => role("button", { name: "Delete cover letter" })],
  ["/sources", () => role("checkbox", { name: "Enable Himalayas" })],
  [
    "/profiles",
    () => role("textbox", { name: "Profile name for Smoke profile" }),
  ],
  ["/profiles/new", () => page.getByPlaceholder("e.g. Berlin backend")],
  [`/profiles/${profileId}`, () => role("banner").getByText("Smoke profile")],
  ["/schedule", () => page.getByText("Weekday mornings")],
  ["/stats", () => role("heading", { name: "Where jobs stop" })],
  [
    "/settings",
    () =>
      role("combobox", { name: "Provider" }).filter({ hasText: "Claude Code" }),
    "/api/settings/llm-models",
  ],
  ["/sign-in", () => role("button", { name: "Sign in" })],
];

for (const [path, landmark, answeredPath] of pages) {
  await check(`page ${path}`, async () => {
    const answered = answeredPath
      ? page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === answeredPath &&
            response.status() === 200,
        )
      : null;
    answered?.catch(() => {});
    await visit(path);
    await shown(landmark());
    await answered;
  });
}

await check("primitive dialog", async () => {
  await visit("/schedule");
  await role("button", { name: "Edit schedule" }).click();
  const dialog = role("dialog");
  await shown(dialog.getByRole("textbox", { name: "Name" }));
  await page.keyboard.press("Escape");
  await gone(dialog);
});

await check("primitive switch", async () => {
  await visit("/schedule");
  await role("switch", { name: "Enable schedule" }).click();
  await shown(role("switch", { name: "Disable schedule", checked: true }));
  await role("switch", { name: "Disable schedule" }).click();
  await shown(role("switch", { name: "Enable schedule", checked: false }));
});

await check("primitive alert-dialog", async () => {
  await visit("/cv");
  await role("button", { name: "Delete CV" }).click();
  const alert = role("alertdialog");
  await shown(alert.getByRole("button", { name: "Cancel" }));
  await alert.getByRole("button", { name: "Cancel" }).click();
  await gone(alert);
});

await check("primitive dropdown-menu", async () => {
  await visit("/jobs/all");
  await role("button", { name: "Sort jobs" }).click();
  const menu = role("menu");
  await shown(menu.getByRole("menuitemradio").first());
  await page.keyboard.press("Escape");
  await gone(menu);
});

await check("primitive popover", async () => {
  await visit("/jobs/inbox");
  await role("button", { name: "Run pipeline" }).click();
  const since = role("button", { name: "Since last run" });
  await shown(since);
  await page.keyboard.press("Escape");
  await gone(since);
});

await check("primitive tooltip", async () => {
  await visit("/jobs/tailoring");
  await role("button", { name: /^Analytics Engineer/ }).click();
  await page.getByText(/JD keywords surfaced/).hover();
  const tooltip = role("tooltip");
  await shown(tooltip.getByText("Kubernetes"));
  await page.keyboard.press("Escape");
  await gone(tooltip);
});

await check("primitive select", async () => {
  await visit("/schedule");
  await role("button", { name: "Edit schedule" }).click();
  const cadence = role("dialog").getByRole("combobox");
  await cadence.filter({ hasText: "Every N hours" }).click();
  const listbox = role("listbox");
  await shown(listbox.getByRole("option", { name: "Daily at" }));
  await page.keyboard.press("Escape");
  await gone(listbox);
});

await check("primitive accordion", async () => {
  await visit("/settings");
  const group = role("button", { name: "Display", exact: true });
  const item = role("button", { name: "Display Preferences" });
  await group.click();
  await shown(item);
  await group.click();
  await gone(item);
});

await check("primitive tabs", async () => {
  await visit("/stats");
  await role("tab", { name: "Discovery" }).click();
  await shown(role("tabpanel", { name: "Discovery" }));
  await role("tab", { name: "Overview" }).click();
  await shown(role("tabpanel", { name: "Overview" }));
});

await check("primitive radio-group", async () => {
  await visit("/profiles/new");
  const remote = { name: "Remote worldwide", exact: true };
  const selected = { name: "Only selected locations", exact: true };
  await role("radio", remote).click();
  await shown(role("radio", { ...remote, checked: true }));
  await role("radio", selected).click();
  await shown(role("radio", { ...selected, checked: true }));
});

await check("primitive checkbox", async () => {
  await visit("/profiles/new");
  await role("checkbox", { name: "Remote profile" }).click();
  await shown(role("checkbox", { name: "Remote profile", checked: true }));
  await role("checkbox", { name: "Remote profile" }).click();
  await shown(role("checkbox", { name: "Remote profile", checked: false }));
});

try {
  await page.evaluate(() => undefined);
  await settle();
} catch (error) {
  problems.push(String(error.message).split("\n")[0]);
}
if (problems.length > 0) {
  failures += 1;
  console.log("FAIL after the last check");
  for (const reason of problems) console.log(`  ${reason}`);
}
await browser.close();
process.exit(failures === 0 ? 0 : 1);
