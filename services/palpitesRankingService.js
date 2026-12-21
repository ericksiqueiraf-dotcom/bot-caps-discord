const TIME_ZONE = 'America/Sao_Paulo';

function getWeekStartKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const localDate = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  const weekday = localDate.getUTCDay();
  localDate.setUTCDate(localDate.getUTCDate() - ((weekday + 6) % 7));
  return localDate.toISOString().slice(0, 10);
}

function getWeekLabel(date = new Date()) {
  const key = getWeekStartKey(date);
  const start = new Date(`${key}T12:00:00Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const fmt = (value) => new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: '2-digit'
  }).format(value);
  return `${fmt(start)} a ${fmt(end)}`;
}

function recordWeeklyPrediction(previous, { acertou, variacao, pontosApostados = 10 }, date = new Date()) {
  const weekKey = getWeekStartKey(date);
  const current = previous?.weekKey === weekKey ? previous : {};
  const aposta = Math.max(0, Number(pontosApostados) || 0);
  const liquido = Number(variacao || 0);
  const palpites = Number(current.palpites || 0);
  const acertos = Number(current.acertos || 0);
  const erros = Number(current.erros || 0);
  return {
    weekKey,
    palpites: palpites + 1,
    acertos: acertos + (acertou ? 1 : 0),
    erros: erros + (acertou ? 0 : 1),
    totalApostado: Number(current.totalApostado ?? palpites * 10) + aposta,
    pontosGanhos: Number(current.pontosGanhos ?? acertos * 10) + Math.max(0, liquido),
    pontosPerdidos: Number(current.pontosPerdidos ?? erros * 10) + Math.max(0, -liquido),
    pontosLiquidos: Number(current.pontosLiquidos || 0) + liquido
  };
}

function buildWeeklyPredictionRanking(statsData, date = new Date(), limit = 10) {
  const weekKey = getWeekStartKey(date);
  const ranking = Object.values(statsData?.players || {})
    .filter((player) => player?.palpitesSemana?.weekKey === weekKey)
    .map((player) => {
      const stats = player.palpitesSemana;
      const palpites = Number(stats.palpites || 0);
      const acertos = Number(stats.acertos || 0);
      return {
        discordId: String(player.discordId || ''),
        nickname: String(player.registeredNickname || player.nickname || player.discordUsername || 'Jogador'),
        palpites,
        acertos,
        erros: Number(stats.erros || 0),
        totalApostado: Number(stats.totalApostado ?? palpites * 10),
        pontosGanhos: Number(stats.pontosGanhos ?? acertos * 10),
        pontosPerdidos: Number(stats.pontosPerdidos ?? Number(stats.erros || 0) * 10),
        pontosLiquidos: Number(stats.pontosLiquidos || 0),
        aproveitamento: palpites ? Math.round((acertos / palpites) * 100) : 0
      };
    })
    .filter((player) => player.discordId && player.palpites > 0)
    .sort((a, b) => b.pontosLiquidos - a.pontosLiquidos || b.totalApostado - a.totalApostado || b.acertos - a.acertos || b.aproveitamento - a.aproveitamento)
    .slice(0, Math.max(0, Number(limit) || 10));

  return ranking.map((player, index) => ({
    ...player,
    position: index + 1,
    shortName: player.nickname.split('#')[0].trim() || player.nickname
  }));
}

module.exports = { getWeekStartKey, getWeekLabel, recordWeeklyPrediction, buildWeeklyPredictionRanking };
