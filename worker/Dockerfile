FROM node:22-alpine

WORKDIR /app
COPY worker/worker.mjs ./worker.mjs

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

CMD ["node", "worker.mjs"]
