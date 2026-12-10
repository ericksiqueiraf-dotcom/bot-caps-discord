// Mapeia o servidor Discord real e salva:
//  1. BACKUP COMPLETO (padrao): backups/server-map-<guild>-<data>.json
//     com categorias, cargos, canais de texto/voz, topicos, limites e
//     permission overwrites (inclui IDs).
//  2. PADRAO PORTATIL (--pattern): server-pattern.json sem IDs, que o
//     setup-servidor.js / instalar.js aplica em outro Discord.
//
// USO:
//   node mapear-servidor.js                       (usa config.site.guildId)
//   node mapear-servidor.js <GUILD_ID>
//   node mapear-servidor.js <GUILD_ID> --pattern
//   node mapear-servidor.js <GUILD_ID> --pattern --out backups/meu-mapa.json
//   node mapear-servidor.js <GUILD_ID> --dry-run
//
// PRE-REQUISITO: .env com DISCORD_TOKEN de um bot que esteja no servidor
// (precisa conseguir VER canais/cargos; Administrador e o ideal).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits } = require('discord.js');
const { serializeGuild, buildPattern, diffPattern } = require('./services/serverPatternService');

const ROOT = __dirname;
const BACKUP_DIR = path.join(ROOT, 'backups');
const PATTERN_PATH = path.join(ROOT, 'server-pattern.json');

function printHelp() {
  console.log([
    '',
    'Mapeador do servidor CAPS Arena',
    '',
    'Uso:',
    '  node mapear-servidor.js [GUILD_ID] [--pattern] [--out <arquivo>] [--dry-run]',
    '',
    '  GUILD_ID    ID do servidor. Se omitir, usa config.site.guildId.',
    '  --pattern   Tambem atualiza server-pattern.json (padrao portatil).',
    '  --out       Caminho do backup completo (padrao: backups/server-map-<id>-<data>.json).',
    '  --dry-run   So mostra o resumo; nao grava arquivo nenhum.',
    '',
    'Exemplos:',
    '  node mapear-servidor.js',
    '  node mapear-servidor.js 1273653944169660427',
    '  node mapear-servidor.js 1273653944169660427 --pattern',
    ''
  ].join('\n'));
}

function parseArgs(argv) {
  const options = { guildId: '', pattern: false, out: '', dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--pattern') options.pattern = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--out') {
      options.out = String(argv[i + 1] || '');
      i += 1;
    } else if (!arg.startsWith('--') && !options.guildId) {
      options.guildId = arg;
    }
  }
  return options;
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

// IDs de canais citados no estado em andamento (partida atual / salas temporarias).
// Eles entram no backup completo, mas nao viram sala fixa do padrao.
function collectRuntimeChannelIds(map) {
  const liveIds = new Set([...map.textChannels, ...map.voiceChannels].map((channel) => String(channel.id)));
  const runtimeIds = new Set();
  for (const relative of ['database/currentMatch.json', 'database/tempVoiceRooms.json']) {
    const state = readJson(path.join(ROOT, relative), null);
    if (!state) continue;
    for (const id of JSON.stringify(state).match(/\d{17,20}/g) || []) {
      if (liveIds.has(id)) runtimeIds.add(id);
    }
  }
  return runtimeIds;
}

function printDiff(label, diff) {
  const added = diff.added || [];
  const removed = diff.removed || [];
  if (!added.length && !removed.length) {
    console.log(`   = ${label}: sem mudancas`);
    return;
  }
  if (added.length) console.log(`   + ${label} novos: ${added.join(', ')}`);
  if (removed.length) console.log(`   - ${label} removidos: ${removed.join(', ')}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const token = process.env.DISCORD_TOKEN;
  if (!token) {
    console.error('❌ DISCORD_TOKEN nao configurado no .env');
    process.exit(1);
  }

  const config = readJson(path.join(ROOT, 'config.json'), {}) || {};
  const guildId = String(options.guildId || config.site?.guildId || '').trim();
  if (!/^\d{15,25}$/.test(guildId)) {
    console.error('❌ GUILD_ID invalido. Informe o ID numerico do servidor ou configure config.site.guildId.');
    process.exit(1);
  }

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  await client.login(token);
  try {
    const guild = await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) {
      console.error('❌ Servidor nao encontrado. Confira o GUILD_ID e se o bot esta no servidor.');
      process.exit(1);
    }
    await guild.channels.fetch().catch(() => null);
    await guild.roles.fetch().catch(() => null);

    const map = serializeGuild(guild);
    const existingPattern = readJson(PATTERN_PATH, {}) || {};
    const runtimeChannelIds = collectRuntimeChannelIds(map);
    const warnings = [];
    const pattern = buildPattern(map, {
      existingPattern,
      config,
      ignoreChannelIds: runtimeChannelIds,
      onWarning: (message) => warnings.push(message)
    });

    console.log(`🏟️  Servidor: ${guild.name} (${guild.id})`);
    console.log(`📁 Categorias: ${map.categories.length}`);
    console.log(`💬 Canais de texto: ${map.textChannels.length}`);
    console.log(`🔊 Canais de voz: ${map.voiceChannels.length}`);
    console.log(`🎭 Cargos: ${map.roles.length}`);
    if (runtimeChannelIds.size) console.log(`🎯 Canais dinamicos da partida atual ignorados no padrao: ${runtimeChannelIds.size}`);
    console.log(`🧩 Padrao portatil: ${pattern.categories.length} categorias, ${pattern.textChannels.length} textos, ${pattern.voiceChannels.length} vozes, ${pattern.roles.length} cargos`);
    if (warnings.length) {
      console.log('⚠ Avisos:');
      for (const warning of warnings) console.log(`   - ${warning}`);
    }

    const diff = diffPattern(existingPattern, pattern);
    console.log('🔎 Diferencas para o server-pattern.json atual:');
    printDiff('categorias', diff.categories);
    printDiff('canais de texto', diff.textChannels);
    printDiff('canais de voz', diff.voiceChannels);
    printDiff('cargos', diff.roles);
    console.log('');

    if (options.dryRun) {
      console.log('🧪 Dry-run: nada foi gravado.');
      return;
    }

    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const outPath = options.out
      ? path.resolve(ROOT, options.out)
      : path.join(BACKUP_DIR, `server-map-${guild.id}-${timestamp()}.json`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(map, null, 2)}\n`);
    console.log(`💾 Backup completo salvo: ${path.relative(ROOT, outPath)}`);

    if (options.pattern) {
      if (fs.existsSync(PATTERN_PATH)) {
        const backupPath = path.join(BACKUP_DIR, `server-pattern.bak-${timestamp()}.json`);
        fs.copyFileSync(PATTERN_PATH, backupPath);
        console.log(`💾 Padrao anterior salvo: ${path.relative(ROOT, backupPath)}`);
      }
      fs.writeFileSync(PATTERN_PATH, `${JSON.stringify(pattern, null, 2)}\n`);
      console.log(`✅ Padrao atualizado: ${path.relative(ROOT, PATTERN_PATH)}`);
      console.log('   Aplique em outro Discord com: node instalar.js <NOVO_GUILD_ID> caps');
    } else {
      console.log('ℹ Para atualizar o server-pattern.json, rode de novo com --pattern.');
    }
  } finally {
    await client.destroy().catch(() => null);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ Falha ao mapear servidor:', err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs };
