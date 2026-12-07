import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { fixture } from "./lib";

const CONFIG_ERROR = /ERROR: Value for key '/;
const messages: string[] = [];
const writeStderr = process.stderr.write.bind(process.stderr);
process.stderr.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
  messages.push(...String(chunk).split("\n"));
  return String(chunk).includes("pw:browser") || writeStderr(chunk, ...rest);
}) as typeof process.stderr.write;
process.env.DEBUG = "pw:browser";
const { launchOptions } = await import("camoufox-js");
const { firefox } = await import("playwright");

const OSES = ["windows", "macos", "linux"] as const;
const SEED = 1;
const NOT_OBSERVABLE: Record<string, string> = {
  humanize: "shapes the input Playwright synthesises, not a value a page reads",
  "canvas:aaOffset":
    "a random anti-aliasing offset; a page sees pixels, not the offset",
  "canvas:aaCapOffset":
    "a switch on that offset; a page sees pixels, not the switch",
  "fonts:spacing_seed":
    "a random glyph-spacing seed; a page sees metrics, not the seed",
  addons: "the add-on list Camoufox loads; a page cannot list add-ons",
  "audio:seed": "a random audio noise seed; a page sees samples, not the seed",
  "canvas:seed": "a random canvas noise seed; a page sees pixels, not the seed",
};
const knownGaps = JSON.parse(
  readFileSync(fixture("camoufox-known-gaps.json"), "utf8"),
) as Record<
  string,
  Record<string, { bug: string; kind: string; seen?: number }>
>;

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const probe = readFileSync(fixture("camoufox-probe.js"));
let html = "";
let headers: IncomingHttpHeaders = {};
const server = createServer((req, res) => {
  if (req.url === "/probe.js") {
    res.writeHead(200, { "content-type": "text/javascript" }).end(probe);
    return;
  }
  if (req.url === "/") headers = req.headers;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;

type Observed = Record<string, { value?: unknown; uncheckable?: string }>;

async function observe(
  os: (typeof OSES)[number],
): Promise<{ config: Record<string, unknown>; observed: Observed }> {
  const random = Math.random;
  Math.random = seeded(SEED);
  let options: Awaited<ReturnType<typeof launchOptions>>;
  try {
    options = await launchOptions({
      os,
      headless: true,
      humanize: true,
      geoip: false,
    });
  } finally {
    Math.random = random;
  }
  const env = options.env as Record<string, string>;
  const chunks = Object.keys(env)
    .filter((key) => /^CAMOU_CONFIG_\d+$/.test(key))
    .sort((a, b) => Number(a.slice(13)) - Number(b.slice(13)));
  const config = JSON.parse(chunks.map((key) => env[key]).join("")) as Record<
    string,
    unknown
  >;
  html = `<!doctype html><html><head><meta charset="utf-8"><title>probe</title></head><body><script type="application/json" id="config">${JSON.stringify(config).replaceAll("<", "\\u003c")}</script><script src="/probe.js"></script></body></html>`;
  headers = {};

  const browser = await firefox.launch(options);
  let observed: Observed;
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    observed = JSON.parse(
      (await (await page.waitForSelector("#result")).textContent()) ?? "{}",
    );
  } finally {
    await browser.close();
  }
  for (const key of Object.keys(config)) {
    if (key.startsWith("headers.")) {
      const value = headers[key.slice("headers.".length).toLowerCase()];
      observed[key] =
        value === undefined
          ? { uncheckable: "header not sent" }
          : { value: String(value) };
    }
  }
  return { config, observed };
}

function same(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "number" && typeof actual === "number") {
    return expected === actual || Math.fround(expected) === actual;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    return (
      expected.length === actual.length &&
      expected.every((item, index) => same(item, actual[index]))
    );
  }
  if (
    expected &&
    actual &&
    typeof expected === "object" &&
    typeof actual === "object"
  ) {
    const keys = Object.keys(expected);
    return (
      keys.length === Object.keys(actual).length &&
      keys.every((key) =>
        same(
          (expected as Record<string, unknown>)[key],
          (actual as Record<string, unknown>)[key],
        ),
      )
    );
  }
  return expected === actual;
}

const short = (value: unknown) => JSON.stringify(value)?.slice(0, 160);

function describe(expected: unknown, actual: unknown): string {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const missing = expected.filter((item) => !actual.includes(item));
    const extra = actual.filter((item) => !expected.includes(item));
    return `${missing.length} of ${expected.length} missing on the page ${short(missing)}, ${extra.length} extra ${short(extra)}`;
  }
  return `config ${short(expected)} page ${short(actual)}`;
}

let failures = 0;
try {
  for (const os of OSES) {
    const { config, observed } = await observe(os);
    const gaps = knownGaps[os] ?? {};
    const counts = { ok: 0, gaps: 0, skipped: 0, fixed: 0, new: 0, stale: 0 };
    for (const [key, expected] of Object.entries(config)) {
      const seen = observed[key];
      const reason = NOT_OBSERVABLE[key];
      let problem: string | null = null;
      let kind: string | null = null;
      let found: number | undefined;
      if (reason) {
        counts.skipped += 1;
        console.log(`${os} NOT OBSERVABLE ${key}: ${reason}`);
        continue;
      }
      if (!seen || "uncheckable" in seen) {
        kind = "UNCHECKABLE";
        problem = `UNCHECKABLE ${key}: ${seen?.uncheckable ?? "no result"}`;
      } else if (!same(expected, seen.value)) {
        kind = "DIFFERS";
        problem = `DIFFERS ${key}: ${describe(expected, seen.value)}`;
        const actual = seen.value;
        if (Array.isArray(expected) && Array.isArray(actual)) {
          found = expected.filter((item) => actual.includes(item)).length;
        }
      }
      const gap = gaps[key];
      if (problem && gap && gap.kind !== kind) {
        counts.new += 1;
        console.log(
          `${os} GAP CHANGED ${key}: recorded ${gap.kind}, now ${problem}`,
        );
      } else if (
        problem &&
        gap?.seen !== undefined &&
        (found ?? 0) < gap.seen
      ) {
        counts.new += 1;
        console.log(
          `${os} GAP WORSE ${key}: recorded ${gap.seen} seen, now ${found ?? 0}; ${problem}`,
        );
      } else if (problem && gap) {
        counts.gaps += 1;
        console.log(`${os} KNOWN GAP (${gap.bug}) ${problem}`);
      } else if (problem) {
        counts.new += 1;
        console.log(`${os} ${problem}`);
      } else if (gap) {
        counts.fixed += 1;
        console.log(`FIXED: ${os} ${key} — remove from known gaps`);
      } else {
        counts.ok += 1;
        console.log(`${os} OK ${key}`);
      }
    }
    for (const key of Object.keys(gaps)) {
      if (!(key in config)) {
        counts.stale += 1;
        console.log(
          `${os} STALE GAP ${key}: not in the generated config — remove from known gaps`,
        );
      }
    }
    failures += counts.new;
    console.log(
      `SUMMARY ${os}: ${Object.keys(config).length} keys, ${counts.ok} ok, ${counts.gaps} known gaps, ${counts.skipped} not observable, ${counts.fixed} fixed, ${counts.stale} stale, ${counts.new} new`,
    );
  }
} finally {
  server.close();
}
const errors = messages.filter((message) => CONFIG_ERROR.test(message));
for (const error of errors) console.log(`CAMOUFOX CONFIG ERROR ${error}`);
console.log(`SUMMARY camoufox config errors: ${errors.length}`);
if (failures > 0 || errors.length > 0) process.exitCode = 1;
