FROM node:22-bookworm-slim
WORKDIR /app
# The orchestrator supplies a frozen, explicitly selected context with no credentials.
COPY --chown=node:node . .
USER node
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "deploy/local/student-server.mjs"]
