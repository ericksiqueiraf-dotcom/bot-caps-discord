async function handleEnterCommandFlow({
  message,
  args,
  deps
}) {
  const {
    QUEUE_MODES,
    getFormatFromArgs,
    getNicknameArgs,
    isMemberInQueueVoiceChannel,
    isMemberInTierSVoiceChannel,
    isMemberMicReady,
    enterQueue,
    createEnterQueueDeps,
    replyToMessage,
    updateQueueDashboard,
    buildQueueFeedText,
    postQueueFeedMessage,
    triggerAutoStart,
    pendingAutoStarts
  } = deps;

  const normalizedArgs = args.map((arg) => String(arg || '').toLowerCase());
  const selectedMode = normalizedArgs.includes(QUEUE_MODES.ARAM) || normalizedArgs.some((arg) => ['1x1', '2x2', '3x3', '4x4', '5x5'].includes(arg))
    ? QUEUE_MODES.ARAM
    : QUEUE_MODES.CLASSIC;
  const selectedFormat = getFormatFromArgs(selectedMode, args);
  const providedNick = getNicknameArgs(selectedMode, args, selectedFormat).join(' ').trim();
  const selectedTier = selectedMode === QUEUE_MODES.CLASSIC && isMemberInTierSVoiceChannel && isMemberInTierSVoiceChannel(message.member) ? 'S' : null;

  if (!isMemberInQueueVoiceChannel(message.member, selectedMode)) {
    const expectedChannelName = selectedMode === QUEUE_MODES.ARAM ? 'Lobby ARAM' : 'Lobby Classic ou Lobby TIER S';
    await replyToMessage(message, `Voce precisa estar no canal de voz \`${expectedChannelName}\` para entrar nessa fila.`);
    return;
  }

  // Regra da personalizada: sem microfone/fone nao entra.
  if (typeof isMemberMicReady === 'function' && !isMemberMicReady(message.member)) {
    await replyToMessage(
      message,
      '🎤 **Sem microfone/fone não dá para jogar a personalizada.**\n' +
      'Entre no canal de voz com o áudio ativo e **desmute/desensurdeça** antes de usar `!entrar`.'
    );
    return;
  }

  // Confirma o comando antes das leituras do Atlas e da fila global.
  let progressMessage = await replyToMessage(message, '⏳ Recebi seu `!entrar`; estou verificando cadastro e fila.');
  const respond = async (payload) => {
    if (progressMessage && typeof progressMessage.edit === 'function') {
      try {
        progressMessage = await progressMessage.edit(payload);
        return progressMessage;
      } catch {
        // Se a resposta original não puder ser editada, envia uma nova.
      }
    }
    progressMessage = await replyToMessage(message, payload);
    return progressMessage;
  };
  message._enterProgressMessage = progressMessage;

  const result = await enterQueue({
    guild: message.guild,
    guildId: message.guild.id,
    author: message.author,
    selectedMode,
    selectedFormat,
    providedNick,
    riotService: global.riotService,
    deps: createEnterQueueDeps(),
    selectedTier,
    member: message.member
  });

  if (result.status === 'tierS_denied') {
    await respond('⛔ Lobby TIER S exige elo **Esmeralda IV ou superior** (ou cargo Esmeralda+). Use o `Lobby Classic` normal.');
    return;
  }

  if (result.status === 'missing_registration') {
    await respond(
      '❌ Voce ainda nao tem cadastro!\n' +
      'Use `!cadastrar SeuNick#TAG` uma vez para vincular sua conta — depois e so dar `!entrar` 😊'
    );
    return;
  }

  if (result.status === 'already_in_queue') {
    await respond(`Voce ja esta na sala ${result.lobby.letter}.`);
    return;
  }

  if (result.status === 'waiting_list_priority') {
    const positionMessage = result.position
      ? `Voce esta na posicao **${result.position}** da fila de espera.`
      : 'Ha jogadores aguardando antes de voce.';
    await respond(
      `${positionMessage} Aguarde os jogadores anteriores entrarem na proxima sala.`
    );
    return;
  }

  if (result.status === 'roulette_pending') {
    const letters = (result.letters || []).join(', ');
    const secs = Number(result.secondsRemaining || 0);
    const mm = Math.floor(secs / 60);
    const ss = String(secs % 60).padStart(2, '0');
    const when = secs >= 60 ? `${mm}m${ss}s` : `${secs}s`;
    await respond(
      `⏳ Aguarde a **!roleta da sala ${letters}** (${when} restantes). O \`!entrar\` libera após o sorteio — staff: use \`!roleta N ${letters.split(', ')[0] || 'A'}\`.`
    );
    return;
  }

  if (result.status === 'mvp_pending') {
    const secs = Number(result.secondsRemaining || 0);
    const mm = Math.floor(secs / 60);
    const ss = String(secs % 60).padStart(2, '0');
    const when = secs >= 60 ? `${mm}m${ss}s` : `${secs}s`;
    const channelHint = result.channelId ? `<#${result.channelId}>` : 'no canal de MVP';
    await respond(
      `🗳️ Você ainda não votou no **MVP da sala ${result.letter || 'A'}**. Vote ${channelHint} em outro jogador da partida (${when} restantes) para liberar o \`!entrar\`.`
    );
    return;
  }

  if (result.status === 'duplicate_nickname') {
    await respond('Ja existe um jogador com esse nick na fila.');
    return;
  }

  const { lobby } = result;
  await respond(`✅ Você entrou na sala **${lobby.letter}** (${lobby.players.length}/${lobby.requiredPlayers}).`);
  const waitingChannel = await message.guild.channels.fetch(lobby.waitingChannelId).catch(() => null);
  if (waitingChannel && message.member.voice.channel) {
    await message.member.voice.setChannel(waitingChannel).catch(() => null);
  }

  await updateQueueDashboard(message.guild);

  // Feed automatico no canal #fila a cada !entrar (com destaque nos marcos)
  if (typeof buildQueueFeedText === 'function' && typeof postQueueFeedMessage === 'function') {
    const modeLabel = selectedMode === QUEUE_MODES.ARAM
      ? `ARAM ${selectedFormat || '5x5'}`
      : (selectedTier === 'S' ? 'TIER S' : 'Classic');
    const feedText = buildQueueFeedText({
      kind: 'entrar-join',
      discordId: message.author.id,
      letter: lobby.letter,
      modeLabel,
      playersCount: lobby.players.length,
      requiredPlayers: lobby.requiredPlayers
    });
    if (feedText) await postQueueFeedMessage(message.guild, feedText);
  }

  // Notifica quando falta 1 jogador para completar a sala
  const playersCount = lobby.players.length;
  const required = lobby.requiredPlayers;
  if (playersCount === required - 1 && playersCount > 0) {
    try {
      const statusChannelId = require('../config.json').textChannels?.matchOngoingChannelId;
      const statusChannel = statusChannelId
        ? await message.guild.channels.fetch(statusChannelId).catch(() => null)
        : null;
      if (statusChannel?.isTextBased()) {
        const modeLabel = lobby.mode === 'aram' ? `ARAM ${lobby.format || '5x5'}` : 'Classic';
        await statusChannel.send(
          `⚡ **Fila ${lobby.letter} (${modeLabel})** quase cheia! Falta **1 jogador** — entre no canal de voz para participar!`
        ).catch(() => null);
      }
    } catch (e) {
      // notificação não é crítica, ignora erro silenciosamente
    }
  }

  if (lobby.players.length >= lobby.requiredPlayers && !pendingAutoStarts.has(lobby.id)) {
    await triggerAutoStart(message.guild, lobby.id);
  }
}

module.exports = {
  handleEnterCommandFlow
};
