// Instalador CAPS ARENA — ponto de entrada unico para:
//   1. instalar o padrao em um Discord novo
//   2. reaplicar o padrao no servidor atual (manutencao/restauracao)
//   3. fazer backup do layout atual + atualizar o server-pattern.json
//   4. backup + reaplicar o padrao (manutencao completa)
//   5. instalar CAPS + LCL no mesmo servidor
//
// USO INTERATIVO (recomendado):
//   npm run instalar
//
// USO DIRETO:
//   node instalador-caps.js <GUILD_ID> --instalar [--dry-run] [--keep-perms] [--yes]
//   node instalador-caps.js <GUILD_ID> --restaurar [--dry-run] [--keep-perms] [--yes]
//   node instalador-caps.js <GUILD_ID> --backup [--dry-run]
//   node instalador-caps.js <GUILD_ID> --backup-restaurar [--dry-run] [--yes]
//   node instalador-caps.js <GUILD_ID> --ambos [--dry-run] [--yes]
//
// PRE-REQUISITOS:
//   - .env com DISCORD_TOKEN valido
//   - bot ja convidado no servidor COM permissao de Administrador
require('dotenv').config();
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = __dirname;
const PATTERN_PATH = path.join(ROOT, 'server-pattern.json');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const QUEUE_CHANNEL = '🎮・fila';

const ACTIONS = {
  install: {
    label: 'Instalar CAPS Arena em um Discord novo',
    hint: 'cria cargos, categorias, canais de texto/voz, permissoes e embeds fixos'
  },
  restore: {
    label: 'Reaplicar o padrao no servidor atual',
    hint: 'usa o server-pattern.json salvo (restauracao/manutencao)'
  },
  backup: {
    label: 'Backup do servidor atual + atualizar o padrao',
    hint: 'gera backups/server-map-*.json e reescreve server-pattern.json'
  },
  'backup-restore': {
    label: 'Backup + reaplicar o padrao (manutencao completa)',
    hint: 'fotografa o servidor atual e depois reaplica o padrao'
  },
  ambos: {
    label: 'Instalar CAPS + LCL no mesmo servidor',
    hint: 'aplica os dois padroes (servidor compartilhado)'
  }
};

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function currentGuildId() {
  return String(readJson(CONFIG_PATH, {})?.site?.guildId || '').trim();
}

function isValidGuildId(value) {
  return /^\d{15,25}$/.test(String(value || '').trim());
}

