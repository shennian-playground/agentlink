# Go 中转镜像（独立于 Node relay；每个节点各跑一个 Node relay）
FROM golang:1.26-alpine AS build

WORKDIR /src
COPY go.mod ./
COPY relay ./relay
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/agentlink-go-relay ./relay

FROM alpine:3.20
RUN adduser -D -u 10001 agentlink && mkdir -p /data && chown agentlink /data
COPY --from=build /out/agentlink-go-relay /usr/local/bin/agentlink-go-relay
USER agentlink
ENV AGENTLINK_DATA_DIR=/data \
    AGENTLINK_HOST=0.0.0.0 \
    AGENTLINK_PORT=7777
VOLUME ["/data"]
EXPOSE 7777
ENTRYPOINT ["/usr/local/bin/agentlink-go-relay"]
