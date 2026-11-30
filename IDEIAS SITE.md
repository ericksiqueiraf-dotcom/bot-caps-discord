# 💡 IDEIAS — SITE CAPS ARENA

> Banco de ideias para as próximas rodadas do site público (caps-arena-site).
> Como usar: escolher uma ideia, conversar sobre o escopo com a IA e implementar.
> Marcar com ✅ o que já virou realidade e mover para o fim do arquivo.

## Como o site está hoje (referência rápida)

- App separado e somente leitura: `publicSite.js` no Render (https://caps-arena-site.onrender.com),
  lendo o mesmo MongoDB Atlas do bot. Única escrita: `POST /palpite` (bolão, login Discord).
- Seções: Temporada (top 3 Classic/Duelos/INFERNAL), aviso da virada + painel pessoal quando logado,
  Ao vivo (com bolão), Classificação,
  Rivalidades (Duelos + Top Convites), Destaques, Últimas partidas, Como funciona, Apoie (Clube VIP),
  Buscar perfil (com insights da Riot), auto-refresh 30s.
- Login Discord (OAuth2) já existe para o bolão — pode ser reaproveitado para qualquer recurso
  "só para membros".

## 🎯 Ideias de engajamento / rankings

- [x] **Aviso da temporada**: no último dia do mês anuncia que a temporada atual termina e que
      os pontos serão zerados no dia 1º; no dia 1º mostra o início quando `seasonMeta` confirma o reset.
- [x] **Painel pessoal**: login Discord mostra colocação, PDL, V-D, WR, streak e MVPs; mostra quantos
      pontos faltam para passar quem está acima e quantas partidas faltam para entrar no ranking.
- [x] **Ações do jogador**: abrir perfil completo, ranking e convite para entrar na fila; jogador
      participante recebe link direto para voto ativo de resultado/MVP no Discord.
- [ ] **Hall da fama**: página/aba com os campeões de TODAS as temporadas passadas
      (dados em `seasonHistory` + `torneioHistorico`).
- [ ] **Página do histórico de temporadas**: os arquivos que o bot já guarda ao trocar de temporada,
      virados em página pública (tabelas antigas, campeões, destaques).
- [ ] **Streak ao vivo no card da partida**: mostrar a sequência de vitórias de cada jogador
      na partida ao vivo (dado já existe em `winStreak`).
- [ ] **Head-to-head**: na busca de perfil, "confrontos contra X" — precisa registrar adversários
      (hoje o bot não guarda oposição por jogador; exigiria nova coleta).
- [ ] **Mural de recordes**: maior PDL numa vitória, maior sequência histórica, mais MVPs no mês
      (consultas sobre `systemMeta`/`playerStats`).

## ⚔️ Bolão / palpites (recém-lançado — iterar com uso real)

- [ ] **Ranking de apostadores** da temporada: acerto %, pontos ganhos/perdidos em palpites
      (guardar resultado por palpite: hoje a liquidação credita, mas não guarda histórico por palpite
      — exigiria nova coleção, ex. `betHistory`).
- [ ] **Palpite "margem de vitória"**: acertar o time E o placar aproximado (multiplcai o prêmio).
- [ ] **Aviso no Discord quando alguém aposta pelo site**: post curto no canal de resultados
      ("Fulano apostou 12 pts no Time Azul pelo site") — engaja quem está só no Discord.
- [ ] **Feed ao vivo dos palpites**: atualizar a barra sem reload (WebSocket/SSE ou polling leve).

## 📣 Atração de jogadores novos

- [ ] **Página "Comece a jogar"**: passo a passo com print do fluxo (Discord → !cadastrar → !entrar).
- [ ] **Vitrine de eventos**: SEXTA CAPS ARENA e torneio com banner/datas (dados do `eventoService`).
- [ ] **Depoimentos/screenshots**: cards com o melhor embed de resultado da semana.
- [ ] **Open Graph dinâmico**: imagem de preview com o líder da semana (para link bonito no Discord).

## 🔧 Técnicas / infra

- [ ] **WebSocket ou SSE** no lugar do auto-refresh por reload (sem flicker, atualização parcial).
- [ ] **Cache curto (60s)** das páginas pesadas para reduzir leitura do Atlas no free tier.
- [ ] **Rate-limit global** simples (por IP) para as rotas de leitura.
- [ ] **Página 404 com visual da Arena** e link para o início.
- [ ] **PWA leve**: manifest + ícone para o pessoal "instalar" o site no celular.
- [ ] **Plano pago do Render (US$ 5/mês)** se o cold start de 50s incomodar — decisão do dono.

## 💎 Clube VIP / monetização

- [ ] **Brilho/moldura no site para Apoiador/Lendário**: nome com cor ou estrela na lista
      de apoiadores e nos rankings (dado: cargos já lidos do Discord).
- [ ] **Botão "Apoiar" direto para o fluxo PIX** (hoje aponta para o `!clube` no Discord).
- [ ] **Meta da comunidade**: barra "R$ X/mês arrecadados — mantém o servidor no ar".

## ✅ Já implementado (histórico)

- ✅ Site público somente leitura + Twitch na partida (2026-11-30)
- ✅ Busca de perfil com insights da Riot + OP.GG (2026-11-30)
- ✅ Rivalidades: Duelos 1x1, Top Convites mensal, Top 3 da temporada (2026-11-30)
- ✅ 1º colocado com destaque dourado; líderes no letreiro (2026-11-30)
- ✅ Bolão no site: login Discord, aposta no valor da média de PDL da partida,
      distribuição ao vivo (2026-11-30)
- ✅ Painel personalizado e ações do jogador após login Discord (2026-11-30)
- ✅ Aviso dinâmico da virada da temporada mensal (2026-11-30)
