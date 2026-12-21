require('dotenv').config();

const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder
} = require('discord.js');

const config = require('./config.json');
const { createVipPixPayment, getClubeTierConfig, recordPendingPayment, startVipPaymentPoller } = require('./services/clubePaymentsService');
const { createRiotService } = require('./services/riotService');
const { createRiotTournamentService } = require('./services/riotTournamentService');
const { handlePlayerCoachingButton } = require('./commands/handlers/playerCoachingCommandHandlers');
const { startSextaScheduler, startLclScheduler, startTorneioScheduler } = require('./services/eventoService');
const { startSocialScheduler } = require('./services/socialService');
const { startBackupScheduler } = require('./services/backupService');
const { handleTempVoiceStateUpdate, scheduleExistingEmptyTempRooms } = require('./services/tempVoiceService');
const {
  STAFF_AUDIT_COMMANDS,
  isStaffOrCaptainMember,
  payloadToText,
  logStaffCommand
} = require('./services/staffAuditLog');
const {
  createBalancedTeams,
  calculateHybridMmr,
  calculateSeedRating,
  calculateEloDelta
} = require('./services/balanceService');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const RIOT_API_KEY = process.env.RIOT_API_KEY;
const BOT_VERSION = 'v1.8.0';
const ONBOARDING_BUTTON_IDS = {
  LOL_PLAYER: 'onboarding_lol_player',
  NON_PLAYER: 'onboarding_non_player',
  QUICK_START: 'onboarding_quick_start'
};
const ONBOARDING_MODAL_ID = 'onboarding_lol_registration';
const ONBOARDING_MODAL_FIELD_ID = 'riot_nickname';
const CLUBE_BUY_PREFIX = 'clube:buy:';
const CLUBE_EMAIL_MODAL_PREFIX = 'clube:email:';
const CLUBE_EMAIL_FIELD_ID = 'clube_email';

const {
  ensureDataFiles,
  warmDataCache,
  withQueueOperationLock,
  loadQueue,
  saveQueue,
  loadPlayerStats,
  savePlayerStats,
  loadCurrentMatch,
  saveCurrentMatch,
  loadSeasonMeta,
  saveSeasonMeta,
  loadSeasonHistory,
  saveSeasonHistory,
  loadContentTemplates,
  QUEUE_MODES
} = require('./services/dataService');
const { getResolvedContentTemplates, renderTemplate } = require('./services/contentTextService');

