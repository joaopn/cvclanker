import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { fixture } from "./lib";

const extractorDir = path.resolve(
  import.meta.dirname,
  "../../extractors/jobspy",
);
const { mapJobSpyRows } = await import(
  pathToFileURL(path.join(extractorDir, "src/run.ts")).href
);

const dir = mkdtempSync(path.join(tmpdir(), "smoke-jobspy-"));
try {
  const output = path.join(dir, "jobs.json");
  const run = spawnSync(
    process.env.PYTHON_PATH || "python3",
    [path.join(import.meta.dirname, "jobspy_main.py"), extractorDir],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        JOBSPY_OUTPUT_CSV: path.join(dir, "jobs.csv"),
        JOBSPY_OUTPUT_JSON: output,
      },
    },
  );
  if (run.status !== 0) {
    process.exitCode = 1;
    console.log(run.error ?? "", run.stdout, run.stderr);
  } else {
    const mapped = JSON.parse(
      JSON.stringify(mapJobSpyRows(JSON.parse(readFileSync(output, "utf8")))),
    );
    const expected = JSON.parse(
      readFileSync(fixture("jobspy-expected.json"), "utf8"),
    );
    if (!isDeepStrictEqual(mapped, expected)) {
      process.exitCode = 1;
      console.log(`expected: ${JSON.stringify(expected)}`);
      console.log(`actual: ${JSON.stringify(mapped)}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
