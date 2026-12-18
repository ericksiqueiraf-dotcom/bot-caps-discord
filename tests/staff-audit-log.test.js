const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STAFF_AUDIT_COMMANDS,
  isStaffOrCaptainMember,
  payloadToText,
  truncate,
  logStaffCommand
} = require('../services/staffAuditLog');

function member({ permissions = [], roles = [] } = {}) {
  return {
    permissions: { has: (name) => permissions.includes(name) },
    roles: { cache: { has: (id) => roles.includes(id) } }
  };
}

test('lista de auditoria cobre os comandos de staff e capitão', () => {
  for (const command of ['vitoria', 'pdl', 'caiu', 'roleta', 'start', 'rematch', 'corrigirvitoria', 'limparsalas']) {
    assert.ok(STAFF_AUDIT_COMMANDS.has(command), `falta na auditoria: ${command}`);
  }
  // Comandos pessoais não devem poluir o log.
  for (const command of ['perfil', 'fila', 'placar', 'top10', 'palpite']) {
    assert.ok(!STAFF_AUDIT_COMMANDS.has(command), `não deveria auditar: ${command}`);
  }
});

test('reconhece staff por permissão e capitão por cargo', () => {
  assert.equal(isStaffOrCaptainMember(member({ permissions: ['ManageMessages'] })), true);
  assert.equal(isStaffOrCaptainMember(member({ permissions: ['Administrator'] })), true);

  const config = require('../config.json');
  const captainRoleId = config.roles?.captainRoleId;
  if (captainRoleId) {
    assert.equal(isStaffOrCaptainMember(member({ roles: [captainRoleId] })), true);
  }

  assert.equal(isStaffOrCaptainMember(member()), false);
  assert.equal(isStaffOrCaptainMember(null), false);
});

test('extrai texto de string, conteúdo e embed', () => {
  assert.equal(payloadToText('oi'), 'oi');
  assert.equal(payloadToText({ content: 'resultado' }), 'resultado');
  assert.equal(payloadToText({ embeds: [{ title: 'Título', description: 'Descrição' }] }), 'Título — Descrição');
  assert.equal(payloadToText(null), '');
});

test('truncate limita o tamanho do detalhe', () => {
  assert.equal(truncate('abc', 10), 'abc');
  const long = truncate('x'.repeat(50), 10);
  assert.equal(long.length, 10);
  assert.ok(long.endsWith('…'));
});

test('posta o embed de auditoria no canal com autor, comando e resultado', async () => {
  const sent = [];
  const channel = {
    isTextBased: () => true,
    send: async (payload) => { sent.push(payload); }
  };
  const guild = { channels: { fetch: async () => channel } };

  await logStaffCommand({
    guild,
    actor: { id: 'u1', tag: 'Staff#0001' },
    source: 'mensagem',
    command: '!vitoria',
    args: '1 A',
    outcome: 'ok',
    detail: 'Vitoria registrada para a Equipe 1!'
  });

  assert.equal(sent.length, 1);
  const data = sent[0].embeds[0].toJSON();
  const text = JSON.stringify(data);
  assert.ok(text.includes('u1'));
  assert.ok(text.includes('!vitoria 1 A'));
  assert.ok(text.includes('Vitoria registrada'));
});
