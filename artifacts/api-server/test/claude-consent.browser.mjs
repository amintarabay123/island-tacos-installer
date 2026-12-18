// Node 24: run `node test/claude-consent.browser.mjs` from artifacts/api-server,
// then open http://localhost:9041/api/test-consent and click Run browser test.
// This standalone fixture never loads the app, real accounts or the database.
import { registerHooks } from 'node:module';
import express from 'express';
import { randomBytes, createHash } from 'node:crypto';

registerHooks({ resolve(id, context, next) {
  if (context.parentURL?.endsWith('.ts') && id.startsWith('.') && !id.endsWith('.ts')) return next(id + '.ts', context);
  return next(id, context);
}});
const { connector } = await import('../src/mcp/server.ts');
const app = express();
const origin = process.env.NODE_ENV === 'development' && process.env.REPLIT_DEV_DOMAIN
  ? `https://${process.env.REPLIT_DEV_DOMAIN}` : 'http://localhost:9041';
const owner = 'browser-test-only';
const entries = new Map();
const tx = {
  limit: async () => true,
  get: async (kind, key) => entries.get(`${kind}:${key}`),
  put: async (kind, key, value) => entries.set(`${kind}:${key}`, value),
  remove: async (kind, key) => entries.delete(`${kind}:${key}`),
};
const random = () => randomBytes(32).toString('base64url');
const start = '/api/test-consent';
app.get(start, (_req, res) => res.type('html').send(`<!doctype html>
  <title>Consent regression test</title><button>Run browser test</button><pre>Ready</pre>
  <script>
    const output = document.querySelector('pre');
    document.querySelector('button').onclick = async () => {
      const popup = window.open('about:blank', 'consent-test');
      output.textContent = '';
      async function waitFor(read) {
        for (let n=0; n<150; n++) {
          const value = read();
          if (value) return value;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Timed out waiting for the consent response');
      }
      try {
        for (const [decision, label] of [['allow','Allow access'],['deny','Cancel']]) {
          popup.location.href = '${start}/' + decision;
          const button = await waitFor(() => [...popup.document.querySelectorAll('button')].find(b => b.textContent === label));
          button.click(); // Native form navigation: never supply an Origin header manually.
          const result = await waitFor(() => popup.document.querySelector('output')?.textContent);
          if (result !== 'PASS ' + decision) throw Error(result);
          output.textContent += 'PASS ' + label + '\\n';
        }
      } catch (e) { output.textContent += 'FAIL: ' + e.message; }
      finally { popup?.close(); }
    };
  </script>`));
app.get(`${start}/:decision`, async (req, res) => {
  const state = random(), verifier = random();
  await tx.put('login', state, {
    client: 'test', state: req.params.decision, owner, resource: origin + '/api/mcp',
    nonce: random(), challenge: random(), binding: createHash('sha256').update(verifier).digest('base64url'),
  });
  res.cookie('__Host-summary-login', verifier, { httpOnly: true, secure: true, path: '/', sameSite: 'lax' });
  res.redirect(`/api/claude/callback?state=${state}&code=fixture`);
});
app.post('/api/claude/consent', (req, res, next) => {
  // Inspect the real handler's redirect, but never send a test code to Claude.
  const redirect = res.redirect.bind(res);
  res.redirect = (status, location) => {
    const url = new URL(location), params = url.searchParams;
    const decision = params.get('state'), code = params.get('code');
    const correct = status === 303 && req.get('origin') === origin &&
      url.origin + url.pathname === 'https://claude.ai/api/mcp/auth_callback' &&
      ((decision === 'allow' && entries.has('code:' + code) && !params.has('error')) ||
       (decision === 'deny' && !params.has('code') && params.get('error') === 'access_denied'));
    entries.delete('code:' + code);
    return redirect(303, `${start}/result/${correct ? decision : 'failed'}`);
  };
  next();
});
app.get(`${start}/result/:decision`, (req, res) => {
  const result = ['allow','deny'].includes(req.params.decision) ? `PASS ${req.params.decision}` : 'FAIL';
  res.type('html').send(`<output>${result}</output>`);
});
app.use(connector({ origin, owner, store: { write: fn => fn(tx), allowed: async () => false },
  identity: { subject: async () => owner } }, async () => undefined));
app.listen(origin.startsWith('https:') ? Number(process.env.PORT) : 9041, origin.startsWith('https:') ? '0.0.0.0' : '127.0.0.1');
