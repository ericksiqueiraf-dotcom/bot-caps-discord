// Monta updates parciais para o MongoDB em vez de regravar o documento inteiro.
// - playerStats: só os jogadores que mudaram (uma vitória mexe em ~10 de 492).
// - demais documentos: só os campos de topo que mudaram.
// Puro e testável: não acessa banco nem arquivos.

function jsonEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function hasMongoChanges(update) {
  return Object.keys(update.$set).length > 0 || Object.keys(update.$unset).length > 0;
}

function toMongoUpdate(update) {
  const mongoUpdate = {};
  if (Object.keys(update.$set).length > 0) mongoUpdate.$set = update.$set;
  if (Object.keys(update.$unset).length > 0) mongoUpdate.$unset = update.$unset;
  return mongoUpdate;
}

function buildMongoUpdate(id, previous, next) {
  if (!previous || typeof previous !== 'object') {
    return { $set: { data: next }, $unset: {} };
  }

  const set = {};
  const unset = {};
  const prev = previous;
  const data = next && typeof next === 'object' ? next : {};

  if (id === 'playerStats' && prev.players && data.players
      && typeof prev.players === 'object' && typeof data.players === 'object') {
    const playerKeys = Object.keys(data.players);
    const dottedKey = playerKeys.some((key) => key.includes('.') || key.startsWith('$'));
    if (dottedKey) {
      // Chave com ponto/cifrão não pode virar caminho de update; grava o mapa todo.
      set['data.players'] = data.players;
    } else {
      for (const [key, player] of Object.entries(data.players)) {
        if (!jsonEqual(prev.players[key], player)) set[`data.players.${key}`] = player;
      }
      for (const key of Object.keys(prev.players)) {
        if (!Object.prototype.hasOwnProperty.call(data.players, key)) unset[`data.players.${key}`] = '';
      }
    }
    for (const [key, value] of Object.entries(data)) {
      if (key === 'players') continue;
      if (!jsonEqual(prev[key], value)) set[`data.${key}`] = value;
    }
    for (const key of Object.keys(prev)) {
      if (key !== 'players' && !Object.prototype.hasOwnProperty.call(data, key)) unset[`data.${key}`] = '';
    }
    return { $set: set, $unset: unset };
  }

  for (const [key, value] of Object.entries(data)) {
    if (!jsonEqual(prev[key], value)) set[`data.${key}`] = value;
  }
  for (const key of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) unset[`data.${key}`] = '';
  }
  return { $set: set, $unset: unset };
}

module.exports = {
  buildMongoUpdate,
  hasMongoChanges,
  toMongoUpdate
};
