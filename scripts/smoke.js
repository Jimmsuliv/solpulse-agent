// Smoke test: boot server on a scratch port, hit the main endpoints,
// verify real (non-mock) data flows. Usage: npm run smoke
import { spawn } from 'node:child_process';

const PORT = 4199;
const base = `http://localhost:${PORT}`;
const server = spawn('node', ['server.js'], {
  env: { ...process.env, PORT: String(PORT), AGENT_INTERVAL_MS: '3600000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};

try {
  for (let i = 0; i < 30; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* booting */ }
    await sleep(1000);
  }

  const status = await (await fetch(`${base}/api/status`)).json();
  check('status verdict', ['NORMAL', 'WATCH', 'ALERT'].includes(status.status), status.status);
  check('real TPS from RPC', status.network.tpsLatest > 0, `${status.network.tpsLatest} TPS, epoch ${status.network.epoch}`);
  check('real SOL price from CoinGecko', status.market.sol.priceUsd > 0, `$${status.market.sol.priceUsd}`);
  check('ecosystem breadth', status.market.ecosystem.tracked > 10, `${status.market.ecosystem.tracked} coins tracked`);
  check('brief cites sources', /\[CG-1\]/.test(status.brief) && /\[RPC-2\]/.test(status.brief));
  check('attribution present', /CoinGecko/.test(status.attribution));

  const run = await (await fetch(`${base}/api/run`, { method: 'POST' })).json();
  check('manual cycle runs', run.cycle >= 1 && run.at >= status.at);

  const mcpList = await (await fetch(`${base}/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })).json();
  check('MCP tools/list', mcpList.result.tools.length === 3, mcpList.result.tools.map((t) => t.name).join(', '));

  const mcpCall = await (await fetch(`${base}/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_brief', arguments: {} } }),
  })).json();
  check('MCP get_brief', /Solana is/.test(mcpCall.result.content[0].text));

  const html = await (await fetch(`${base}/`)).text();
  check('dashboard HTML + attribution', html.includes('SolPulse') && html.includes('provided by'));
} catch (err) {
  check('smoke run', false, String(err.message || err));
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASS');
process.exit(failures ? 1 : 0);
