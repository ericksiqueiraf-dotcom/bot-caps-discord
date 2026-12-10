const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ACTIONS,
  QUEUE_CHANNEL,
  normalizeAction,
  parseArgs,
  buildCommands,
  isValidGuildId
} = require('../instalador-caps.js');

const ROOT = path.join(__dirname, '..');

test('normaliza os nomes das acoes (com e sem acento)', () => {
  assert.equal(normalizeAction('instalar'), 'install');
  assert.equal(normalizeAction('novo'), 'install');
  assert.equal(normalizeAction('restaurar'), 'restore');
  assert.equal(normalizeAction('padrao'), 'restore');
  assert.equal(normalizeAction('backup'), 'backup');
  assert.equal(normalizeAction('manutenção'), 'backup-restore');
  assert.equal(normalizeAction('backup-restaurar'), 'backup-restore');
  assert.equal(normalizeAction('caps+lcl'), 'ambos');
  assert.equal(normalizeAction('qualquer-coisa'), '');
});

test('parseArgs le guild, acao e flags', () => {
  const options = parseArgs(['1273653944169660427', '--backup', '--dry-run']);
  assert.equal(options.guildId, '1273653944169660427');
  assert.equal(options.action, 'backup');
  assert.equal(options.dryRun, true);
  assert.equal(options.help, false);
});

test('parseArgs aceita --acao e --keep-perms', () => {
  const options = parseArgs(['123456789012345678', '--acao', 'manutencao', '--keep-perms', '--yes']);
  assert.equal(options.guildId, '123456789012345678');
  assert.equal(options.action, 'backup-restore');
  assert.equal(options.keepPerms, true);
  assert.equal(options.yes, true);
});

test('parseArgs nao confunde flag com guild', () => {
  const options = parseArgs(['--instalar']);
  assert.equal(options.action, 'install');
  assert.equal(options.guildId, '');
});

test('buildCommands instala/restaura com setup-servidor', () => {
  const install = buildCommands('install', '111111111111111111', {});
  assert.deepEqual(install, [
    { script: 'setup-servidor.js', args: ['111111111111111111'] }
  ]);

  const restore = buildCommands('restore', '111111111111111111', { dryRun: true, keepPerms: true });
  assert.deepEqual(restore, [
    { script: 'setup-servidor.js', args: ['111111111111111111', '--dry-run', '--keep-perms'] }
  ]);
});

test('buildCommands faz backup e manutencao completa', () => {
  assert.deepEqual(buildCommands('backup', '222222222222222222', {}), [
    { script: 'mapear-servidor.js', args: ['222222222222222222', '--pattern'] }
  ]);

  assert.deepEqual(buildCommands('backup-restore', '222222222222222222', { dryRun: true }), [
    { script: 'mapear-servidor.js', args: ['222222222222222222', '--pattern', '--dry-run'] },
    { script: 'setup-servidor.js', args: ['222222222222222222', '--dry-run'] }
  ]);
});

test('buildCommands instala CAPS + LCL juntos', () => {
  assert.deepEqual(buildCommands('ambos', '333333333333333333', {}), [
    { script: 'organize-official-discord.js', args: ['333333333333333333'] }
  ]);
});

test('buildCommands rejeita acao desconhecida', () => {
  assert.throws(() => buildCommands('xpto', '1', {}), /Acao desconhecida/);
});

test('isValidGuildId aceita ID numerico e rejeita texto', () => {
  assert.equal(isValidGuildId('1273653944169660427'), true);
  assert.equal(isValidGuildId(' 1273653944169660427 '), true);
  assert.equal(isValidGuildId('123'), false);
  assert.equal(isValidGuildId('abc'), false);
  assert.equal(isValidGuildId(''), false);
});

test('acoes do menu estao completas', () => {
  assert.deepEqual(Object.keys(ACTIONS), ['install', 'restore', 'backup', 'backup-restore', 'ambos']);
  for (const action of Object.values(ACTIONS)) {
    assert.ok(action.label);
    assert.ok(action.hint);
  }
});

test('o padrao salvo contem a sala de fila do print', () => {
  const pattern = JSON.parse(fs.readFileSync(path.join(ROOT, 'server-pattern.json'), 'utf8'));
  const queue = (pattern.textChannels || []).find((channel) => channel.name === QUEUE_CHANNEL);
  assert.ok(queue, `${QUEUE_CHANNEL} ausente no server-pattern.json`);
  assert.equal(queue.configKey, 'queueStatusChannelId');
});
