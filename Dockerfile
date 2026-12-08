# syntax=docker/dockerfile:1.29@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# ============================================================================
# SHARED BASE IMAGES
# ============================================================================
FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS os-base

ENV DEBIAN_FRONTEND=noninteractive
ENV NODE_ENV=production
ENV PORT=3001
ENV PYTHON_PATH=/usr/bin/python3
ENV DATA_DIR=/app/data
ENV CODEX_HOME=/app/data/codex-home
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV PATH=/root/.local/bin:${PATH}

# Every apt source reads one dated snapshot of the Debian archive, so a rebuild
# installs the same package versions. Moving this date is how Debian updates
# (security fixes included) reach the image. Snapshot Release files expire,
# hence Check-Valid-Until. Every stage builds on os-base and inherits the sources.
ARG DEBIAN_SNAPSHOT=20261206T030000Z
RUN printf '%s\n' \
    'Types: deb' \
    "URIs: http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}" \
    'Suites: trixie trixie-updates' \
    'Components: main' \
    'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
    'Check-Valid-Until: no' \
    '' \
    'Types: deb' \
    "URIs: http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}" \
    'Suites: trixie-security' \
    'Components: main' \
    'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
    'Check-Valid-Until: no' \
    > /etc/apt/sources.list.d/debian.sources

# Install runtime dependencies shared by build and production stages.
# poppler-utils provides `pdftotext`, used by services/cv/pdftotext-diff.ts to
# verify content equivalence between the original CV PDF and the templated PDF
# at upload time (5e CV substrate gate).
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    python3 python3-minimal libpython3.13-minimal \
    python3-pip \
    libgtk-3-0t64 libgtk-3-common \
    libdbus-glib-1-2 libxt6t64 libx11-xcb1 libasound2t64 \
    poppler-utils \
    curl && \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

FROM os-base AS runtime-base

# LibreOffice Writer (headless, no Java — W1-verified sufficient for
# docx→pdf) + metric-compatible fonts (Carlito→Calibri, Caladea→Cambria,
# Liberation→Arial/Times) for Word-CV preview conversion. Lives in
# runtime-base rather than the production stage so the tools image built
# from build-sources can exercise the real converter in the test suite —
# same reasoning as poppler-utils above.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-core libreoffice-writer \
    fonts-crosextra-carlito fonts-crosextra-caladea fonts-liberation \
    fontconfig python3-uno && \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

# Chromium's runtime libraries (the headless-shell binary itself is installed
# by Playwright in node-deps) + the colour emoji font, for HTML-CV rendering.
# Listed by hand rather than via `playwright install-deps`, which also pulls
# xvfb and the font packages fonts-unifont, xfonts-scalable,
# fonts-ipafont-gothic, fonts-wqy-zenhei, fonts-tlwg-loma-otf and
# fonts-freefont-ttf (and fonts-liberation, already installed above); those
# would become global to fontconfig and could change LibreOffice's glyph
# fallback for Word CVs.
# Lives in runtime-base so the tools image and production both get it.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 \
    libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 libnspr4 libnss3 \
    libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
    libxfixes3 libxkbcommon0 libxrandr2 libfontconfig1 libfreetype6 \
    fonts-noto-color-emoji && \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

# unoserver wraps the LibreOffice UNO API in a long-lived conversion daemon.
# Cold `soffice --convert-to` is NOT a viable fallback: real-world CVs can
# hang it indefinitely while converting fine through the daemon (W1 finding).
# Installed from a hashed lock (scripts/unoserver/requirements.lock).
RUN --mount=type=bind,source=scripts/unoserver/requirements.lock,target=/tmp/unoserver.lock \
    pip3 install --break-system-packages --require-hashes -r /tmp/unoserver.lock

# The Codex CLI is deliberately NOT baked into the image: it is installed at
# runtime into the data volume (Settings/wizard → Install Codex), at the
# version pinned in codex/install.ts unless CODEX_CLI_VERSION names another
# (or latest); CODEX_APP_SERVER_BIN points at a mounted binary for air-gapped
# use.

# Install Claude Code CLI for the headless `claude -p` provider. Unlike Codex
# it needs no persisted auth home: the provider authenticates purely through
# CLAUDE_CODE_OAUTH_TOKEN and spawns each query with sessions, settings and
# MCP config disabled.
# Installed with `npm ci` from scripts/claude-code's lockfile, which must hold
# CLAUDE_CODE_CLI_VERSION (checked below). npm 10 does not record `libc` in
# the lockfile, so `npm ci` also installs the musl build of the binary; the
# postinstall links the glibc one, and the unused musl copy is removed.
# The bin dir goes LAST on PATH: Settings' in-app update runs
# `npm install -g`, whose /usr/local/bin/claude then takes precedence until
# the container is recreated.
ARG CLAUDE_CODE_CLI_VERSION=2.1.337
COPY scripts/claude-code/package.json scripts/claude-code/package-lock.json /opt/claude-code/
RUN --mount=type=cache,target=/root/.npm \
    set -eux; \
    cd /opt/claude-code; \
    npm ci --no-audit --no-fund; \
    rm -rf node_modules/@anthropic-ai/claude-code-linux-*-musl; \
    test "$(node -p 'require("@anthropic-ai/claude-code/package.json").version')" = "${CLAUDE_CODE_CLI_VERSION}"; \
    node_modules/.bin/claude --version
