// npm run docker:dev : a local version of the deployment pipeline. On start, and again whenever you save a
// change to the tutor's code or prompt, it rebuilds the Docker image, redeploys it, waits until the new
// version answers, then runs the same two eval stages as the real pipeline (deterministic, then judge).
//   --limit N   questions per run (default 2, a tenth, as on feature branches; 0 = all 20)
//   --once      deploy and evaluate once, then exit with the eval result
// The model calls go through the class's shared student key (saved by `node tools/lab.mjs connect`).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const limit = arg('--limit') ?? '2', once = process.argv.includes('--once');
const url = 'http://127.0.0.1:8080', localKey = 'local-student-key-0123456789abcdef';
const compose = ['compose', '-f', path.join(root, 'deploy/local/compose.yaml')];
const connection = path.join(root, 'config/student.connection.local.json');
if (!fs.existsSync(connection)) { console.error('Run `node tools/lab.mjs connect` first: the local stack uses your shared student key.'); process.exit(1); }
const { email } = JSON.parse(fs.readFileSync(connection, 'utf8'));

// Changes here mean a redeploy: the same paths the real pipeline watches, plus the local stack.
const WATCH = ['deploy/agent', 'deploy/shared', 'deploy/server-gateway', 'deploy/llm-gateway', 'deploy/mcp-gateway', 'deploy/mcp-servers', 'deploy/local', 'deploy/evals', 'tools', 'prompts', 'samples/sanitized-source-cards.json', 'samples/benchmark.draft.json', 'config/judge-questions.json'];
const IGNORE = /node_modules|eval-output|\.test\.mjs$|~$|\.swp$/;

const run = (cmd, args, env = {}) => new Promise(resolve => {
  const child = spawn(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  child.on('exit', code => resolve(code ?? 1));
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(version) {
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(`${url}/api/info`, { headers: { Authorization: `Bearer ${localKey}`, 'X-Student-Email': email } });
      if (r.ok && (await r.json()).deployment === version) return true;
    } catch { /* not up yet */ }
    await sleep(1000);
  }
  return false;
}

let busy = false, again = false, round = 0;
async function cycle(reason) {
  if (busy) { again = true; return; }
  busy = true; round++;
  const version = `local-${Date.now().toString(36)}`, t0 = Date.now();
  console.log(`\n=== Round ${round}: ${reason}. Building and deploying ${version} ===`);
  let code = await run('docker', [...compose, 'up', '-d', '--build', '--remove-orphans'], { APP_VERSION: version });
  if (code === 0 && !(await waitFor(version))) { console.error('The new version did not answer within 90 s. Logs: docker compose -f deploy/local/compose.yaml logs tutor'); code = 1; }
  if (code === 0) {
    console.log(`Deployed in ${Math.round((Date.now() - t0) / 1000)} s. Running evals on ${limit === '0' ? 'all' : limit} question(s)...`);
    code = await run(process.execPath, [path.join(root, 'deploy/evals/run.mjs'), '--url', url, '--email', email, '--limit', limit, '--out', 'deploy/eval-output/local'], { STUDENT_API_KEY: localKey });
    console.log(code === 0 ? '=== Eval gates passed ===' : '=== Eval gates FAILED (details above; files in deploy/eval-output/local) ===');
  }
  busy = false;
  if (once) process.exit(code);
  console.log('Watching for changes. Ctrl+C to stop (the stack keeps running; stop it with npm run docker:down).');
  if (again) { again = false; cycle('more changes arrived during the last round'); }
}

let timer = null;
for (const p of WATCH) {
  const full = path.join(root, p);
  if (!fs.existsSync(full)) continue;
  fs.watch(full, { recursive: fs.statSync(full).isDirectory() }, (_e, file) => {
    if (file && IGNORE.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => cycle(`changed ${path.join(p, file ?? '')}`), 1500);
  });
}
cycle('first start');
