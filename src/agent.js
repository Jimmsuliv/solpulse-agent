// SolPulse agent core: one cycle = fetch network + market, apply
// transparent deterministic rules, write a cited brief, append history.
// No LLM in the loop: every number in the brief traces to a source below.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fetchMarket } from './coingecko.js';
import { fetchNetwork } from './solana.js';

const HISTORY_FILE = process.env.HISTORY_FILE || new URL('../data/history.jsonl', import.meta.url).pathname;

const TH = {
  tpsWatch: Number(process.env.TH_TPS_WATCH || 1500),
  tpsAlert: Number(process.env.TH_TPS_ALERT || 500),
  delinqStakeWatchPct: Number(process.env.TH_DELINQ_STAKE_WATCH_PCT || 2),
  delinqStakeAlertPct: Number(process.env.TH_DELINQ_STAKE_ALERT_PCT || 5),
  solDropWatchPct: Number(process.env.TH_SOL_DROP_WATCH_PCT || -7),
  solDropAlertPct: Number(process.env.TH_SOL_DROP_ALERT_PCT || -15),
  pegWatchBps: Number(process.env.TH_PEG_WATCH_BPS || 50),
  pegAlertBps: Number(process.env.TH_PEG_ALERT_BPS || 100),
  breadthWatchPct: Number(process.env.TH_BREADTH_WATCH_PCT || 25),
};

