// Shared helpers for Vercel serverless functions.
// Serverless has no setInterval and no reliable filesystem, so freshness is
// request-driven: if the in-memory latest cycle is missing or older than the
// TTL, the request itself triggers a fresh cycle. History is best-effort
// in-memory per instance (resets on cold start) — never fabricated.
import { runCycle, getLatest, getHistory, thresholds } from '../src/agent.js';

const TTL_MS = Number(process.env.AGENT_INTERVAL_MS || 60_000);
let inFlight = null;

export async function ensureFresh() {
  const latest = getLatest();
  if (latest && Date.now() - Date.parse(latest.at) < TTL_MS) return latest;
  if (!inFlight) {
    inFlight = runCycle().finally(() => { inFlight = null; });
  }
  return inFlight;
}

export function sendJson(res, code, body) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.setHeader('access-control-allow-origin', '*');
  res.end(JSON.stringify(body, null, 2));
}

export async function readBody(req) {
  if (req.body != null) {
    return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || '{}');
}

export const briefPayload = (latest) => ({
  at: latest.at, status: latest.status, brief: latest.brief,
  sources: latest.sources, attribution: latest.attribution,
});

export const historyPayload = (n) => getHistory(n).map((h) => ({
  at: h.at, status: h.status, tps: h.network.tpsLatest,
  solUsd: h.market.sol.priceUsd, breadthPct: h.market.ecosystem.breadthPct,
}));

export { runCycle, getHistory, thresholds };

// --- Minimal MCP (JSON-RPC 2.0 over HTTP), same tools as server.js ---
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
    description: 'Recent agent cycles (status, TPS, SOL price) for trend checks. Best-effort in-memory on serverless.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Max cycles, default 20' } } },
  },
];

export async function mcp(body) {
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
    const latest = await ensureFresh();
    let payload;
    if (name === 'get_pulse') payload = latest;
    else if (name === 'get_brief') payload = briefPayload(latest);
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

export const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error(err);
    sendJson(res, 502, { error: String(err.message || err) });
  }
};