if (!DISCORD_TOKEN) {
  throw new Error('DISCORD_TOKEN nao foi configurado no arquivo .env.');
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

function addModeAndLobbyOptions(builder, includeWinner = false) {
  if (includeWinner) {
    builder.addIntegerOption((option) =>
      option
        .setName('equipe')
        .setDescription('Equipe vencedora')
        .setRequired(true)
        .addChoices(
          { name: 'Equipe 1', value: 1 },
          { name: 'Equipe 2', value: 2 }
        )
    );
  }

  builder
    .addStringOption((option) =>
      option
        .setName('modo')
        .setDescription('Modo da sala')
        .setRequired(false)
        .addChoices(
          { name: 'CLASSIC', value: 'classic' },
          { name: 'ARAM', value: 'aram' }
        )
    )
    .addStringOption((option) =>
      option
        .setName('formato')
        .setDescription('Formato da sala, usado no ARAM')
        .setRequired(false)
        .addChoices(
          { name: '1x1', value: '1x1' },
          { name: '2x2', value: '2x2' },
          { name: '3x3', value: '3x3' },
          { name: '4x4', value: '4x4' },
          { name: '5x5', value: '5x5' }
        )
    )
    .addStringOption((option) =>
      option.setName('sala').setDescription('Letra da sala, ex.: A').setRequired(false)
    );

  return builder;
}

function buildSlashCommands() {
  return [
    new SlashCommandBuilder().setName('ping').setDescription('Verifica se o bot esta online.'),
    new SlashCommandBuilder().setName('ajuda').setDescription('Mostra a lista de comandos.'),
    new SlashCommandBuilder().setName('ajuda2').setDescription('Ranking, clube, salas e extras.'),
    new SlashCommandBuilder().setName('ajudafixar').setDescription('Posta e fixa as ajudas no #infos-lol (staff).'),
    new SlashCommandBuilder().setName('regras').setDescription('Mostra o regulamento da CAPS Arena.'),
    new SlashCommandBuilder().setName('staff').setDescription('Guia de comandos da staff.'),
    new SlashCommandBuilder().setName('roletasair').setDescription('Fica fora da próxima partida (sem sorteio nem subida).')
      .addStringOption((option) => option.setName('sala').setDescription('Letra da sala, ex.: A').setRequired(false)),
    new SlashCommandBuilder().setName('pdl').setDescription('Ajuste de PDL Classic (staff).')
      .addUserOption((option) => option.setName('jogador').setDescription('Jogador').setRequired(true))
      .addIntegerOption((option) => option.setName('valor').setDescription('Ex: -50').setRequired(true).setMinValue(-500).setMaxValue(500))
      .addStringOption((option) => option.setName('motivo').setDescription('Motivo').setRequired(false)),
    new SlashCommandBuilder().setName('caiu').setDescription('Devolve os pontos do time derrotado por AFK/queda (staff).')
      .addUserOption((option) => option.setName('jogador').setDescription('Quem caiu/AFK/ausente').setRequired(true))
      .addStringOption((option) => option.setName('sala').setDescription('Letra da sala, ex.: A (opcional)').setRequired(false)),
    new SlashCommandBuilder().setName('corrigirvitoria').setDescription('Corrige o vencedor da última partida (staff).')
      .addIntegerOption((option) => option.setName('equipe').setDescription('Equipe vencedora correta').setRequired(true)
        .addChoices(
          { name: 'Equipe 1', value: 1 },
          { name: 'Equipe 2', value: 2 }
        ))
      .addStringOption((option) => option.setName('sala').setDescription('Letra da sala, ex.: A (opcional)').setRequired(false))
      .addBooleanOption((option) => option.setName('forcar').setDescription('Força mesmo após o MVP votado ou o prazo de 5 minutos').setRequired(false)),
    new SlashCommandBuilder().setName('presentear').setDescription('Dá dias de clube de presente (só Admin).')
      .addUserOption((option) => option.setName('usuario').setDescription('Quem recebe').setRequired(true))
      .addStringOption((option) => option.setName('tier').setDescription('Tier').setRequired(true)
        .addChoices(
          { name: 'Apoiador', value: 'apoiador' },
          { name: 'Lendário', value: 'lendario' }
        ))
      .addIntegerOption((option) => option.setName('dias').setDescription('Dias (padrão do tier)').setRequired(false).setMinValue(1).setMaxValue(365)),
    new SlashCommandBuilder().setName('palpite').setDescription('Acerte: +10 pontos líquidos; erre: -10 pontos.')
      .addIntegerOption((option) => option.setName('time').setDescription('Time vencedor').setRequired(true)
        .addChoices({ name: 'Time 1', value: 1 }, { name: 'Time 2', value: 2 }))
      .addStringOption((option) => option.setName('sala').setDescription('Sala ativa (padrão A)').setRequired(false)),
    new SlashCommandBuilder().setName('missoes').setDescription('Suas missões da semana.'),
    new SlashCommandBuilder().setName('duelo').setDescription('Desafie alguém para um duelo de PDL.')
      .addStringOption((option) => option.setName('acao').setDescription('O que fazer').setRequired(false)
        .addChoices(
          { name: 'Desafiar', value: 'desafiar' },
          { name: 'Aceitar', value: 'aceitar' },
          { name: 'Recusar', value: 'recusar' },
          { name: 'Lista', value: 'lista' },
          { name: 'Rank (Top 20 dos duelos)', value: 'rank' }
        ))
      .addUserOption((option) => option.setName('usuario').setDescription('Adversário (p/ desafiar)').setRequired(false))
      .addIntegerOption((option) => option.setName('pontos').setDescription('10 a 200').setRequired(false).setMinValue(10).setMaxValue(200)),
    new SlashCommandBuilder()
      .setName('entrar')
      .setDescription('Entra na fila CLASSIC ou ARAM.')
      .addStringOption((option) => option.setName('nick').setDescription('Nickname Riot, ex.: Nome#TAG').setRequired(true))
      .addStringOption((option) =>
        option
          .setName('modo')
          .setDescription('Modo desejado')
          .setRequired(false)
          .addChoices(
            { name: 'CLASSIC', value: 'classic' },
            { name: 'ARAM', value: 'aram' }
          )
      )
      .addStringOption((option) =>
        option
          .setName('formato')
          .setDescription('Formato do ARAM')
          .setRequired(false)
          .addChoices(
            { name: '1x1', value: '1x1' },
            { name: '2x2', value: '2x2' },
            { name: '3x3', value: '3x3' },
            { name: '4x4', value: '4x4' },
            { name: '5x5', value: '5x5' }
          )
      ),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('lista').setDescription('Mostra a fila atual.')),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('fila').setDescription('Mostra a fila atual.')),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('espera').setDescription('Entra na fila de espera.')),
    new SlashCommandBuilder().setName('esperatiers').setDescription('Entra na fila de espera TIER S (Esmeralda+).'),
    new SlashCommandBuilder().setName('limparespera').setDescription('Limpa todas as filas de espera.'),
    new SlashCommandBuilder().setName('sair').setDescription('Remove voce da fila.'),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('start').setDescription('Inicia a partida da sala.')),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('cancelarstart').setDescription('Cancela a partida ativa.')),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('vitoria').setDescription('Registra a equipe vencedora.'), true),
    new SlashCommandBuilder()
      .setName('placar')
      .setDescription('Mostra o ranking escolhido.')
      .addStringOption((option) =>
        option
          .setName('modo')
          .setDescription('Ranking desejado')
          .setRequired(false)
          .addChoices(
            { name: 'DUELO (dos duelos 1v1)', value: 'duelo' },
            { name: 'CLASSIC', value: 'classic' },
            { name: 'TWISTED TREELINE 3X3', value: 'tt3x3' },
            { name: 'INFERNAL', value: 'infernal' }
          )
      ),
    new SlashCommandBuilder()
      .setName('toprank')
      .setDescription('Mostra o top 20 do ranking escolhido.')
      .addStringOption((option) =>
        option
          .setName('modo')
          .setDescription('Ranking desejado')
          .setRequired(false)
          .addChoices(
            { name: 'DUELO (dos duelos 1v1)', value: 'duelo' },
            { name: 'CLASSIC', value: 'classic' },
            { name: 'TWISTED TREELINE 3X3', value: 'tt3x3' },
            { name: 'INFERNAL', value: 'infernal' }
          )
      ),
    new SlashCommandBuilder()
      .setName('ficha')
      .setDescription('Mostra a ficha de um jogador.')
      .addUserOption((option) => option.setName('usuario').setDescription('Usuario desejado').setRequired(true)),
    new SlashCommandBuilder()
      .setName('perfil')
      .setDescription('Mostra o seu perfil de jogador.')
      .addUserOption((option) => option.setName('usuario').setDescription('Usuario desejado (opcional)').setRequired(false)),
    new SlashCommandBuilder()
      .setName('remover')
      .setDescription('Remove um usuario da fila.')
      .addUserOption((option) => option.setName('usuario').setDescription('Usuario a remover').setRequired(true)),
    addModeAndLobbyOptions(new SlashCommandBuilder().setName('limparsalas').setDescription('Limpa salas automaticas ou uma sala especifica.')),
    new SlashCommandBuilder().setName('salahub').setDescription('Lista as salas temporárias ativas.'),
    new SlashCommandBuilder().setName('sala').setDescription('Mostra ou renomeia sua sala temporária.')
      .addStringOption((option) => option.setName('nome').setDescription('Novo nome da sala').setRequired(false)),
    new SlashCommandBuilder().setName('convidar').setDescription('Convida alguém para sua sala temporária.')
      .addUserOption((option) => option.setName('usuario').setDescription('Usuário a convidar').setRequired(true)),
    new SlashCommandBuilder().setName('limparvoz').setDescription('Apaga sua sala temporária (use dentro dela).'),
    new SlashCommandBuilder().setName('salalock').setDescription('Tranca/destranca sua sala temporária.')
      .addStringOption((option) => option.setName('acao').setDescription('Trancar ou destrancar').setRequired(false)
        .addChoices({ name: 'Trancar', value: 'trancar' }, { name: 'Destrancar', value: 'destrancar' })),
    new SlashCommandBuilder().setName('salalimit').setDescription('Limite de usuários da sua sala (0 = sem limite).')
      .addIntegerOption((option) => option.setName('limite').setDescription('0 a 99').setRequired(true).setMinValue(0).setMaxValue(99)),
    new SlashCommandBuilder().setName('salaexpulsar').setDescription('Remove alguém da sua sala temporária.')
      .addUserOption((option) => option.setName('usuario').setDescription('Usuário a remover').setRequired(true)),
    new SlashCommandBuilder().setName('roleta').setDescription('Participa da roleta de quem sai (losers).')
      .addIntegerOption((option) => option.setName('quantidade').setDescription('Quantos saem (1-5)').setRequired(false))
      .addStringOption((option) => option.setName('sala').setDescription('Letra da sala, ex.: A').setRequired(false))
      .addUserOption((option) => option.setName('jogador').setDescription('Staff: inscreve o loser (AFK/dificuldade)').setRequired(false)),
    new SlashCommandBuilder().setName('reset').setDescription('Limpa todas as filas e partidas ativas.'),
    new SlashCommandBuilder().setName('resetgeral').setDescription('Arquiva a fase atual e inicia uma nova.'),
    new SlashCommandBuilder().setName('sincronizar-cargos').setDescription('Força a atualização dos cargos de todos os jogadores.'),
    new SlashCommandBuilder().setName('sincronizartodos').setDescription('Atualiza o elo Riot e o cargo de todos os jogadores cadastrados.'),
    new SlashCommandBuilder()
      .setName('sincronizarelo')
      .setDescription('Atualiza o elo Riot e o cargo de um jogador.')
      .addUserOption((option) => option.setName('usuario').setDescription('Jogador a sincronizar').setRequired(true)),
    new SlashCommandBuilder()
      .setName('elo')
      .setDescription('Corrige manualmente o elo competitivo usado no balanceamento (staff).')
      .addStringOption((option) => option.setName('nick').setDescription('Riot ID cadastrado, ex.: Nick#BR1').setRequired(true))
      .addStringOption((option) => option.setName('elo').setDescription('Novo elo do jogador').setRequired(true)
        .addChoices(
          { name: 'Ferro', value: 'IRON' }, { name: 'Bronze', value: 'BRONZE' },
          { name: 'Prata', value: 'SILVER' }, { name: 'Ouro', value: 'GOLD' },
          { name: 'Platina', value: 'PLATINUM' }, { name: 'Esmeralda', value: 'EMERALD' },
          { name: 'Diamante', value: 'DIAMOND' }, { name: 'Mestre', value: 'MASTER' },
          { name: 'Grão-Mestre', value: 'GRANDMASTER' }, { name: 'Desafiante', value: 'CHALLENGER' }
        ))
      .addStringOption((option) => option.setName('divisao').setDescription('Divisão (padrão IV; ignorada do Mestre para cima)').setRequired(false)
        .addChoices({ name: 'IV', value: 'IV' }, { name: 'III', value: 'III' }, { name: 'II', value: 'II' }, { name: 'I', value: 'I' }))
      .addIntegerOption((option) => option.setName('pdl').setDescription('PDL atual (opcional)').setRequired(false).setMinValue(0).setMaxValue(9999)),
    new SlashCommandBuilder().setName('onboarding').setDescription('Gera a mensagem de boas-vindas e guia do servidor.'),
    new SlashCommandBuilder()
      .setName('limpar')
      .setDescription('Limpa mensagens do canal.')
      .addIntegerOption((option) => option.setName('quantidade').setDescription('Quantidade de mensagens a limpar').setRequired(true)),
    new SlashCommandBuilder().setName('desfazerresettemporada').setDescription('Restaura o ultimo periodo arquivado com dados.'),
    new SlashCommandBuilder()
      .setName('restaurarperiodo')
      .setDescription('Restaura um periodo arquivado especifico.')
      .addIntegerOption((option) => option.setName('numero').setDescription('Numero do periodo').setRequired(true)),
    new SlashCommandBuilder().setName('iniciartemporada').setDescription('Inicia a temporada oficial.'),
    new SlashCommandBuilder().setName('temporadas').setDescription('Lista os periodos arquivados.'),
    new SlashCommandBuilder()
      .setName('temporada')
      .setDescription('Mostra o resumo de um periodo arquivado.')
      .addIntegerOption((option) => option.setName('numero').setDescription('Numero da temporada').setRequired(true)),
    new SlashCommandBuilder()
      .setName('cadastrar')
      .setDescription('Vincula sua conta Riot ao Discord (feito uma unica vez).')
      .addStringOption((option) => option.setName('nick').setDescription('Seu Nick#TAG da Riot, ex: FakerBR#BR1').setRequired(true))
      .addStringOption((option) => option.setName('smurf').setDescription('Conta secundária (smurf) Nick#TAG — opcional').setRequired(false)),
    new SlashCommandBuilder()
      .setName('riotstats')
      .setDescription('Ativa, desativa ou consulta seu consentimento de estatísticas Riot.')
      .addStringOption((option) => option.setName('acao').setDescription('Ação de compartilhamento').setRequired(false)
        .addChoices({ name: 'Ativar', value: 'ativar' }, { name: 'Desativar', value: 'desativar' }, { name: 'Status', value: 'status' })),
    new SlashCommandBuilder()
      .setName('nick')
      .setDescription('Atualiza sua conta Riot; administradores também podem atualizar a de um membro.')
      .addStringOption((option) => option.setName('nick').setDescription('Novo Nick#TAG, ex: FakerBR#BR2').setRequired(true))
      .addUserOption((option) => option.setName('perfil').setDescription('Membro cuja conta será trocada (somente administrador)').setRequired(false)),
    new SlashCommandBuilder()
      .setName('nicksmurf')
      .setDescription('Troca ou remove sua conta secundária (smurf), sem mexer na principal.')
      .addStringOption((option) => option.setName('nick').setDescription('Smurf#TAG, ou "remover" para desvincular').setRequired(true))
      .addUserOption((option) => option.setName('perfil').setDescription('Membro cuja smurf será trocada (somente administrador)').setRequired(false)),
    new SlashCommandBuilder()
      .setName('votar')
      .setDescription('Vota no time vencedor da sua partida ativa.')
      .addIntegerOption((option) =>
        option.setName('time').setDescription('Time vencedor').setRequired(true)
          .addChoices({ name: 'Time 1', value: 1 }, { name: 'Time 2', value: 2 })
      ),
    new SlashCommandBuilder()
      .setName('topstreak')
      .setDescription('Mostra o top 10 de maiores sequências de vitórias ativas.')
      .addStringOption((option) =>
        option
          .setName('modo')
          .setDescription('Modo desejado')
          .setRequired(false)
          .addChoices(
            { name: 'CLASSIC', value: 'classic' },
            { name: 'TWISTED TREELINE 3X3', value: 'tt3x3' }
          )
      ),
    new SlashCommandBuilder()
      .setName('toprankinfernal')
      .setDescription('Quem mais conquistou o INFERNAL na temporada.'),
    new SlashCommandBuilder().setName('clube').setDescription('Mostra o clube VIP: tiers, benefícios e membros.'),
    new SlashCommandBuilder().setName('clubeadmin').setDescription('Lista assinaturas ativas do clube (staff).'),
    new SlashCommandBuilder().setName('convite').setDescription('Seu link pessoal de convite + recompensas.'),
    new SlashCommandBuilder().setName('topconvites').setDescription('Ranking de quem mais trouxe gente.'),
    new SlashCommandBuilder().setName('tempo').setDescription('Seu tempo em call (geral, semana, mês).'),
    new SlashCommandBuilder().setName('topvoz').setDescription('Ranking de tempo em call do mês.'),
    new SlashCommandBuilder().setName('torneio').setDescription('Torneio CAPS ARENA: entrar, ver lista, status e regras.')
      .addStringOption((option) => option.setName('acao').setDescription('O que fazer').setRequired(true)
        .addChoices(
          { name: 'Entrar', value: 'entrar' },
          { name: 'Sair', value: 'sair' },
          { name: 'Lista', value: 'lista' },
          { name: 'Status', value: 'status' },
          { name: 'Regras', value: 'info' },
          { name: 'Ativar torneio (staff)', value: 'on' },
          { name: 'Desativar torneio (staff)', value: 'off' }
        )),
    new SlashCommandBuilder().setName('torneioon').setDescription('Ativa o torneio e abre as inscrições (staff).')
      .addIntegerOption((option) => option.setName('dias').setDescription('Dias de inscrição (padrão 7)').setMinValue(1).setMaxValue(60).setRequired(false)),
    new SlashCommandBuilder().setName('torneiooff').setDescription('Desativa o torneio e fecha as inscrições (staff).'),
    new SlashCommandBuilder().setName('torneioagenda').setDescription('Agenda a abertura automática do torneio (staff). Use "off" p/ limpar.')
      .addStringOption((option) => option.setName('dias').setDescription('Dias da semana (ex: sex,sab) ou "off"').setRequired(true))
      .addStringOption((option) => option.setName('hora').setDescription('Hora de abrir (ex: 19:00)').setRequired(false))
      .addIntegerOption((option) => option.setName('diasinscricao').setDescription('Dias de inscrição (padrão 7)').setMinValue(1).setMaxValue(60).setRequired(false)),
    new SlashCommandBuilder().setName('clubefixar').setDescription('Posta e fixa os benefícios no #clube-vip (staff).'),
    new SlashCommandBuilder().setName('social').setDescription('Mostra os canais e redes sociais oficiais da CAPS ARENA.'),
    new SlashCommandBuilder().setName('site').setDescription('Mostra o link do site oficial da CAPS ARENA.'),
    new SlashCommandBuilder().setName('querolive').setDescription('Entra/sai do ping 🔴 Ao Vivo.'),
    new SlashCommandBuilder()
      .setName('live')
      .setDescription('Divulga sua live (só 👑 Lendário, 1x a cada 6h).')
      .addStringOption((option) => option.setName('link').setDescription('Link da Twitch, YouTube ou Kick').setRequired(true)),
  ].map((command) => command.toJSON());
}

