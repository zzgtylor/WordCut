FROM node:24-bookworm-slim AS dependencies
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.config.ts LICENSE ./
COPY src ./src
COPY tools ./tools
COPY schemas ./schemas
COPY scripts ./scripts

FROM dependencies AS package
RUN npm run build:tools && cd build/wordcut && npm install --ignore-scripts --omit=dev --no-audit --no-fund

FROM node:24-alpine AS cli
RUN apk add --no-cache ffmpeg
COPY --from=package /src/build/wordcut /opt/wordcut
USER node
WORKDIR /work
ENTRYPOINT ["node", "/opt/wordcut/cli.js"]
CMD ["--help"]

FROM dependencies AS editor
COPY index.html listening.html feedback.html ./
COPY public ./public
ARG WORDCUT_MODELS
RUN WORDCUT_MODELS="$WORDCUT_MODELS" npm run build

FROM nginx:stable-alpine AS studio
COPY docker/nginx.conf /etc/nginx/nginx.conf
COPY --from=editor /src/dist /srv/wordcut
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=2s --retries=3 CMD wget -qO- http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["nginx", "-g", "daemon off;"]
