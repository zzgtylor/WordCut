FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ src/
COPY tools/ tools/
COPY cloud/movie/ cloud/movie/
RUN node_modules/.bin/esbuild cloud/movie/main.ts --platform=node --format=esm --target=node24 --bundle --outfile=/serve.mjs

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* && ffmpeg -version && ffprobe -version
WORKDIR /home/node
COPY --from=build /serve.mjs /home/node/serve.mjs
USER node
EXPOSE 10000
CMD ["node","--max-old-space-size=96","serve.mjs"]
