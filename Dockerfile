FROM node:24-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7860 \
    MOBILE_COOKIE_SECURE=true

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node server.mjs ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node data ./data

RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

EXPOSE 7860

CMD ["node", "server.mjs"]
