# syntax=docker/dockerfile:1
FROM golang:1.25-bookworm AS build
ARG MINIO_VERSION=RELEASE.2025-10-15T17-29-55Z
ARG MC_VERSION=RELEASE.2025-08-13T08-35-41Z
ENV CGO_ENABLED=0 GOBIN=/out GOMAXPROCS=2 GOFLAGS=-p=2
RUN go install "github.com/minio/minio@${MINIO_VERSION}" \
    && go install "github.com/minio/mc@${MC_VERSION}"
RUN set -eu; \
    mkdir -p /licenses/minio /licenses/mc; \
    server_dir="$(go mod download -json "github.com/minio/minio@${MINIO_VERSION}" | awk -F '"' '/"Dir":/ {print $4}')"; \
    client_dir="$(go mod download -json "github.com/minio/mc@${MC_VERSION}" | awk -F '"' '/"Dir":/ {print $4}')"; \
    cp "$server_dir/LICENSE" /licenses/minio/; \
    cp "$client_dir/LICENSE" /licenses/mc/; \
    if [ -f "$server_dir/CREDITS" ]; then cp "$server_dir/CREDITS" /licenses/minio/; fi; \
    if [ -f "$client_dir/CREDITS" ]; then cp "$client_dir/CREDITS" /licenses/mc/; fi

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data /home/minio \
    && chown -R 1000:1000 /data /home/minio
COPY --from=build /out/minio /usr/local/bin/minio
COPY --from=build /out/mc /usr/local/bin/mc
COPY --from=build /licenses /licenses
ENV HOME=/home/minio
USER 1000:1000
EXPOSE 9000 9001
ENTRYPOINT ["/usr/local/bin/minio"]
CMD ["server", "/data", "--console-address", ":9001"]
