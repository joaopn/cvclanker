// @vitest-environment node
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, stopServer } from "./test-utils";

describe("source config routes", () => {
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

  it("saves mappings that name only some of the global fields", async () => {
    const mappings = { maxAgeDays: false, country: true };

    const res = await fetch(`${baseUrl}/api/source-configs/test-linkedin`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mappings }),
    });

    expect(res.status).toBe(200);
    const list = await (await fetch(`${baseUrl}/api/source-configs`)).json();
    const entry = list.data.extractors.find(
      (extractor: { extractorId: string }) =>
        extractor.extractorId === "test-linkedin",
    );
    expect(entry.row.mappings).toEqual(mappings);
  });
});