async function registerSlashCommands() {
  const commands = buildSlashCommands();

  for (const guild of client.guilds.cache.values()) {
    await guild.commands.set(commands).catch((error) => {
      console.error(`[SLASH] Nao foi possivel registrar os comandos na guild ${guild.id}:`, error);
    });
  }
}

const riotService = createRiotService(RIOT_API_KEY, config.region);
const riotTournamentService = createRiotTournamentService({
  apiKey: process.env.RIOT_TOURNAMENT_API_KEY || RIOT_API_KEY,
  region: config.region,
  publicBaseUrl: process.env.PUBLIC_BASE_URL
});

global.discordClient = client;
global.riotService = riotService;
global.riotTournamentService = riotTournamentService;

// Atualiza a referência agregada fora do caminho dos comandos. O snapshot é
// compartilhado com o site pelo Mongo e renovado a cada 6 horas/patch.
const coachingBenchmarkWarmup = setTimeout(() => {
  riotService.refreshCoachingBenchmark().catch((error) => {
    console.warn('[COACHING] Não consegui aquecer a referência Mestre+:', error.message);
  });
}, 30000);
coachingBenchmarkWarmup.unref?.();
const coachingBenchmarkRefreshTimer = setInterval(() => {
  riotService.refreshCoachingBenchmark().catch((error) => {
    console.warn('[COACHING] Não consegui renovar a referência Mestre+:', error.message);
  });
}, 6 * 60 * 60 * 1000);
coachingBenchmarkRefreshTimer.unref?.();

const {
  getSeasonDisplayLabel,
  formatDateTimeForHistory,
  getArchivedSeasonLabel,
  getQueueChannel,
  isGuildAllowed,
  isMemberInQueueVoiceChannel,
  isMemberInTierSVoiceChannel,
  formatRank,
  formatQueueMode,
  getStatsBucketKey,
  getStatsBucketLabel,
  getAramFormatLabel,
  getAramWeightByTeamSize,
  getRequiredPlayersLabel,
  isValidQueueSize,
  getRequiredPlayersByModeAndFormat,
  getFormatFromArgs,
  getNicknameArgs,
  numberToLobbyLetter,
  getNextLobbyLetter,
  getBaseQueueChannelIdByMode,
  getOpenLobby,
  findLobbyByChannelId,
  findLobbyByPlayer,
  findActiveMatchByChannelId,
  normalizeLobbySelectorArgs,
  findLobbyBySelector,
  findActiveMatchBySelector,
  createLobbyChannels,
  createTeamChannelsForLobby,
  formatCustomRecord,
  createEmptyModeStats,
  normalizePlayerModes,
  getModeStats,
  getPlayerStatsKey,
  getStoredPlayerStats,
  upsertPlayerStats,
  buildQueueEmbed,
  updateQueueDashboard,
  splitEmbedFieldChunks,
  buildTeamsEmbed,
  buildLeaderboardEmbed,
  buildModeLeaderboardEmbed,
  getRankedPlayersByMode,
  buildTopTenEmbed,
  buildSeasonHistoryEmbed,
  resetStatsForNewSeason,
  deepClone,
  hasArchivedSeasonData,
  buildRestoredStatsFromArchive,
  inferSeasonMetaFromArchive,
  archiveCurrentSeason,
  buildPlayerCardEmbed,
  getSaoPauloDateParts,
  postDailyRankUpdates,
  postMatchHistoryLog,
  handleMvpVoteInteraction,
  resumePendingMvpVotes,
  expireInfernalRolesIfDue,
  announceTopOneChanges,
  parseQueueJoinButtonId,
  startDailyRankScheduler,
  startWeeklySummaryScheduler,
  startClubePromoScheduler,
  movePlayersToTeamChannels,
  movePlayersToVoiceChannel,
  deleteVoiceChannelIfExists,
  isManagedDynamicChannel,
  getExpectedWaitingRoomName,
  getExpectedTeamRoomNames,
  deleteManagedChannelsForLobby,
  deleteChannelsByNames,
  findReusableWaitingLobby,
  getActiveMatchEntry,
  buildLobbyFromMatch,
  resolveMessageChannel,
  sendToMessageChannel,
  replyToMessage,
  normalizeDiscordPayload,
  createInteractionContext,
  THEME,
  FOOTER_PREFIX,
  VIP_TIERS,
  isRecentVipSubscription
} = require('./utils/lobbyUtils');


const handlers = require('./commands/legacyCommands');


client.once('ready', async () => {
  await ensureDataFiles();
  console.log(`Bot conectado como ${client.user.tag} | ${BOT_VERSION}`);
  // Aquece o cache em background: não atrasa comandos nem o ready.
  warmDataCache().catch((error) => {
    console.warn(`[DB] Falha ao aquecer cache: ${error.message}`);
  });
  scheduleExistingEmptyTempRooms(client);
  await registerSlashCommands();
  startDailyRankScheduler();
  startWeeklySummaryScheduler();
  startVipPaymentPoller({ config });
  startClubePromoScheduler();
  startSextaScheduler();
  startLclScheduler();
  startTorneioScheduler();
  startSocialScheduler();
  startVoiceTimeScheduler();
  startBackupScheduler();
  if (riotTournamentService.enabled) {
    setInterval(() => riotTournamentService.processCallbacks(client).catch((error) => {
      console.error('[RIOT TOURNAMENT] Erro ao processar callback pendente:', error.message);
    }), 30000);
  } else {
    console.log('[RIOT TOURNAMENT] Integração inativa: configure RIOT_TOURNAMENT_API_KEY e PUBLIC_BASE_URL HTTPS.');
  }

  // Snapshot de convites p/ atribuir quem convidou cada novo membro.
  try {
    for (const guild of client.guilds.cache.values()) {
      await snapshotGuildInvites(guild);
    }
  } catch (err) {
    console.error('[RESTART] Erro ao fotografar convites:', err);
  }

  // Reabre sessões de tempo em call p/ quem já está em voz (sem retroativo).
  try {
    const { ensureVoiceStore } = require('./services/voiceTimeService');
    const { loadSystemMeta, saveSystemMeta } = require('./services/dataService');
    const systemMeta = await loadSystemMeta();
    const store = ensureVoiceStore(systemMeta);
    const now = Date.now();
    for (const guild of client.guilds.cache.values()) {
      for (const channel of guild.channels.cache.values()) {
        if (!channel?.isVoiceBased?.()) continue;
        for (const [, member] of channel.members) {
          if (member.user?.bot) continue;
          if (isVoiceTimeCountable({ channel, mute: member.voice?.mute, deaf: member.voice?.deaf, selfMute: member.voice?.selfMute, selfDeaf: member.voice?.selfDeaf, suppress: member.voice?.suppress }, guild)) {
            store.sessions[`${guild.id}:${member.id}`] = { since: now, channelId: channel.id };
          }
        }
      }
    }
    await saveSystemMeta(systemMeta);
  } catch (err) {
    console.error('[RESTART] Erro ao reabrir sessões de call:', err);
  }

  // Retoma votacoes de MVP pendentes (se o bot reiniciou no meio de uma votacao)
  try {
    await resumePendingMvpVotes();
  } catch (err) {
    console.error('[RESTART] Erro ao retomar votacoes de MVP:', err);
  }

  // Expira cargos INFERNAL vencidos (08h) logo na inicializacao + reconcilia orfaos
  try {
    const { reconcileInfernalRoles } = require('./utils/lobbyUtils');
    for (const guild of client.guilds.cache.values()) {
      await expireInfernalRolesIfDue(guild);
      await reconcileInfernalRoles(guild).catch(() => null);
      // Reconcilia os cargos TOP 1 (remove portadores antigos/órfãos).
      await announceTopOneChanges(guild).catch(() => null);
    }
  } catch (err) {
    console.error('[RESTART] Erro ao expirar cargos INFERNAL:', err);
  }

  // Garante que o painel fixo do canal #fila volte com os botoes apos restart/deploy.
  try {
    for (const guild of client.guilds.cache.values()) {
      await updateQueueDashboard(guild);
    }
  } catch (err) {
    console.error('[RESTART] Erro ao atualizar painel de fila:', err);
  }

  // Item 3: Recuperar auto-starts pendentes (se a sala estiver cheia no BD e reiniciou)
  try {
    const queueData = await loadQueue();
    for (const guild of client.guilds.cache.values()) {
      for (const [lobbyId, lobby] of Object.entries(queueData.lobbies || {})) {
        if (lobby.players && lobby.players.length >= lobby.requiredPlayers) {
          console.log(`[RESTART] Retomando auto-start pendente para lobby ${lobbyId}`);
          handlers.triggerAutoStart(guild, lobbyId);
        }
      }
    }
  } catch (err) {
    console.error('[RESTART] Erro ao recuperar auto-starts:', err);
  }
});

client.on('guildCreate', async (guild) => {
  const commands = buildSlashCommands();
  await guild.commands.set(commands).catch((error) => {
    console.error(`[SLASH] Nao foi possivel registrar os comandos na nova guild ${guild.id}:`, error);
  });
});

client.on('voiceStateUpdate', async (oldState, newState) => {
  await handleTempVoiceStateUpdate(oldState, newState).catch((error) => {
    console.error('[TEMP VOICE] Erro no evento de voz:', error.message);
  });
  await handleVoiceTimeUpdate(oldState, newState).catch((error) => {
    console.error('[VOICE TIME] Erro no evento de voz:', error.message);
  });
});

