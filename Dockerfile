# There is nothing to build: Lattitude has no dependencies. Only the ping program is added.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
RUN apk add --no-cache iputils-ping && mkdir /data && chown node:node /data
ENV NODE_ENV=production LATTITUDE_DATA=/data
WORKDIR /app
COPY package.json LICENSE ./
COPY server ./server
COPY public ./public
USER node
VOLUME /data
EXPOSE 4528
HEALTHCHECK --interval=1m --timeout=5s --start-period=20s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 4528}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/index.js"]