ENV PATH=${PATH}:/opt/claude-code/node_modules/.bin
# Surface the build-time pin to the runtime so the Settings CLI panel can show
# which version the image (and the provider's flag set) was verified against.
ENV CLAUDE_CODE_CLI_PINNED=${CLAUDE_CODE_CLI_VERSION}

WORKDIR /app

FROM runtime-base AS build-base

# Install compiler toolchain only for build-oriented stages.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config && \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

# ============================================================================
# BUILD INPUT STAGES
# ============================================================================
FROM build-base AS python-deps

# Install Python dependencies with pip cache, from the hashed lock.
RUN --mount=type=cache,target=/root/.cache/pip \
    --mount=type=bind,source=extractors/jobspy/requirements.lock,target=/tmp/jobspy.lock \
    pip3 install --break-system-packages --require-hashes -r /tmp/jobspy.lock

FROM os-base AS camoufox

ARG TARGETARCH
ENV CAMOUFOX_VERSION=152.0.4
ENV CAMOUFOX_RELEASE=beta.30
ENV UBLOCK_VERSION=1.77.4
ENV UBLOCK_FILE=5316374

# Camoufox (Hiring Cafe and manual job import), one fixed release checked
# against its SHA-256, laid out the way camoufox-js's CamoufoxFetcher.install()
# leaves it: the zip extracted into ~/.cache/camoufox, version.json inside it,
# then chmod -R 755. The zip carries no add-ons: uBlock Origin, one fixed
# release from addons.mozilla.org checked against its SHA-256, is extracted
# into addons/UBO, where camoufox-js looks before downloading the newest one.
# Its own stage on os-base, so the download stays cached until this step or
# os-base (base image, snapshot date, first package list) changes.
# Anonymous fetches (GitHub, addons.mozilla.org) — no token plumbing into the
# build by design.
RUN set -eux; \
    case "${TARGETARCH}" in \
        amd64) camoufox_arch="x86_64"; camoufox_sha256="5720d45b894ce1770543de024c6f10d514b38be560fa2dc3226b3d8586caf672" ;; \
        arm64) camoufox_arch="arm64"; camoufox_sha256="60447260af8bebdb0ec3f2aa72f687b879e5598367303de2e3fdbc7a5be8c124" ;; \
        *) echo "Unsupported TARGETARCH for Camoufox: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl --proto '=https' --tlsv1.2 -fsSL \
        "https://github.com/daijro/camoufox/releases/download/v${CAMOUFOX_VERSION}-${CAMOUFOX_RELEASE}/camoufox-${CAMOUFOX_VERSION}-${CAMOUFOX_RELEASE}-lin.${camoufox_arch}.zip" \
        -o /tmp/camoufox.zip; \
    echo "${camoufox_sha256}  /tmp/camoufox.zip" | sha256sum -c -; \
    python3 -m zipfile -e /tmp/camoufox.zip /root/.cache/camoufox; \
    printf '{"version":"%s","release":"%s"}' "${CAMOUFOX_VERSION}" "${CAMOUFOX_RELEASE}" \
        > /root/.cache/camoufox/version.json; \
    curl --proto '=https' --tlsv1.2 -fsSL \
        "https://addons.mozilla.org/firefox/downloads/file/${UBLOCK_FILE}/ublock_origin-${UBLOCK_VERSION}.xpi" \
        -o /tmp/ublock.xpi; \
    echo "5ffd52b863d5a02a639423e90252f7a7f8866c5599e360970f4d1f69dfc4b74a  /tmp/ublock.xpi" | sha256sum -c -; \
    test ! -e /root/.cache/camoufox/addons/UBO; \
    python3 -m zipfile -e /tmp/ublock.xpi /root/.cache/camoufox/addons/UBO; \
    chmod -R 755 /root/.cache/camoufox; \
    rm -f /tmp/camoufox.zip /tmp/ublock.xpi