function isVoiceTimeCountable(voiceState, guild) {
  const channel = voiceState.channel;
  if (!channel) return false;
  if (guild?.afkChannelId && channel.id === guild.afkChannelId) return false;
  if (voiceState.mute || voiceState.deaf || voiceState.selfMute || voiceState.selfDeaf || voiceState.suppress) return false;
  return true;
}

async function handleVoiceTimeUpdate(oldState, newState) {
  const member = newState.member || oldState.member;
  if (!member || member.user?.bot) return;
  const { ensureVoiceStore, closeSession } = require('./services/voiceTimeService');
  const { loadSystemMeta, saveSystemMeta } = require('./services/dataService');
  const now = Date.now();
  const systemMeta = await loadSystemMeta();
  const store = ensureVoiceStore(systemMeta);
  closeSession(store, member.guild.id, member.id, now);
  if (isVoiceTimeCountable(newState, member.guild)) {
    store.sessions[`${member.guild.id}:${member.id}`] = { since: now, channelId: newState.channel.id };
  }
  await saveSystemMeta(systemMeta);
}

async function runVoiceTimeMonthlyTick(nowMs = Date.now()) {
  const vt = require('./services/voiceTimeService');
  const { loadSystemMeta, saveSystemMeta } = require('./services/dataService');
  const parts = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(nowMs)).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]);
  const obj = Object.fromEntries(parts);
  if (obj.day !== '01') return;
  const thisMonth = `${obj.year}-${obj.month}`;
  const systemMeta = await loadSystemMeta();
  const store = vt.ensureVoiceStore(systemMeta);
  if (store.lastRewardMonth === thisMonth) return;
  const prev = new Date(Date.UTC(Number(obj.year), Number(obj.month) - 1, 1) - 24 * 3600 * 1000);
  const prevMonth = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
  const { earners, vozDoMes, top } = vt.computeMonthlyRewards(store, prevMonth);
  for (const guild of client.guilds.cache.values()) {
    try {
      const findOrCreateRole = async (name) => {
        let role = guild.roles.cache.find((r) => r.name === name);
        if (!role) role = await guild.roles.create({ name, reason: 'Tempo em call' }).catch(() => null);
        return role;
      };
      // Cargos de escada (permanentes): garante o maior e tira os menores.
      const ladder = ['🎙️ Ativo', '🎙️ Frequente', '🎙️ Viciado em Call'];
      for (const [userId, rankName] of [
        ...earners.viciado.map((id) => [id, '🎙️ Viciado em Call']),
        ...earners.frequente.filter((id) => !earners.viciado.includes(id)).map((id) => [id, '🎙️ Frequente']),
        ...earners.ativo.filter((id) => !earners.frequente.includes(id) && !earners.viciado.includes(id)).map((id) => [id, '🎙️ Ativo'])
      ]) {
        const m = await guild.members.fetch(userId).catch(() => null);
        if (!m) continue;
        for (const rName of ladder) {
          const role = rName === rankName ? await findOrCreateRole(rName) : guild.roles.cache.find((r) => r.name === rName);
          if (!role) continue;
          if (rName === rankName) await m.roles.add(role, 'Tempo em call').catch(() => null);
          else if (m.roles.cache.has(role.id)) await m.roles.remove(role, 'Subiu de cargo de call').catch(() => null);
        }
      }
      // Lounge VIP do mês: quem fez 15h+ entra; quem tinha sai.
      const lounge = guild.channels.cache.find((c) => c.name === '👑 Lounge VIP');
      if (lounge) {
        const prevList = Object.entries(store.loungeAccess || {}).filter(([, m]) => m !== thisMonth).map(([id]) => id);
        for (const id of prevList) {
          await lounge.permissionOverwrites.delete(id, 'Fim do acesso mensal').catch(() => null);
          delete store.loungeAccess[id];
        }
        const granted = [...new Set([...earners.frequente, ...earners.viciado])];
        for (const id of granted) {
          await lounge.permissionOverwrites.edit(id, { ViewChannel: true, Connect: true, Speak: true }).catch(() => null);
          store.loungeAccess[id] = thisMonth;
        }
      }
      // Voz do Mês rotativo + anúncio.
      if (vozDoMes) {
        const role = await findOrCreateRole(vt.VOZ_DO_MES_ROLE);
        if (role) {
          for (const [, m] of role.members) await m.roles.remove(role, 'Nova voz do mês').catch(() => null);
          const champ = await guild.members.fetch(vozDoMes).catch(() => null);
          if (champ) await champ.roles.add(role, 'Voz do mês').catch(() => null);
        }
      }
      const news = guild.channels.cache.find((c) => c.name === '📢┃comunicados' && c.isTextBased?.());
      if (config.automation?.voiceTimeMonthlyAnnouncementEnabled !== false && news?.isTextBased?.()) {
        const lines = top.slice(0, 3).map((t, i) => `**${i + 1}º** <@${t.userId}> — ${vt.formatTempo(t.ms)}`);
        await news.send(
          `🎙️ **Apuração do tempo em call — ${prevMonth.slice(5)}/${prevMonth.slice(0, 4)}**\n` +
          (lines.length ? lines.join('\n') + '\n' : 'Sem destaques.\n') +
          (vozDoMes ? `\n👑 **Voz do Mês: <@${vozDoMes}>** (Lounge VIP liberado + cargo)!` : '')
        ).catch(() => null);
      }
    } catch (error) {
      console.error('[VOICE TIME] Erro na apuração mensal:', error.message);
    }
  }
  store.lastRewardMonth = thisMonth;
  await saveSystemMeta(systemMeta);
}

function startVoiceTimeScheduler() {
  setInterval(() => {
    runVoiceTimeMonthlyTick(Date.now()).catch((err) => console.error('[VOICE TIME] Erro no tick:', err.message));
  }, 5 * 60 * 1000).unref?.();
}

client.on('channelDelete', async (channel) => {
  try {
    const { unregisterTempRoom } = require('./services/tempVoiceService');
    if (channel?.id && channel?.guild?.id) unregisterTempRoom(channel.id, channel.guild.id);
  } catch (error) {
    console.error('[TEMP VOICE] Erro ao limpar registro da sala apagada:', error.message);
  }
});

