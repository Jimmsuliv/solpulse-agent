// CoinGecko API client — tier-aware, cached, honest about staleness.
// Tiers: public (no key), demo (x-cg-demo-api-key), pro (x-cg-pro-api-key,
// used by the hackathon Analyst plan). Set via .env; never commit a key.

const TIER = (process.env.COINGECKO_API_TIER || 'public').toLowerCase();
const KEY = process.env.COINGECKO_API_KEY || '';

const BASE = TIER === 'pro'
  ? 'https://pro-api.coingecko.com/api/v3'
  : 'https://api.coingecko.com/api/v3';

const cache = new Map(); // path -> { at, data }
const CACHE_MS = Number(process.env.COINGECKO_CACHE_MS || 60_000);

function headers() {
  const h = { accept: 'application/json' };
  if (KEY && TIER === 'pro') h['x-cg-pro-api-key'] = KEY;
  if (KEY && TIER === 'demo') h['x-cg-demo-api-key'] = KEY;
  return h;
}

async function get(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return { data: hit.data, fetchedAt: new Date(hit.at).toISOString(), stale: false, cached: true };
  }
  try {
    const res = await fetch(BASE + path, { headers: headers() });
    if (!res.ok) throw new Error(`CoinGecko ${res.status} on ${path}`);
    const data = await res.json();
    cache.set(path, { at: Date.now(), data });
    return { data, fetchedAt: new Date().toISOString(), stale: false, cached: false };
  } catch (err) {
    // Rate-limited or down: serve last good payload, clearly flagged stale.
    // Never fabricate numbers.
    if (hit) return { data: hit.data, fetchedAt: new Date(hit.at).toISOString(), stale: true, cached: true, error: String(err.message || err) };
    throw err;
  }
}

const STABLES = new Set(['tether', 'usd-coin', 'dai', 'first-digital-usd', 'paypal-usd', 'ethena-usde', 'usds']);

export async function fetchMarket() {
  const pricePath = '/simple/price?ids=solana,usd-coin,tether&vs_currencies=usd,idr'
    + '&include_24hr_change=true&include_24hr_vol=true&include_market_cap=true&include_last_updated_at=true';
  const ecoPath = '/coins/markets?vs_currency=usd&category=solana-ecosystem'
    + '&order=market_cap_desc&per_page=50&page=1&price_change_percentage=24h';

  const [price, eco] = await Promise.all([get(pricePath), get(ecoPath)]);

  const sol = price.data.solana || {};
  const peg = (id) => {
    const usd = price.data[id]?.usd;
    return usd == null ? null : { usd, deviationBps: Math.round((usd - 1) * 10_000) };
  };

  const coins = (Array.isArray(eco.data) ? eco.data : [])
    .filter((c) => !STABLES.has(c.id) && c.price_change_percentage_24h != null);
  const changes = coins.map((c) => c.price_change_percentage_24h).sort((a, b) => a - b);
  const median = changes.length
    ? changes[Math.floor(changes.length / 2)]
    : null;
  const advancers = coins.filter((c) => c.price_change_percentage_24h > 0).length;
  const movers = [...coins]
    .sort((a, b) => Math.abs(b.price_change_percentage_24h) - Math.abs(a.price_change_percentage_24h))
    .slice(0, 8)
    .map((c) => ({
      id: c.id, symbol: c.symbol?.toUpperCase(), name: c.name,
      priceUsd: c.current_price, change24hPct: c.price_change_percentage_24h,
      marketCapUsd: c.market_cap, volume24hUsd: c.total_volume,
    }));

  return {
    tier: TIER,
    sol: {
      priceUsd: sol.usd ?? null,
      priceIdr: sol.idr ?? null,
      change24hPct: sol.usd_24h_change ?? null,
      volume24hUsd: sol.usd_24h_vol ?? null,
      marketCapUsd: sol.usd_market_cap ?? null,
      lastUpdatedAt: sol.last_updated_at ? new Date(sol.last_updated_at * 1000).toISOString() : null,
    },
    peg: { usdc: peg('usd-coin'), usdt: peg('tether') },
    ecosystem: {
      tracked: coins.length,
      advancers,
      breadthPct: coins.length ? Math.round((advancers / coins.length) * 1000) / 10 : null,
      medianChange24hPct: median,
      movers,
    },
    sources: [
      { id: 'CG-1', label: 'CoinGecko simple/price (SOL, USDC, USDT)', endpoint: `GET ${BASE}${pricePath}`, fetchedAt: price.fetchedAt, stale: price.stale },
      { id: 'CG-2', label: 'CoinGecko coins/markets (category=solana-ecosystem, top 50)', endpoint: `GET ${BASE}${ecoPath}`, fetchedAt: eco.fetchedAt, stale: eco.stale },
    ],
  };
}
