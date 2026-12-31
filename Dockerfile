# syntax=docker/dockerfile:1
# BuildKit selects only the requested runtime and its dependencies.
FROM node:24-bookworm-slim AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig*.json ./
COPY ops/*-build.* ./ops/
COPY engine/ ./engine/
COPY web/ ./web/
RUN mkdir public && npm run build:engine
COPY public/diagram-worker.js ./public/
COPY client/ ./client/
COPY workers/asset-worker.ts ./workers/
RUN npm run build:team

FROM rust:1.95-slim-bookworm AS server
WORKDIR /build
COPY rust/ ./
ARG TARGETARCH
# Source archives may have timestamps older than a prior build in the Cargo cache.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/build/target,id=boundless-team-${TARGETARCH},sharing=locked \
    find boundless-* -type f -exec touch {} + && \
    cargo build --release --locked -p boundless-team && \
    install -m 0555 target/release/boundless-team /usr/local/bin/boundless-team

FROM scratch AS app
COPY --from=server /usr/local/bin/boundless-team /usr/local/bin/
COPY --chmod=0555 ops/team-container.sh /usr/local/bin/team-container
COPY --chmod=0444 LICENSE /srv/boundless/
COPY --chmod=0444 public/index.html public/base.css public/editor.css public/database.css public/motion.css \
    public/boundless.svg public/favicon.ico public/apple-touch-icon.png public/font-licenses.txt \
    public/bn-*.woff2 /srv/boundless/public/
COPY --from=web /build/team/static/ /srv/boundless/team/static/

FROM python:3.12-slim-bookworm AS team-ai
WORKDIR /srv/boundless
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends curl jq util-linux tzdata && \
    rm -rf /var/lib/apt/lists/* && install -d -o 65532 -g 65532 -m 0700 /var/lib/boundless-team
RUN --mount=type=bind,source=requirements-team.txt,target=/requirements-team.txt \
    --mount=type=cache,target=/root/.cache/pip \
    python -m pip install --disable-pip-version-check --only-binary=:all: -r /requirements-team.txt && python -m pip check
COPY --chmod=0444 notebook_api.py NOTICE.openmausbot ./
COPY --chmod=0444 team/*.py team/zh_vectors.bin ./team/
COPY --from=app /usr/local/bin/ /usr/local/bin/
COPY --from=app /srv/boundless/ /srv/boundless/
# COPY --chmod may also set the mode of newly created parent directories.
RUN find /srv/boundless -type d -exec chmod 0555 {} + && \
    find /srv/boundless -type f -exec chmod 0444 {} +
USER 65532:65532
RUN python -B -c 'import team.worker, team.ai'
HEALTHCHECK --interval=30s --timeout=8s --start-period=20s --retries=3 CMD ["team-container", "health"]
ENTRYPOINT ["team-container"]
CMD ["serve"]

# Keep the Python-free image as the default for docker build .
FROM debian:bookworm-slim AS team
WORKDIR /srv/boundless
RUN apt-get update && apt-get install -y --no-install-recommends curl jq util-linux && \
    rm -rf /var/lib/apt/lists/* && install -d -o 65532 -g 65532 -m 0700 /var/lib/boundless-team
COPY --from=app /usr/local/bin/ /usr/local/bin/
COPY --from=app /srv/boundless/ /srv/boundless/
# COPY --chmod may also set the mode of newly created parent directories.
RUN find /srv/boundless -type d -exec chmod 0555 {} + && \
    find /srv/boundless -type f -exec chmod 0444 {} +
USER 65532:65532
RUN test -r public/index.html && test -r team/static/chunks.json && test -x /usr/local/bin/boundless-team
HEALTHCHECK --interval=30s --timeout=8s --start-period=20s --retries=3 CMD ["team-container", "health"]
ENTRYPOINT ["team-container"]
CMD ["serve"]
