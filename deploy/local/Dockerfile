# The whole tutor stack in one container for a laptop: gateways, agent processes, fake SQS, and the model
# through the student-key bridge. Postgres is its own container (compose.yaml). Build from the repo root:
#   docker compose -f deploy/local/compose.yaml up --build
FROM node:22-bookworm-slim
WORKDIR /app
COPY deploy/package.json deploy/package-lock.json deploy/
RUN cd deploy && npm ci --omit=dev --ignore-scripts && npm cache clean --force
# Same files the AWS image ships, plus the lab helpers the bridge and evals reuse. No datasets, no keys:
# the student connection file is mounted read-only at run time, never copied into the image.
COPY tools tools
COPY config/classroom.json config/judge-questions.json config/
COPY prompts/tutor-deployed.txt prompts/
COPY samples/sanitized-source-cards.json samples/
COPY deploy/shared deploy/shared
COPY deploy/server-gateway deploy/server-gateway
COPY deploy/llm-gateway deploy/llm-gateway
COPY deploy/mcp-gateway deploy/mcp-gateway
COPY deploy/mcp-servers deploy/mcp-servers
COPY deploy/agent deploy/agent
COPY deploy/local deploy/local
ENV NODE_ENV=production PUBLIC_HOST=0.0.0.0 PORT=8080 MODEL_BRIDGE=student
USER node
WORKDIR /app/deploy
EXPOSE 8080
CMD ["node", "local/run.mjs"]