function normalizeAction(value) {
  const raw = String(value || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (['install', 'instalar', 'novo', 'new'].includes(raw)) return 'install';
  if (['restore', 'restaurar', 'aplicar', 'padrao', 'padrao-atual'].includes(raw)) return 'restore';
  if (['backup', 'mapear', 'map'].includes(raw)) return 'backup';
  if (['backup-restore', 'backup-restaurar', 'manutencao', 'manutencao-completa'].includes(raw)) return 'backup-restore';
  if (['ambos', 'shared', 'caps+lcl', 'tudo'].includes(raw)) return 'ambos';
  return '';
}

function parseArgs(argv) {
  const options = { guildId: '', action: '', dryRun: false, keepPerms: false, yes: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--instalar' || arg === '--install') options.action = 'install';
    else if (arg === '--restaurar' || arg === '--restore' || arg === '--aplicar') options.action = 'restore';
    else if (arg === '--backup') options.action = 'backup';
    else if (arg === '--backup-restaurar' || arg === '--manutencao') options.action = 'backup-restore';
    else if (arg === '--ambos' || arg === '--shared') options.action = 'ambos';
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--keep-perms') options.keepPerms = true;
    else if (arg === '--yes' || arg === '-y') options.yes = true;
    else if (arg === '--acao' || arg === '--action') {
      options.action = normalizeAction(next);
      i += 1;
    } else if (!arg.startsWith('--') && !options.guildId) {
      options.guildId = arg;
    }
  }
  return options;
}

// Monta a sequencia de scripts sem executar (facilita teste e dry-run).
function buildCommands(action, guildId, options = {}) {
  const dry = options.dryRun ? ['--dry-run'] : [];
  const keepPerms = options.keepPerms ? ['--keep-perms'] : [];
  switch (action) {
    case 'install':
    case 'restore':
      return [{ script: 'setup-servidor.js', args: [guildId, ...dry, ...keepPerms] }];
    case 'backup':
      return [{ script: 'mapear-servidor.js', args: [guildId, '--pattern', ...dry] }];
    case 'backup-restore':
      return [
        { script: 'mapear-servidor.js', args: [guildId, '--pattern', ...dry] },
        { script: 'setup-servidor.js', args: [guildId, ...dry] }
      ];
    case 'ambos':
      return [{ script: 'organize-official-discord.js', args: [guildId, ...dry] }];
    default:
      throw new Error(`Acao desconhecida: ${action}`);
  }
}

function printBanner() {
  console.log([
    '',
    '==============================================',
    '        CAPS ARENA — INSTALADOR',
    '=============================================='
  ].join('\n'));
}

function printStandard() {
  const pattern = readJson(PATTERN_PATH, null);
  if (!pattern) {
    console.log('⚠ server-pattern.json não encontrado — rode o backup primeiro.');
    return;
  }
  console.log(`📦 Padrão: ${pattern.categories?.length || 0} categorias | ${pattern.textChannels?.length || 0} textos | ${pattern.voiceChannels?.length || 0} vozes | ${pattern.roles?.length || 0} cargos`);
  const queue = (pattern.textChannels || []).find((c) => c.name === QUEUE_CHANNEL);
  if (queue) console.log(`🎮 Sala de fila: ${queue.name} (${queue.category})`);
  else console.log(`⚠ Canal ${QUEUE_CHANNEL} não está no padrão — rode o backup para atualizar.`);
  const lobbies = (pattern.voiceChannels || []).filter((c) => /lobby/i.test(c.name)).map((c) => c.name);
  if (lobbies.length) console.log(`🔊 Lobbies: ${lobbies.join(', ')}`);
}

function printHelp() {
  console.log([
    '',
    'Instalador CAPS ARENA',
    '',
    'Uso interativo:',
    '  npm run instalar',
    '  node instalador-caps.js',
    '',
    'Uso direto:',
    '  node instalador-caps.js <GUILD_ID> --instalar [--dry-run] [--keep-perms] [--yes]',
    '  node instalador-caps.js <GUILD_ID> --restaurar [--dry-run] [--keep-perms] [--yes]',
    '  node instalador-caps.js <GUILD_ID> --backup [--dry-run]',
    '  node instalador-caps.js <GUILD_ID> --backup-restaurar [--dry-run] [--yes]',
    '  node instalador-caps.js <GUILD_ID> --ambos [--dry-run] [--yes]',
    '',
    'Ações:',
    '  --instalar           Discord novo (CAPS)',
    '  --restaurar          Reaplica o server-pattern.json no servidor atual',
    '  --backup             Mapa completo + atualiza server-pattern.json',
    '  --backup-restaurar   Backup e depois reaplica o padrão',
    '  --ambos              CAPS + LCL no mesmo servidor',
    '',
    'Flags:',
    '  --dry-run            Mostra o plano sem alterar o Discord nem gravar backup',
    '  --keep-perms         (instalar/restaurar) mantém permissões locais existentes',
    '  --yes                Confirma sem perguntar (para automação)',
    ''
  ].join('\n'));
}

function preflight(action) {
  const problems = [];
  if (!process.env.DISCORD_TOKEN) problems.push('DISCORD_TOKEN ausente no .env');
  if (!fs.existsSync(CONFIG_PATH)) problems.push('config.json não encontrado');
  if (action !== 'backup' && action !== 'backup-restore' && !fs.existsSync(PATTERN_PATH)) {
    problems.push('server-pattern.json não encontrado');
  }
  if (action === 'ambos' && !fs.existsSync(path.join(ROOT, 'organize-official-discord.js'))) {
    problems.push('organize-official-discord.js não encontrado');
  }
  return problems;
}

function createPrompt() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return {
    ask(question) {
      return new Promise((resolve) => rl.question(question, (answer) => resolve(String(answer || '').trim())));
    },
    close() {
      rl.close();
    }
  };
}

async function askGuildId(prompt, initial, label) {
  let value = String(initial || '').trim();
  while (!isValidGuildId(value)) {
    if (value) console.log('❌ ID inválido. Use apenas números (15-25 dígitos).');
    value = await prompt.ask(`${label}: `);
  }
  return value;
}

async function confirm(prompt, question) {
  const answer = (await prompt.ask(question)).toLowerCase();
  return answer === 's' || answer === 'sim' || answer === 'y' || answer === 'yes';
}

