FROM --platform=$BUILDPLATFORM rust:1.99.1-bookworm@sha256:e6f2cff35d0f309acf8433b4f05878ed77092602c5065cc81801177da0bb3a9c AS cadcraft-engine-build
COPY plugins/cadcraft/build-engine.sh plugins/cadcraft/register-cjk.patch /
RUN bash /build-engine.sh

FROM scratch AS cadcraft-engine
COPY --from=cadcraft-engine-build /out/ /

# 构建 Vite 前端产物。
FROM node:24-bookworm-slim AS web-build

RUN npm install --global pnpm@12.6.0

WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts --store-dir=/pnpm/store
COPY --from=cadcraft-engine / /app/plugins/cadcraft/node_modules/.cache/cadcraft-engine/
RUN mkdir -p /tmp/plugin-artifacts && \
    for plugin in multi-format-renderer panorama themes api-stats director-desk sketchup-viewer webdav-sync video-edit cadcraft autocad sketchup; do \
        pnpm --dir "plugins/$plugin" run build && \
        pnpm --dir "plugins/$plugin" pack --pack-destination /tmp/plugin-artifacts || exit 1; \
        set -- "$@" "plugins/$plugin"; \
    done && \
    node scripts/publish-plugin-index.mjs /tmp/plugin-artifacts /tmp/official-plugins "$@"
RUN VITE_PLUGIN_REGISTRY_PATH=/__official-plugins/index.json pnpm --filter @infinite-canvas/web build

# 运行镜像：只启动静态前端，AI 请求由浏览器前台直连用户自己的接口。
FROM nginx:1.27-alpine

COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
COPY --from=web-build /tmp/official-plugins /usr/share/nginx/html/__official-plugins
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/web/docker-entrypoint.sh /docker-entrypoint.d/40-runtime-config.sh
RUN chmod +x /docker-entrypoint.d/40-runtime-config.sh

EXPOSE 3000
