# SolPulse Agent — Solana network × market watchdog

An autonomous monitoring agent that answers one question every cycle:
**is Solana healthy right now, and is the market moving with it?**

Built for the Superteam × CoinGecko **Long Tail** hackathon,
**AI Agents** track (Dec 2026). Market data provided by
[CoinGecko](https://www.coingecko.com).

Most agents in this space grade individual tokens. SolPulse watches the
layer underneath them: mainnet health (TPS, delinquent stake, epoch
progress) fused with CoinGecko market data (SOL price, stablecoin peg,
ecosystem breadth). A builder checks it before deploying; an operator
checks it during an incident; another agent calls it over MCP before
acting. It runs on its own, and every number it reports cites the exact
endpoint and fetch time it came from — no LLM, no invented figures.

## What it does

Every cycle (default 60s, configurable) the agent:

1. **Fetches network health** from Solana mainnet JSON-RPC (read-only):
   epoch/slot, non-vote TPS from recent performance samples, current vs
   delinquent validators and delinquent stake %.
2. **Fetches market data** from the CoinGecko API: SOL price (USD + IDR),
   24h change, volume, market cap; USDC/USDT peg deviation in bps;
   breadth of the top-50 `solana-ecosystem` category (advancers, median
   24h change, biggest movers).
3. **Applies transparent rules** (thresholds in `.env`): TPS collapse,
   delinquent-stake spikes, sharp SOL drops, peg deviations, weak
   breadth → verdict `NORMAL` / `WATCH` / `ALERT` with each triggered
   rule showing observed value vs threshold.
4. **Writes a cited brief**: every figure carries a source tag
   (`[CG-1]`, `[RPC-2]`, …) that resolves to the endpoint + timestamp in
   the sources panel / API response. If CoinGecko rate-limits, the last
   good payload is served flagged `stale` — numbers are never fabricated.
5. **Appends history** (`data/history.jsonl`) powering the TPS × SOL
   price chart and trend queries.

Interfaces: web dashboard, REST API, and an MCP endpoint so other agents
can consume the verdict.

## Setup

Requires Node.js ≥ 18. Zero dependencies — nothing to install.

```bash
git clone <this-repo>
cd solpulse-agent
cp .env.example .env   # optional; defaults work with no key
npm start              # http://localhost:4173
```

Verify with the smoke test (boots the server, checks real data flows):

```bash
npm run smoke
```

### Configuration (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `COINGECKO_API_TIER` | `public` | `public` (no key) \| `demo` \| `pro` (Analyst plan) |
| `COINGECKO_API_KEY` | — | Your CoinGecko key; never commit it |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Any read-only mainnet RPC |
| `PORT` | `4173` | HTTP port |
| `AGENT_INTERVAL_MS` | `60000` | Autonomous cycle interval |
| `TH_*` | see `.env.example` | Rule thresholds |

## Deploy (Vercel, free tier)

The same codebase also runs as Vercel serverless functions (`api/*.js`,
`vercel.json`); the dashboard is served statically from `public/`.

1. [vercel.com](https://vercel.com) → sign up with GitHub → **Add New →
   Project** → import `Jimmsuliv/solpulse-agent`.
2. Framework preset: **Other**. No build command, no output directory —
   defaults are correct (zero dependencies).
3. **Environment Variables**: add `COINGECKO_API_KEY` (your key) and
   `COINGECKO_API_TIER` = `pro`.
4. **Deploy**. Dashboard at `/`, API under `/api/*`, MCP at `POST /mcp`,
   health at `/healthz`.

Honest serverless caveat: there is no background timer or persistent
disk, so freshness is request-driven — a request that finds the latest
cycle missing or older than 60s runs a fresh cycle before answering.
History is best-effort in-memory per instance and resets on cold start;
the chart fills in as cycles run. Data is never fabricated either way,
and stale-flagging works the same as locally. For the always-on loop
with persistent JSONL history, run `npm start` on any Node host
(a `render.yaml` blueprint is included too).

## How Coingecko API is used

CoinGecko is the market-data core of every cycle — the verdict cannot be
produced without it:

- `GET /simple/price?ids=solana,usd-coin,tether&vs_currencies=usd,idr&include_24hr_change&include_24hr_vol&include_market_cap`
  — SOL price/change/volume/market-cap and USDC/USDT peg deviation drive
  the market half of the rules and the brief. `[CG-1]`
- `GET /coins/markets?category=solana-ecosystem&order=market_cap_desc&per_page=50`
  — ecosystem breadth (advancers, median 24h change) and the biggest
  movers table. Stablecoins are filtered out so breadth reflects risk
  assets. `[CG-2]`

The client is tier-aware: public API with no key, Demo key
(`x-cg-demo-api-key`), or Pro/Analyst key (`x-cg-pro-api-key` against
`pro-api.coingecko.com`) selected purely by `.env`. Responses are cached
60s; on HTTP 429 the last good payload is reused with an explicit
`stale: true` flag and original fetch timestamp. Attribution
(“Market data provided by CoinGecko”) is shown in the dashboard footer,
the brief API, and MCP responses.

## How Solana is used

Solana mainnet is the network-health half of every cycle, via read-only
JSON-RPC (no wallet, no signing, no transactions):

- `getEpochInfo` — epoch, absolute slot, epoch progress. `[RPC-1]`
- `getRecentPerformanceSamples(10)` — non-vote TPS (latest + 10-sample
  average), the primary congestion signal. `[RPC-2]`
- `getVoteAccounts` — current vs delinquent validators and delinquent
  activated-stake %, the primary validator-health signal. `[RPC-3]`

These feed the same rule engine as the CoinGecko data, which is the
point: a price drop with healthy TPS reads very differently from a price
drop during a TPS collapse, and the brief says which one it is.

## API

| Endpoint | Description |
|---|---|
| `GET /` | Dashboard |
| `GET /api/status` | Latest cycle: verdict, rules, network, market, brief, sources, thresholds |
| `GET /api/brief` | Latest cited brief + sources |
| `GET /api/history?limit=50` | Recent cycles (status, TPS, SOL price, breadth) |
| `POST /api/run` | Trigger a cycle now |
| `POST /mcp` | MCP JSON-RPC: `tools/list`, `tools/call` (`get_pulse`, `get_brief`, `get_history`) |

MCP example:

```bash
curl -X POST http://localhost:4173/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_brief","arguments":{}}}'
```

## Screenshots

![Status header and metric cards](docs/screenshot-1.png)

![Cited agent brief and traceability sources](docs/screenshot-2.png)

![History chart — TPS × SOL price](docs/screenshot-3.png)

![Biggest Solana-ecosystem movers](docs/screenshot-4.png)

## Architecture

```
server.js          HTTP server, agent loop, REST + MCP, static dashboard
api/*.js           Vercel serverless functions wrapping the same core
vercel.json        /mcp + /healthz rewrites, function duration
src/agent.js       cycle: fetch -> rules -> cited brief -> history (JSONL)
src/coingecko.js   tier-aware CoinGecko client, cache, stale-on-429
src/solana.js      read-only Solana JSON-RPC client
public/index.html  dashboard (single file, no build step)
scripts/smoke.js   end-to-end smoke test against live data
```

## Roadmap

- Telegram/Discord alert delivery on WATCH/ALERT transitions
- Optional LLM narrative layer on top of the deterministic brief
  (numbers still injected from cited sources, never generated)
- CoinGecko WebSocket streaming (Analyst) for sub-minute peg monitoring
- Wallet watchlist: per-wallet exposure vs network/market verdict
- Historical correlation report: TPS incidents vs SOL drawdowns

## License

MIT. Market data provided by CoinGecko; network data from Solana mainnet.
