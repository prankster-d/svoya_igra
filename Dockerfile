FROM node:24-alpine
WORKDIR /app
RUN mkdir /app/runtime && chown node:node /app/runtime
COPY server.mjs ./
COPY data/ data/
COPY host/ host/
COPY web/ web/
USER node
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=4s --start-period=5s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--max-old-space-size=128","server.mjs"]