async function processCommand(message, rawContent) {
  const [commandName, ...args] = rawContent.slice(config.prefix.length).trim().split(/\s+/);
  const command = commandName?.toLowerCase();

  console.log(`[COMANDO] ${message.author.tag}: ${rawContent}`);

  // Auditoria: comandos de staff/capitão vão para o canal de logs-staff
  // com autor, comando e resultado (resposta ou erro).
  const audit = STAFF_AUDIT_COMMANDS.has(command) && isStaffOrCaptainMember(message.member);
  let auditOutcome = 'ok';
  let auditDetail = '';
  let capturedReply = '';
  const originalReply = audit ? message.reply : null;
  if (audit) {
    message.reply = async (payload) => {
      const sent = await originalReply.call(message, payload);
      if (!capturedReply) capturedReply = payloadToText(payload);
      return sent;
    };
  }

  try {
    switch (command) {
      case 'ping':
        await handlers.handlePingCommand(message);
        break;
      case 'ajuda':
        await handlers.handleHelpCommand(message);
        break;
      case 'ajuda2':
        await handlers.handleHelpCommand(message, 2);
        break;
      case 'ajudafixar':
        await handlers.handleAjudaFixarCommand(message);
        break;
      case 'entrar':
      case 'entra':
        await handlers.handleEnterCommand(message, args);
        break;
      case 'lista':
        await handlers.handleListCommand(message, args);
        break;
      case 'fila':
        await handlers.handleListCommand(message, args);
        break;
      case 'espera':
      case 'esperar':
        await handlers.handleWaitingListCommand(message, args);
        break;
      case 'esperatiers':
      case 'esperatier':
        await handlers.handleTierSWaitingListCommand(message, args);
        break;
      case 'limparespera':
        await handlers.handleClearWaitingListsCommand(message);
        break;
      case 'placar':
        await handlers.handleLeaderboardCommand(message, args);
        break;
      case 'toprank':
      case 'top10':
      case 'top20':
        await handlers.handleTopTenCommand(message, args);
        break;
      case 'topstreak':
        await handlers.handleTopStreakCommand(message, args);
        break;
      case 'toprankinfernal':
        await handlers.handleTopInfernalCommand(message);
        break;
      case 'clube':
        await handlers.handleClubeCommand(message);
        break;
      case 'clubeadmin':
        await handlers.handleClubeAdminCommand(message);
        break;
      case 'convite':
        await handlers.handleConviteCommand(message);
        break;
      case 'topconvites':
        await handlers.handleTopConvitesCommand(message);
        break;
      case 'toppalpites':
      case 'toppallpites':
        await handlers.handleTopPalpitesCommand(message);
        break;
      case 'tempo':
        await handlers.handleTempoCommand(message);
        break;
      case 'topvoz':
        await handlers.handleTopVozCommand(message);
        break;
      case 'torneio':
        await handlers.handleTorneioCommand(message, args);
        break;
      case 'torneioon':
        await handlers.handleTorneioCommand(message, ['on', ...args]);
        break;
      case 'torneiooff':
        await handlers.handleTorneioCommand(message, ['off']);
        break;
      case 'torneioagenda':
        await handlers.handleTorneioCommand(message, ['agenda', ...args]);
        break;
      case 'clubefixar':
        await handlers.handleClubeFixarCommand(message);
        break;
      case 'querolive':
      case 'quero-live':
      case 'queroaovivo':
        await handlers.handleQueroLiveCommand(message);
        break;
      case 'live':
        await handlers.handleLiveCommand(message, args);
        break;
      case 'social':
      case 'redes':
        await handlers.handleSocialCommand(message);
        break;
      case 'site':
        await handlers.handleSiteCommand(message);
        break;
      case 'ficha':
      case 'perfil':
      case 'p':
        await handlers.handlePlayerCardCommand(message);
        break;
      case 'onboarding':
      case 'inicio':
      case 'setup':
        await handlers.handleOnboardingCommand(message);
        break;
      case 'limpar':
      case 'clear':
        await handlers.handleClearCommand(message, args);
        break;
      case 'temporadas':
        await handlers.handleSeasonHistoryCommand(message, []);
        break;
      case 'temporada':
        await handlers.handleSeasonHistoryCommand(message, args);
        break;
      case 'iniciartemporada':
      case 'iniciarseason':
        await handlers.handleOfficialSeasonStartCommand(message);
        break;
      case 'sair':
        await handlers.handleLeaveCommand(message);
        break;
      case 'remover':
        await handlers.handleRemoveCommand(message);
        break;
      case 'reset':
        await handlers.handleResetCommand(message);
        break;
      case 'limparsalas':
        await handlers.handleCleanupRoomsCommand(message, args);
        break;
      case 'resetgeral':
        await handlers.handleSeasonResetCommand(message);
        break;
      case 'desfazerresettemporada':
        await handlers.handleUndoSeasonResetCommand(message);
        break;
      case 'restaurarperiodo':
        await handlers.handleRestoreArchivedPeriodCommand(message, args);
        break;
      case 'cancelarstart':
      case 'cancelar': {
        const { pendingAutoStarts } = handlers;
        for (const [lobbyId, timeoutId] of pendingAutoStarts.entries()) {
          if (args.length === 0 || lobbyId.includes(args.join('-').toLowerCase())) {
            clearTimeout(timeoutId);
            pendingAutoStarts.delete(lobbyId);
          }
        }
        await handlers.handleCancelStartCommand(message, args);
        break;
      }
      case 'start':
        await handlers.handleStartCommand(message, args);
        break;
      case 'rematch':
        await handlers.handleRematchCommand(message, args);
        break;
      case 'roleta':
      case 'roletar':
        await handlers.handleRouletteCommand(message, args);
        break;
      case 'roletasair':
        await handlers.handleRoletaSairCommand(message, args);
        break;
      case 'salahub':
        await handlers.handleSalaHubCommand(message, args);
        break;
      case 'convidar':
        await handlers.handleConvidarCommand(message, args);
        break;
      case 'limparvoz':
        await handlers.handleLimparVozCommand(message, args);
        break;
      case 'sala':
        await handlers.handleSalaCommand(message, args);
        break;
      case 'salalock':
        await handlers.handleSalaLockCommand(message, args);
        break;
      case 'salalimit':
        await handlers.handleSalaLimitCommand(message, args);
        break;
      case 'salaexpulsar':
        await handlers.handleSalaExpulsarCommand(message, args);
        break;
      case 'pdl':
        await handlers.handlePdlCommand(message, args);
        break;
      case 'palpite':
        await handlers.handlePalpiteCommand(message, args);
        break;
      case 'missoes':
      case 'missao':
        await handlers.handleMissoesCommand(message);
        break;
      case 'duelo':
        await handlers.handleDueloCommand(message, args);
        break;
      case 'duelorank':
        await handlers.handleDueloCommand(message, ['rank']);
        break;
      case 'presentear':
        await handlers.handlePresentearCommand(message, args);
        break;
      case 'regras':
      case 'regra':
      case 'rules':
        await handlers.handleRulesCommand(message);
        break;
      case 'staff':
      case 'staffhelp':
        await handlers.handleStaffCommand(message);
        break;
      case 'staff2':
        await handlers.handleStaff2Command(message);
        break;
      case 'cadastrar':
        await handlers.handleRegisterCommand(message, args);
        break;
      case 'nick':
        await handlers.handleNickUpdateCommand(message, args);
        break;
      case 'nicksmurf':
      case 'smurf':
        await handlers.handleNickSmurfCommand(message, args);
        break;
      case 'stats':
      case 'estatisticas':
        await handlers.handleStatsCommand(message);
        break;
      case 'riotstats':
        await handlers.handleRiotStatsCommand(message, args);
        break;
      case 'votar':
        await handlers.handleVoteCommand(message, args);
        break;
      case 'vitoria':
      case 'resultado':
        await handlers.handleVictoryCommand(message, args);
        break;
      case 'corrigirvitoria':
      case 'corrigevitoria':
      case 'corrigervitoria': // Aliases de digitação; a grafia oficial é corrigirvitoria.
        await handlers.handleCorrectVictoryCommand(message, args);
        break;
      case 'caiu':
      case 'afk':
      case 'ausente':
      case 'quit':
        await handlers.handleAfkRefundCommand(message, args);
        break;
      case 'sincronizar-cargos':
      case 'sync':
        if (['elo', 'todos', 'riot'].includes(String(args[0] || '').toLowerCase())) {
          await handlers.handleSyncAllPlayersEloCommand(message);
        } else {
          await handlers.handleSyncAllRolesCommand(message);
        }
        break;
      case 'sincronizartodos':
      case 'sicronizartodos':
      case 'sincronizatodos':
      case 'atualizartodos':
      case 'atualizarelos':
        await handlers.handleSyncAllPlayersEloCommand(message);
        break;
      case 'sincronizarelo':
        await handlers.handleSyncPlayerRankCommand(message);
        break;
      case 'elo':
        await handlers.handleManualRankCommand(message, args);
        break;
      default:
        await replyToMessage(message, `Comando desconhecido: \`${rawContent}\`. Use \`!ajuda\` para ver os comandos.`);
        break;
    }
  } catch (error) {
    auditOutcome = 'error';
    auditDetail = `${error.name}: ${error.message}`;
    console.error(`[ERRO] Comando '${rawContent}':`, error);
    await replyToMessage(message, `❌ Ocorreu um erro inesperado: \`${error.name}: ${error.message}\`. Por favor, relate ao desenvolvedor.`);
  } finally {
    if (audit) {
      message.reply = originalReply;
      await logStaffCommand({
        guild: message.guild,
        actor: message.author,
        source: 'mensagem',
        command: `!${command}`,
        args: args.join(' '),
        outcome: auditOutcome,
        detail: auditDetail || capturedReply
      });
    }
  }
}

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) {
    return;
  }

  if (!isGuildAllowed(message.guild.id)) {
    return;
  }

  // Canais de outras features (ex.: categoria 🔥・LCL) sao operados por outro bot.
  const ignoredCategoryIds = config.ignoredCategoryIds || [];
  if (ignoredCategoryIds.length && message.channel?.parentId && ignoredCategoryIds.includes(message.channel.parentId)) {
    return;
  }

  const lines = message.content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(config.prefix));

  if (lines.length === 0) {
    return;
  }

  for (const line of lines) {
    await processCommand(message, line);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.guild) {
    return;
  }

  if (!isGuildAllowed(interaction.guild.id)) {
    return;
  }

  if (interaction.isButton()) {
    try {
      if (String(interaction.customId || '').startsWith('coaching-analysis:')) {
        const targetId = String(interaction.customId).slice('coaching-analysis:'.length);
        await handlePlayerCoachingButton(interaction, targetId);
        return;
      }

      if (interaction.customId === ONBOARDING_BUTTON_IDS.LOL_PLAYER || interaction.customId === ONBOARDING_BUTTON_IDS.QUICK_START) {
        const modal = new ModalBuilder()
          .setCustomId(ONBOARDING_MODAL_ID)
          .setTitle('Cadastro LoL');
        const nicknameInput = new TextInputBuilder()
          .setCustomId(ONBOARDING_MODAL_FIELD_ID)
          .setLabel('Nick do LoL#TAG')
          .setPlaceholder('Ex.: MeuNick#BR1')
          .setRequired(true)
          .setStyle(TextInputStyle.Short);

        modal.addComponents(
          new ActionRowBuilder().addComponents(nicknameInput)
        );

        await interaction.showModal(modal);
        return;
      }

      if (interaction.customId === ONBOARDING_BUTTON_IDS.NON_PLAYER) {
        await interaction.reply({
          content:
          'Perfeito. Voce ficara somente com acesso aos canais e salas abertas do servidor, sem receber cargo de jogador.',
          ephemeral: true
        });
        return;
      }

      if (String(interaction.customId || '').startsWith(CLUBE_BUY_PREFIX)) {
        const buyParts = String(interaction.customId).split(':');
        const tierKey = buyParts[2] || '';
        const isRenewal = buyParts[3] === 'renew';
        const tier = getClubeTierConfig(config, tierKey);
        if (!tier) {
          await interaction.reply({ content: 'Tier inválido.', ephemeral: true }).catch(() => null);
          return;
        }
        if (!process.env.MP_ACCESS_TOKEN) {
          await interaction.reply({ content: '💳 Assinaturas PIX em configuração — fale com a Staff.', ephemeral: true }).catch(() => null);
          return;
        }
        const { getRenewalPrice } = require('./services/clubePaymentsService');
        const amount = isRenewal ? getRenewalPrice(tier.preco) : tier.preco;
        const modal = new ModalBuilder()
          .setCustomId(`${CLUBE_EMAIL_MODAL_PREFIX}${tierKey}${isRenewal ? ':renew' : ''}`)
          .setTitle(`${isRenewal ? 'Renovar' : 'Assinar'} ${tier.roleName} — R$ ${amount.toFixed(2).replace('.', ',')}`);
        const emailInput = new TextInputBuilder()
          .setCustomId(CLUBE_EMAIL_FIELD_ID)
          .setLabel('Seu e-mail (para o PIX)')
          .setPlaceholder('voce@email.com')
          .setRequired(true)
          .setStyle(TextInputStyle.Short);
        modal.addComponents(new ActionRowBuilder().addComponents(emailInput));
        await interaction.showModal(modal);
        return;
      }

      const queueJoin = parseQueueJoinButtonId(interaction.customId);
      if (queueJoin) {
        await interaction.deferReply({ ephemeral: true }).catch(() => null);
        if (queueJoin.mode === 'leave') {
          const context = createInteractionContext(interaction, {
            content: '!sair'
          });
          await handlers.handleLeaveCommand(context);
          return;
        }
        if (queueJoin.mode === 'espera') {
          const context = createInteractionContext(interaction, {
            content: '!espera'
          });
          await handlers.handleWaitingListCommand(context, []);
          return;
        }
        if (queueJoin.mode === 'tiers' && !isMemberInTierSVoiceChannel(interaction.member)) {
          const context = createInteractionContext(interaction, {
            content: '!entrar'
          });
          await replyToMessage(context, 'Voce precisa estar no canal de voz `Lobby TIER S` para entrar nessa fila (só Esmeralda IV+).');
          return;
        }
        const context = createInteractionContext(interaction, {
          content: ['!entrar', ...queueJoin.args].join(' ')
        });
        await handlers.handleEnterCommand(context, queueJoin.args);
        return;
      }

      // Painel de votação de resultado: votewin:<matchId>:<time>
      if (String(interaction.customId || '').startsWith('votewin:')) {
        await handlers.handleResultVoteButton(interaction);
        return;
      }

      // Botão de desafio do perfil: duelo-desafiar:<discordId>
      if (String(interaction.customId || '').startsWith('duelo-desafiar:')) {
        const targetId = String(interaction.customId).split(':')[1];
        if (!targetId || targetId === interaction.user.id) {
          await interaction.reply({ content: 'Voce nao pode desafiar a si mesmo. 😄', ephemeral: true }).catch(() => null);
          return;
        }
        await interaction.deferReply({ ephemeral: true }).catch(() => null);
        const targetUser = await client.users.fetch(targetId).catch(() => null);
        if (!targetUser) {
          await interaction.followUp({ content: 'Nao encontrei esse jogador.', ephemeral: true }).catch(() => null);
          return;
        }
        const context = createInteractionContext(interaction, { content: '!duelo' });
        await handlers.handleDueloCommand(context, [], targetUser);
        return;
      }
    } catch (error) {
      console.error('[BUTTON] Erro ao responder onboarding:', error);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Nao consegui processar essa escolha agora.', ephemeral: true }).catch(() => null);
      }
      return;
    }
  }

  if (interaction.isModalSubmit()) {
    try {
      if (String(interaction.customId || '').startsWith(CLUBE_EMAIL_MODAL_PREFIX)) {
        await interaction.deferReply({ ephemeral: true }).catch(() => null);
        const emailParts = String(interaction.customId).slice(CLUBE_EMAIL_MODAL_PREFIX.length).split(':');
        const tierKey = emailParts[0] || '';
        const isRenewal = emailParts[1] === 'renew';
        const email = interaction.fields.getTextInputValue(CLUBE_EMAIL_FIELD_ID)?.trim();
        try {
          const payment = await createVipPixPayment({
            tierKey,
            email,
            isRenewal,
            discordId: interaction.user.id,
            guildId: interaction.guildId,
            config
          });
          const files = [];
          if (payment.qrCodeBase64) {
            files.push({
              attachment: Buffer.from(payment.qrCodeBase64, 'base64'),
              name: 'pix-qrcode.png'
            });
          }
          const embed = new EmbedBuilder()
            .setTitle(`💎 ${payment.tier.roleName} — R$ ${payment.amount.toFixed(2).replace('.', ',')}${payment.isRenewal ? ' (renovação -10%)' : ''}`)
            .setDescription(`Pague no app do seu banco (vale por ${30} min). Assim que o PIX for confirmado, o cargo entra **sozinho**.\n${payment.ticketUrl ? `[Abrir no Mercado Pago](${payment.ticketUrl})` : ''}`)
            .setColor('#00C851');
          if (payment.qrCodeBase64) embed.setImage('attachment://pix-qrcode.png');
          const payload = { embeds: [embed] };
          if (files.length) payload.files = files;
          if (payment.qrCode) payload.content = `PIX copia e cola:\n\`\`\`\n${payment.qrCode}\n\`\`\``;
          await interaction.editReply(payload).catch(() => null);
          try {
            await recordPendingPayment({
              paymentId: payment.paymentId,
              guildId: interaction.guildId,
              discordId: interaction.user.id,
              tierKey,
              pixExpiresAt: payment.expiresAt
            });
          } catch (err) {
            console.error('[CLUBE] Falha ao registrar pendência:', err.message);
          }
        } catch (err) {
          await interaction.editReply({ content: `❌ Não consegui gerar o PIX: ${err.message}` }).catch(() => null);
        }
        return;
      }
      if (interaction.customId === ONBOARDING_MODAL_ID) {
        await interaction.deferReply({ ephemeral: true }).catch(() => null);
        const nickname = interaction.fields.getTextInputValue(ONBOARDING_MODAL_FIELD_ID)?.trim();
        const context = createInteractionContext(interaction, {
          content: `!cadastrar ${nickname}`
        });

        await handlers.handleRegisterCommand(context, [nickname]);
        return;
      }
    } catch (error) {
      console.error('[MODAL] Erro ao processar cadastro inicial:', error);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Nao consegui concluir o cadastro agora.', ephemeral: true }).catch(() => null);
      } else {
        await interaction.editReply({ content: 'Nao consegui concluir o cadastro agora.' }).catch(() => null);
      }
      return;
    }
  }

  if (interaction.isStringSelectMenu()) {
    try {
      if (String(interaction.customId || '').startsWith('mvpvote:')) {
        await handleMvpVoteInteraction(interaction);
        return;
      }
    } catch (error) {
      console.error('[MVP] Erro ao processar voto:', error);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Nao consegui registrar seu voto agora.', ephemeral: true }).catch(() => null);
      }
      return;
    }
    return;
  }

  if (!interaction.isChatInputCommand()) {
    return;
  }

  // Defer early to avoid "The app did not respond" error due to 3s timeout
  await interaction.deferReply().catch(() => null);

  const mode = interaction.options.getString('modo');
  const format = interaction.options.getString('formato');
  const room = interaction.options.getString('sala');
  const nick = interaction.options.getString('nick');
  const team = interaction.options.getInteger('equipe');
  const targetUser = interaction.options.getUser('usuario');
  const seasonNumber = interaction.options.getInteger('numero');
  const selectorArgs = [mode, format, room].filter(Boolean);
  const contextContent = `/${interaction.commandName} ${selectorArgs.join(' ')}`.trim();
  const context = createInteractionContext(interaction, { content: contextContent, targetUser });

  // Auditoria dos slash commands de staff/capitão no mesmo canal de logs.
  const slashAudit = STAFF_AUDIT_COMMANDS.has(interaction.commandName) && isStaffOrCaptainMember(interaction.member);
  let slashOutcome = 'ok';
  let slashDetail = '';
  let slashCaptured = '';
  const originalEditReply = slashAudit ? interaction.editReply : null;
  if (slashAudit) {
    interaction.editReply = async (payload) => {
      const sent = await originalEditReply.call(interaction, payload);
      if (!slashCaptured) slashCaptured = payloadToText(payload);
      return sent;
    };
  }

  try {
    switch (interaction.commandName) {
      case 'ping':
        await handlers.handlePingCommand(context);
        break;
      case 'ajuda':
        await handlers.handleHelpCommand(context);
        break;
      case 'ajuda2':
        await handlers.handleHelpCommand(context, 2);
        break;
      case 'ajudafixar':
        await handlers.handleAjudaFixarCommand(context);
        break;
      case 'entrar': {
        const selectedMode = interaction.options.getString('modo') || QUEUE_MODES.CLASSIC;
        const selectedFormat = interaction.options.getString('formato');
        const nickname = interaction.options.getString('nick');
        
        const args = [];
        // Se for ARAM, incluímos o modo e o formato para que a lógica saiba interpretar
        if (selectedMode === QUEUE_MODES.ARAM) {
          args.push(QUEUE_MODES.ARAM);
          if (selectedFormat) args.push(selectedFormat);
        }
        // O último argumento é sempre o nick (ou o nick completo se for classic)
        args.push(nickname);

        await handlers.handleEnterCommand(context, args);
        break;
      }
      case 'lista':
        await handlers.handleListCommand(context, selectorArgs);
        break;
      case 'fila':
        await handlers.handleListCommand(context, selectorArgs);
        break;
      case 'espera':
      case 'esperar':
        await handlers.handleWaitingListCommand(context, selectorArgs);
        break;
      case 'esperatiers':
        await handlers.handleTierSWaitingListCommand(context, selectorArgs);
        break;
      case 'sair':
        await handlers.handleLeaveCommand(context);
        break;
      case 'start':
        await handlers.handleStartCommand(context, selectorArgs);
        break;
      case 'cancelarstart':
        await handlers.handleCancelStartCommand(context, selectorArgs);
        break;
      case 'vitoria':
        await handlers.handleVictoryCommand(context, [...selectorArgs, String(team)]);
        break;
      case 'placar':
        await handlers.handleLeaderboardCommand(context, [mode, format].filter(Boolean));
        break;
      case 'toprank':
      case 'top10':
      case 'top20':
        await handlers.handleTopTenCommand(context, [mode, format].filter(Boolean));
        break;
      case 'topstreak':
        await handlers.handleTopStreakCommand(context, [mode, format].filter(Boolean));
        break;
      case 'toprankinfernal':
        await handlers.handleTopInfernalCommand(context);
        break;
      case 'clube':
        await handlers.handleClubeCommand(context);
        break;
      case 'clubeadmin':
        await handlers.handleClubeAdminCommand(context);
        break;
      case 'convite':
        await handlers.handleConviteCommand(context);
        break;
      case 'topconvites':
        await handlers.handleTopConvitesCommand(context);
        break;
      case 'tempo':
        await handlers.handleTempoCommand(context);
        break;
      case 'topvoz':
        await handlers.handleTopVozCommand(context);
        break;
      case 'torneio': {
        const acao = interaction.options.getString('acao');
        await handlers.handleTorneioCommand(context, acao ? [acao] : []);
        break;
      }
      case 'torneioon': {
        const dias = interaction.options.getInteger('dias');
        await handlers.handleTorneioCommand(context, dias ? ['on', String(dias)] : ['on']);
        break;
      }
      case 'torneiooff':
        await handlers.handleTorneioCommand(context, ['off']);
        break;
      case 'torneioagenda': {
        const dias = interaction.options.getString('dias');
        const hora = interaction.options.getString('hora');
        const diasInscricao = interaction.options.getInteger('diasinscricao');
        const args = ['agenda', dias];
        if (hora) args.push(hora);
        if (diasInscricao) args.push(String(diasInscricao));
        await handlers.handleTorneioCommand(context, args);
        break;
      }
      case 'clubefixar':
        await handlers.handleClubeFixarCommand(context);
        break;
      case 'social':
      case 'redes':
        await handlers.handleSocialCommand(context);
        break;
      case 'site':
        await handlers.handleSiteCommand(context);
        break;
      case 'querolive':
        await handlers.handleQueroLiveCommand(context);
        break;
      case 'live': {
        const liveLink = interaction.options.getString('link');
        await handlers.handleLiveCommand(context, liveLink ? [liveLink] : []);
        break;
      }
      case 'perfil':
      case 'ficha':
        await handlers.handlePlayerCardCommand(context, targetUser);
        break;
      case 'remover':
        await handlers.handleRemoveCommand(context, targetUser);
        break;
      case 'salahub':
        await handlers.handleSalaHubCommand(context);
        break;
      case 'sala': {
        const salaNome = interaction.options.getString('nome');
        await handlers.handleSalaCommand(context, salaNome ? [salaNome] : []);
        break;
      }
      case 'convidar':
        await handlers.handleConvidarCommand(context, [], targetUser);
        break;
      case 'limparvoz':
        await handlers.handleLimparVozCommand(context);
        break;
      case 'salalock': {
        const acao = interaction.options.getString('acao');
        await handlers.handleSalaLockCommand(context, acao ? [acao] : []);
        break;
      }
      case 'salalimit':
        await handlers.handleSalaLimitCommand(context, [String(interaction.options.getInteger('limite'))]);
        break;
      case 'salaexpulsar':
        await handlers.handleSalaExpulsarCommand(context, [], targetUser);
        break;
      case 'regras':
        await handlers.handleRulesCommand(context);
        break;
      case 'staff':
        await handlers.handleStaffCommand(context);
        break;
      case 'staff2':
        await handlers.handleStaff2Command(context);
        break;
      case 'roletasair': {
        const salaSair = interaction.options.getString('sala');
        await handlers.handleRoletaSairCommand(context, salaSair ? [salaSair] : []);
        break;
      }
      case 'pdl': {
        const pdlUser = interaction.options.getUser('jogador');
        const pdlValor = interaction.options.getInteger('valor');
        const pdlMotivo = interaction.options.getString('motivo');
        await handlers.handlePdlCommand(context, [String(pdlValor), ...(pdlMotivo ? [pdlMotivo] : [])], pdlUser || null);
        break;
      }
      case 'caiu': {
        const caiuUser = interaction.options.getUser('jogador');
        const caiuSala = interaction.options.getString('sala');
        const caiuContext = createInteractionContext(interaction, {
          content: '!caiu',
          targetUser: caiuUser || null
        });
        await handlers.handleAfkRefundCommand(caiuContext, caiuSala ? [caiuSala] : []);
        break;
      }
      case 'corrigirvitoria': {
        const correcaoEquipe = interaction.options.getInteger('equipe');
        const correcaoSala = interaction.options.getString('sala');
        const correcaoForcar = interaction.options.getBoolean('forcar');
        const correcaoArgs = [
          String(correcaoEquipe),
          ...(correcaoSala ? [correcaoSala] : []),
          ...(correcaoForcar ? ['forcar'] : [])
        ];
        await handlers.handleCorrectVictoryCommand(context, correcaoArgs);
        break;
      }
      case 'presentear': {
        const presenteUser = interaction.options.getUser('usuario');
        const presenteTier = interaction.options.getString('tier');
        const presenteDias = interaction.options.getInteger('dias');
        await handlers.handlePresentearCommand(context, [presenteTier, ...(presenteDias != null ? [String(presenteDias)] : [])], presenteUser || null);
        break;
      }
      case 'palpite': {
        const palpiteTime = interaction.options.getInteger('time');
        const palpiteSala = interaction.options.getString('sala');
        await handlers.handlePalpiteCommand(context, [String(palpiteTime), ...(palpiteSala ? [palpiteSala] : [])]);
        break;
      }
      case 'missoes':
        await handlers.handleMissoesCommand(context);
        break;
      case 'duelo': {
        const dueloAcao = interaction.options.getString('acao');
        const dueloUser = interaction.options.getUser('usuario');
        const dueloPontos = interaction.options.getInteger('pontos');
        const dArgs = [...(dueloAcao && dueloAcao !== 'desafiar' ? [dueloAcao] : []), ...(dueloPontos != null ? [String(dueloPontos)] : [])];
        await handlers.handleDueloCommand(context, dArgs, dueloUser || null);
        break;
      }
      case 'roleta': {
        const qtd = interaction.options.getInteger('quantidade');
        const sala = interaction.options.getString('sala');
        const rJogador = interaction.options.getUser('jogador');
        const rArgs = [...(qtd != null ? [String(qtd)] : []), ...(sala ? [sala] : [])];
        await handlers.handleRouletteCommand(context, rArgs, rJogador || null);
        break;
      }
      case 'limparespera':
        await handlers.handleClearWaitingListsCommand(context);
        break;
      case 'limpar':
        await handlers.handleClearCommand(context, [String(interaction.options.getInteger('quantidade'))]);
        break;
      case 'onboarding':
        await handlers.handleOnboardingCommand(context);
        break;
      case 'limparsalas':
        await handlers.handleCleanupRoomsCommand(context, selectorArgs);
        break;
      case 'reset':
        await handlers.handleResetCommand(context);
        break;
      case 'resetgeral':
        await handlers.handleSeasonResetCommand(context);
        break;
      case 'sincronizar-cargos':
        await handlers.handleSyncAllRolesCommand(context);
        break;
      case 'sincronizartodos':
        await handlers.handleSyncAllPlayersEloCommand(context);
        break;
      case 'sincronizarelo':
        await handlers.handleSyncPlayerRankCommand(context, targetUser);
        break;
      case 'elo': {
        const manualTier = interaction.options.getString('elo');
        const manualDivision = interaction.options.getString('divisao') || 'IV';
        const manualPdl = interaction.options.getInteger('pdl') || 0;
        await handlers.handleManualRankCommand(context, [], {
          nickname: nick,
          tier: manualTier,
          rank: manualDivision,
          leaguePoints: manualPdl
        });
        break;
      }
      case 'desfazerresettemporada':
        await handlers.handleUndoSeasonResetCommand(context);
        break;
      case 'restaurarperiodo':
        await handlers.handleRestoreArchivedPeriodCommand(context, [String(seasonNumber)]);
        break;
      case 'iniciartemporada':
        await handlers.handleOfficialSeasonStartCommand(context);
        break;
      case 'temporadas':
        await handlers.handleSeasonHistoryCommand(context, []);
        break;
      case 'temporada':
        await handlers.handleSeasonHistoryCommand(context, [String(seasonNumber)]);
        break;
      case 'votar': {
        const voteTeam = interaction.options.getInteger('time');
        await handlers.handleVoteCommand(context, [String(voteTeam)]);
        break;
      }
      case 'cadastrar': {
        const cadastrarNick = interaction.options.getString('nick');
        const cadastrarSmurf = interaction.options.getString('smurf');
        const cadastrarArgs = cadastrarSmurf ? [cadastrarNick, cadastrarSmurf] : [cadastrarNick];
        await handlers.handleRegisterCommand(context, cadastrarArgs);
        break;
      }
      case 'nick': {
        const updateNick = interaction.options.getString('nick');
        const profileUser = interaction.options.getUser('perfil');
        await handlers.handleNickUpdateCommand(context, [updateNick], profileUser);
        break;
      }
      case 'nicksmurf': {
        const smurfNick = interaction.options.getString('nick');
        const smurfProfileUser = interaction.options.getUser('perfil');
        await handlers.handleNickSmurfCommand(context, [smurfNick], smurfProfileUser);
        break;
      }
      case 'riotstats': {
        const action = interaction.options.getString('acao') || 'status';
        await handlers.handleRiotStatsCommand(context, [action]);
        break;
      }
      default:
        await interaction.editReply({ content: 'Comando slash nao reconhecido.' }).catch(() => null);
        break;
    }

    // Trava de seguranca: se o comando terminou e ainda esta "pensando", encerramos a interacao.
    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply({ content: '✅ Comando processado.' }).catch(() => null);
    }
  } catch (error) {
    slashOutcome = 'error';
    slashDetail = `${error.name}: ${error.message}`;
    console.error(`[SLASH] Erro no comando '${interaction.commandName}':`, error);

    const errorMessage = `❌ Ocorreu um erro inesperado: \`${error.name}: ${error.message}\`. Por favor, relate ao desenvolvedor.`;

    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply({ content: errorMessage, ephemeral: true }).catch(() => null);
      return;
    }

    // Se já foi adiado ou respondido, atualizamos a resposta original para tirar o "pensando"
    await interaction.editReply({ content: errorMessage }).catch(() => interaction.followUp({ content: errorMessage })).catch(() => null);
  } finally {
    if (slashAudit) {
      interaction.editReply = originalEditReply;
      const optionArgs = (interaction.options?.data || [])
        .map((option) => `${option.name}:${option.value?.id || option.value || ''}`)
        .join(' ');
      await logStaffCommand({
        guild: interaction.guild,
        actor: interaction.user,
        source: 'slash',
        command: `/${interaction.commandName}`,
        args: optionArgs,
        outcome: slashOutcome,
        detail: slashDetail || slashCaptured
      });
    }
  }
});

