// SolPulse Agent — autonomous Solana network x market watchdog.
// Zero dependencies. `node server.js` (Node >= 18). See README.md.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { runCycle, loadHistory, getLatest, getHistory, thresholds } from './src/agent.js';

const PORT = Number(process.env.PORT || 4173);
const INTERVAL_MS = Number(process.env.AGENT_INTERVAL_MS || 60_000);

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body, null, 2));
};

async function ensureLatest() {
  if (!getLatest()) await runCycle();
  return getLatest();
}

// --- Minimal MCP (JSON-RPC 2.0 over HTTP) so other agents can call us ---
const MCP_TOOLS = [
  {
    name: 'get_pulse',
    description: 'Latest SolPulse verdict: Solana network health (TPS, delinquent stake, epoch) + CoinGecko market data (SOL, peg, ecosystem breadth), status NORMAL/WATCH/ALERT with triggered rules and cited sources.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_brief',
    description: 'Latest cited incident/market brief text. Every number traces to a listed CoinGecko or Solana RPC source.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_history',
    description: 'Recent agent cycles (status, TPS, SOL price) for trend checks.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Max cycles, default 20' } } },
  },
];

async function mcp(body) {
  const { id, method, params } = body || {};
  const reply = (result) => ({ jsonrpc: '2.0', id: id ?? null, result });
  if (method === 'initialize') {
    return reply({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'solpulse-agent', version: '0.1.0' },
    });
  }
  if (method === 'tools/list') return reply({ tools: MCP_TOOLS });
  if (method === 'tools/call') {
    const name = params?.name;
    const latest = await ensureLatest();
    let payload;
    if (name === 'get_pulse') payload = latest;
    else if (name === 'get_brief') payload = { at: latest.at, status: latest.status, brief: latest.brief, sources: latest.sources, attribution: latest.attribution };
    else if (name === 'get_history') {
      const n = Math.min(Number(params?.arguments?.limit || 20), 100);
      payload = getHistory(n).map((h) => ({ at: h.at, status: h.status, tps: h.network.tpsLatest, solUsd: h.market.sol.priceUsd }));
    } else {
      return { jsonrpc: '2.0', id: id ?? null, error: { code: -32602, message: `Unknown tool: ${name}` } };
    }
    return reply({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] });
  }
  if (method === 'ping') return reply({});
  return { jsonrpc: '2.0', id: id ?? null, error: { code: -32601, message: `Method not found: ${method}` } };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/') {
      const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const latest = await ensureLatest();
      return json(res, 200, { ...latest, thresholds });
    }
    if (req.method === 'GET' && url.pathname === '/api/brief') {
      const latest = await ensureLatest();
      return json(res, 200, { at: latest.at, status: latest.status, brief: latest.brief, sources: latest.sources, attribution: latest.attribution });
    }
    if (req.method === 'GET' && url.pathname === '/api/history') {
      const n = Math.min(Number(url.searchParams.get('limit') || 50), 200);
      return json(res, 200, getHistory(n).map((h) => ({
        at: h.at, status: h.status, tps: h.network.tpsLatest,
        solUsd: h.market.sol.priceUsd, breadthPct: h.market.ecosystem.breadthPct,
      })));
    }
    if (req.method === 'POST' && url.pathname === '/api/run') {
      return json(res, 200, await runCycle());
    }
    if (req.method === 'POST' && (url.pathname === '/mcp' || url.pathname === '/api/mcp')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return json(res, 200, await mcp(JSON.parse(raw || '{}')));
    }
    if (req.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/api/healthz')) return json(res, 200, { ok: true });
    return json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    return json(res, 502, { error: String(err.message || err) });
  }
});

await loadHistory();
server.listen(PORT, async () => {
  console.log(`SolPulse Agent on http://localhost:${PORT} (cycle every ${INTERVAL_MS / 1000}s)`);
  try {
    const first = await runCycle();
    console.log(`cycle 1: ${first.status} — TPS ${first.network.tpsLatest}, SOL $${first.market.sol.priceUsd}`);
  } catch (err) {
    console.error('first cycle failed:', err.message);
  }
  setInterval(async () => {
    try {
      const r = await runCycle();
      console.log(`cycle ${r.cycle}: ${r.status} — TPS ${r.network.tpsLatest}, SOL $${r.market.sol.priceUsd}`);
    } catch (err) {
      console.error('cycle failed:', err.message);
    }
  }, INTERVAL_MS);
});
