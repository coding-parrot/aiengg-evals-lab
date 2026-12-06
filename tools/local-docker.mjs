// node tools/local-docker.mjs [--once] [--port 8787]
// A host proxy switches between immutable Docker candidates only after both real evaluation stages pass.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readConnection } from '../deploy/local/student-client.mjs';
import { releaseCandidate } from '../deploy/local/release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const selected = ['tools', 'deploy/local', 'deploy/shared/guard.mjs', 'deploy/mcp-servers/source-search.mjs',
  'deploy/evals/context-rubric.mjs', 'prompts', 'config/classroom.json', 'config/judge-questions.json',
  'samples/benchmark.draft.json', 'samples/sanitized-source-cards.json', 'cohort.html'];
const excluded = name => name === 'node_modules' || name === '.git' || name.startsWith('.') || /\.(local|private)\.json$/.test(name);

export async function sourceSnapshot(base = root) {
  const files = new Map();
  const visit = async relative => {
    if (relative.split(/[\\/]/).some(excluded)) return;
    const full = path.join(base, relative), stat = await fs.lstat(full);
    if (stat.isSymbolicLink()) throw new Error(`Source symlinks are not supported: ${relative}`);
    if (stat.isDirectory()) { for (const entry of (await fs.readdir(full)).sort()) await visit(path.join(relative, entry)); }
    else files.set(relative.replaceAll('\\', '/'), await fs.readFile(full));
  };
  for (const p of selected) await visit(p);
  const hash = createHash('sha256');
  for (const [p, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) hash.update(p).update('\0').update(String(content.length)).update('\0').update(content);
  return { version: hash.digest('hex'), files };
}

export async function main() {
  const connectionFile = path.join(root, 'config/student.connection.local.json');
  await readConnection(connectionFile);
  const controller = new AbortController(), containers = new Set();
  let active = null, stopping = false;
  const command = (exe, args, { capture = false, cleanup = false } = {}) => new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: root, shell: false, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', ...(cleanup ? {} : { signal: controller.signal }) });
    let stdout = '';
    child.stdout?.on('data', chunk => { stdout += chunk; });
    // Commands never receive the student key as an argument or environment variable.
    child.on('error', error => reject(new Error(error.code === 'ENOENT' ? `${exe} is unavailable. Install/start Docker Desktop, then retry.` : 'Local command interrupted')));
    child.on('exit', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(`${exe} ${args[0]} failed (${code})`)));
  });
  await command('docker', ['info'], { capture: true });
  const portIndex = process.argv.indexOf('--port'), port = portIndex < 0 ? 8787 : Number(process.argv[portIndex + 1]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use --port between 1024 and 65535');
  const proxy = http.createServer((req, res) => {
    if (!active) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'No version has passed local evaluations yet.' })); }
    const target = new URL(active.url);
    const upstream = http.request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Local container unavailable'); });
    req.pipe(upstream);
  });
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(port, '127.0.0.1', resolve); });
  const stop = () => { stopping = true; controller.abort(); proxy.closeAllConnections(); proxy.close(); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  const state = path.join(root, 'private-data/local-docker', randomUUID());
  const remove = async candidate => { await command('docker', ['rm', '-f', candidate.name], { capture: true, cleanup: true }).catch(() => {}); containers.delete(candidate.name); };
  let attempted;
  console.log(`Local URL: http://127.0.0.1:${port}. Builds are gated; Ctrl+C stops this local session.`);
  try {
    while (!stopping) {
      const snapshot = await sourceSnapshot();
      if (snapshot.version !== attempted) {
        // Wait for saves to settle; never build an actively changing tree.
        await new Promise(resolve => setTimeout(resolve, 1500));
        if ((await sourceSnapshot()).version !== snapshot.version) continue;
        attempted = snapshot.version;
        const workspace = path.join(state, snapshot.version), source = path.join(workspace, 'source'), out = path.join(workspace, 'evals');
        for (const [p, content] of snapshot.files) { await fs.mkdir(path.dirname(path.join(source, p)), { recursive: true }); await fs.writeFile(path.join(source, p), content); }
        const image = `aiengg-local:${snapshot.version.slice(0, 16)}`;
        console.log(`Evaluating local snapshot ${snapshot.version.slice(0, 12)}. Evidence: ${out}`);
        try {
          const result = await releaseCandidate(snapshot.version, {
            build: () => command('docker', ['build', '-f', path.join(source, 'deploy/local/Dockerfile'), '-t', image, source]),
            test: () => command('docker', ['run', '--rm', '--entrypoint', 'node', image, '--test', 'tools/checks.test.mjs', 'deploy/local/student.test.mjs']),
            start: async () => {
              const name = `aiengg-local-${randomUUID()}`; containers.add(name);
              try {
                const user = typeof process.getuid === 'function' ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
                await command('docker', ['run', '--detach', '--rm', '--name', name, ...user, '--publish', '127.0.0.1::8787', '--mount', `type=bind,source=${connectionFile},target=/run/student.json,readonly`, '--env', `LOCAL_VERSION=${snapshot.version}`, image], { capture: true });
                const mapping = await command('docker', ['port', name, '8787/tcp'], { capture: true });
                if (!/^127\.0\.0\.1:\d+$/.test(mapping)) throw new Error('Unexpected Docker port binding');
                const url = `http://${mapping}`;
                for (let i = 0; i < 60; i++) {
                  if (stopping) throw new Error('Stopped');
                  const healthy = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) }).then(r => r.ok).catch(() => false);
                  if (healthy) return { name, url };
                  await new Promise(resolve => setTimeout(resolve, 1000));
                }
                throw new Error('Candidate did not become ready. Check the saved classroom connection.');
              } catch (error) { await remove({ name }); throw error; }
            },
            evaluate: async candidate => {
              await command(process.execPath, [path.join(source, 'deploy/local/evaluate.mjs'), '--url', candidate.url, '--connection', connectionFile, '--version', snapshot.version, '--out', out]);
              return JSON.parse(await fs.readFile(path.join(out, 'summary.json'), 'utf8'));
            },
            currentVersion: async () => stopping ? null : (await sourceSnapshot()).version,
            promote: async candidate => { const previous = active; active = candidate; if (previous) await remove(previous); },
            dispose: remove,
          });
          console.log(result.promoted ? `Deployed locally at http://127.0.0.1:${port}` : `Candidate not deployed: ${result.reason}`);
        } catch (error) { if (!stopping) console.error(`${error.message}. The current local version stays in place.`); }
        if (process.argv.includes('--once') && !active) { process.exitCode = 1; break; }
      }
      if (process.argv.includes('--once')) { await new Promise(resolve => { if (stopping) resolve(); else controller.signal.addEventListener('abort', resolve, { once: true }); }); break; }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } finally {
    proxy.closeAllConnections(); proxy.close();
    for (const name of containers) await remove({ name });
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