client.on('guildMemberAdd', async (member) => {
  const channelId = config.textChannels?.welcomeChannelId;
  if (!channelId) return;

  const channel = await member.guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;
  const storedTemplates = await loadContentTemplates();
  const welcomeContent = getResolvedContentTemplates(storedTemplates).welcome;

  const welcomeEmbed = new EmbedBuilder()
    .setTitle(`🏠 Bem-vindo à CAPS Arena, ${member.user.username}!`)
    .setDescription('Escolha abaixo como você vai usar o servidor. Jogadores de LoL precisam concluir o cadastro para liberar o acesso completo.')
    .addFields(
      { name: 'Como funciona o acesso', value: 'Quem joga LoL precisa usar `!cadastrar Nick#TAG` para receber o cargo de jogador e liberar os canais privados.\nQuem não joga LoL permanece apenas com as salas abertas.', inline: false },
      { name: 'Se você joga LoL', value: 'Clique em **Jogo LoL** e depois envie `!cadastrar Nick#TAG` no chat.\nApós o cadastro, o bot libera seu acesso automaticamente.', inline: false },
      { name: 'Se você não joga LoL', value: 'Clique em **Não jogo LoL** para permanecer apenas com os canais abertos, sem receber cargo de jogador.', inline: false },
      { name: 'Comandos importantes', value: '`!cadastrar Nick#TAG` • libera o acesso completo\n`!nick Nick#TAG` • atualiza o cadastro\n`!ajuda` • lista completa de comandos', inline: false }
    )
    .setColor(THEME?.INFO ?? '#0099ff')
    .setThumbnail(member.user.displayAvatarURL())
    .setFooter({ text: `${FOOTER_PREFIX || 'Caps Bot'} • Arena de Personalizadas` })
    .setTimestamp();

  welcomeEmbed
    .setTitle(renderTemplate(welcomeContent.titleTemplate, { username: member.user.username, serverName: member.guild.name }))
    .setDescription(welcomeContent.description)
    .setFields(
      [
        { name: welcomeContent.rulesTitle, value: welcomeContent.rulesText, inline: false },
        { name: welcomeContent.unlockTitle, value: welcomeContent.unlockText, inline: false },
        { name: welcomeContent.howToPlayTitle, value: welcomeContent.howToPlayText, inline: false },
        { name: welcomeContent.commandsTitle, value: welcomeContent.commandsText, inline: false }
      ].filter((field) => String(field.name || '').trim() && String(field.value || '').trim())
    )
    .setFooter({ text: welcomeContent.footerText || `${FOOTER_PREFIX || 'Caps Bot'} • Arena de Personalizadas` });

  const onboardingActions = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(ONBOARDING_BUTTON_IDS.LOL_PLAYER)
      .setLabel('Jogo LoL')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(ONBOARDING_BUTTON_IDS.QUICK_START)
      .setLabel('⚡ Quero jogar agora')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(ONBOARDING_BUTTON_IDS.NON_PLAYER)
      .setLabel('Nao jogo LoL')
      .setStyle(ButtonStyle.Secondary)
  );

  await channel.send({
    content: `Seja bem-vindo, ${member}! Comece pelo Classic seguindo os passos do embed.`,
    embeds: [welcomeEmbed],
    components: [onboardingActions]
  }).catch((err) => console.error('[BOAS-VINDAS] Erro ao enviar mensagem:', err));

  // Tour de boas-vindas por DM: guia completo de início rápido.
  try {
    const guideEmbed = await handlers.buildOnboardingGuideEmbed(member.guild);
    await member.send({
      content: `👋 Olha o guia da CAPS Arena, ${member.user.username}! Da uma lida com calma — em 2 minutos voce ja esta jogando. 🎮`,
      embeds: [guideEmbed]
    });
  } catch (err) {
    // DMs podem estar fechadas para o servidor — sem problema.
  }
});

