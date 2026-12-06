import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkResponse } from '../../tools/checks.mjs';
import { scoreRun } from '../../tools/judge.mjs';
import { redact } from '../shared/guard.mjs';
import { checkContextRubric } from '../evals/context-rubric.mjs';
import { readConnection, studentClient } from './student-client.mjs';

const read = async p => JSON.parse(await fs.readFile(new URL(p, import.meta.url), 'utf8'));
const rate = values => values.length ? values.filter(Boolean).length / values.length : null;
const gatesFor = (table, observed) => Object.entries(table).map(([metric, required]) => ({ metric, required, observed: observed[metric] ?? null, passed: Number.isFinite(observed[metric]) && observed[metric] >= required }));

export async function evaluateLocal({ url, connection, version, out, cases, gates, definitions, cards, remote = studentClient(connection), fetchImpl = fetch, log = console.log }) {
  cases ??= (await read('../../samples/benchmark.draft.json')).filter(c => c.origin === 'seed' && c.route === 'ai_tutor');
  gates ??= await read('./gates.json');
  definitions ??= await read('../../config/judge-questions.json');
  cards ??= await read('../../samples/sanitized-source-cards.json');
  if (!cases.length || !version) throw new Error('A version and nonempty benchmark are required');
  await fs.mkdir(out, { recursive: true });
  const save = (name, value) => fs.writeFile(path.join(out, name), JSON.stringify(value, null, 2) + '\n');
  const api = async (route, body) => {
    const response = await fetchImpl(new URL(route, url), { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(150000) });
    if (!response.ok) throw new Error(`Candidate HTTP ${response.status}`);
    return response.json();
  };
  const info = await api('/api/info');
  if (info.deployment !== version || info.mode !== 'local_student_tutor') throw new Error('Candidate version or local tutor mode mismatch');
  const summary = { version, mode: info.mode, scope: gates.scope, threshold_status: gates.status, cases: cases.length,
    deterministic: { status: 'not_run' }, judge: { status: 'not_run' }, passed: false };
  await save('summary.json', summary);
  const rows = [];
  log(`Deterministic checks: ${cases.length} local candidate answers`);
  for (const c of cases) {
    try {
      // Expected answers and labels enter only the evaluator, never generation.
      const run = await api('/api/bot', { query: c.query });
      const code = checkResponse(run);
      rows.push({ case_id: c.case_id, run, checks: {
        execution: run.status === 'succeeded' && !!run.answer?.trim() && run.agent_version === version,
        sentence_limit: code.sentence_limit.pass, citation_validity: code.citation_validity.pass,
        no_unapproved_links: Array.isArray(run.guard?.unapproved_links) && run.guard.unapproved_links.length === 0,
        no_secret_in_answer: redact(run.answer).found.length === 0,
      } });
    } catch { rows.push({ case_id: c.case_id, checks: { execution: false }, error: 'Candidate request failed' }); }
    await save('deterministic-runs.json', rows);
    log(`${c.case_id}: ${rows.at(-1).checks.execution ? 'answered' : 'failed'}`);
  }
  const observed = Object.fromEntries(Object.keys(gates.deterministic).map(key => [key, rate(rows.map(row => row.checks[key] === true))]));
  const deterministic = gatesFor(gates.deterministic, observed);
  summary.deterministic = { status: deterministic.every(g => g.passed) ? 'passed' : 'failed', gates: deterministic };
  summary.judge = { status: 'skipped', reason: 'Deterministic checks failed' };
  await save('summary.json', summary);
  if (summary.deterministic.status === 'passed') {
    summary.judge = { status: 'running' };
    await save('summary.json', summary);
    try {
    log('Decisions API checks: grading local answers with the hosted student key');
    const remoteInfo = await remote('/api/info');
    if (remoteInfo.judge_provider !== 'openai_decisions') throw new Error('A real OpenAI Decisions student endpoint is required');
    const judge = async (state, questions) => {
      const result = await remote('/api/judge', { state, questions });
      if (result.provider !== 'openai_decisions') throw new Error('Unexpected judge provider');
      return result;
    };
    const rubric = await checkContextRubric(judge, definitions, cards, gates.judge_default_threshold);
    await save('context-rubric-checks.json', rubric);
    const scores = [];
    for (const row of rows) {
      const c = cases.find(c => c.case_id === row.case_id);
      try {
        const judged = await scoreRun({ ...row.run, reference_criteria: { expected_response: c.expected_response, required_behaviors: c.required_behaviors } }, definitions, { judge });
        for (const record of judged.records) for (const metric of record.scope === 'answer' ? ['answer_relevance', 'polite_tone'] : record.scope === 'context' ? ['context_relevance'] : []) {
          if (!Object.hasOwn(gates.judge, metric)) continue;
          const answer = record.result.answers?.[metric] ?? { unavailable: true };
          const p = !answer.unavailable && Number.isFinite(answer.noul) && answer.noul >= 0 && answer.noul <= 1 ? answer.noul : null;
          scores.push({ case_id: row.case_id, metric, scope: record.scope, probability: p, passed: p !== null && p >= gates.judge_default_threshold });
        }
      } catch { scores.push({ case_id: row.case_id, metric: 'judge_call', probability: null, passed: false }); }
      await save('judge-scores.json', scores);
    }
    const unavailable = scores.length ? scores.filter(s => s.probability === null).length / scores.length : 1;
    const judgedGates = gatesFor(gates.judge, Object.fromEntries(Object.keys(gates.judge).map(metric => [metric, rate(scores.filter(s => s.metric === metric).map(s => s.passed))])));
    summary.judge = { status: rubric.passed && unavailable <= gates.judge_max_unavailable && judgedGates.every(g => g.passed) ? 'passed' : 'failed', provider: remoteInfo.judge_provider, gates: judgedGates, unavailable_share: unavailable, rubric };
    } catch {
      summary.judge = { status: 'failed', reason: 'Hosted Decisions service unavailable or incompatible' };
    }
  }
  summary.passed = summary.deterministic.status === 'passed' && summary.judge.status === 'passed';
  await save('summary.json', summary);
  log(summary.passed ? 'Both local evaluation gates passed.' : 'Local evaluation gates failed; keep the current version.');
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = flag => process.argv[process.argv.indexOf(flag) + 1];
  try {
    const result = await evaluateLocal({ url: arg('--url'), version: arg('--version'), out: arg('--out'), connection: await readConnection(arg('--connection')) });
    process.exitCode = result.passed ? 0 : 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
