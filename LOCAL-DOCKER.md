# Run the student tutor locally

Requirements: Node 22+ and Docker Desktop running Linux containers. You need only the shared student key and your email, not an AWS account or an OpenAI key.

Connect once from the repository root, using hidden key entry:

```sh
node tools/lab.mjs connect --email you@example.com
```

Keep this connection pointed at the hosted classroom endpoint. The default endpoint supports `/api/generate` and `/api/judge`; the AWS production tutor currently does not expose the required generation relay. The key stays in ignored `config/student.connection.local.json`.

Start the local deployment watcher:

```sh
node tools/local-docker.mjs
```

It builds a frozen snapshot in Docker, runs code tests, starts a private candidate, evaluates its actual answers, then runs the real Decisions API judge using your student connection. Only after both gates pass does `http://127.0.0.1:8787` serve that candidate. Before the first pass, the URL returns "No version has passed local evaluations yet."

Edit `prompts/tutor-local.txt`, `deploy/mcp-servers/source-search.mjs`, `deploy/local/student-server.mjs` or the source cards to change the local tutor. The watcher rebuilds and reevaluates after saves settle. It also watches the evaluator and its configuration. If files change during evaluation, that stale candidate is discarded and the new snapshot is evaluated. Failed candidates never replace the active version; there is no rollback step. A failed snapshot is not retried endlessly: edit a watched file or restart the command to retry it.

Use `--port 8788` to select another localhost port. `--once` evaluates one snapshot and serves it without watching. Ctrl+C stops the local containers and proxy. Evaluation evidence remains under `private-data/local-docker/<session>/<snapshot>/evals/`; `summary.json` records the version and both gate outcomes. Images remain in Docker's build cache for reuse.

Restart the watcher after editing the watcher itself (`tools/local-docker.mjs`) or its promotion logic (`deploy/local/release.mjs`). Application, prompt, retrieval and evaluator changes are loaded from each new snapshot automatically.

Open the local URL and enter your student key. To use the existing CLI against it, temporarily set `COHORT_URL=http://127.0.0.1:8787` in your terminal and run `node tools/lab.mjs ask "What is RAG?"`. Do not run `connect --url` against localhost: the saved connection is the hosted AI relay used by Docker.

This mode runs the tutor's prompt, retrieval and HTTP server locally. Generation and judging still use the hosted classroom service, consume its quota, and require internet access. A Docker change never triggers an AWS deployment. Local changes are not pushed to GitHub by this command.

This is a student tutor, not the complete production MCP/session/container stack. Its local gates in `deploy/local/gates.json` check execution, citations, sentence length, links, secrets and the three Decisions metrics. They do not certify production MCP permissions or session isolation. All seed benchmark questions are evaluated. The dataset and thresholds remain draft, not SME calibrated. The production release gates are unchanged.

The student connection is mounted read-only at runtime, excluded from image snapshots and never printed. No scripted model is used by this command. Missing Docker, invalid credentials, quota exhaustion, unavailable judge results or failed evaluations cannot promote a candidate.
