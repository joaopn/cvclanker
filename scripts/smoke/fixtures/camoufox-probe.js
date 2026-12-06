const FONT_SAMPLE = "mmmmmmmmmmlli1WQ@#";
const FONT_BASES = ["monospace", "serif", "sans-serif"];

function plain(value) {
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, plain(v)]),
    );
  }
  return value;
}

function hasFont(context, font) {
  return FONT_BASES.some((base) => {
    context.font = `72px ${base}`;
    const fallback = context.measureText(FONT_SAMPLE).width;
    context.font = `72px "${font}", ${base}`;
    return context.measureText(FONT_SAMPLE).width !== fallback;
  });
}

function glObserve(kind, field, expected) {
  const gl = document.createElement("canvas").getContext(kind);
  if (!gl) return { uncheckable: `no ${kind} context` };
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  switch (field) {
    case "vendor":
      return {
        value: gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
      };
    case "renderer":
      return {
        value: gl.getParameter(
          info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
        ),
      };
    case "supportedExtensions":
      return { value: gl.getSupportedExtensions() };
    case "contextAttributes":
      return { value: gl.getContextAttributes() };
    case "parameters":
      return {
        value: Object.fromEntries(
          Object.keys(expected).map((name) => [
            name,
            plain(gl.getParameter(Number(name))),
          ]),
        ),
      };
    case "shaderPrecisionFormats":
      return {
        value: Object.fromEntries(
          Object.keys(expected).map((name) => {
            const [shader, precision] = name.split(",").map(Number);
            const format = gl.getShaderPrecisionFormat(shader, precision);
            return [
              name,
              format && {
                rangeMin: format.rangeMin,
                rangeMax: format.rangeMax,
                precision: format.precision,
              },
            ];
          }),
        ),
      };
    default:
      return { uncheckable: `no page-side reading for ${kind} ${field}` };
  }
}

async function observe(key, expected) {
  const [domain, ...rest] = key.split(":");
  const field = rest.join(":");
  if (/^webgl2?$/i.test(domain) && field) {
    return glObserve(domain.toLowerCase(), field, expected);
  }
  if (domain === "AudioContext" && field) {
    const audio = new AudioContext();
    const value =
      field === "maxChannelCount"
        ? audio.destination.maxChannelCount
        : audio[field];
    await audio.close();
    return { value };
  }
  if (domain === "battery" && field) {
    if (!navigator.getBattery)
      return { uncheckable: "navigator.getBattery is absent" };
    return { value: (await navigator.getBattery())[field] };
  }
  if (key === "fonts") {
    const context = document.createElement("canvas").getContext("2d");
    return { value: expected.filter((font) => hasFont(context, font)) };
  }
  if (rest.length > 0) return { uncheckable: "no page-side reading" };
  if (key === "screen.pageXOffset" || key === "screen.pageYOffset") {
    return { value: window[key.slice("screen.".length)] };
  }
  const path = key.split(".");
  if (!["navigator", "screen", "window", "document"].includes(path[0])) {
    return { uncheckable: "no page-side reading" };
  }
  let value = path[0] === "window" ? window : window[path[0]];
  for (const part of path.slice(1)) {
    if (value == null || !(part in Object(value))) {
      return { uncheckable: `${key} is not a property the page has` };
    }
    value = value[part];
  }
  return { value: plain(value) };
}

window.addEventListener("load", async () => {
  const config = JSON.parse(document.getElementById("config").textContent);
  const result = {};
  for (const [key, expected] of Object.entries(config)) {
    try {
      result[key] = await observe(key, expected);
    } catch (error) {
      result[key] = { uncheckable: String(error) };
    }
  }
  const out = document.createElement("pre");
  out.id = "result";
  out.textContent = JSON.stringify(result);
  document.body.append(out);
});