async function askMenu(prompt) {
  while (true) {
    console.log('');
    console.log('O que você quer fazer?');
    console.log(`  [1] ${ACTIONS.install.label}`);
    console.log(`      ${ACTIONS.install.hint}`);
    console.log(`  [2] ${ACTIONS.restore.label}`);
    console.log(`      ${ACTIONS.restore.hint}`);
    console.log(`  [3] ${ACTIONS.backup.label}`);
    console.log(`      ${ACTIONS.backup.hint}`);
    console.log(`  [4] ${ACTIONS['backup-restore'].label}`);
    console.log(`      ${ACTIONS['backup-restore'].hint}`);
    console.log(`  [5] ${ACTIONS.ambos.label}`);
    console.log(`      ${ACTIONS.ambos.hint}`);
    console.log('  [0] Sair');
    const answer = (await prompt.ask('\nEscolha uma opção: ')).toLowerCase();
    const map = { 1: 'install', 2: 'restore', 3: 'backup', 4: 'backup-restore', 5: 'ambos', 0: 'exit' };
    if (map[answer]) return map[answer];
    console.log('❌ Opção inválida.');
  }
}

function runCommands(commands) {
  for (const command of commands) {
    const scriptPath = path.join(ROOT, command.script);
    console.log(`\n▶ node ${command.script} ${command.args.join(' ')}`);
    const result = spawnSync(process.execPath, [scriptPath, ...command.args], { cwd: ROOT, stdio: 'inherit' });
    if (result.error) throw new Error(result.error.message);
    if (result.status !== 0) throw new Error(`${command.script} terminou com código ${result.status}`);
  }
}

async function runInteractive() {
  printBanner();
  printStandard();

  const prompt = createPrompt();
  try {
    const action = await askMenu(prompt);
    if (action === 'exit') {
      console.log('Até mais!');
      return;
    }

    const needsGuild = action === 'install' || action === 'ambos';
    const guildId = await askGuildId(
      prompt,
      needsGuild ? '' : currentGuildId(),
      needsGuild ? 'ID do servidor NOVO (o bot já precisa estar nele)' : 'ID do servidor (Enter usa o config.site.guildId)'
    );

    const dryRun = await confirm(prompt, 'Rodar em modo simulação (não altera nada)? (s/N) ');

    if (!dryRun && action !== 'backup') {
      console.log(`\nAção: ${ACTIONS[action]?.label || action}`);
      console.log(`Servidor: ${guildId}`);
      const ok = await confirm(prompt, 'Confirmar? (s/N) ');
      if (!ok) {
        console.log('Cancelado.');
        return;
      }
    }

    const problems = preflight(action);
    if (problems.length) {
      console.error('\n❌ Pré-requisito pendente:');
      for (const problem of problems) console.error(`   - ${problem}`);
      console.error('\nConfira o bot convidado (Administrador) e o .env antes de repetir.');
      process.exitCode = 1;
      return;
    }

    runCommands(buildCommands(action, guildId, { dryRun }));
    console.log('\n✅ Instalador concluído.');
  } finally {
    prompt.close();
  }
}

async function runCli(options) {
  const action = normalizeAction(options.action) || 'install';
  const needsGuild = action === 'install' || action === 'ambos';
  const guildId = String(options.guildId || (needsGuild ? '' : currentGuildId())).trim();
  if (!isValidGuildId(guildId)) {
    console.error('❌ GUILD_ID inválido. Informe o ID numérico do servidor ou configure config.site.guildId.');
    process.exitCode = 1;
    return;
  }

  const problems = preflight(action);
  if (problems.length) {
    console.error('❌ Pré-requisito pendente:');
    for (const problem of problems) console.error(`   - ${problem}`);
    process.exitCode = 1;
    return;
  }

  printBanner();
  printStandard();

  const needsConfirm = !options.dryRun && action !== 'backup' && !options.yes;
  if (needsConfirm) {
    if (!process.stdin.isTTY) {
      console.error('\n❌ Sem terminal interativo. Use --yes para confirmar.');
      process.exitCode = 1;
      return;
    }
    const prompt = createPrompt();
    try {
      console.log(`\nAção: ${ACTIONS[action]?.label || action}`);
      console.log(`Servidor: ${guildId}`);
      const ok = await confirm(prompt, 'Confirmar? (s/N) ');
      if (!ok) {
        console.log('Cancelado.');
        return;
      }
    } finally {
      prompt.close();
    }
  }

  runCommands(buildCommands(action, guildId, options));
  console.log('\n✅ Instalador concluído.');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.action && !options.guildId) {
    if (!process.stdin.isTTY) {
      printHelp();
      return;
    }
    await runInteractive();
    return;
  }
  await runCli(options);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`\n❌ Falha no instalador: ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  ACTIONS,
  QUEUE_CHANNEL,
  normalizeAction,
  parseArgs,
  buildCommands,
  isValidGuildId,
  currentGuildId,
  preflight
};
