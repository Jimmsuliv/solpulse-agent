// Solana mainnet read-only JSON-RPC client. No keys, no signing, no txs.
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';

async function rpc(method, params = []) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`Solana RPC ${res.status} on ${method}`);
  const body = await res.json();
  if (body.error) throw new Error(`Solana RPC error on ${method}: ${body.error.message}`);
  return body.result;
}

export async function fetchNetwork() {
  const fetchedAt = new Date().toISOString();
  const [epoch, samples, votes] = await Promise.all([
    rpc('getEpochInfo'),
    rpc('getRecentPerformanceSamples', [10]),
    rpc('getVoteAccounts'),
  ]);

  const tpsOf = (s) => (s.samplePeriodSecs > 0 ? s.numNonVoteTransactions / s.samplePeriodSecs : null);
  const tpsSeries = samples.map(tpsOf).filter((v) => v != null);
  const tpsLatest = tpsSeries[0] ?? null;
  const tpsAvg = tpsSeries.length ? tpsSeries.reduce((a, b) => a + b, 0) / tpsSeries.length : null;

  const stake = (list) => list.reduce((a, v) => a + (v.activatedStake || 0), 0);
  const currentStake = stake(votes.current || []);
  const delinquentStake = stake(votes.delinquent || []);
  const totalStake = currentStake + delinquentStake;

  return {
    epoch: epoch.epoch,
    absoluteSlot: epoch.absoluteSlot,
    blockHeight: epoch.blockHeight,
    epochProgressPct: epoch.slotsInEpoch
      ? Math.round((epoch.slotIndex / epoch.slotsInEpoch) * 1000) / 10
      : null,
    transactionCount: epoch.transactionCount,
    tpsLatest: tpsLatest != null ? Math.round(tpsLatest) : null,
    tpsAvg10: tpsAvg != null ? Math.round(tpsAvg) : null,
    validators: {
      current: (votes.current || []).length,
      delinquent: (votes.delinquent || []).length,
      delinquentStakePct: totalStake
        ? Math.round((delinquentStake / totalStake) * 100_000) / 1000
        : null,
    },
    sources: [
      { id: 'RPC-1', label: 'Solana getEpochInfo', endpoint: `POST ${RPC} getEpochInfo`, fetchedAt, stale: false },
      { id: 'RPC-2', label: 'Solana getRecentPerformanceSamples(10)', endpoint: `POST ${RPC} getRecentPerformanceSamples`, fetchedAt, stale: false },
      { id: 'RPC-3', label: 'Solana getVoteAccounts', endpoint: `POST ${RPC} getVoteAccounts`, fetchedAt, stale: false },
    ],
  };
}
