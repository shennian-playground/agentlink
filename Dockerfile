# agentlink — 最小镜像（relay 零依赖）
# 单机: docker run -p 7777:7777 -v al-data:/data -e AGENTLINK_ADMIN_TOKEN=xxx agentlink
# 跨机: 另起一个容器跑 go relay，见 docker-compose.yml
FROM node:22-alpine

WORKDIR /app

# 只拷运行必需的东西（repository 里 panel/node_modules、data 都不进来）
COPY package.json ./
COPY src ./src
COPY plugins ./plugins
COPY templates ./templates
COPY agentlink.example.json ./

# 数据目录独立于代码，方便挂卷
ENV AGENTLINK_DATA=/data \
    AGENTLINK_HOST=0.0.0.0 \
    AGENTLINK_PORT=7777

RUN mkdir -p /data && chown -R node:node /app /data
USER node
VOLUME ["/data"]

EXPOSE 7777

# 健康检查：镜像里没有 curl，用 node 自带 fetch
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.AGENTLINK_PORT||7777)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js", "serve", "--log"]