const fmt = {
  usd: (v) => (v == null ? 'n/a' : `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`),
  idr: (v) => (v == null ? 'n/a' : `Rp${Math.round(v).toLocaleString('id-ID')}`),
  pct: (v, d = 2) => (v == null ? 'n/a' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`),
  num: (v) => (v == null ? 'n/a' : v.toLocaleString('en-US')),
  big: (v) => (v == null ? 'n/a' : `$${(v / 1e9).toFixed(2)}B`),
};

function evaluate(network, market) {
  const rules = [];
  const add = (level, name, observed, threshold, source) =>
    rules.push({ level, name, observed, threshold, source });

  if (network.tpsLatest != null) {
    if (network.tpsLatest < TH.tpsAlert) add('ALERT', 'TPS collapse', `${fmt.num(network.tpsLatest)} TPS`, `< ${fmt.num(TH.tpsAlert)} TPS`, 'RPC-2');
    else if (network.tpsLatest < TH.tpsWatch) add('WATCH', 'TPS degraded', `${fmt.num(network.tpsLatest)} TPS`, `< ${fmt.num(TH.tpsWatch)} TPS`, 'RPC-2');
  }
  const delinq = network.validators.delinquentStakePct;
  if (delinq != null) {
    if (delinq > TH.delinqStakeAlertPct) add('ALERT', 'Delinquent stake high', `${delinq}% of stake`, `> ${TH.delinqStakeAlertPct}%`, 'RPC-3');
    else if (delinq > TH.delinqStakeWatchPct) add('WATCH', 'Delinquent stake rising', `${delinq}% of stake`, `> ${TH.delinqStakeWatchPct}%`, 'RPC-3');
  }
  const solChg = market.sol.change24hPct;
  if (solChg != null) {
    if (solChg < TH.solDropAlertPct) add('ALERT', 'SOL sharp drop (24h)', fmt.pct(solChg), `< ${TH.solDropAlertPct}%`, 'CG-1');
    else if (solChg < TH.solDropWatchPct) add('WATCH', 'SOL down (24h)', fmt.pct(solChg), `< ${TH.solDropWatchPct}%`, 'CG-1');
  }
  for (const [sym, p] of [['USDC', market.peg.usdc], ['USDT', market.peg.usdt]]) {
    if (!p) continue;
    const dev = Math.abs(p.deviationBps);
    if (dev > TH.pegAlertBps) add('ALERT', `${sym} peg deviation`, `${p.deviationBps} bps (${fmt.usd(p.usd)})`, `> ${TH.pegAlertBps} bps`, 'CG-1');
    else if (dev > TH.pegWatchBps) add('WATCH', `${sym} peg deviation`, `${p.deviationBps} bps (${fmt.usd(p.usd)})`, `> ${TH.pegWatchBps} bps`, 'CG-1');
  }
  const breadth = market.ecosystem.breadthPct;
  if (breadth != null && breadth < TH.breadthWatchPct) {
    add('WATCH', 'Ecosystem breadth weak', `${breadth}% of tracked coins up (24h)`, `< ${TH.breadthWatchPct}%`, 'CG-2');
  }

  const status = rules.some((r) => r.level === 'ALERT') ? 'ALERT'
    : rules.some((r) => r.level === 'WATCH') ? 'WATCH' : 'NORMAL';
  return { status, rules };
}

function writeBrief(network, market, verdict) {
  const lines = [];
  lines.push(
    `Solana is ${verdict.status}. Network: epoch ${network.epoch} `
    + `(${network.epochProgressPct}% through), slot ${fmt.num(network.absoluteSlot)} [RPC-1], `
    + `${fmt.num(network.tpsLatest)} non-vote TPS latest / ${fmt.num(network.tpsAvg10)} avg over 10 samples [RPC-2], `
    + `${network.validators.current} current validators, ${network.validators.delinquent} delinquent `
    + `(${network.validators.delinquentStakePct}% of activated stake) [RPC-3].`,
  );
  lines.push(
    `Market: SOL ${fmt.usd(market.sol.priceUsd)} (${fmt.idr(market.sol.priceIdr)}), `
    + `${fmt.pct(market.sol.change24hPct)} in 24h, volume ${fmt.big(market.sol.volume24hUsd)}, `
    + `market cap ${fmt.big(market.sol.marketCapUsd)} [CG-1]. `
    + `USDC peg ${market.peg.usdc?.deviationBps ?? 'n/a'} bps, USDT peg ${market.peg.usdt?.deviationBps ?? 'n/a'} bps [CG-1].`,
  );
  const eco = market.ecosystem;
  const top = eco.movers[0];
  lines.push(
    `Ecosystem breadth: ${eco.advancers}/${eco.tracked} tracked Solana-ecosystem coins up in 24h `
    + `(${eco.breadthPct}%), median change ${fmt.pct(eco.medianChange24hPct)} [CG-2].`
    + (top ? ` Biggest mover: ${top.symbol} ${fmt.pct(top.change24hPct)} at ${fmt.usd(top.priceUsd)} [CG-2].` : ''),
  );
  if (verdict.rules.length) {
    lines.push('Triggered rules: ' + verdict.rules
      .map((r) => `${r.level} ${r.name} — observed ${r.observed}, threshold ${r.threshold} [${r.source}]`)
      .join('; ') + '.');
  } else {
    lines.push('No watch/alert rules triggered this cycle.');
  }
  const stale = [...network.sources, ...market.sources].filter((s) => s.stale);
  if (stale.length) lines.push(`Note: ${stale.map((s) => s.id).join(', ')} served from cache (upstream rate-limited); timestamps in sources.`);
  return lines.join('\n\n');
}

let latest = null;
let history = [];
let cycleCount = 0;

export async function loadHistory() {
  try {
    const raw = await readFile(HISTORY_FILE, 'utf8');
    history = raw.trim().split('\n').filter(Boolean).slice(-200).map((l) => JSON.parse(l));
    if (history.length) latest = history[history.length - 1];
  } catch { /* first run */ }
}

export async function runCycle() {
  const [network, market] = await Promise.all([fetchNetwork(), fetchMarket()]);
  const verdict = evaluate(network, market);
  const record = {
    cycle: ++cycleCount,
    at: new Date().toISOString(),
    status: verdict.status,
    rules: verdict.rules,
    network,
    market,
    brief: writeBrief(network, market, verdict),
    sources: [...market.sources, ...network.sources],
    attribution: 'Market data provided by CoinGecko (https://www.coingecko.com). Network data: Solana mainnet JSON-RPC.',
  };
  latest = record;
  history.push(record);
  if (history.length > 200) history = history.slice(-200);
  try {
    await mkdir(dirname(HISTORY_FILE), { recursive: true });
    await appendFile(HISTORY_FILE, JSON.stringify(record) + '\n');
  } catch (err) {
    console.error('history append failed:', err.message);
  }
  return record;
}

export const getLatest = () => latest;
export const getHistory = (n = 50) => history.slice(-n);
export const thresholds = TH;
