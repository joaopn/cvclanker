import { createRequire } from "node:module";
import path from "node:path";

// Hiring Cafe launches Camoufox with geoip: true. camoufox-js then looks up the
// public IP (through impit) and reads its location from GeoLite2-City.mmdb in
// its cache folder, downloading that file (through fetch) when it is missing.
// The image carries the file, so the download must never happen. The IP lookup
// answers a fixed address here, since the container has no network.
const IP = "8.8.8.8";
const EXPECTED = {
  timezone: "America/Chicago",
  "locale:region": "US",
  "geolocation:latitude": 37.751,
  "geolocation:longitude": -97.822,
};

const fetched: string[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
  fetched.push(String(input instanceof Request ? input.url : input));
  throw new Error("this check allows no download");
}) as typeof fetch;

const camoufoxDir = path.dirname(
  createRequire(import.meta.url).resolve("camoufox-js/package.json"),
);
const { Impit } = createRequire(path.join(camoufoxDir, "package.json"))(
  "impit",
) as { Impit: { prototype: { fetch: (url: string) => Promise<Response> } } };
const lookups: string[] = [];
Impit.prototype.fetch = async (url: string) => {
  lookups.push(url);
  return new Response(IP);
};

const { launchOptions } = await import("camoufox-js");

try {
  const options = await launchOptions({
    headless: true,
    humanize: true,
    geoip: true,
  });
  const env = options.env as Record<string, string>;
  const config = JSON.parse(
    Object.keys(env)
      .filter((key) => /^CAMOU_CONFIG_\d+$/.test(key))
      .sort((a, b) => Number(a.slice(13)) - Number(b.slice(13)))
      .map((key) => env[key])
      .join(""),
  ) as Record<string, unknown>;
  for (const [key, value] of Object.entries(EXPECTED)) {
    if (config[key] !== value) {
      process.exitCode = 1;
      console.log(
        `${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(config[key])}`,
      );
    }
  }
} catch (error) {
  process.exitCode = 1;
  console.log(String(error));
}
if (lookups.length === 0) {
  process.exitCode = 1;
  console.log("the public IP lookup was never made: geoip did not run");
}
if (fetched.length > 0) {
  process.exitCode = 1;
  console.log(
    `camoufox-js tried to download: ${[...new Set(fetched)].join(", ")}`,
  );
}
