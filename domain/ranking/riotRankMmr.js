const TIER_BASE_MMR = {
  IRON: 0,
  BRONZE: 400,
  SILVER: 800,
  GOLD: 1200,
  PLATINUM: 1600,
  EMERALD: 2000,
  DIAMOND: 2400,
  MASTER: 2800,
  GRANDMASTER: 3200,
  CHALLENGER: 3600
};

const RANK_STEP = { IV: 0, III: 100, II: 200, I: 300 };

function convertRankToMmr(rankData = {}) {
  const tier = String(rankData.tier || '').toUpperCase();
  const rank = String(rankData.rank || '').toUpperCase();
  const lp = Number(rankData.leaguePoints || 0);
  if (!(tier in TIER_BASE_MMR)) throw new Error('Nao foi possivel converter o elo do jogador para MMR.');
  if (!Number.isFinite(lp) || lp < 0) throw new Error('PDL precisa ser um numero maior ou igual a zero.');
  const baseMmr = TIER_BASE_MMR[tier];
  if (['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier)) return baseMmr + lp;
  return baseMmr + (RANK_STEP[rank] ?? 0) + Math.min(lp, 100);
}

module.exports = { convertRankToMmr };