# The GeoIP database Hiring Cafe's `geoip: true` reads, one fixed release of
# P3TERX/GeoLite.mmdb checked against its SHA-256, at the path camoufox-js
# reads (GeoLite2-City.mmdb in its cache folder). camoufox-js downloads the
# newest release only when that file is missing and never refreshes it.
ENV GEOIP_RELEASE=2026.12.04
RUN set -eux; \
    curl --proto '=https' --tlsv1.2 -fsSL \
        "https://github.com/P3TERX/GeoLite.mmdb/releases/download/${GEOIP_RELEASE}/GeoLite2-City.mmdb" \
        -o /root/.cache/camoufox/GeoLite2-City.mmdb; \
    echo "273fb3dc005316d03d7a2c6c9759bce437d4648975023aaedf21f11eb25b8755  /root/.cache/camoufox/GeoLite2-City.mmdb" \
        | sha256sum -c -

FROM build-base AS node-deps

# Copy package files for dependency installation.
COPY package*.json ./
COPY shared/package*.json ./shared/
COPY orchestrator/package*.json ./orchestrator/
COPY extractors/hiringcafe/package*.json ./extractors/hiringcafe/
COPY extractors/startupjobs/package*.json ./extractors/startupjobs/
COPY extractors/workingnomads/package*.json ./extractors/workingnomads/

# Install Node dependencies with npm cache (dev deps needed for build).
# Scripts run in `npm rebuild`, as in runtime-node-deps below.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspaces --include-workspace-root --include=dev \
    --no-audit --no-fund --progress=false --ignore-scripts \
    && mv node_modules/.package-lock.json /tmp/hidden-lock.json \
    && npm rebuild \
    && mv /tmp/hidden-lock.json node_modules/.package-lock.json

# Chromium headless shell for HTML-CV rendering (services/cv/html). Its system
# libraries come from runtime-base; --with-deps here would reach the tools
# image but not production, which takes only /ms-playwright from this stage,
# never its system packages.
RUN npx playwright install chromium-headless-shell

COPY --from=camoufox /root/.cache/camoufox /root/.cache/camoufox

FROM node-deps AS build-sources

COPY shared ./shared
COPY orchestrator ./orchestrator
COPY extractors/hiringcafe ./extractors/hiringcafe
COPY extractors/jobspy ./extractors/jobspy
COPY extractors/startupjobs ./extractors/startupjobs
COPY extractors/workingnomads ./extractors/workingnomads
COPY extractors/himalayas ./extractors/himalayas
COPY extractors/weworkremotely ./extractors/weworkremotely
COPY extractors/jobicy ./extractors/jobicy

# ============================================================================
# PARALLEL BUILD STAGES
# ============================================================================
FROM build-sources AS client-build

WORKDIR /app/orchestrator
RUN npm run build:client

# ============================================================================
# PRODUCTION INPUT STAGES
# ============================================================================
FROM runtime-base AS runtime-node-deps

# Copy package files for production dependency installation.
COPY package*.json ./
COPY shared/package*.json ./shared/
COPY orchestrator/package*.json ./orchestrator/
COPY extractors/hiringcafe/package*.json ./extractors/hiringcafe/
COPY extractors/startupjobs/package*.json ./extractors/startupjobs/
COPY extractors/workingnomads/package*.json ./extractors/workingnomads/

# Install production Node dependencies only. Install scripts, and npm's
# implicit `node-gyp rebuild` for packages with a binding.gyp, run in `npm
# rebuild` instead of `npm ci`: npm ci reads package fields from the lockfile,
# which does not record better-sqlite3 13's `gypfile: false`, so it would
# compile that package (failing here, with no compiler) instead of loading its
# bundled binary. With the hidden lockfile moved aside, rebuild reads each
# package's own package.json; it is put back afterwards for later npm commands.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspaces --include-workspace-root --omit=dev \
    --no-audit --no-fund --progress=false --ignore-scripts \
    && mv node_modules/.package-lock.json /tmp/hidden-lock.json \
    && npm rebuild \
    && mv /tmp/hidden-lock.json node_modules/.package-lock.json

FROM os-base AS tectonic

ARG TARGETARCH
ENV TECTONIC_VERSION=0.17.0

# Install Tectonic for local LaTeX resume rendering.
# Both architectures use upstream's static musl build, which needs no system
# libraries; map Docker's target architecture to the matching release asset
# explicitly.
RUN set -eux; \
    case "${TARGETARCH}" in \
        amd64) tectonic_arch="x86_64-unknown-linux-musl"; tectonic_sha256="8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7" ;; \
        arm64) tectonic_arch="aarch64-unknown-linux-musl"; tectonic_sha256="b10954a95404f3ab2328d2fa59a5ebab8e657f893fab096f98be8db7c0c979b8" ;; \
        *) echo "Unsupported TARGETARCH for Tectonic: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    tectonic_asset="tectonic-${TECTONIC_VERSION}-${tectonic_arch}.tar.gz"; \
    curl --proto '=https' --tlsv1.2 -fsSL \
        "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/${tectonic_asset}" \
        -o /tmp/tectonic.tar.gz; \
    echo "${tectonic_sha256}  /tmp/tectonic.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/tectonic.tar.gz -C /tmp; \
    install -m 0755 "/tmp/tectonic" /usr/local/bin/tectonic; \
    rm -f /tmp/tectonic.tar.gz /tmp/tectonic

