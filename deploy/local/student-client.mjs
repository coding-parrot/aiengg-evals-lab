import fs from 'node:fs/promises';
import { cohortJson } from '../../tools/cohort-http.mjs';

export async function readConnection(file) {
  let connection;
  try { connection = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw new Error('Connect first: node tools/lab.mjs connect --email YOU@EXAMPLE.COM'); }
  const { url, token, email } = connection;
  if (!token || !email) throw new Error('The saved student connection needs a key and email. Run tools/lab.mjs connect again.');
  const origin = new URL(url);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
    throw new Error('The hosted student connection must be an HTTPS origin. Keep it separate from the local tutor URL.');
  }
  return { url: origin.origin, token, email };
}

export function studentClient(connection, fetchImpl = fetch) {
  return async (route, body) => {
    if (!['/api/info', '/api/generate', '/api/judge'].includes(route)) throw new Error('Unsupported student relay route');
    // Never use a provider key or forward credentials through redirects.
    return cohortJson(new URL(route, connection.url), {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${connection.token}`, 'X-Student-Email': connection.email, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, { fetchImpl });
  };
}
