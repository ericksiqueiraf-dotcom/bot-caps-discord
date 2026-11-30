// Testes do bolão do site: regras do palpite, distribuição e stake da partida.
const test = require('node:test');
const assert = require('node:assert');
const { validateBetRules, buildLivePalpites } = require('../admin/siteService');
const { estimateMatchStake } = require('../utils/lobbyUtils');

const DENTRO_DA_JANELA = 60 * 1000; // 1 min após criar a partida

test('regras: aposta válida passa com o stake da partida', () => {
  const r = validateBetRules({
    registered: true, alreadyBet: false, matchActive: true,
    ageMs: DENTRO_DA_JANELA, saldo: 1050, stake: 12, time: '1'
  });
  assert.equal(r.ok, true);
  assert.equal(r.valor, 12);
});

test('regras: não cadastrado, partida inativa e time inválido', () => {
  const base = { alreadyBet: false, matchActive: true, ageMs: DENTRO_DA_JANELA, saldo: 1050, stake: 12, time: '1' };
  assert.equal(validateBetRules({ ...base, registered: false }).error, 'nao_cadastrado');
  assert.equal(validateBetRules({ ...base, registered: true, matchActive: false }).error, 'partida_inativa');
  assert.equal(validateBetRules({ ...base, registered: true, time: '3' }).error, 'time_invalido');
});

test('regras: já apostou, janela de 5 min e saldo insuficiente', () => {
  const base = { registered: true, matchActive: true, saldo: 1050, stake: 12, time: '2' };
  assert.equal(validateBetRules({ ...base, alreadyBet: true, ageMs: DENTRO_DA_JANELA }).error, 'ja_apostou');
  assert.equal(validateBetRules({ ...base, ageMs: 6 * 60 * 1000 }).error, 'janela_encerrada');
  assert.equal(validateBetRules({ ...base, ageMs: DENTRO_DA_JANELA, saldo: 5 }).error, 'saldo_insuficiente');
});

test('distribuição: agrupa por time, calcula % e nomes', () => {
  const stats = { players: {
    a: { discordId: '111', registeredNickname: 'Ana#br1' },
    b: { discordId: '222', registeredNickname: 'Bia#br1' }
  } };
  const matchEntry = { palpites: {
    111: { time: '1', pontos: 30 },
    222: { time: '2', pontos: 10 },
    999: { time: '1', pontos: 20 }
  } };
  const p = buildLivePalpites(matchEntry, stats);
  assert.equal(p.total, 60);
  assert.equal(p.totalApostas, 3);
  assert.equal(p.time1.pontos, 50);
  assert.equal(p.time2.pontos, 10);
  assert.equal(p.percent1, 83);
  assert.equal(p.percent2, 17);
  assert.equal(p.apostadores[0].shortName, 'Ana'); // maior aposta primeiro
  assert.equal(p.apostadores.find((a) => a.discordId === '999').name.startsWith('Jogador'), true);
});

test('distribuição: vazia quando ninguém apostou', () => {
  const p = buildLivePalpites({ palpites: {} }, { players: {} });
  assert.equal(p.total, 0);
  assert.equal(p.percent1, 0);
  assert.equal(p.apostadores.length, 0);
});

test('stake: partida equilibrada vale uma média razoável (~PDL de quem joga)', () => {
  const mk = (mmr) => ({ discordId: 'x', mmr });
  const azul = [1, 2, 3, 4, 5].map(() => mk(1000));
  const vermelho = [1, 2, 3, 4, 5].map(() => mk(1000));
  const est = estimateMatchStake({ teamOne: azul, teamTwo: vermelho });
  assert.ok(est.stake >= 8 && est.stake <= 20, 'stake dentro da escala de PDL: ' + est.stake);
  assert.ok(est.ganhoMedio >= 8 && est.perdaMedia >= 8);
});

test('stake: null sem times e consistente entre partidas equilibradas', () => {
  assert.equal(estimateMatchStake({ teamOne: [], teamTwo: [] }), null);
  const mk = (mmr) => ({ discordId: 'x', mmr });
  const a = estimateMatchStake({
    teamOne: [1, 2, 3, 4, 5].map(() => mk(1000)),
    teamTwo: [1, 2, 3, 4, 5].map(() => mk(1000))
  });
  const b = estimateMatchStake({
    teamOne: [mk(950), mk(1000), mk(1050), mk(900), mk(1100)],
    teamTwo: [mk(980), mk(1020), mk(970), mk(1060), mk(940)]
  });
  assert.equal(a.stake, b.stake); // mesma escala de PDL, independente da partida
});
