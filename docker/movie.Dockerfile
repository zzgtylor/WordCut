FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* && ffmpeg -version && ffprobe -version \
 && ffmpeg -hide_banner -encoders | grep -w libx264 \
 && ffmpeg -hide_banner -encoders | grep -w aac \
 && ffmpeg -hide_banner -bsfs | grep -w setts
WORKDIR /home/node
COPY --chown=node:node serve.mjs /home/node/serve.mjs
USER node
EXPOSE 10000
CMD ["node","--max-old-space-size=96","serve.mjs"]
