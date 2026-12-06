import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildCallArgv,
  parseCliJsonOutput,
} from "@server/services/llm/claude-code/client";

const TIMEOUT_MS = 30_000;
const EXIT_CODE = 1;
const NOT_LOGGED_IN = "Not logged in · Please run /login";

function authStatus(stdout: string): string | null {
  return JSON.parse(stdout).loggedIn === false
    ? null
    : "stdout has no loggedIn: false";
}

function callEnvelope(stdout: string): string | null {
  if (JSON.parse(stdout).type !== "result")
    return "stdout is not a result envelope";
  try {
    parseCliJsonOutput(stdout);
    return "the client read the envelope as a success";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message === NOT_LOGGED_IN ? null : `the client read: ${message}`;
  }
}

const calls: Array<{
  argv: string[];
  stdin: string | null;
  expect: (stdout: string) => string | null;
}> = [
  { argv: ["auth", "status", "--json"], stdin: null, expect: authStatus },
  {
    argv: buildCallArgv({
      model: "sonnet",
      effort: "low",
      jsonSchema: {
        name: "smoke",
        schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
      },
    }),
    stdin: "Transcript:\n\nMessage 1 (USER):\nReply with ok true.",
    expect: callEnvelope,
  },
];

for (const call of calls) {
  const home = mkdtempSync(path.join(tmpdir(), "smoke-claude-"));
  try {
    const run = spawnSync("claude", call.argv, {
      cwd: home,
      input: call.stdin ?? "",
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      killSignal: "SIGKILL",
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        DISABLE_AUTOUPDATER: "1",
      },
    });
    const stdout = run.stdout ?? "";
    const stderr = run.stderr ?? "";
    const output = `${stdout}\n${stderr}`;
    const problems: string[] = [];
    if (run.error) problems.push(String(run.error));
    if (/unknown (option|command)/i.test(output)) {
      problems.push("unknown option or command");
    }
    if (run.status !== EXIT_CODE) {
      problems.push(`exit ${run.status}, expected ${EXIT_CODE}`);
    }
    if (stderr.trim()) problems.push("stderr is not empty");
    try {
      const problem = call.expect(stdout);
      if (problem) problems.push(problem);
    } catch (error) {
      problems.push(`stdout: ${error}`);
    }
    if (problems.length > 0) {
      process.exitCode = 1;
      console.log(
        `claude ${call.argv.slice(0, 3).join(" ")} …: ${problems.join("; ")}`,
      );
      console.log(output.trim());
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