// ─── Convites com recompensa: snapshot de usos p/ atribuir quem convidou ─────
const inviteUseCache = new Map(); // guildId -> Map(code, uses)

async function snapshotGuildInvites(guild) {
  try {
    const invites = await guild.invites.fetch().catch(() => null);
    if (!invites) return;
    const map = new Map();
    for (const inv of invites.values()) map.set(inv.code, inv.uses || 0);
    inviteUseCache.set(guild.id, map);
  } catch (error) {
    console.error('[CONVITE] Erro ao fotografar convites:', error.message);
  }
}

client.on('inviteCreate', (invite) => {
  const map = inviteUseCache.get(invite.guild?.id) || new Map();
  map.set(invite.code, invite.uses || 0);
  if (invite.guild?.id) inviteUseCache.set(invite.guild.id, map);
});

client.on('inviteDelete', (invite) => {
  inviteUseCache.get(invite.guild?.id)?.delete(invite.code);
});

async function grantRecruitRewards(guild, inviterId, lifetime, unlocked) {
  try {
    const { RECRUIT_THRESHOLDS } = require('./services/convitesService');
    const [metaRecrutador, metaDestaque, metaLendario] = RECRUIT_THRESHOLDS;
    const diasVip = 7; // duração do VIP grátis por recrutamento
    const inviter = await guild.members.fetch(inviterId).catch(() => null);
    if (!inviter) return;
    const findOrCreateRole = async (name) => {
      let role = guild.roles.cache.find((r) => r.name === name);
      if (!role) role = await guild.roles.create({ name, reason: 'Recompensa de convites' }).catch(() => null);
      return role;
    };
    if (unlocked.includes(metaRecrutador)) {
      const role = await findOrCreateRole('🌱 Recrutador');
      if (role) await inviter.roles.add(role, `Meta de ${metaRecrutador} convites`).catch(() => null);
    }
    if (unlocked.includes(metaDestaque)) {
      const destaque = await findOrCreateRole('⭐ Destaque');
      if (destaque) {
        for (const [, m] of destaque.members) await m.roles.remove(destaque, 'Novo destaque de recrutamento').catch(() => null);
        await inviter.roles.add(destaque, `Meta de ${metaDestaque} convites`).catch(() => null);
      }
      const news = guild.channels.cache.find((c) => c.name === '📢┃comunicados' && c.isTextBased?.())
        || (config.textChannels?.welcomeChannelId ? await guild.channels.fetch(config.textChannels.welcomeChannelId).catch(() => null) : null);
      if (news?.isTextBased?.()) {
        await news.send(`🌟 ${inviter} é o novo **destaque de recrutamento** com **${lifetime} convites**! Traga gente com \`!convite\` e tome o lugar.`).catch(() => null);
      }
    }
    if (unlocked.includes(metaLendario)) {
      const lendarioRole = guild.roles.cache.find((r) => r.name === '👑 Lendário');
      if (lendarioRole) await inviter.roles.add(lendarioRole, `Meta de ${metaLendario} convites: ${diasVip} dias de Lendário`).catch(() => null);
      const { loadVipSubscriptions, saveVipSubscriptions } = require('./services/dataService');
      const { subscriptions } = await loadVipSubscriptions();
      const now = Date.now();
      subscriptions.push({
        paymentId: `free-recruta:${guild.id}:${inviterId}:${now}`,
        guildId: guild.id,
        discordId: inviterId,
        tierKey: 'lendario',
        status: 'active',
        startedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + diasVip * 24 * 3600 * 1000).toISOString(),
        free: true
      });
      await saveVipSubscriptions({ subscriptions });
    }
    const festa = unlocked.includes(metaLendario)
      ? `\n🏆 **${diasVip} dias de 👑 Lendário ativos!** Aproveite!`
      : unlocked.includes(metaDestaque)
        ? `\n🌟 Você é o **DESTAQUE** da Arena! Faltam **${metaLendario - lifetime}** para os ${diasVip} dias de VIP.`
        : unlocked.includes(metaRecrutador)
          ? `\n🌱 Cargo **Recrutador** garantido! Faltam **${metaDestaque - lifetime}** para o destaque.`
          : '';
    await inviter.send(
      `🔗 **Recrutamento CAPS Arena**\nVocê já trouxe **${lifetime} pessoa(s)**! Metas: ${metaRecrutador} = 🌱 Recrutador • ${metaDestaque} = destaque • ${metaLendario} = ${diasVip} dias de 👑 Lendário grátis.${festa}`
    ).catch(() => null);
  } catch (error) {
    console.error('[CONVITE] Erro nas recompensas:', error.message);
  }
}