# Tectonic's TeX files for a plain article, letter and geometry, baked in so
# those compile offline and a recreated container never downloads them again.
# The config (~/.config/tectonic/config.toml) points every tectonic run at a
# fixed bundle, and the build fails if that bundle's digest changes or any
# other bundle gets cached. Compiling the warm-up documents fills the cache
# (~/.cache/tectonic, under bundles/data/<bundle digest>/) with what they
# need; a CV needing a file outside it fetches that file from the same bundle
# when online.
ENV TECTONIC_BUNDLE_URL=https://data1b.fullyjustified.net/tlextras-2022.0r0.tar
ENV TECTONIC_BUNDLE_DIGEST=6ffe055852f8faf66c0acbe1a7fb27f87b869a90bad1204f3bf4d9683f597c7c
RUN --mount=type=bind,source=scripts/tectonic,target=/tmp/warmup-docs \
    set -eux; \
    mkdir -p /root/.config/tectonic /tmp/warmup; \
    printf '[[default_bundles]]\nurl = "%s"\n' "${TECTONIC_BUNDLE_URL}" \
        > /root/.config/tectonic/config.toml; \
    cp /tmp/warmup-docs/*.tex /tmp/warmup/; \
    for tex in /tmp/warmup/*.tex; do tectonic --chatter minimal "$tex"; done; \
    d=/root/.cache/tectonic/bundles/data; \
    u=$(printf '%s' "${TECTONIC_BUNDLE_URL}" | sed 's/:/,58,/g; s#/#,47,#g'); \
    test "$(ls -A "$d" | LC_ALL=C sort)" = "$(printf '%s\n' "${TECTONIC_BUNDLE_DIGEST}" "${TECTONIC_BUNDLE_DIGEST}.index" "$u.prefetch" | LC_ALL=C sort)"; \
    test -d "$d/${TECTONIC_BUNDLE_DIGEST}"; \
    test -n "$(ls -A "$d/${TECTONIC_BUNDLE_DIGEST}")"; \
    rm -rf /tmp/warmup

# ============================================================================
# PRODUCTION STAGE
# ============================================================================
FROM runtime-node-deps AS production

# Copy production-only runtime assets from sibling stages.
COPY --from=tectonic /usr/local/bin/tectonic /usr/local/bin/tectonic
COPY --from=tectonic /root/.config/tectonic /root/.config/tectonic
COPY --from=tectonic /root/.cache/tectonic /root/.cache/tectonic
COPY --from=python-deps /usr/local/lib/python3.13/dist-packages /usr/local/lib/python3.13/dist-packages
# Node Playwright's one browser, Chromium headless shell (HTML-CV rendering).
# Hiring Cafe and manual job import drive Camoufox, from its own cache below.
COPY --from=node-deps /ms-playwright /ms-playwright
COPY --from=camoufox /root/.cache/camoufox /root/.cache/camoufox
# Fail the build unless the camoufox-js the app launches with accepts this
# Camoufox, using the check camoufox-js itself runs at every launch.
RUN node -e ' \
    const dirs = ["/app/orchestrator", "/app/extractors/hiringcafe"]; \
    const paths = new Set(dirs.map((d) => require.resolve("camoufox-js/dist/pkgman.js", { paths: [d] }))); \
    (async () => { \
      for (const p of paths) { \
        const pkgman = await import(p); \
        pkgman.launchPath(); \
        console.log("camoufox-js at " + p + " accepts Camoufox " + pkgman.installedVerStr()); \
      } \
    })().catch((error) => { console.error(error.message); process.exit(1); });'

# Copy built assets and runtime source code.
COPY --from=client-build /app/orchestrator/dist ./orchestrator/dist
COPY shared ./shared
COPY orchestrator ./orchestrator
COPY extractors/hiringcafe ./extractors/hiringcafe
COPY extractors/jobspy ./extractors/jobspy
COPY extractors/startupjobs ./extractors/startupjobs
COPY extractors/workingnomads ./extractors/workingnomads
COPY extractors/himalayas ./extractors/himalayas
COPY extractors/weworkremotely ./extractors/weworkremotely
COPY extractors/jobicy ./extractors/jobicy

# Bake user-editable prompt YAMLs into the image as a fallback so a fresh
# `docker compose up` works even before the host-side bind mount is wired.
COPY prompts ./prompts

ENV PROMPTS_DIR=/app/prompts

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:3001/health || exit 1

WORKDIR /app/orchestrator
CMD ["sh", "-c", "mkdir -p \"$CODEX_HOME\" && npx tsx src/server/db/migrate.ts && npm run start"]
