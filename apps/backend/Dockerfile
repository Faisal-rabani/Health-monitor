FROM node:24-bookworm-slim AS manifests
WORKDIR /repo
COPY package*.json ./
COPY apps/backend/package.json apps/backend/
COPY packages/health-engine/package.json packages/health-engine/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/validation/package.json packages/validation/

FROM manifests AS build
RUN npm ci --ignore-scripts --workspace apps/backend --include-workspace-root --no-audit
COPY tsconfig.base.json ./
COPY packages/ packages/
COPY apps/backend/src/ apps/backend/src/
COPY apps/backend/tsconfig.json apps/backend/
RUN npm run build:shared && npm run build -w apps/backend

FROM manifests AS runtime
ENV HOST=0.0.0.0 NODE_ENV=production PORT=4000
RUN npm ci --workspace apps/backend --omit=dev --ignore-scripts --no-audit && npm cache clean --force
COPY --from=build /repo/packages/health-engine/dist packages/health-engine/dist
COPY --from=build /repo/packages/shared-types/dist packages/shared-types/dist
COPY --from=build /repo/packages/validation/dist packages/validation/dist
COPY --from=build /repo/apps/backend/dist apps/backend/dist
USER node
EXPOSE 4000
HEALTHCHECK --timeout=6s --start-period=20s CMD node -e "require('node:https').get({host:'127.0.0.1',port:process.env.PORT,servername:new URL(process.env.API_ORIGIN).hostname,path:'/readyz'},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node","apps/backend/dist/index.js"]