client.on('guildMemberAdd', async (member) => {
  try {
    const { ensureInvitesStore, recordInviteUse, checkThresholdRewards } = require('./services/convitesService');
    const { loadSystemMeta, saveSystemMeta } = require('./services/dataService');
    const guild = member.guild;
    let before = inviteUseCache.get(guild.id);
    if (!before) {
      await snapshotGuildInvites(guild);
      before = inviteUseCache.get(guild.id) || new Map();
    }
    const after = await guild.invites.fetch().catch(() => null);
    let usedCode = null;
    let inviterId = null;
    if (after) {
      const afterMap = new Map();
      for (const inv of after.values()) {
        afterMap.set(inv.code, inv.uses || 0);
        if ((inv.uses || 0) > (before.get(inv.code) || 0) && !usedCode) {
          usedCode = inv.code;
          inviterId = inv.inviterId || inv.inviter?.id || null;
        }
      }
      inviteUseCache.set(guild.id, afterMap);
    }
    if (!inviterId) return;
    const systemMeta = await loadSystemMeta();
    const store = ensureInvitesStore(systemMeta);
    const result = recordInviteUse(store, {
      code: usedCode,
      inviterId,
      newMemberId: member.id,
      memberCreatedAtMs: member.user?.createdAt,
      nowMs: Date.now()
    });
    if (!result.counted) {
      await saveSystemMeta(systemMeta).catch(() => null);
      return;
    }
    const { lifetime, unlocked } = checkThresholdRewards(store, inviterId);
    await saveSystemMeta(systemMeta);
    await grantRecruitRewards(guild, inviterId, lifetime, unlocked);
  } catch (error) {
    console.error('[CONVITE] Erro ao atribuir convite:', error.message);
  }
});

client.on('guildMemberRemove', async (member) => {
  try {
    const { ensureInvitesStore, handleMemberLeave } = require('./services/convitesService');
    const { loadSystemMeta, saveSystemMeta } = require('./services/dataService');
    const systemMeta = await loadSystemMeta();
    const store = ensureInvitesStore(systemMeta);
    const { reverted } = handleMemberLeave(store, { newMemberId: member.id, nowMs: Date.now() });
    if (reverted.length > 0) await saveSystemMeta(systemMeta);
  } catch (error) {
    console.error('[CONVITE] Erro ao estornar convite:', error.message);
  }
});

// Anti-duplicação do anúncio de entrada no clube: o Discord pode emitir
// guildMemberUpdate mais de uma vez para a mesma mudança de cargo.
const recentClubeAnnouncements = new Map();
const CLUBE_ANNOUNCE_DEDUPE_MS = 5 * 60 * 1000;

function alreadyAnnouncedClubeJoin(guildId, userId, tierName) {
  const key = `${guildId}:${userId}:${tierName}`;
  const now = Date.now();
  const last = recentClubeAnnouncements.get(key) || 0;
  if (now - last < CLUBE_ANNOUNCE_DEDUPE_MS) return true;
  recentClubeAnnouncements.set(key, now);
  if (recentClubeAnnouncements.size > 500) {
    for (const [k, ts] of recentClubeAnnouncements) {
      if (now - ts > CLUBE_ANNOUNCE_DEDUPE_MS) recentClubeAnnouncements.delete(k);
      if (recentClubeAnnouncements.size <= 300) break;
    }
  }
  return false;
}

// Anúncio de entrada no clube VIP: quando um membro GANHA um tier, posta em
// #comunicados (ou boas-vindas). Puro status — sem vantagem competitiva.
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    const gained = (VIP_TIERS || []).map((t) => t.name).find((name) => {
      const had = oldMember.roles.cache.some((role) => role.name === name);
      const has = newMember.roles.cache.some((role) => role.name === name);
      return !had && has;
    });
    if (!gained) return;

    // Mesmo ganho anunciado há pouco (evento duplicado): ignora.
    if (alreadyAnnouncedClubeJoin(newMember.guild?.id, newMember.id, gained)) return;

    // Assinatura recém-criada pelo webhook (que já anunciou): não duplicar.
    try {
      const { loadVipSubscriptions } = require('./services/dataService');
      const { subscriptions } = await loadVipSubscriptions();
      if (isRecentVipSubscription(subscriptions, newMember.guild?.id, newMember.id)) return;
    } catch { /* sem store, anuncia normal */ }

    const guild = newMember.guild;
    const target = guild.channels.cache.find((c) => c.name === '👑┃parceiros' && c.isTextBased?.())
      || (config.textChannels?.welcomeChannelId ? await guild.channels.fetch(config.textChannels.welcomeChannelId).catch(() => null) : null);
    if (!target || !target.isTextBased?.()) return;

    await target.send(`🎉 ${newMember} agora faz parte do **${gained}**! Bem-vindo(a) ao clube 💎`).catch(() => null);
  } catch (err) {
    console.error('[CLUBE] Erro no anúncio de boas-vindas:', err.message);
  }
});

client.login(DISCORD_TOKEN);
