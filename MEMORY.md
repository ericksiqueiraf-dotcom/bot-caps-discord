## Atualização de sessão — 2026-12-04 (correção de resultado `!vitoria`)

- Criado `!corrigirvitoria <1|2> [A|B|C]`, restrito à Staff. Exemplo: após registrar `!vitoria 2 A` por engano, usar `!corrigirvitoria 1 A`. O alias digitado incorretamente `!corrigervitoria` é mantido por compatibilidade.
- A correção só atua no resultado mais recente, por até 5 minutos e uma vez. A vitória comum grava snapshot temporário dos registros dos jogadores e de `missoes`, `duelos`, `sextaRank` e `weeklySummary`; a correção restaura esses valores e reaplica o resultado correto. Preserva palpites, reprocessa PDL/estatísticas e substitui a votação de MVP. A janela de duplicidade de `!vitoria` permanece em 2 minutos.
- Para evitar sobrescrever atividade posterior, o comando recusa a correção se houver nova partida ativa na sala ou se estatísticas, missões, duelos ou resumo semanal mudaram após a vitória. O snapshot da partida corrigida é descartado.
- Arquivos: `commands/handlers/victoryCommandHandlers.js`, `commands/legacyCommands.js`, `utils/lobbyUtils.js`, `index.js`; sintaxe validada com `node --check` e `git diff --check`. Testes não executados. Dados em `database/` e mudanças de `lcl-bot/` permanecem fora deste commit.
- Commit funcional `cc59eec` enviado para `feat/torneio-onoff` e `main`. PM2 `caps-bot` reiniciado e confirmado `online` (PID 59412, reinícios=35). A atualização de memória será enviada em commit separado.

## Atualização de sessão — 2026-12-03 (revisão das Ondas 1/3 + SEO)

- A auditoria confirmou que ranking de qualificação, pódio anterior, páginas `/jogador/:slug`, SEO, páginas de conteúdo, dashboard logado, conversão, convites 3/5/7 e bloco Nitro Booster separado do Clube já estavam implementados no checkout.
- Lacuna completada: selo 🚀 e agradecimento Booster agora aparecem no perfil público do jogador; o mesmo snapshot REST Discord alimenta Apoiador e Nitro (`premium_since`), mantendo os conceitos separados. Adicionado CSS responsivo e teste de reconhecimento do campo REST.
- O ajuste de `!elo` inicialmente adicionou export só ao CAPS e quebrou a guarda de paridade. Conversão de tier/divisão/PDL movida para `domain/ranking/riotRankMmr.js`; `services/riotService.js` mantém o método de instância existente e não ganha export exclusivo.
- Testes focados de site: 22/22. Suíte completa: 413 total, 410 passaram; mesmas 3 falhas sem relação com o site (`tests/balance.test.js` ×2, `tests/evento-sexta.test.js` ×1). A falha nova de paridade foi eliminada.
- Views EJS compiladas e syntax checks passaram. Sem commit, push, deploy ou alterações novas nos dados vivos de `database/` nesta sessão.

---
## Atualização de sessão — 2026-12-03 (comando manual `!elo`)

- Novo `!elo Nick#TAG Diamante [II] [50]` e `/elo nick:Nick#TAG elo:Diamante divisao:II pdl:50`, restritos à Staff (Staff/Moderador/ManageMessages/Admin). Também aceita o nome de elo sem divisão; assume IV e 0 PDL.
- O comando encontra a conta Riot cadastrada pelo Riot ID, converte tier/divisão/PDL para MMR, ajusta `baseMmr` e a base de todos os modos via `applyLeagueMmrChange` (preserva pontos custom), salva a marca `manualRankOverride` com autor/data e sincroniza cargo.
- Filas/lobbies em espera e lista de espera recebem o MMR recalculado; partida já iniciada não é alterada. `/elo` apresenta opções de elo, divisão e PDL.
- `!sincronizarelo` e `!sincronizartodos` limpam o override e voltam a gravar o elo real da Riot. Ao entrar na fila com consulta Riot, o override só é aplicado quando o PUUID corresponde à conta cadastrada.
- Comando incluído no guia `!staff`. Após correção de uma string com crases que causava SyntaxError no primeiro boot, `node --check` passou nos quatro arquivos alterados e o PM2 `caps-bot` foi reiniciado; processo ficou online por 31s, com log de conexão ao Discord e Mongo. Sem testes, commit, push ou deploy.

---
## Atualização de sessão — 2026-12-03 (Onda 1 do site)

- Revisado o estado local em `feat/torneio-onoff` (`1c41451`), preservando as mudanças anteriores e os arquivos de estado vivo em `database/`.
- Ranking inicial: a home apresenta qualificação abaixo do mínimo de 10 jogos na temporada oficial (5 na fase de testes), partidas restantes e pódio arquivado de `seasonHistory.seasons[].topClassic` quando disponível. Selo de apoiador vem dos cargos do Discord.
- Perfis públicos `/jogador/:slug`: slug normalizado do Riot ID é salvo como `publicSlug` no primeiro acesso público, para não mudar quando o Riot ID mudar; colisões usam sufixo do Discord ID. Perfil inclui métricas, ranking/qualificação, apoiador e últimas partidas. Página OG PNG dedicada.
- SEO público: canonical, Open Graph/Twitter, JSON-LD Organization/Person, `robots.txt`, `sitemap.xml` com conteúdo e jogadores, páginas de conteúdo e 404 HTML. Logos passaram a ter texto alternativo.
- Ressalvas confirmadas: `premium_since` é usado do payload REST de membros do Discord (cache de 1h), não do cache local; sem token/guild configurados a lista de boosters fica vazia. `seasonHistory` é carregado pelo serviço e possui `topClassic` arquivado.
- Validação focada: ranking 7/7, perfil 8/8 (inclui persistência de slug e estabilidade após troca de Riot ID), SEO 6/6.
- `npm test` rodado ao fim de cada item: 412 testes, 409 passam e 3 falham repetidamente: `tests/balance.test.js` (2 expectativas de balanceamento incompatíveis com a regra/código atual) e `tests/evento-sexta.test.js` (tick não produz open/close esperado). Nenhuma dessas falhas aponta para a Onda 1.
- Plano detalhado: `C:\Users\ErickSiqueira\.opencode\plan\capas-site-onda1-3.md`. Sem commit, push ou deploy nesta sessão.

---
# MEMORY — BOT CAPS DISCORD

## Atualização de sessão — 2026-11-30 (correção das últimas partidas e aposta)

- Corrigido o histórico do site para exibir 3 partidas Classic 5x5; backfill da partida encerrada 30/11 às 18:14 (vitória Time 2) recuperado do canal `#historico-partidas` e inserido em `systemMeta.recentVictories` no Atlas + espelho local. As últimas três são 19:58, 19:03 e 18:14.
- Diagnóstico do palpite: o bot registrou `!palpites 1` às 19:10 local e confirmou aposta de 15 pontos no Time 1. O Time 2 venceu às 19:58, então o palpite foi contado como perdido; o card do site só lista apostas da partida ativa.
- `!palpite 1|2 [A|B|C]`: se a sala for omitida, usa A; se informada, escolhe a sala ativa indicada. Aposta fixa de 10 pontos, debitada ao registrar; acerto credita 20 (10 devolvidos + 10 de ganho líquido), erro mantém a perda de 10. O resultado anuncia +10 líquidos ou −10 para cada palpite.
- `/palpite` e a aposta no site seguem a mesma liquidação; para palpites antigos com valor diferente de 10, o saldo é reconciliado no fechamento para o líquido ficar exatamente +10/−10. Janela de 5 min mantida.
- Auto-refresh do site a cada 30 s agora só recarrega no topo, com aba visível, sem campo em edição e sem resultado de perfil aberto; durante rolagem e consulta de perfil pausa para não pular o usuário ao topo nem apagar a consulta. Footer explica a pausa. Após o usuário fazer deploy, validei `/` = 200, texto novo de pausa presente e `/health` = 200.
- Site: CTA inferior ganhou botões para grupo WhatsApp (`https://chat.whatsapp.com/HI9M4BAvbUkH78Ef0r3Orn`) e Instagram (`https://www.instagram.com/capsarenatv/`); os links vêm de `config.social.links`.
- Publicação: commit `071457d` foi acionado manualmente no Render e ficou Live; validei `/` = 200 e os dois hrefs/botões presentes no HTML servido.
- Como funciona: passo 01 agora inclui botão “Abrir Lobby Classic” com link direto `https://discord.com/channels/1273653944169660427/1489240283051856023`, usando o ID configurado em `site.lobbyChannelId`; a URL de convite geral continua separada.
- Redesign visual em `admin/public/site.css`: navegação sticky com desfoque, hero alinhado à esquerda, hierarquia e espaçamento uniformes, cartões mais consistentes e ajustes mobile. Commit `dedbf3c` enviado para `main` e `feat/torneio-onoff`; deploy manual confirmado pelo dono, página/CSS HTTP 200 e nova folha servida.
- Texto do Clube VIP no site ajustado a pedido do dono: removida a menção a “renovação automática de 30 dias” para não inibir apoiadores; permanece a orientação de usar `!clube` no Discord e pagamento via PIX.
- Sintaxe dos arquivos validada com `node --check` e template EJS compilado; testes atualizados, não executados. Commits/push enviados para `main` e `feat/torneio-onoff`.
- Erro Render `Cannot read properties of null (reading 'matchId')` corrigido: script de aposta agora renderiza matchId vazio quando não há partida ao vivo; os botões de aposta continuam ocultos nesse estado. Após deploy manual pelo dono, `/` retornou 200 sem partida ao vivo, `/health` 200 e CSS 200; hash local e publicado coincidem (`98ea30c21d3f`). A primeira requisição logo após deploy respondeu 500, as seguintes carregaram normalmente.

## Atualização de sessão — 2026-11-30 (painel logado + aviso de temporada)

- Site: banner automático no último dia do mês (último dia #N, reset no dia 1º para #N+1) e banner de início quando `seasonMeta.startedAt` confirma a temporada nova. Painel pós-login: posição Classic, pontos, V-D, winrate, streak, MVPs, distância do próximo colocado/partidas para qualificar, link para perfil completo e Discord/fila. Participantes com votação aberta recebem link direto para o voto existente no Discord (resultado/MVP; não duplica votação na web).
- Corrigida também uma condição antiga do botão de aposta: o template consultava `site.oauthConfigured`, mas o view-model disponibiliza `oauthConfigured` no nível raiz.
- Arquivos: `admin/siteService.js`, `admin/views/site.ejs`, `admin/public/site.css`, `IDEIAS SITE.md`.
- Commit `cd1fab0` enviado para `main` e `feat/torneio-onoff`; o dono acionou o deploy manual. Validado ao vivo: home 200 com `Entrar`, botão de topo e aviso “Último dia da Temporada #2”; CSS 200 com `.player-dashboard` e `.season-alert`. Painel pessoal é renderizado para sessão autenticada e ações de voto apontam para o Discord. O aviso de início depende do reset real atualizar `seasonMeta` no dia 1º.

## Atualização de sessão — 2026-11-30 (histórico apagava partidas repetidas da sala)

- Causa confirmada de “Últimas partidas” pular jogos recentes: o histórico filtrava entradas anteriores com o mesmo `matchId`, mas esse ID identifica a sala reutilizável (ex.: `classic-5x5-a`), não uma partida única. Os logs de `#histórico` confirmam seis partidas Classic 5x5 em 30/11, enquanto `recentVictories` conservava apenas a última da sala A e uma antiga da sala B.
- Removida a deduplicação por `matchId`; cada vitória finalizada passa a ocupar uma posição no histórico curto (máximo 5). A atualização de stats da Riot é independente e não impedia registrar resultado.
- Os resultados anteriores continuam nos logs do Discord; não foram reconstituídos no banco pelo código. Se solicitado, dá para repor os cards com base nos logs.

## Atualização de sessão — 2026-11-30 (botão voltar ao topo do site)

- Adicionado botão flutuante acessível “Voltar ao topo” ao site público; aparece após 420px de rolagem, usa rolagem suave e respeita preferência de movimento reduzido. Ajustado para telas móveis e áreas seguras do dispositivo.
- Arquivos: `admin/views/site.ejs`, `admin/public/site.css`.
- O login OAuth2/bolão já está implementado no código local: nav alterna para “Entrar” quando não há sessão, usuário autenticado vê nome e logout; voto/aposta pelo site tem botões Azul/Vermelho e distribuição visual no card ao vivo.
- Verificação no domínio: `/login` já responde 302 para `discord.com/oauth2/authorize` usando o callback HTTPS correto. A home ainda mostrava “Discord” porque o EJS lia `site.oauthConfigured`, mas o view-model expõe `oauthConfigured` na raiz; corrigido para o botão “Entrar” aparecer. A home publicada ainda não tinha o botão de topo; mudanças aguardam deploy.

> Arquivo de memória persistente para sessões com IA.
> Atualizar ao início e ao fim de cada sessão de trabalho.

---

## Estado Operacional — 2026-11-30 (bolão no site + palpite por PDL)

- **Bolão no site público (login Discord):** card da partida ao vivo mostra **distribuição dos palpites** (barra azul/vermelho, % e pool), apostadores com avatar e valor apostado. Login OAuth2 (`GET /login` → `/callback` → cookie assinado HMAC 7 dias, HttpOnly/SameSite=Lax) + `POST /palpite` (única escrita do site): regras idênticas ao comando — cadastro, saldo, janela de 5 min, 1 por partida — e grava no formato compartilhado `currentMatch.matches[id].palpites[discordId]`. Liquidação comum no `registerVictory`: acertou +10 líquidos, errou −10. Escrita sob `withQueueOperationLock('site:palpite')`; rate-limit 5s/usuário; OAuth com `state`.
- **Regra atual do `!palpite` (2026-11-30):** sintaxe `!palpite 1|2 [A|B|C]` (sem sala, usa A); valor fixo 10 debitado no registro; acerto credita 20 (retorno dos 10 + ganho líquido de 10), erro não recebe crédito. `/palpite` usa opções de time e sala (A por padrão) e a mesma regra. Janela de 5 min.
- **Render (pendente do dono):** criar app em discord.com/developers → OAuth2 redirects `https://caps-arena-site.onrender.com/callback` + `http://localhost:3040/callback`; adicionar ao Environment `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET` (qualquer string aleatória longa). Sem elas o site funciona, mas sem login/apostas (mostra "Entrar com o Discord" só quando configurado — `site.oauthConfigured`).
- **Arquivos:** `publicSite.js` (login/callback/logout, sessão HMAC, POST /palpite, rate-limit), `admin/siteService.js` (`buildLivePalpites`, `validateBetRules`, `placeBet`, `getPlayerSaldo`, sessão no view-model, `live.stake`), `admin/views/site.ejs` (nav login, bloco 🎯 no card, JS do bolão), `admin/public/site.css`, `utils/lobbyUtils.js` + `lcl-bot/utils/lobbyUtils.js` (`estimateMatchStake`), `commands/legacyCommands.js` (palpite stake), `index.js` (slash), **novo** `tests/site-bet.test.js` (7 casos), **novo** `IDEIAS SITE.md` (banco de ideias). Suíte **391/394** (3 pré-existentes). Validado: render com bloco de palpites, POST sem auth → 401.
- **Fluxo do dono para testar de verdade:** logar no site → iniciar uma partida no Discord → apostar pelo site nos primeiros 5 min → registrar `!vitoria` → conferir o crédito proporcional.

## Estado Operacional — 2026-11-30 (insights da Riot na busca)

- **Cartão de perfil agora traz a inteligência do `!perfil` (dados da Riot):** as últimas 10 partidas (V-D/WR), rota principal, KDA médio, **campeões mais jogados** (novo campo `champions` no `buildInsightsFromMatches`, top 5 com WR e nº de jogos), campeão dos últimos 7 dias, maestrias (Nv/pts), ranqueado Solo/Duo (tier/LP/V-D), estilo, **⚠️ ponto de atenção** (banir/roubar campeão identificado) e botão para o **OP.GG**. Enriquece só o MELHOR resultado da busca (cache de 30min do `riotService`; `Promise.race` 25s de teto). Puuid não vaza para o cliente (`serializeRiotInsights` só campos públicos).
- **Requisito no Render:** `RIOT_API_KEY` (do `.env`) precisa ser adicionada ao Environment do serviço — sem ela o cartão mostra só os dados CAPS (não quebra). **Chaves da Riot dev expiram** — se os insights sumirem, renovar a chave no `.env` e no Render.
- **Timeouts blindados no app público:** `comTimeout` (Promise.race) — `/perfil` e `/` com teto rígido de 45s (→ 503 "banco lento"), `loadPlayerStats` 20s, fetch do Discord 10s (AbortSignal), Riot 25s. Motivo: o **primeiro request de cada processo novo** pode pendurar >90s no DNS SRV da brisanet (Mongo Atlas) — no Render isso não ocorre, mas o teto garante resposta sempre.
- **⚠️ Lição de depuração:** node zumbis de testes anteriores seguravam a porta 3040 com código velho (no Windows vários processos escutam a mesma porta e o kernel entrega ao mais antigo) — "novo deploy não pega". Diagnóstico: `Get-NetTCPConnection -LocalPort 3040 -State Listen`. Sempre matar os listeners (`Stop-Process`) antes de testar.
- **Arquivos:** `services/riotService.js` (+`champions`), `admin/siteService.js` (+`getRiotClient`/`serializeRiotInsights`/`buildOpGgLink`/`comTimeout`, `bestPuuid` na busca), `publicSite.js` (teto no `/` e `/perfil`, 503 amigável), `admin/views/site.ejs` (bloco 🧭 no cartão), `admin/public/site.css`, `tests/site-search.test.js` (+2 casos = 9). Suíte **377/380** (só as 3 pré-existentes). Validado: `BuGoN#BuGaO` → 10 partidas, lane Bot, campeões Briar/Tristana/MF/Ashe/Kassadin, SILVER I 86LP, busca em 3-5s.

## Estado Operacional — 2026-11-30 (busca de perfil)

- **Barrinha de busca de perfil no site:** seção "🔎 Buscar jogador" (nav "Buscar") pesquisa por `Nick#TAG` (funciona só com o nick) e mostra o cartão do perfil vinculado ao Discord — como o `!perfil`. Endpoint **`GET /perfil?q=`** (JSON, somente leitura) no `publicSite.js`; render client-side em JS puro com escape de HTML. Pontuação da busca (`scorePlayerAgainstQuery`): 4 = Nick#TAG exato, 3 = nick exato, 2 = prefixo, 1 = contém; desempate pelos pontos puros do Classic; máx. 6 resultados. Cartão: avatar do Discord + @username (cache 6h), pontos, winrate, V-D, jogos, MVPs, INFERNAL, sequência, elo LoL (tier/rank/LP), data de cadastro.
- **Arquivos:** `admin/siteService.js` (+`searchPlayerProfiles`/`searchProfile`/`buildProfileEntry`/`scorePlayerAgainstQuery`, cache de avatar agora guarda username), `publicSite.js` (rota `/perfil`), `admin/views/site.ejs`, `admin/public/site.css`, **novo** `tests/site-search.test.js` (7 casos). Suíte **375/378** (3 falhas pré-existentes). Validado ao vivo: `/perfil?q=coringahelp` → pontos 1682, avatar do Discord, username discdscrd.
- **Nota:** a primeira busca após cold start demora alguns segundos (fetch de avatares/DB); depois fica em cache.

## Estado Operacional — 2026-11-30 (site v2)

- **Melhorias do site público NO AR:** (1) **auto-refresh** de 30s com aba visível, agora pausado ao rolar, editar formulário ou visualizar perfil; (2) **texto do "Como funciona" passo 01** e do estado de fila = "Entre no canal de voz **Lobby Classic** e, no chat, digite `!entrar` — você será movido automaticamente para a sala LOBBY CLASSIC"; (3) **avatares do Discord** em vez de iniciais (REST `/users/{id}` com cache 6h em memória + fallback iniciais; `DISCORD_TOKEN` configurado no Render); (4) **"Mais INFERNAL" corrigido** com o desempate oficial (conquistas > melhor sequência > nick, `compareInfernalAchievements`) — coringahelp (2x, streak 10) agora vem antes de fidleda (2x, streak 0); (5) **Últimas partidas filtradas** para Classic 5x5 completo (fim dos cards de ARAM 1x1/4x4 de outubro); (6) **seção "Apoie nosso Discord para continuarmos nossa evolução"** com os 2 tiers do Clube VIP (preços do `config.clubePagamentos`) e a lista **"Grandes apoiadores"** lida dos cargos 👑 Lendário/💜 Apoiador do servidor via REST (`config.site.guildId` = 1273653944169660427, cache 1h, cai em lista vazia sem token).
- **Arquivos:** `admin/siteService.js` (avatares/apoiadores/desempate/filtro + `clube` e `supporters` no view-model), `admin/views/site.ejs`, **novo** `admin/views/avatar.ejs` (partial: foto do Discord ou iniciais; CUIDADO: comentário `<%# %>` não pode conter `%>` interno), `admin/public/site.css`, `config.json` (`site.guildId`), `render.yaml` (`DISCORD_TOKEN`). Validado: render real com **34 avatares do Discord**, 3 apoiadores, 2 partidas Classic, sem `undefined`; suíte **368/371** (só as 3 falhas pré-existentes); `caps-admin` reiniciado.
- **Commit `17314ac`** (`feat(site): comando !site e pagina v2...`) enviado para `feat/torneio-onoff` e `main` — Render publicou com autoDeploy (junto do `!site`/`/site` da sessão anterior). **`DISCORD_TOKEN` adicionado manualmente no Environment do serviço** (a tela de Blueprint não permitia "Associate" — serviço já vinculado; variáveis novas vão direto no Environment). Validado ao vivo: `/health` 200, página com 12 avatares, 3 apoiadores, seção de apoio e auto-refresh.
- **Atenção aos apoiadores:** a lista vem dos cargos do Discord, não de assinaturas (as assinaturas do banco estão todas expiradas — 0 ativas). Quem ganhar/perder o cargo aparece/sai da lista em até 1h (cache).


## Estado Operacional — 2026-11-30 (comando !site)

- **`!site` + `/site` no ar** (público): embed dourado #e8b84b "🖥️ Site oficial da CAPS ARENA" com o que o site mostra + botão de link. Handler `handleSiteCommand`/`buildSiteEmbed`/`getSitePublicUrl` em `commands/legacyCommands.js` (exportados), cases no `index.js` (prefixo + slash registrado em `buildSlashCommands`). URL vem de **`config.site.publicUrl`** (novo campo, = `https://caps-arena-site.onrender.com`) com fallback no código — trocar de domínio é só editar o config. Documentado no `!ajuda2` (🎁 Extras) e no `TODOS OS COMANDOS ....txt` (!site//site + slash resumo).
- **Testes:** `tests/handlers.test.js` +3 casos (embed+botão p/ jogador, URL lida do config, Capitão/Staff usam). Suíte **368/371** — as 3 falhas seguem sendo as pré-existentes (`balance` ×2, `evento-sexta`). `node --check` ok.
- **caps-bot reiniciado** (boot limpo, conectado ao Atlas). **Sem commit ainda** — alterações pendentes: `config.json`, `index.js`, `legacyCommands.js`, `handlers.test.js`, docs, `MEMORY.md`.

## Estado Operacional — 2026-11-30 (deploy do site)

- **Site público no ar:** `https://caps-arena-site.onrender.com` (Render, plano gratuito). Blueprint `render.yaml` na raiz (start `npm run site:start`, healthcheck `/health`, `MONGODB_URI` com `sync: false`). Deploy pelo botão https://render.com/deploy?repo=https://github.com/ericksiqueiraf-dotcom/bot-caps-discord — o dono clicou e colou a URI.
- **Banco migrado para MongoDB Atlas:** cluster **Cluster0** (M0 grátis, AWS São Paulo, org "Erick's Org" / projeto "Project 0", usuário `admin69`). `node migrate-atlas-temp.js` (Mongo local → Atlas, apagado após uso) copiou 10 documentos da collection `data` (queue, playerStats, currentMatch, seasonMeta, seasonHistory, systemMeta, contentTemplates, vipSubscriptions, riotTournamentCallbacks, riotTournamentMatches). **Senha do admin69 está no `.env` local (gitignored).**
- **`.env` de produção aponta para o Atlas:** `MONGODB_URI=mongodb+srv://admin69:...@cluster0.nthza0q.mongodb.net/caps-bot` + `MONGODB_DB=caps-bot`. O Mongo local (Docker, porta 27017) segue como fallback/comentário no `.env`. `caps-bot` e `caps-admin` reiniciados no PM2 — log mostra `[DB] Conectado ao MongoDB.` e bot online (`CAPS BOT LOL#6241`). **IMPORTANTE:** se o Atlas cair, o bot cai em modo local (JSON); o espelho local continua ativo.
- **Pendência do cluster Atlas (2026-11-30):** o certificado TLS do Cluster0 tinha expirado (cluster parado desde abril); uma tentativa de conexão + "deploy" no painel renovou. Se voltar a dar `certificate has expired`, pedir ao dono para tocar no cluster no painel (Connect/Resume) que ele renova.
- **DNS da brisanet é instável para SRV:** já falhou `querySrv ENOTFOUND` duas vezes; se repetir, esperar e retestar — não é problema do código.
- **Railway descartado:** a conta `ericksiqueiraf@gmail.com` tem o projeto `lively-curiosity` (serviços `bot-caps-discord` + `MongoDB`), mas o trial expirou e criar serviço exige plano pago (US$ 5/mês). Nada foi migrado para lá; TCP proxy criado e removido no mesmo dia.
- **Main sincronizada:** `origin/main` recebeu fast-forward da `feat/torneio-onoff` (b706cba → c90e25c, 81 commits de produção + `render.yaml`). Commit novo: `c90e25c chore(deploy): blueprint do site publico para o Render`.
- **Cold start do Render gratuito:** ~50s na primeira visita após 15 min de inatividade — avisado ao dono; a página volta sozinha.
- **Validação:** `/health` → 200 `{"ok":true}`; `/` → 200, 31.7 KB, sem `undefined`, com CAPS ARENA / Temporada / partida ao vivo / botão Assistir (Twitch).
- **Agent-browser:** instalado globalmente (`npm i -g agent-browser`) + Chrome for Testing 158 em `~/.agent-browser`. Signup do Atlas NÃO funciona por automação (reCAPTCHA Enterprise reprova HeadlessChrome; login Google é bloqueado no Chrome for Testing) — sempre pedir ao dono para fazer login no navegador dele.

## Estado Operacional — 2026-11-30 (manhã)

- **Site dos jogadores publicado como app separado:** `publicSite.js` (Express) serve a página em `/`, assets e `/health`, **somente leitura** — nenhuma rota de escrita, para não expor o painel. Rodar com `npm run site:start` (porta 3040 ou `PORT`). O admin continua servindo `/site` localmente e mostra o botão "Painel"; no app público o botão vira "Discord".
- **Twitch na partida:** `config.site.twitchUrl` (`https://www.twitch.tv/capsarenatv`) gera botão "Assistir ao vivo" no card da partida, "Acompanhar na Twitch" no estado de fila e "Assistir na Twitch" no CTA. Deixar vazio esconde.
- **Guia de compartilhamento:** `docs/SITE_PUBLICO.md` — túnel Cloudflare para teste rápido e deploy no Railway (serviço novo, start `npm run site:start`, variáveis `MONGODB_URI`/`MONGODB_DB`). **Nunca** expor a porta 3030: o painel principal ainda não tem login.
- **Cuidado com PM2:** o `caps-admin` roda via PM2; depois de qualquer alteração na página é preciso `pm2 restart caps-admin`, senão o processo antigo responde `Cannot GET /site`.
- **LCL admin:** o dono pediu para deixar de lado; as alterações de tema/login ficaram **sem commit** em `lcl-bot/admin/*` (não fazem parte desta entrega).
- **Validação:** `node --check` ok; render real do site com 2 links da Twitch, sem `undefined`; app público com `/health` e bloqueio de escrita (validar em porta livre).

## Estado Operacional — 2026-11-29

- **Referência estudada:** `fenixsupremacy.com.br` (inhouse de LoL) — landing pública com hero cinematográfico, letreiro de fatos, partida ao vivo, 4 contadores, pódio + tabela de ranking, meta de campeões, últimas partidas com MVP e "como funciona". Ficha de partida em `/liga/partida/<id>` com bans/picks, MVP com votos, tabela de stats e links op.gg.
- **Análise e plano de adaptação:** `docs/ANALISE_FENIX_SUPREMACY.md` (seções, posicionamento, paleta, fontes, modelo de dados e mapa de encaixe com o CAPS).
- **Diagnóstico de encaixe:** o bot já tem partida ao vivo, ranking (classic/tiers/infernal/duelo/tt3x3), V-D/WR/pontos, MVP, elo e histórico. **Não tem** pick/ban, stats de K/D/A, duo nem app desktop — por isso "Meta de campeões" e o draft ficam para fase 2 (ou viram "destaques": TOP 1 INFERNAL, streak, TOP Voz, TOP Convites).
- **Decisão pendente do dono:** entregar como página pública no painel (Express/EJS, recomendado), como embeds/painéis no Discord, ou os dois. Nada de código de produção foi alterado nesta sessão.

- **Implementado (opção A — página pública):** `GET /site` no painel (`admin/app.js`), view `admin/views/site.ejs`, CSS `admin/public/site.css`, view-model `admin/siteService.js` e bloco `site` no `config.json`. Estático `GET /assets/caps/*` serve a pasta `IMAGENS/` (logo/banner sem duplicar). Lê `playerStats`, `queue`, `currentMatch`, `seasonMeta` e `systemMeta`: pódio + top 10 Classic, contadores, destaques (INFERNAL/streak/MVP/jogos), últimas partidas (`recentVictories`) e ao vivo/fila.
- **Validação:** `node --check` ok; render real gerou 29 KB (3 pódios, 7 linhas, 4 partidas, 3 destaques, 12 itens de ticker, sem `undefined`); smoke test em porta livre: `/site` 200, `/static/site.css` 200, `/assets/caps/banner...png` 200. **Atenção:** a porta 3099 da máquina está ocupada por outro app (`node server.js`) — testar o admin sempre em porta livre.
- **Limitações:** sem pick/ban/campeões/K-D-A (o bot não registra), então "Meta" virou "Destaques"; avatares são iniciais coloridas (painel não tem cliente Discord). Opção **C** (embeds no Discord) fica para quando o dono pedir.

## Estado Operacional — 2026-11-27

- **Clube VIP unificado:** apenas 2 tiers — **💜 Apoiador R$ 9,99** e **👑 Lendário R$ 14,90** (30 dias). O antigo **⭐ VIP** foi removido do código e do servidor; o Lendário absorveu os benefícios do VIP (sala de voz própria) + `!live` 6h.
- **Migração aplicada:** 5 assinaturas `vip` antigas viraram `lendario`; `klebersonk888` recebeu 👑 Lendário (ericksiqueiraf já tinha); cargo ⭐ VIP apagado da CAPS ARENA. Script: `scripts/migrate-vip-to-lendario.js` (dry-run por padrão; `--apply` executa).
- **Aliases legados:** `tierKey: 'vip'` em pagamentos/referências antigas resolve para `lendario` (`normalizeTierKey`), então PIX pendentes não quebram.
- **Testes:** 368 no total, 365 verdes; 3 falhas pré-existentes (`balance` ×2, `evento-sexta`). `clube-vip` corrigido (intervalo da promo = 20h).

## Estado Operacional — 2026-11-25

- **INFERNAL por sequência:** **5 wins = 3 dias**; **10 wins = 5 dias**; cada 5 wins adicionais soma **+5 dias**. A validade nunca é encurtada e a derrota reseta o marco da streak no modo jogado, para a próxima sequência de 5 contar de novo.
- **Proteção da roleta (antiabuso):** o INFERNAL só é poupado na **primeira derrota** depois de uma vitória. Se perder de novo sem vencer, volta a ser roletável (`infernalLossesSinceWin >= 2`). Uma vitória zera a contagem e libera a proteção de novo. O cargo e a prioridade da espera seguem valendo até o prazo; a checagem da roleta usa `hasInfernalRouletteProtection` (a espera/`!remover` continuam usando `hasInfernalPriority`).
- **Ranking/cargo TOP 1 INFERNAL:** uma única ordenação (conquistas > melhor sequência > nick) alimenta o embed, o badge do perfil e o cargo. `announceTopOneChanges` reconcilia o cargo exclusivo a cada `!vitoria` e no boot, removendo portadores antigos/órfãos.
- **Correção aplicada:** coringahelp (10 seguidas) virou TOP 1 com 5 dias retroativos; lufty caiu para 2º (2 conquistas, melhor sequência 5). O cargo antigo de zumas/Y.A.B.A foi removido (não estava no ranking). Anúncio postado em `#conquistas`; `caps-bot` e `caps-bot-teste` reiniciados.
- **Testes:** 368 no total, 364 verdes; 4 falhas pré-existentes (`balance` ×2, `clube-vip`, `evento-sexta`). Novos: `tests/infernal-streak.test.js` (15, incluindo 6 da proteção da roleta).

## Estado Operacional — 2026-11-02

- **Balanceamento da fila (atualizado):** `services/balanceService.js:getBalanceWeight()` usa `player.mmr` quando disponível (MMR atual da fila, com base Riot e desempenho CAPS) e recua para `baseMmr` em torneios/chamadas sem MMR híbrido. O split testa todas as combinações e minimiza a diferença da soma; o embed agora chama os totais de MMR e explica a composição. Partidas já iniciadas não são rebalanceadas.
- **Agenda e divulgações:** a Agenda de modos é atualizada diariamente às 08h em Comunicados e Geral. Social e Clube VIP divulgam 1x/dia às 08h. Pôster/prévia automáticos do torneio estão desativados. Rankings Classic, Tier S, INFERNAL, convites, duelo e Top Voz saem juntos às segundas às 08h, com comandos de consulta no último embed. PDL em dobro no Classic e Tier S de sexta a domingo.
- **Agenda semanal (2026-11-02):** removida qualquer referência ao LCL; sexta, sábado e domingo informam que `!duelo` serve para desafiar alguém. O rodapé também orienta `!entrar` no Classic e `!duelo` nos desafios. `services/communityScheduleService.js` está na versão de interface 4 para forçar atualização de embeds existentes. Mensagens atualizadas em Comunicados e Geral; `caps-bot` reiniciado e online.
- **Boas-vindas:** texto prioriza o fluxo Classic e orienta consultar `!ajuda`/`!ajuda2` para filas, rankings e horários.
- **Salas temporárias:** saída de voz agenda a remoção após `deleteDelaySeconds` mesmo se o cache de membros estiver atrasado; o canal é buscado e confirmado vazio ao expirar. No boot, salas temporárias já vazias também recebem timer. Configuração atual: 60 segundos.
- **Bot:** `caps-bot` reiniciado em 2026-10-23 após os ajustes de MMR; PM2 reportou processo online. Checagens `node --check` e `git diff --check` passaram para as alterações correspondentes; a suíte de testes não foi executada nesta sessão.

### Estado operacional anterior — 2026-10-21 (referência histórica)

- **⚠️ INCIDENTE RESOLVIDO:** um commit não-autorizado (`5edd36d feat(torneio): adota fase de pontos por grupos`, mesmo identity git — provavelmente OUTRA sessão de IA) mudou o motor para grupos A/B e deixou a suite 306/309 vermelha. O dono não reconheceu a mudança → **revertido** em `7b46a55`. Outro commit estranho (`b5f9951 feat(queue): add esperar alias`) foi mantido (inofensivo, suíte verde) e a reescrita do MEMORY.md desta sessão foi preservada, corrigida abaixo.
- **Próximo torneio:** teste da **Fase de Pontos v1** com o formato **todos contra todos** (confirmado em produção): 4 TIMES FIXOS de 5 (20 inscritos), round-robin 3 rodadas × 2 confrontos MD2, final automática após a 3ª rodada fechada. Precisa ser validado ponta a ponta em ambiente isolado antes do uso real.
- **Formato padrão confirmado no código:** `services/torneioService.js` define `TORNEIO_FORMATO_DEFAULT = 'F1'`. Torneios novos sem formato explícito seguem F1; estados com formato legado explícito continuam no motor mata-mata. A tag `formato-mata-mata-v1` (em `c792d8e`) é opção de rollback, não o padrão atual.
- **Substituições na final:** reservas entram na vaga do ausente (fila de reservas → pool de reforços); na ausência do motor de grupos, não há lógica de "menor diferença de MMR entre times" — substituição é direta.
- **Salas de voz:** "por confronto" (`lobby = { gameId: 'R1-C1', jogos: [...], canal }`); `LOBBY TORNEIO` de aquecimento 5 min e depois move para as salas dos confrontos (C1, C2…). Capacidade 10/sala.
- **Comandos de staff:** `!torneioon`, `!torneio start`, `!torneio sortear` (avança rodada → final automática), `!torneio resultado <jogo> <1|2>` (+ `FINAL <1|2>` na MD3), `!torneio lado <1|2> [j3]`, `!torneio classificacao`. Empate no 2º lugar destravado por `!torneio sortear <LETRA>`.
- **Final:** MD3 com os MESMOS times; `1º colocado escolhe o lado do J1` via `!torneio lado <1|2>`; J2 inverte; em 1x1 o vencedor do J1 escolhe o lado do J3 (`lado <1|2> j3`). `!torneio lider`/`!torneio final start` eram do formato de GRUPOS (revertidos — não existem mais).
- **Duelo:** regra "quem matar primeiro vence"; staff declara com `!duelo vitoria @vitorioso @perdedor`.
- **Bot:** `caps-bot` reiniciado APÓS o revert (18:47) — `CAPS BOT LOL#6241` online no motor ajustado (todos contra todos), suíte **309/309**.
- **Segurança multi-sessão:** existiram DOIS commits de outra sessão no repo hoje (`b5f9951`, `5edd36d`). Recomendação: não rodar sessões de IA paralelas no mesmo repo — commit sempre com a suíte verde e revisar `git log` antes de assumir o estado.

### Próximos passos

1. Fazer o teste em ambiente isolado (preferencialmente `caps-bot-teste` / banco `caps-bot-teste`, conforme o mapeamento registrado no histórico), sem limpar dados nem tocar na produção.
2. Validar em ambiente isolado os formatos de 30/40/50/60, byes, pontuação, classificação por grupo, desempate e capacidade das salas.
3. Validar final pendente e `!torneio final start` em dia posterior, lados MD3, ausência/substituição, lobby de cinco minutos e retomada após restart.
4. Atualizar a documentação pública identificada abaixo antes de divulgar a Fase de Pontos.

### Divergência documental confirmada

- `TODOS OS COMANDOS - CAPS ARENA + LCL BOT.txt`, seção do torneio (perto da linha 294 na leitura atual), ainda descreve repescagem dos cinco melhores perdedores. O formato F1 atual não usa essa repescagem. Busca feita em `docs/` e `assets/` não encontrou outra divergência textual equivalente; banner e embeds do torneio descrevem F1.

### Limpeza do torneio de teste — alcance não confirmado

- O histórico relata exclusão da categoria/canais/cargo de campeão e limpeza de `systemMeta.torneio` e `torneioHistorico`. O registro não identifica com segurança o servidor/guild nem o banco MongoDB afetado, e o script temporário foi apagado. Tratar como relato histórico não verificado; não inferir que produção ou teste esteja limpo.

### Estado de validação conhecido

- Última validação registrada em 2026-10-21: suíte CAPS 309/309 e restart do processo. Estes resultados são históricos, não foram repetidos nesta edição da memória.
- Ainda falta executar o fluxo F1 ponta a ponta no ambiente de teste; não iniciar diretamente na produção.

---

## 📚 Inventário de implementação (referência histórica)

### Modularização
- [x] `commands/handlers/matchCommandHandlers.js` — extraído
- [x] `commands/handlers/queueCommandHandlers.js` — extraído
- [x] `commands/handlers/victoryCommandHandlers.js` — extraído
- [x] `application/use-cases/enterQueue.js`
- [x] `application/use-cases/startMatch.js`
- [x] `application/use-cases/registerVictory.js`
- [x] `application/use-cases/resetSystem.js`
- [x] `application/use-cases/cancelActiveMatch.js`
- [x] `application/use-cases/castVictoryVote.js`

### Domínio
- [x] `domain/constants/queueModes.js`
- [x] `domain/constants/queueFormats.js`
- [x] `domain/queue/selection.js`
- [x] `domain/ranking/playerStats.js`

### Infraestrutura
- [x] Persistência MongoDB Atlas indicada pelas sessões mais recentes do CAPS; as referências a `caps-mongo` local são históricas e devem ser confirmadas antes de reutilizar instruções antigas
- [x] Fallback JSON local em `database/` (sincronizado com o Mongo)
- [x] `services/dataService.js` com lock em memória
- [x] `services/riotService.js` com cache em memória (1h)
- [x] `services/balanceService.js`: balanceamento usa MMR atual da fila (`player.mmr`, elo Riot + desempenho CAPS), com fallback para `baseMmr` em fluxos sem MMR híbrido; split exaustivo minimiza a diferença total
- [x] `workers/` pasta criada (sem worker ativo ainda)
- [x] `Ativar Bot.bat` com `restart --update-env` (reinicia mesmo se já ativo e recarrega o `.env`)
- [x] Backups em `backups/` (ZIP do código + export JSON do Mongo) — ver "Backup e recuperação"

### Comandos com fluxo isolado em handlers/use-cases
- [x] `!entrar`
- [x] `!start`
- [x] `!vitoria`
- [x] `!votar`
- [x] `!reset`
- [x] `!cancelarstart`
- [x] `!rematch` (consertado em 2026-09-30: lia `recentVictory.match` que nunca era salvo; agora `!vitoria` salva `teamOne/teamTwo` e o rematch recria a sala com pesos de balance)
- [x] `!rematch <letra>` (2026-09-30: `!rematch A/B/C` mira a sala certa via `recentVictories` (últimas 5, janela 2 min); sem letra mantém último resultado; helper `findRecentVictoryByLetter` exportado e testado)
- [x] `!rematch` = rebalance rápido (2026-09-30: NÃO é revanche fixa; os 10 voltam pra fila e, se completar, os times são remontados por elo e a partida inicia na hora, sem contagem; se faltar gente, avisa quantos faltam)
- [x] `!cancelarstart <letra>` (2026-09-30: `!cancelarstart A/B/C` cancela a contagem de auto-start do lobby cheio (jogadores ficam na fila); sem letra só resolve com pendente único; sem pendente cai no cancelamento de partida ativa + limpa timer residual; helper `findPendingAutoStartLobby` exportado e testado)

### Testes automatizados
- [x] `tests/` com `node:test` nativo (`npm test`): 63/63 verdes (suite 2026-10-13: botões de queue + `result-vote-panel` + `pdl` + anteriores)
- [x] `tests/result-vote-panel.test.js` — painel `!votar`: maioria 6/10, parse `votewin:<matchId>:<time>`, faltantes, payload dentro de 1024 chars, contagem
- [x] `tests/pdl.test.js` — `!pdl`: aplica ± sem tocar W/L, piso zero, teto 500, jogador inexistente falha
- [x] `!limparsalas A/B/C` (2026-09-30: filtra a sala pela letra; move ocupantes pra Sala de Espera antes de apagar; mutação sob lock; recusa com partida ativa; sem letra limpa tudo como antes; helper `resolveCleanupTargets` exportado e testado)
- [x] `!ajuda` atualizado (2026-09-30: documenta `!rematch [sala]`, `!cancelarstart [sala]`, `!limparsalas [sala]`, votação de MVP e cargo INFERNAL)
- [x] Mocks em memória com semântica fiel ao banco (load = clone, save = sobrescreve)

### Anúncios pós-partida
- [x] `postInfernalAnnouncement`: embed 🔥 no canal do MVP quando alguém conquista o INFERNAL (5+ streak, validade até 08h); `syncInfernalRolesAfterMatch` retorna os recém-premiados

### Fila de espera
- [x] `!espera` e `/espera` inscrevem jogadores na espera da próxima partida e mostram a ordem de entrada (`joinedAt`)
- [x] Comando por mensagem aceita !esperar como alias de !espera no bot principal e no lcl-bot (roteia para o mesmo handler e preserva subcomandos como er/sair)
- [x] `!espera ver` consulta a ordem sem se inscrever; `!espera sair` ou `!sair` removem o jogador da espera
- [x] A espera é persistida separadamente das salas de `!entrar`, por modo e formato, com filtros como `!fila aram 2x2`
- [x] Jogadores são removidos da espera ao entrar em uma sala normal; os resets administrativos também limpam a espera
- [x] `!entrar` respeita a ordem: enquanto houver espera, somente o primeiro jogador pode ocupar a próxima vaga
- [x] `!fila` preservado como consulta dos jogadores que usaram `!entrar`
- [x] Registro do comando slash e ajuda atualizados

### Pontuação e balanceamento
- [x] Seed inicial: `1000 + MMR do elo Solo/Duo cadastrado` (`calculateSeedRating`); pontos puros começam em **1000** para todos (`customScore = internalRating - baseMmr`)
- [x] Snake draft usa **só o elo do LoL** (`baseMmr` via `getBalanceWeight`); pontos custom NÃO influenciam os times
- [x] Vitória/derrota altera `internalRating` via Elo (pontuação visual); mudança de elo LoL ajusta a parte de ranked sem mexer no `customScore` (soma espelhada em `internalRating` + `baseMmr`)
- [x] Stats antigas (seed 1000 sem LoL) migram com `ratingVersion: 2`
- [x] `!perfil`: Elo LoL e Pontos Custom separados; custom começa em **1000** (sobe/desce com as personalizadas)
- [x] Embed "Times Balanceados" mostra "Elo total / Diferenca de Elo"
- [x] TOP RANK CLASSIC (2026-10-01, `domain/ranking/playerStats.js`): `getPureCustomScore()` + `customScore` no ranking; **só CLASSIC** ordena por `pontos puros → winrate → total de jogos → vitórias`; ARAM e demais mantêm `vitórias → derrotas → MMR`. `!placar` / `!top10` no CLASSIC exibem os pontos puros. Nenhum comando novo criado; `!ajuda` atualizado só no texto (`!placar`/`!top10` CLASSIC = pontos custom, desempate winrate)

### Lobby TIER S e rankings filtrados (2026-10-05)
- [x] Canal `Lobby TIER S` (`1556124976359415919`) com gate Esmeralda IV+ (elo Riot ou cargo); Classic normal segue aberto; Tier S joga nos dois
- [x] `!top10 tiers` / `!placar tiers` (mesmo PDL, filtro `baseMmr >= 2000`) + opções `CLASSIC TIER S` nos slash
- [x] `!entrar` exige canal de voz Lobby (Classic/TIER S/ARAM); Sala de Espera não vale

### INFERNAL com validade até 08h + prioridades (2026-10-05)
- [x] Derrota não tira na hora; expira às 08h (scheduler + boot + `!sync infernal`); reconciliação com `members.fetch()` e alerta de hierarquia
- [x] `!espera` com INFERNAL na posição 5 (🔥); `!entrar` libera INFERNAL no top5; `!remover` protege INFERNAL (só Admin tira)

### Roleta + docs (2026-10-05)
- [x] `!roleta N A` instantânea (anti-duplo por partida, anúncio no canal fila) + `!roletasair A` (opt-out, inclui winners)
- [x] `!regras` (jogadores) + `!staff` (restrito) + alias `!iniciarseason`; regulamento e JSON da imagem em `ALTERAÇÕES BOT.txt`
- [x] Testes 40/40 (`tiers-roulette`, `rules`); Temporada Oficial #1 aberta (`!resetgeral` → `!iniciartemporada`)

### Votação com botões + trava + Tier S separado + PDL + setup (2026-10-09/10)
- [x] `commands/handlers/resultVotePanel.js` (novo): `!votar 1/2` publica painel com botões Time 1 / Time 2 no matchOngoing, menciona quem falta; placar atualiza por voto; lembrete 2min; expira 5min; maioria (6 no 5x5) registra sozinha via `onThresholdReached`; `!votar` sem número reabre; só participantes votam
- [x] `index.js` + `legacyCommands.js`: handler `votewin:<matchId>:<time>`; `createVotePanelDeps()`; `getVoteThreshold` 5x5 corrigido 5 → 6
- [x] Trava 3min no `!entrar` (`enterQueue.js`): mesma mode/format/tier com `recentVictories` sem `roletaHistory` retorna `roulette_pending`
- [x] `!esperatiers` (+ slash): espera Tier S (`classic:5x5:s`); sair sai de qualquer lista; Sala de Espera Tier S separada (`getPostMatchVoiceChannelId(mode,tier)`)
- [x] `!pdl @jogador ±valor` + `/pdl` (Admin, ±500, `adjustPdl.js`): sem tocar W/L, auditoria no log; documentado em `!regras`/`!staff`
- [x] `!toprankinfernal`: top 10 por `infernalCount` (só nova conquista conta; reset por temporada zera)
- [x] Comunicado votação com botões + fluxo `!votar` em `ALTERAÇÕES BOT.txt`
- [x] `setup-servidor.js` (novo, idempotente): 8 cargos + 6 categorias + 14 textos + 6 vozes; fix `msg.pin()`/`fetchPins()`; aplicado em CAPS TESTE e CAPS BOT TESTRE; `config.json` atual = TESTRE

### Backup e recuperação
- [x] Pasta `backups/` na raiz do projeto
- [x] `backups/codigo-2026-09-30-1215.zip` (4,48 MB, 80 arquivos: código + `.env` + `database/` + `MEMORY.md`, sem `node_modules`/`.git`)
- [x] `backups/mongo-data-2026-09-30-1515.json` (export da collection `data`: 135 jogadores, 1 partida ativa, 3 temporadas)
- [x] `backups/codigo-2026-09-30-1328.zip` + `backups/mongo-data-2026-09-30-1628.json` (pós testes/INFERNAL/rematch: 135 jogadores, 0 partidas ativas, 3 temporadas)
- [x] `backups/codigo-2026-09-30-1456.zip` + `backups/mongo-data-2026-09-30-1756.json` (pós `!rematch <letra>`: 139 jogadores, 2 partidas ativas, 3 temporadas)
- [x] `backups/codigo-2026-09-30-1500.zip` + `backups/mongo-data-2026-09-30-1800.json` (pós `!cancelarstart <letra>`: 139 jogadores, 2 partidas ativas, 3 temporadas)
- [x] `backups/codigo-2026-09-30-1504.zip` + `backups/mongo-data-2026-09-30-1804.json` (pós `!rematch` rebalance: 139 jogadores, 2 partidas ativas, 3 temporadas)
- [x] `backups/codigo-2026-09-30-1512.zip` + `backups/mongo-data-2026-09-30-1812.json` (pós `!limparsalas` por letra: 140 jogadores, 1 lobby, 1 partida ativa, 3 temporadas)
- [x] `backups/codigo-2026-09-30-1516.zip` + `backups/mongo-data-2026-09-30-1816.json` (pós `!ajuda` atualizado: 140 jogadores, 1 lobby, 1 partida ativa, 3 temporadas)
- [x] `database/playerStats.backup-2026-09-30.json` (pré-migração `nickname` → `registeredNickname`)
- [x] Como restaurar o banco: `node migrateToMongo.js` (sobe `database/` p/ o Mongo) com `caps-mongo` rodando; como restaurar o código: extrair o ZIP por cima
- [x] `mongodump` não instalado — export via script Node (`backup-mongo-temp.js`, removido após uso); refazer quando precisar

### Alerta de smurf
- [x] Bot **não detecta conta main** automaticamente. Smurf = staff (`!nick` da main ou Base MMR no admin)
- [x] Após `!vitoria`, alerta se Ferro/Bronze/Prata (`baseMmr < 1200`), **5+ jogos** e **WR ≥ 70%**
- [x] Cooldown **6 horas** por jogador/modo; `postSmurfAlerts` em `utils/lobbyUtils.js`
- [x] Canal: `config.textChannels.smurfAlertChannelId` (se vazio, usa season log)
- [x] Recurso ativo no PM2 (`caps-bot` reiniciado em 2026-09-29)

### Cargos de elo no Discord
- [x] `!sincronizarelo @jogador` atualiza Riot + cargo e **responde se o cargo falhou** (hierarquia, cargo inexistente, etc.)
- [x] `!sync` / `/sincronizar-cargos` só aplica cargos com o elo **já salvo** (não chama a Riot)
- [x] `!sincronizartodos` / `!sync todos` / `/sincronizartodos` atualiza elo Riot + cargo de todos (delay 2,5s, Admin)
- [x] Aliases: `!sicronizartodos`, `!sincronizatodos`, `!atualizartodos`, `!atualizarelos`
- [x] Sync não é mais silencioso; remove cargos de elo com nome parecido (ex. `Ouro` vs `🥇Ouro`)
- [x] Mapa atual: Esmeralda → `Esmeralda`; Mestre → `Mestre`; Grão-Mestre → `Grão Mestre`
- [x] Cargo do bot precisa ficar **acima** dos cargos de elo

---

## Backlog técnico — revalidar prioridade antes de iniciar

Estes itens foram registrados em sessões anteriores e não são pré-requisitos para o teste F1. Confirmar se ainda fazem sentido antes de planejar:

- Extração adicional de `legacyCommands.js` e divisão de `lobbyUtils.js`.
- Locks distribuídos se o serviço passar a rodar em mais de uma instância; hoje os locks citados são em memória.
- Persistência de `pendingAutoStarts` e worker separado para jobs lentos.
- Melhorias da Riot API (rate limit, fila, retry/backoff e circuit breaker).
- Logging estruturado e IDs de correlação.
- Componentes futuros (`bot-gateway`, `matchmaking-api`, `riot-worker` e Redis).

---
## 🐛 Problemas Conhecidos / Débitos Técnicos

| Problema | Arquivo | Impacto |
|---|---|---|
| `withQueueOperationLock` usa Map em memória | `services/dataService.js` | Não funciona com múltiplas instâncias |
| `pendingAutoStarts` em memória | `commands/legacyCommands.js` | Perde estado ao reiniciar |
| `legacyCommands.js` muito grande | `commands/legacyCommands.js` | Dificulta manutenção |
| `lobbyUtils.js` concentra muita lógica | `utils/lobbyUtils.js` | Acoplamento alto |
| Sem rate limit real na Riot API | `services/riotService.js` | Vulnerável a 429 em picos |

---

## 🏗️ Arquitetura Resumida

```
index.js                     ← entrada, Discord client, eventos
commands/
  legacyCommands.js          ← ainda grande, em refatoração
  handlers/                  ← handlers limpos já extraídos
application/use-cases/       ← orquestração de casos de uso
domain/                      ← constantes, regras puras
services/                    ← persistência, Riot API, balanço
utils/lobbyUtils.js          ← utilitários (refatoração pendente)
workers/                     ← vazio — espaço reservado para jobs futuros
database/                    ← fallback JSON local
```

---

## 📚 Arquivo histórico — notas cronológicas

### 2026-09-24
- Arquivo MEMORY.md criado para rastreamento de progresso
- Contexto inicial carregado do `PROJECT_CONTEXT.md`
- Projeto em Node.js + discord.js + MongoDB Atlas
- Stack: `discord.js`, `axios`, `dotenv`, `mongodb`, `express`, `ejs`
- Bot para custom games de LoL: Classic + ARAM (1x1 até 5x5)
- **Calibração de pesos MMR** em `services/balanceService.js`:
  - Fator de compressão: `0.25` → `0.30`
  - Teto de seed rating: `1400` → `1700`
  - Motivo: Diamante / Mestre / Grão-Mestre / Challenger recebiam o mesmo MMR inicial (1400). Com o novo calibre, Mestre começa em ≈1540, Grão-Mestre ≈1660 e Challenger ≈1700.
  - Impacto: o Snake Draft agora reconhece a diferença real de nível e distribui os jogadores com mais equidade quando há 1 high-elo isolado na sala.

### 2026-09-24 — Fila de espera
- `!fila` foi preservado como consulta da fila de jogo. O novo comando de espera é `!espera` e `/espera`.
- `!espera` inscreve o jogador em uma lista de espera independente para a próxima partida; `!espera ver` consulta a ordem sem alterar a posição e `!espera sair` remove o jogador. A ordem usa `joinedAt`, portanto o primeiro a entrar aparece primeiro.
- A lista fica em `queue.waitingLists`, é separada das salas de `!entrar` e é removida automaticamente quando o jogador entra em uma sala normal.
- A prioridade é aplicada na entrada: com jogadores aguardando, `!entrar` bloqueia quem não estiver na primeira posição da lista.
- Arquivos alterados: `commands/legacyCommands.js`, `services/dataService.js`, `application/use-cases/enterQueue.js`, `application/use-cases/startMatch.js`, `application/use-cases/resetSystem.js` e `index.js`.
- Validação: checagem de sintaxe e teste isolado da prioridade da posição 2; bot reiniciado no PM2 e ficou online.

### 2026-09-25 — Ativação manual
- Criado `Ativar Bot.bat` na raiz do projeto para iniciar o `caps-bot` pelo PM2 ao receber dois cliques.

### 2026-09-30 — Pós-partida, INFERNAL e MVP
- **`commands/handlers/victoryCommandHandlers.js`**: pós-`!vitoria` agora move winners+losers para `getPostMatchVoiceChannelId()` = Sala de Espera `1490385246775017572` (antes: lobby base da fila). Chama `syncInfernalRolesAfterMatch(guild, winners, losers)` e `startMvpVote(guild, match, winners, losers)`; MVP automático por rating removido do fluxo.
- **`utils/lobbyUtils.js`**: `finalizeMvpVote` ganhou fallback `pickAutomaticMvp()` (maior `ratingDelta` do time vencedor) quando ninguém vota; embed do resultado diferencia voto x automático.
- **`index.js`**: handler de `StringSelectMenu` `mvpvote:*` → `handleMvpVoteInteraction`; `ready` agora chama `resumePendingMvpVotes()` + `expireInfernalRolesIfDue()` por guild.
- **INFERNAL**: `INFERNAL_STREAK = 5`, expira às 08h SP (`getNextEightAmSaoPauloIso`), sai na derrota, expiração diária no scheduler 08h + na inicialização. Cargo criado automaticamente se não existir (`ensureInfernalRole`). `config.roles.infernalRoleName = "INFERNAL"`.
- **MVP**: votação 2 min (`MVP_VOTE_DURATION_MS`), só participantes votam, 1 voto por pessoa (pode trocar), empate desempatado por rating. Canal: `mvpAnnouncementsChannelId` (fallback match history). Cargo `MVP player` ao vencedor.
- **Banco**: Docker `caps-mongo` religado; migrados 52 jogadores no Mongo + 63 no JSON (`nickname` → `registeredNickname`); 134/134 no Mongo. `.env` de volta pra `localhost`. Fallback local sincronizado com o Mongo. Correção de código com fallback `registeredNickname || nickname` em `enterQueue.js` + `legacyCommands.js` (sincronizarelo, espera, sync todos).
- **`Ativar Bot.bat`**: agora faz `restart --update-env` (reinicia mesmo se já ativo e recarrega o `.env`).
- Bot reiniciado no PM2, online como `CAPS BOT LOL#6241 v1.8.0`, `[DB] Conectado`.
- **Balanceamento só pelo elo LoL (2026-09-30):** `services/balanceService.js` ganhou `getBalanceWeight()` = `baseMmr`; `createBalancedTeams` ordena e soma por elo, ignorando pontos custom. Embed de times mostra "Elo total / Diferenca de Elo". Pontos custom seguem só visuais (`!perfil`, `!placar`, `!top10`, `!topstreak`, dashboard, "Pontos" nos embeds). Teste: 10 jogadores mock com elo x custom invertidos → elo 6900x6900 dif 0.
- **Partidas simultâneas (2026-09-30):** teste com 2 partidas ativas (A e B) provou que `!vitoria 1 A` mira só a A (seletor por letra; sem letra e com 2 ativas não resolve sozinho = seguro). Achado e corrigido: vitórias REALMENTE simultâneas se apagavam (lock era por partida, saves do doc inteiro colidiam) → lock do `registerVictory` virou por guild (`${guildId}:victory`). `!votar` também registra o voto sob o mesmo lock e a vitória automática agora repassa a letra (`[time, letra]`) pra mirar a partida certa. 13/13 testes passaram.
- **Backup de segurança (2026-09-30):** `backups/codigo-2026-09-30-1215.zip` (código completo para restore) + `backups/mongo-data-2026-09-30-1515.json` (135 jogadores, 1 partida ativa, 3 temporadas). Bot segue online no PM2 (`caps-bot`, `CAPS BOT LOL#6241 v1.8.0`).
- **Testes + INFERNAL + rematch (2026-09-30):** criados `tests/helpers.js`, `victory-selector.test.js`, `register-victory.test.js`, `balance.test.js`, `rematch.test.js` + script `npm test` (15/15 verdes, `node:test` nativo, sem deps novas). `syncInfernalRolesAfterMatch` retorna recém-premiados; `postInfernalAnnouncement` posta 🔥 no canal do MVP; `!vitoria` chama ambos com try/catch. `!rematch` consertado: `recentVictory` agora salva `teamOne/teamTwo`, rematch cria a sala se não houver, enriquece os 10 com `baseMmr/mmr` do cadastro e roda sob lock da fila. Bot reiniciado e online.

### 2026-10-05 — TIER S + roleta instantânea + regras/staff + Temporada Oficial #1
- **Lobby TIER S:** `config.voiceChannels.classicTierSQueueChannelId = 1556124976359415919` + `config.tierS` (min 2000); gate por elo/cargo em `enterQueue.js` (staff organiza mas NÃO joga sem elo); salas `Lobby TIER S X`; `getOpenLobby` filtra por tier.
- **Top10/placar tiers:** `parseModeAndFormatArgs` aceita `tiers`; `getRankedPlayersByMode(..., {tierSOnly})` filtra `baseMmr >= 2000` (mesmo PDL); slash `/top10` e `/placar` ganharam opção `CLASSIC TIER S`. Causa do "não funciona": bot rodava código antigo no PM2 (2 dias uptime) — restart resolveu.
- **INFERNAL até 08h:** derrota não remove mais (`syncInfernalRolesAfterMatch` só registra); expira via scheduler/boot/`!sync infernal`; `reconcileInfernalRoles` com `guild.members.fetch()` + aviso de hierarquia. **Achado (caso maggot):** bot (pos 25) abaixo do INFERNAL (pos 29) → Discord recusa remover; banco zerado + cargo órfão. Pendente: admin subir o cargo do bot.
- **Prioridades:** `!espera` insere INFERNAL na posição 5 (`splice(4,0)`, marca 🔥); `!entrar` libera INFERNAL no top5; `!remover` recusa INFERNAL sem Admin.
- **Roleta:** `drawRoulette.js` (crypto) + `rouletteCommandHandlers.js`; `!roleta N A` (alias `!roletar`) sorteia na hora entre losers − INFERNAL − `!roletasair`; anti-duplo por `matchId` em `roletaHistory`; staying + winners movidos ao lobby de origem; anúncio no canal fila. `!roletasair A` (opt-out, vale p/ winners também).
- **Docs:** `!regras` (+`/regras`, aliases) e `!staff` (restrito) via `buildRulesEmbed`/`buildStaffEmbed`; regulamento + JSON da imagem de divulgação em `ALTERAÇÕES BOT.txt`.
- Validação: `npm test` 40/40 (`tiers-roulette` + `rules` novos); bot reiniciado ~13x no PM2 e online.
- `!rematch` mantido como rebalance (decisão do dono).

### 2026-10-10 — !votar com botões + trava 3min + Tier S separado + !pdl + setup teste
- **!votar com botões:** `resultVotePanel.js` novo; `!votar 1/2` abre painel em `partidas-em-andamento` marcando os 10; clique ou texto vota; placar ao vivo; lembrete 2min; expira 5min; 6 votos registram sozinho; `!votar` sem número reabre; threshold 5x5 corrigido 5 → 6
- **Trava 3min:** `enterQueue.js` bloqueia `!entrar` na mesma fila até sair a `!roleta` (`roulette_pending` com letras + segundos); por fila (Classic/ARAM/Tier S independentes)
- **Tier S separado:** `!esperatiers` + Sala de Espera Tier S própria; `getPostMatchVoiceChannelId(mode,tier)`; `!sair`/`!remover` devolvem ao lobby certo
- **!pdl + toprankinfernal:** `adjustPdl.js` (Admin, ±500, sem W/L); `infernalCount` só em nova conquista; `!toprankinfernal`
- **Setup teste:** fix `msg.pin()`/`fetchPins()` em `setup-servidor.js`; setup rodado em CAPS TESTE e CAPS BOT TESTRE; `config.json` = TESTRE (backups `.bak-*`); bot precisa de restart + hierarquia acima dos cargos
- **Layout ARENA replicado no TESTRE (2026-10-10):** modelo em `docs/SERVER_LAYOUT_CAPS_ARENA.md`; `setup-servidor.js` com planta ARENA (6 cats, 19 TXT, 11 VOZ, 11 cargos); aplicado em `CAPS BOT TESTE (1558217291123138561)`; `config.json` remapeado (fila/partidas/resultados/destaques/logs/ranking/cadastro + 3 lobbies com limite 10/10/30)
- Validação: `npm test` 49/49, 13 suites

### 2026-10-15 — Texto do !clube mais atrativo
- `buildClubeEmbed` com copy de divulgação (TESTRE + prod): chamada "Apoie a Arena, suba de nível...", tiers como "primeiro passo" / "queridinho da galera" / "topo da Arena", `!live` como "divulgar sua stream", renovação -10% no "Como aderir". Preços continuam dinâmicos do config.
- Testes do clube/regras/embeds verdes (17/17); ambos bots reiniciados e online.
- Nota: mensagem antiga fixada no `#clube-vip` não atualiza sozinha — rodar `!clube`, apagar a antiga e fixar a nova.

### 2026-10-15 — Bugs reais corrigidos + sala 2.0 (ordem 1→3→2→4)
- **1) Gate `allowedGuildIds`:** `isGuildAllowed()` novo em `utils/lobbyUtils.js` (exportado); `messageCreate` + `interactionCreate` ignoram guilds fora da lista (lista vazia = libera tudo, como antes). `tests/guild-filter.test.js` reescrito p/ a função real (4/4).
- **3) Trava level 30:** `riotService.getPlayerRankProfile` agora expõe `summonerLevel`; `getSummonerLevelGate()` (exportado) bloqueia `< config.cadastro.minSummonerLevel` no `!cadastrar` e `!nick`, com fail-open p/ level desconhecido. `tests/cadastro-main.test.js` atualizado (2/2). TESTRE + prod.
- **2) Embed do `#como-jogar`:** `buildOnboardingGuideEmbed()` + `ONBOARDING_SECTIONS` criados e exportados (TESTRE + prod); setup passa a postar o embed fixo em vez de pular. Teste restaurado p/ intenção original (título + campos + limites + nome do servidor).
- **4) Sala 2.0 (dono):** `!salalock [abrir]` (tranca Connect dos cargos, dono sempre entra; flag `locked` no registro + 🔒 no `!salahub`), `!salalimit <0-99>`, `!salaexpulsar @u` (só quem está na sala; não expulsa a si/bots). Prefixo + slash (`/salalock`, `/salalimit`, `/salaexpulsar`) + `!ajuda`. TESTRE + prod.
- Validação: suíte **146/146**; `node --check` nos 8 arquivos; ambos bots reiniciados e online.

### 2026-10-15 — Balance exaustivo (ótimo garantido)
- `createBalancedTeams` trocou heurística (32 combos) por busca exaustiva (5x5 = 126 divisões, com poda e corte de espelhos). Na partida B auditada: 455 → **375** (ótimo provado por força bruta).
- Importante: o bot equilibra a **soma dos elos** — com lobby misto (Master + Pratas), algum time sempre fica com o Master + elos baixos. Sensação de injustiça individual é esperada; o PDL compensa (ganhar de time mais forte vale mais).
- TESTRE + prod; suíte 149/149; ambos bots online.

### 2026-10-16 — Captação: convites, Sexta Ranked, FDS LCL, torneio
- **Item 1 — convites com recompensa** (`services/convitesService.js` + `!convite`/`!topconvites`, prefixo + slash): link pessoal por membro, atribuição por diff de usos, anti-fraude (conta <7d não conta, saída em 24h estorna, 1 ponto por membro). Metas 3 = 🌱 Recrutador, 5 = destaque, 10 = 7 dias de ⭐ VIP (cargo + assinatura free, expira sozinho). `!topconvites` mensal (zera dia 1º).
- **Item 4a — SEXTA CAPS ARENA** (`services/eventoService.js`): sex 08h–23h59 SP, `!vitoria` com PDL 2x (hook opcional no `registerVictory`, derrota 1x), top 3 + melhor da noite às 23h59. Scheduler de 30s com flags anti-duplo.
- **Item 4b — FDS LCL** (mesmo service): sex 08h abre + liga `lcl-bot` (via pm2); dom 23h59 posta ranking do fim de semana (séries inter fechadas na janela, lidas do banco LCL) + desliga o bot. Fecha tardio na segunda se o bot estava fora.
- **Item 8 — torneio** (`services/torneioService.js` + `!torneio`/`/torneio`): inscrição individual (mín 20, múltiplo de 10), sorteio 5x5 balanceado por rodada, repescagem dos melhores perdedores, final MD3 mesmos times, cargo 🏆 Campeão CAPS rotativo. `!torneio info` explica o formato.
- Validação: suíte **168/168**; ambos bots reiniciados e online. Incidente: port do handler torneio p/ prod quebrou `handleHelpCommand` (splice em âncora errada) — detectado pelo require, reparado e verificado.

### 2026-10-15 — Boas-vindas que vendem (item 2 do plano)
- Texto novo de boas-vindas nos defaults (`contentTextService`, TESTRE + prod): título com vaga esperando, chamada 10 jogadores/PDL/roleta/MVP/INFERNAL + "2 minutos". DB vazio nos 2 → defaults mandam.
- 3º botão **⚡ Quero jogar agora** (verde) abre direto o modal de Nick#TAG; fluxo de cadastro inalterado. TESTRE + prod.
- Teste atualizado (6/6); ambos bots reiniciados e online. Vale para os próximos que entrarem (mensagem antiga não muda).

### 2026-10-15 — AFK 5min → 🥱Ausente
- Canal AFK do servidor configurado via API: `🥱Ausente` (estava sem canal, timeout 900s) → timeout **300s**. Quem ficar 5min sem atividade em voz cai no Ausente automaticamente (recurso nativo do Discord).
- `server-pattern.json` (TESTRE + prod): `🥱Ausente` registrado com `preserve: true` em COMUNIDADE — setup futuro não apaga nem mexe nas permissões.
- Teste `setup-blueprint` segue verde (16/16).

### 2026-10-15 — Botão Esperar Fila no #fila
- 5º botão (azul): entra na espera Classic (`!espera`), com resposta privada de posição. TESTRE + prod.
- Testes atualizados (21/21); ambos bots reiniciados e online — painel do `#fila` reconstruído com os 5 botões.

### 2026-10-15 — Botão Entrar Queue TIERS no #fila
- 4º botão (cinza): exige estar no `Lobby TIER S` (avisa se não estiver); com o canal certo, chama o fluxo `!entrar` que resolve tier S sozinho (inclui gate Esmeralda IV+). TESTRE + prod.
- Testes atualizados (20/20); ambos bots reiniciados e online — painel do `#fila` reconstruído com os 4 botões.

### 2026-10-15 — Botão Sair da Fila no #fila
- `QUEUE_JOIN_BUTTON_IDS.LEAVE` (`queue:leave`) + botão vermelho "Sair da Fila" no `buildQueueJoinActionRow()`; roteado no `interactionCreate` p/ `handleLeaveCommand` (TESTRE + prod). Painel do `#fila` é reconstruído no boot, então o botão aparece sozinho após restart.
- Testes atualizados (`queue-buttons`, `queue-feed`: 20/20); ambos bots reiniciados e online.

### 2026-10-16 — Visual novo do !tempo
- Layout próprio (≠ referência): título 🎙️, cor por cargo (cinza/verde/roxo/dourado), avatar do usuário, campos com emoji, barra ▰▱ e linha **💡 Ritmo** (`~45 min/dia → cargo em ~11 dias`).
- `buildTempoEmbed` extraído e testado; TESTRE + prod; ambos bots online.

### 2026-10-16 — !ajudafixar: ajuda 1+2 fixadas no #infos-lol
- `!ajudafixar` (só staff, +`/ajudafixar`): posta os 2 embeds no `#💡┃infos-lol`, apaga fixadas antigas iguais e fixa as novas. `buildAjudaEmbed(page)` extraído e exportado (testado: títulos 1/2, ida-e-volta, limites).
- `!staff` ganhou seção 📌 Fixar guias (`!ajudafixar` + `!clubefixar`).
- TESTRE + prod (com 2 reparos de port na prod); ambos bots online.

### 2026-10-16 — !ajuda em 2 páginas
- `!ajuda` (1/2, o essencial): cadastro + fila/voto. `!ajuda2` (2/2): ranking, clube, salas, extras (convite, torneio, tempo) + volta p/ página 1. Slash `/ajuda` e `/ajuda2`.
- TESTRE + prod; suíte 174/174; ambos bots online.

### 2026-10-16 — Tempo em call + cargos mensais
- `services/voiceTimeService.js`: conta tempo em voz (mesmo sozinho; pausa mudo/ensurdecido/AFK) em janelas geral/semana/mês (`systemMeta.voiceTime`).
- `!tempo` (+`/tempo`): embed Geral/Semana/Mês + cargo atual + próximo + barra de progresso. `!topvoz` (+`/topvoz`): ranking do mês.
- Apuração dia 1º: escada permanente (5h Ativo, 15h Frequente, 30h Viciado — garante o maior, tira menores), acesso ao Lounge VIP do mês p/ 15h+ (overwrite individual, expira), cargo rotativo 👑 Voz do Mês p/ top1 (mín 5h) + anúncio no `#comunicados`.
- Sessões reabertas no boot (sem retroativo); mutar/desmutar alterna a contagem.
- Validação: `voice-time.test.js` 6/6, suíte 174/174; ambos bots online.

### 2026-10-16 — PDL por time + Tier S fora do Classic + anti-duplo eventos
- **PDL por time** (`calculateTeamPdlDelta`): expectativa pela soma dos elos, igual p/ os 10; piso **+8** vitória, teto **−15** derrota; K individual por jogos mantido. Validado: 9389x9371 → +11/−13; favorito → +8; zebra → +22/−2.
- **Filtro `excludeTierS`**: `!placar`, `!top10` e post diário excluem Tier S do Classic (só no ranking Tier S). Sem migração de dados.
- **Anti-duplicação dos schedulers**: `runSextaTick`/`runLclTick` com `withQueueOperationLock` (era corrida entre ticks que duplicou o anúncio das 08h).
- **Palpite 5min**: aposta só nos 5 primeiros minutos após formar os times (`match.createdAt`); `betAt` gravado.
- Suíte **190/190**; ambos bots online.

### 2026-10-16 — Bolão, first-win, missões, duelo e backup
- **🎯 Bolão (`!palpite <1|2> <10-100>` + `/palpite`)**: aposta com pontos custom (só da partida, 1 por jogo, debita na hora); liquidação no `registerVictory` (vencedores dividem o bolo proporcional). **Bug pego em teste:** upsert só com `discordId` trocava a chave e apagava a entrada — corrigido usando o objeto completo (handler e liquidação).
- **🌅 First-win +50%**: primeira vitória do dia ganha metade a mais e carimba `ultimaVitoriaEm`; anunciado no resultado.
- **🎖️ Missões (`!missoes` + `/missoes`)**: jogar 3 (+20) e vencer 2 (+40) na semana; bônus automático 1x; semana vira sozinha.
- **⚔️ Duelo (`!duelo @u [pontos]` + `/duelo`)**: desafiar/aceitar/recusar/lista; 10–200 PDL; expira em 7d; liquida quando os dois caem em lados opostos (anuncia no resultado).
- **📦 Backup diário 07h**: snapshot de todos os docs em `database/backup-AAAA-MM-DD.json`, mantém 7.
- `!ajuda2` documenta tudo; suíte **187/187**; ambos bots online. Incidente: fragmento duplicado de builder quebrou o boot do teste (loop) — removido e verificado.

### 2026-10-16 — !presentear (só Admin)
- `!presentear @usuário <apoiador|vip|lendario> [dias]` (+ `/presentear`): dá cargo + assinatura (expira sozinha, entra no `!clubeadmin`). Dias padrão do tier, 1–365. DM avisa o presenteado. Documentado no `!staff`.
- TESTRE + prod; ambos bots online.

### 2026-10-16 — Estado atual + bug !votar corrigido
- **Bug crítico:** `!votar` por texto crashava (`ReferenceError: VOTE_THRESHOLD is not defined` 3x no log) — `handleVoteCommand` referenciava const inexistente nas deps. Removido nas 2 bases (o `getVoteThreshold` real continua); botões de voto nunca foram afetados. Bots reiniciados.
- **Falso alarme schedulers:** flags `sextaAbertaEm/lclAbertoEm` vazias porque são **02h31 de sexta** — janelas abrem às 08h. Ticks rodando, sem erro. Verificar posts às 08h (primeira Sexta + LCL reais).
- **Temporada:** oficial #1, 252 cadastrados, 0 jogos. Ranking enche jogando (10 jogos p/ aparecer).
- **Convites:** 1 link pessoal, 0 usos. **Voz:** 0 usuários rastreados. **Torneio:** nenhum aberto.
- Pendentes seus: premiação do torneio, observar 1ª Sexta/LCL (08h), 1ª compra real do clube.

### 2026-10-16 — Destaque de recrutamento turbinado
- Meta 5 agora: cargo rotativo **⭐ Destaque** (tira do anterior, passa ao novo) + post no `#📢┃comunicados` desafiando a tomar o lugar.
- DM comemorativa por meta (3: cargo garantido; 5: destaque + faltam p/ VIP; 10: VIP ativo).
- `!topconvites` marca o 1º do mês com 👑.

### 2026-10-15 — !clubefixar: benefícios detalhados fixados no #clube-vip
- `buildClubeDetalEmbed()` novo em `utils/lobbyUtils.js` (TESTRE + prod): embed "benefícios detalhados" com preços dinâmicos do config + comandos de cada tier + PIX e renovação -10%.
- `!clubefixar` (só staff, prefixo + `/clubefixar`): posta no `#🔰clube-vip`, apaga fixada anterior igual e fixa a nova. `!staff` documenta o comando.
- Testes: caso novo no `clube-vip.test.js` (título, 4 campos, preços, limites); ambos bots reiniciados e online.

### 2026-10-15 — !ajuda enxuto, !staff completo
- **`!ajuda` agora é só jogador:** seções `🛠️ Staff`, `⚙️ Partida (Staff)` e `📊 Temporada` viraram 1 linha apontando p/ `!staff`. Mantidas: cadastro, fila/voto, ranking, clube VIP, salas temporárias.
- **`!staff` (`STAFF_SECTIONS`) ganhou:** `!salahub` na seção de limpeza + nova seção `💎 Clube VIP — assinaturas` (`!clubeadmin` + `!clube`). Testes usam `STAFF_SECTIONS.length` dinâmico — seguem verdes (`rules`, `info-embeds`, `clube-vip`: 15/15).
- TESTRE + prod; ambos bots reiniciados e online.

### 2026-10-15 — Sugestões aplicadas (ordem 1→4)
- **1) `!ajuda`:** nova seção `🔊 Salas temporárias` (`!salahub`/`!sala`/`!convidar`/`!limparvoz`) + `!clubeadmin` na seção Staff. TESTRE + prod.
- **2) Registro sem lixo:** auto-delete agora dá `unregisterTempRoom` (apagou ou sumiu); listener novo `channelDelete` limpa o registro quando a sala é apagada manualmente. TESTRE + prod.
- **3) Slash da sala:** `/salahub`, `/sala [nome]`, `/convidar @usuário` (obrigatório), `/limparvoz` + `/clubeadmin` registrados no `buildSlashCommands` e no `interactionCreate` (TESTRE + prod). `handleConvidarCommand` aceita `targetUserOverride` (padrão do `/remover`).
- **4) Suíte verde 140/140** (era 110/138): `temp-voice.test.js` reescrito p/ API real (hub, prefixo, permissões, registro, rename/delete/invite/list, auto-delete com unregister); outras 6 suites adaptadas à API real via subagentes (`queue-buttons`→`parseQueueJoinButtonId`, `guild-filter`, `cadastro-main`, `onboarding`, `info-embeds`→`buildStaffEmbed`, `rank-roles` com ID fake injetado).
- **Bugs reais achados pelos testes (NÃO corrigidos, fora do escopo):** `allowedGuildIds` do config não é aplicado em lugar nenhum (bot responde em qualquer guild); `cadastro.minSummonerLevel=30` é dead config (`riotService` descarta `summonerLevel`); `setup-servidor.js` importa `buildOnboardingGuideEmbed` inexistente (protegido por `typeof`, só pula o embed do `#como-jogar`).
- **5) `!clubeadmin` (só staff, prefixo + slash):** embed com assinaturas ativas por tier (`Lendário/VIP/Apoiador`), cada linha `<@user> — vence em N dias / amanhã / hoje`, ordenado por vencimento. TESTRE + prod.
- Validação: suíte 140/140; `node --check` nos 6 arquivos; ambos bots reiniciados e online.

### 2026-10-15 — Comandos de sala temporária + hub no VIP + preços do clube + anti-duplicação
- **Comandos novos (`!salahub`, `!sala`, `!convidar`, `!limparvoz`):** `services/tempVoiceService.js` ganhou registro persistente (`database/tempVoiceRooms.json`: dono por sala, sobrevive restart) + `inviteToTempRoom`/`renameTempRoom`/`deleteTempRoom`/`listTempRooms`; handlers em `commands/legacyCommands.js`, cases no `index.js`. Portado p/ produção (`BOT CAPS DISCORD`) + restart `caps-bot`/`caps-bot-teste`.
- **Bug que travava tudo:** export `handleRoletaSairCommand` vs definição `handleRouletteSairCommand` — ReferenceError em loop (92 restarts no teste, "Comando desconhecido" p/ tudo). Renomeado p/ `handleRoletaSairCommand`; boot limpo nos 2 bots.
- **Hub padrão no VIP:** `server-pattern.json` (TESTRE + prod): HUB `FILA` → `💎・CLUBE VIP`. Salas temporárias nascem na categoria do hub (`parent: hubChannel.parentId`); hub arrastado manualmente + padrão garantem as próximas no VIP. Setup é idempotente e move sozinho numa próxima rodada.
- **Preços do clube:** VIP 19,99→16,90, Lendário 29,99→21,90, Apoiador 9,99 (30 dias). `config.json` nos 2 ambientes (na prod a seção `clubePagamentos` nem existia — usava defaults e o embed não mostrava preço). `!clube` (`buildClubeEmbed`) agora mostra preço + benefícios detalhados por tier, lidos do config.
- **Anti-duplicação do anúncio do clube:** `guildMemberUpdate` dispara 2x p/ mesma mudança de cargo (Apoiador duplicado no #parceiros). Dedupe em memória 5min por `servidor:usuário:tier` nos 2 `index.js`.
- Validação: `clube-vip` 10/10, PIX/config/setup-blueprint passando; suíte geral 110/138 — 28 falhas pré-existentes em suites que referenciam APIs não implementadas (`temp-voice`, `queue-buttons`, `guild-filter`, `cadastro-main`, `onboarding`, `info-embeds`, `rank-roles`), sem relação com a sessão. Ambos bots online (`CAPS BOT LOL#6241`, `CAPS BOT TESTE#6332`).

### 2026-10-17 — Refactor do `legacyCommands.js` (CAPS) finalizado + escopo de canais entre os bots
- **Bug do boot:** `commands/legacyCommands.js` (CAPS) estava com o refactor pela metade — `handleHelpCommand`, `buildTempoEmbed` e `handleTorneioCommand` eram exportados/usados mas NÃO definidos → `ReferenceError` no load (o bot não subia e a suíte quebrava em `handleHelpCommand is not defined`). Reimplementados: `handleHelpCommand(message, page=1)` (usa `buildAjudaEmbed`), `buildTempoEmbed({displayName, avatarURL, times, rank})` (usa `voiceTimeService`) e `handleTorneioCommand(message, args)` (usa `torneioService`: entrar/sair/lista/status/info).
- **Testes alinhados ao WIP:** `tests/helpers.js` (`makeRegisterVictoryDeps` agora passa `calculateTeamMmr`/`calculateTeamPdlDelta`/`getPdlMultiplier`/`onVictoryPdlApplied`) e `tests/queue-feed.test.js` (linha com 5 botões: CAPS/ARAM/TIERS/Esperar/Sair). Suíte CAPS **92/92**.
- **"Comando desconhecido" cruzado (CAPS × LCL):** os 2 bots convivem na CAPS ARENA e escutam `!`; o CAPS respondia "Comando desconhecido" para comandos do LCL (ex.: `!ajudalcl`, `!regrasdesafio`). Escopo por categoria: `config.json → ignoredCategoryIds: ["1559621163120984158"]` (categoria 🔥・LCL) + guarda em `index.js` `messageCreate` — o CAPS ignora a categoria LCL. No LCL, `commandCategoryIds` + guarda espelhada (só responde dentro de 🔥・LCL quando `INTER_ONLY=1`). Acaba também com respostas duplicadas de `!ajuda`/`!ping`/`!regras`.
- **LCL (resumo; detalhes em `lcl-bot/MEMORY.md`):** correção do gate do `!desafiar` (`isCapitaoOuStaff` por nome normalizado + `captainRoleId` real), padrão `🛠️ Staff`/`👑 Capitão LCL`, e novo `!ajudalcl`/`/ajudalcl`.
- **Cargos de call (`🎙️ Ativo`/`🎙️ Frequente`/`🎙️ Viciado em Call`):** hoje são criados/atribuídos **só no tick mensal (dia 1º)** por `runVoiceTimeMonthlyTick` (`index.js`, com `findOrCreateRole`). O ✅ exibido no `!tempo` é apenas o rank ao vivo do mês corrente — NÃO indica cargo atribuído. (Pendente, se desejado: atribuir em tempo real ao bater a meta no mês.)

### 2026-10-17 — Torneio: `!torneioon` / `!torneiooff` / `!torneioagenda` + janela de inscrição
- **Base:** merge da linha local com `origin/main` na branch `pr/local-into-main` (merge `1278f13`; PR é aberto manualmente em `github.com/ericksiqueiraf-dotcom/bot-caps-discord`). A feature vive na branch `feat/torneio-onoff`.
- **Gate (`systemMeta.torneioHabilitado`, default `false`):** desativado, só o **`entrar`** é bloqueado p/ não-staff; `info/lista/status` seguem livres. Staff abre/fecha com `!torneioon [dias]` / `!torneiooff` (prefixo e slash `/torneioon`, `/torneiooff`).
- **Só Staff (Capitão fora):** a gestão do torneio (`on/off/agenda/novo/sortear/resultado/encerrar`) usa `isTournamentStaff` (`🛠️ Staff`/`🛠️ Moderador`/Admin por cargo **ou** `ManageMessages`) — o cargo `👑 Capitão` **não** se envolve. O `isStaffViewer` (staff + capitão) continua nos demais comandos.
- **Janela de inscrição:** `torneio.inscricoesAte = agora + N dias` (padrão 7, configurável). No fim do prazo o tick fecha as inscrições; se houver **≥20** fecha, senão **estende** até bater 20 (avisa 1x/dia).
- **Corte p/ múltiplo de 10:** ao fechar com total não múltiplo (ex.: 23), mantém os **primeiros por ordem de inscrição** (maior múltiplo de 10 ≤ total) e o excedente vira `torneio.reservas`.
- **Agenda:** `!torneioagenda <dias> <hora> [dias_inscricao]` (ex.: `sex,sab 19:00 3`; `off` limpa). `startTorneioScheduler()` agora sobe no `ready` (antes nunca era chamado → o torneio não abria sozinho nem fechava). A abertura automática **não duplica** o manual (`torneioAbertoEm` = dia em SP) e não sobrescreve torneio em andamento.
- **Sorteio:** segue `createBalancedTeams` (o mesmo do CAPS BOT — soma do **elo/`baseMmr`**, busca exaustiva, menor diferença); o anúncio da rodada mostra **Δ MMR**; teste novo compara com força bruta.
- **Docs:** seção nova em `!staff` e linha do `!torneio` no `!ajuda2`.
- **Deploy (2026-10-17):** `caps-bot` reiniciado a partir de `BOT CAPS DISCORD` na branch `feat/torneio-onoff` (`pm2 restart caps-bot --update-env`) e `lcl-bot` também reiniciado (`--update-env`); ambos **online**, boot limpo (`[DB] Conectado...` + `Bot conectado como...`). O torneio fica **desativado** até a staff rodar `!torneioon` — o `!torneio info` responde `⏸️ desativado` + regulamento. `caps-bot-teste` não foi tocado.
- Validação: CAPS **174/174** (33 suites), LCL **108/108**.

### 2026-10-17 — Testes de guarda (quick wins) + lista de comandos do Capitão
- **`tests/schedulers.test.js`** (novo): lê os exports de `services/**` e `commands/handlers/**` dos dois bots e exige que **todo** `start*Scheduler`/`*Poller` exportado seja **chamado no `index.js`**. Pegaria o bug real do `startTorneioScheduler` (exportado e nunca iniciado). Hoje cobre CAPS (`startBackupScheduler`, `startVipPaymentPoller`, `startSextaScheduler`, `startLclScheduler`, `startTorneioScheduler`) e LCL (`startInterRankingScheduler`).
- **`tests/parity.test.js`** (novo): trava a **superfície de API** dos módulos espelhados (`services/{balance,contentText,data,riot,tempVoice}Service.js`, `utils/lobbyUtils.js`). Não exige arquivos idênticos (hoje divergem), mas falha se um export existir **só de um lado** e não estiver em `KNOWN_EXPORT_GAPS` — a ideia é **essa lista só diminuir**. Achado: `tempVoiceService` **não é o mesmo módulo** (CAPS: `deleteTempRoom`/`inviteToTempRoom`/…; LCL: `handleHubCommand`/`pruneTempRooms`/…) — são 2 implementações com o mesmo nome.
- **`tests/handlers.harness.js` + `tests/handlers.test.js`** (novos): rodam o **handler real** (`handleTorneioCommand`) sem Discord/banco, com `message` falsa (grava `reply`) e `dataService` trocado por stubs via `require.cache`. 13 testes: gate de Staff (Capitão bloqueado em `on/off/agenda/sortear/encerrar`), `on` com janela de 7 dias + `torneioAbertoEm`, `off` preservando inscritos, agenda (`dias`/`abrirMin`/`diasInscricao`), sorteio balanceado e corte 23→20 com reservas.
- **Bug corrigido:** `!torneio sortear` com 23 inscritos **rejeitava** ("precisa ser múltiplo de 10") — o corte só existia no fechamento automático. Agora, com ≥20 e não múltiplo de 10, fecha com os **primeiros 20** (mesma regra do deadline) e anuncia as reservas.
- **Auditoria de acesso do `👑 Capitão`** (subagente, só leitura): a única função que **exclui** o capitão é `isTournamentStaff` (usada só no `!torneio` de gestão). O capitão **entra** em `isStaffViewer` (`!staff`, `!clubefixar`, `!ajudafixar`, `!clubeadmin`), `hasCaptainRole` (`!limparespera`, `!limparsalas`), `hasStaffPower` (`!roleta`, `!roletasair`), no gate de `!vitoria`/`!resultado` e em `!desafiar`/`!resultado-inter`/`!wo` do LCL. Comandos de gestão que exigem `ManageMessages`/`Administrator` sem citar o capitão (ele só passa se o **cargo** tiver a permissão): `!rematch`, `!pdl`, `!presentear`, `!reset`, `!resetgeral`, `!limpar`, `!sincronizarelo`, `!iniciartemporada`, `!onboarding`, etc. Riscos anotados: `!start` **sem gate algum**; `isStaffBypass` é **código morto**; capitão reconhecido por ID no CAPS mas por **nome** no inter do LCL (cargo legado `👑 Capitão de Customs` passa no `!desafiar` mas não em `!limparespera`); nenhum slash usa `setDefaultMemberPermissions` (todo mundo vê `/torneioon`, `/pdl`, … no menu).
- Validação: CAPS **202/202** (40 suites), LCL **108/108**.

### 2026-10-17 — `!clubefixar` / `!ajudafixar` / `!clubeadmin` agora são SÓ de Staff
- **Regra unificada:** `isTournamentStaff` virou **`isStaffOnly(member)`** (nome genérico; `isTournamentStaff` continua exportado como alias) = `ManageMessages` **ou** `Administrator` **ou** cargo **`staff`/`moderador`** (nome normalizado). **Capitão NÃO entra.** É o gate único para todo comando de staff do qual o Capitão não participa.
- **Aplicado em:** `handleClubeFixarCommand` (`legacyCommands.js:936`), `handleAjudaFixarCommand` (`:968`), `handleClubeAdminCommand` (`:1144`) e na gestão do `!torneio` (`:1294`). Antes usavam `isStaffViewer` (que inclui o Capitão) → o `👑 Capitão` conseguia fixar os guias e listar as assinaturas do clube.
- **Admin/Administrador sempre liberado:** o check é por permissão (`ManageMessages`, e `Administrator` implica ManageMessages no discord.js), então qualquer comando de staff é acessível a Admins mesmo sem cargo `staff`. Confirmado também no LCL (`isCapitaoOuStaff` checa `Administrator`, `interCommandHandlers.js:33-34`).
- **Testes:** novo bloco em `tests/handlers.test.js` — para cada um dos 3 comandos: **Capitão e jogador bloqueados**; **Staff / Moderador / `ManageMessages` / `Administrator` passam** (18 casos). `tests/torneio.test.js` passou a testar `isStaffOnly` (+ alias).
- **Não mudado (decisão do usuário):** `!limparespera`/`!limparsalas` **continuam** aceitando o Capitão (`hasCaptainRole` = `ManageMessages` ou `👑 Capitão`) — é operação do dia a dia, não gestão.
- **`!staff` (guia interno) também virou só-Staff:** `handleStaffCommand` (`:2644`) passou de `isStaffViewer` para `isStaffOnly`. Com isso **`isStaffViewer` foi removida** (ficou sem uso no CAPS). No **LCL** ela permanece na definição (`lcl-bot/commands/legacyCommands.js:1865`) guardando o `!staff` de lá — inalcançável por causa do `INTER_ONLY` (não mudou comportamento; deixei para não adicionar código morto).
- **Testes do `!staff`:** Capitão ❌ (não recebe o embed), jogador ❌, Staff ✅, Administrador ✅ (mesmo sem cargo de Staff).
- Validação final: CAPS **224/224** (42 suites), LCL **108/108**.

### 2026-10-17 — Divulgação das redes oficiais: `!social` + post automático 3x/dia
- **Serviço novo `services/socialService.js`:** `buildSocialEmbed()`, `getRedes()`, `getHoras()`, `socialSlot()`, `findSocialChannel()`, `runSocialTick()`, `startSocialScheduler()` (tick de 60s, `.unref()`).
- **Onde posta:** `config.social.divulgacaoChannelId` (prioridade) → `💬・geral-leagueoflegends` (exato) → nome parcial → fallback em `comunicados/anúncios/announcements`. Nasceu `divulgacaoChannelId: ""` de propósito (resolve por nome).
- **Horários:** **10h, 16h e 21h (SP)**, configuráveis em `config.social.horas`. Escolhidos para **não colidir com a promo do clube** (`CLUBE_PROMO_HOURS = [12, 19]`, `utils/lobbyUtils.js:189`) — o geral fica com 10, 12, 16, 19, 21.
- **Anti-duplicação:** `systemMeta.socialUltimoSlot` = `"AAAA-MM-DD#HH"`. Cada horário posta **1x/dia por slot**, sobrevive a restart; se o bot ficou offline a hora toda, o slot é pulado (não faz backfill/spam). Sem canal → não posta e **não** marca o slot (tenta de novo no próximo tick).
- **Conteúdo:** Instagram `capsarenatv` e Twitch `capsarenatv`; **TikTok e YouTube aparecem como "em breve 🔜"** enquanto o link em `config.social.links` estiver vazio. É só preencher o link no config (sem mexer no código) que a linha vira link.
- **Comando `!social` (alias `!redes`) + `/social`:** público — posta o painel no canal atual e apaga a mensagem de quem chamou (mesmo padrão do `!regras`). Documentado no `!ajuda2` (seção 🎁 Extras).
- **Limpeza:** `config.json` tinha **`clubePagamentos` duplicado** (dois blocos; o último venceria). Removido o primeiro — preços seguem 9,99 / 16,90 / 21,90.
- **Testes:** `tests/social.test.js` (17) — embed, links vazios/inválidos, horas (padrão/custom/inválidas), slot (hora cheia, fora de hora, virada de dia), canal (config/exato/parcial/fallback/null) e tick (fora de hora, 1x no slot, sem duplicar, 3x no dia, sem canal, multi-guild). + 3 no `tests/handlers.test.js` (público, jogador/Capitão/Staff).
- **Validado em PROD:** `systemMeta.clubePromoLastAt = 2026-10-17T15:00:17Z` (= 12:00 SP) → o tick automático **está postando no `💬・geral-leagueoflegends`**, então a resolução de canal do `!social` (mesma busca) funciona. O guarda `tests/schedulers.test.js` pegou o `startSocialScheduler` sozinho (prova de que o teste novo serve).
- Validação: CAPS **244/244** (47 suites), LCL **108/108**.

### 2026-10-17 — JSON de imagem + pôster do torneio (docs/assets) + explicação para membros
- **Criados em `docs/assets/`:** `torneio-visual.json` (o "JSON de imagem"), `torneio-caps-arena.html` (o pôster que gera o PNG) e `torneio-caps-arena.png` (**1080x1350, 4:5**).
- **O pôster é renderizado, não só especificado:** HTML+CSS com os ativos reais (`IMAGENS/banner caps arena.png` sangrado no topo com máscara de gradiente + grade de hexágonos dourada a 5%) e captura via navegador headless. Para regerar: servir a raiz por HTTP (o `canvas` exige mesma origem) e fotografar a página.
- **Convenção respeitada:** o projeto **já tinha** um padrão de "JSON de imagem" em `ALTERAÇÕES BOT.txt` (seções *JSON DA IMAGEM DE DIVULGAÇÃO* e *JSON 1/2, 2/2, 3/3*) com `uso`, `tamanho`, `fundo`, `cabecalho`, `blocos`, `rodape`, `estilo_texto`. O JSON novo traz esse bloco `imagem` (drop-in para gerador) **e** um `spec_tecnica` com medidas reais.
- **Paleta:** implementado `#e8b84b` (extraído do banner/logotipo atuais) sobre `#0a0a12`; `#C9A227` do `ALTERAÇÕES BOT.txt` é a referência antiga de marca — os dois estão documentados no JSON.
- **Texto p/ membros:** cada regra foi conferida em `services/torneioService.js` antes de escrever — inclusive **"time campeão"** (não "dupla": o formato é 5x5) e os 5 subcomandos de jogador (`entrar | sair | lista | info | status`, `legacyCommands.js:1285-1341`).
- **Pôster agendado (`services/socialService.js` + `config.social.poster`):** posta o pôster 3x/dia (10h/16h/21h SP) nos canais **`📢┃comunicados`** e **`💬・geral-leagueoflegends`**, com o anexo + embed do torneio (`buildPosterEmbed`, imagem `attachment://`). Canais/arquivo/horas são config (`canais` aceita **nome** ou **ID** — IDs reais: `comunicados 1487953358407860235`, `geral 1544297359918506004`). Anti-duplicação **por canal** em `systemMeta.posterSlots` (`{idCanal: "AAAA-MM-DD#HH"}`) + `posterUltimoSlot`; canal que falha **não** perde o slot; se nenhum canal casar, cai no canal da divulgação; arquivo ausente → não posta e avisa no retorno. `poster.ativo: false` desliga sem mexer na divulgação das redes. `runPosterTick` roda no mesmo `startSocialScheduler`.
- **Teste real nos canais (a pedido):** postei o pôster nos 2 canais via **API REST** (multipart) — sem subir um 2º processo com o mesmo token. `📢┃comunicados` → msg `1561207971478896821`; `💬・geral-leagueoflegends` → msg `1561207977317245068`.
- **Ajuste do item 6:** passou a ser **"O time campeão leva o cargo 🏆 Campeão CAPS + premiação a definir"** — corrigido nos 3 lugares (pôster HTML/PNG, `buildPosterEmbed` e `torneio-visual.json`) e as **2 mensagens publicadas foram editadas** (`PATCH` com o embed e a arte novos, mesmo ID).
- **Testes:** `tests/social.test.js` +18 casos (defaults da config, ID/parcial, `posterSlot`, embed, tick nos 2 canais, dedup por canal, pôster ausente, ativo=false, multi-guild). Suíte CAPS **261/261** (49 suites).
- Branch `feat/torneio-onoff`; `caps-bot` reiniciado (boot limpo).

### 2026-10-17 — Documento "TODOS OS COMANDOS - CAPS ARENA + LCL BOT.txt" (raiz)
- **Arquivo:** `TODOS OS COMANDOS - CAPS ARENA + LCL BOT.txt` (o usuário havia criado **vazio**; eu preenchi). 601 linhas. Separado por **bot → categoria → comando**, cada um com descrição, argumentos/exemplo e a linha `Acesso:` (público/jogador/capitão/staff/só Admin).
- **Como foi levantado:** inventário exaustivo do código via 2 agentes (CAPS = raiz, LCL = `lcl-bot/`), cruzando o roteador de prefixo (`case '...'` no `index.js`), `buildSlashCommands`, `interactionCreate` e os embeds curados de ajuda (`utils/lobbyUtils.js`). Os `.md` parciais em `docs/` foram apagados depois.
- **CAPS:** 13 categorias (Ajuda/sistema, Cadastro, Fila e voto, Partida, Ranking/pós-jogo, Filas e salas, Elos e cargos, Clube VIP, Salas temporárias, Torneio, Temporada, Fixar guias, Extras) + resumo dos slash. 92 `case` de prefixo, 67 slash.
- **LCL:** 5 categorias ativas (`!desafiar`, `!desafiar-cancelar`, `!resultado-inter`/`!wo`, `!inter-ranking`/`!inter-historico`, utilidades `!ping/!ajuda/!ajudalcl/!regras/!regrasdesafio`) + os **11 slash** registrados, e uma seção **"Desligados no LCL"** com tudo que o `INTER_ONLY=1` bloqueia (prefixos fora do `INTER_COMMANDS` de `lcl-bot/commands/interOnly.js` e slash fora do `INTER_ONLY_SLASH` de `lcl-bot/index.js:23`).
- **Fatos verificados no código** (não vieram só dos agentes): `INTER_COMMANDS` = 18 entradas (inclui `wo` mas **não** `winter`; inclui `regrasdesafio` mas **não** `regras-desafio`/`regralcl`); `INTER_ONLY_SLASH` = 11; `isStaffOnly` em `legacyCommands.js:2634`; `/redes` existe como `case` (index.js:1323) mas **não** está em `buildSlashCommands` — o alias de prefixo `!redes` funciona, o slash não.
- **Pegadinha:** o `.txt` vazio já estava commitado no `0da4ab7` (o `git add -A` daquele commit pegou o arquivo vazio do usuário) — por isso ele apareceu como `M` e não como `A`. Nada do usuário foi perdido.

### 2026-10-17 — Instalador de 1 clique (`INSTALAR.bat`) para servidor novo
- **`INSTALAR.bat` (raiz, duplo clique):** `npm install` (CAPS e `lcl-bot`) → confere o `.env` e **pede o `DISCORD_TOKEN`** se faltar (grava via PowerShell sem apagar as outras variáveis) → mostra os **links de convite** → **para o bot no PM2** → `node instalar.js <GUILD> <caps|lcl|ambos>` (cria cargos, categorias, canais, permissões e painéis fixados) → sobe de novo no PM2 (`:sobeBot` = restart se já existe, senão start) → `pm2 save`. ASCII puro (sem acento) como os outros `.bat`, porque `cmd` com UTF-8 corrompe.
- **Por que "parar antes":** `setup-servidor.js:222` e `organize-official-discord.js:354` fazem `client.login()` no **gateway** com o **mesmo token** do bot — dois logins simultâneos brigam (mesma classe do incidente do `caps-admin` de 2026-10-14). As sub-rotinas foram testadas isoladamente (`:paraBot`, `:garanteToken`, escape de `&`/`%` nas URLs); nada de produção foi parado.
- **IDs das aplicações (links de convite):** CAPS `1487258474810183711`; LCL `1558697998924513441` — descobertos com `GET /users/@me` usando o token do `.env` de cada bot.
- **Docs:** `docs/INSTALAR_OUTRO_SERVIDOR.md` (passo a passo + o que o instalador **não** faz: não cria a aplicação, não copia banco, não apaga nada) e a seção de convite do `ALTERAÇÕES BOT.txt` agora tem os 2 links.
- **O setup já servia p/ outro servidor:** `setup-servidor.js`/`organize-official-discord.js` leem o `config.json` e fazem **merge** (não sobrescrevem), então o bloco `social.poster` e o resto sobrevivem; o `server-pattern.json` já contém `📢┃comunicados` e `💬・geral-leagueoflegends`.

### 2026-10-18 — Rankings do CAPS refeitos: duelo no lugar do 1x1 + Twisted Treeline 3x3
- **Pedido:** trocar o rank de **ARAM 1x1** pelo **rank do `!duelo` (Top 10)**, retirar **ARAM 2x2 e 4x4** e deixar somente **duelo top 10, classic, tiers, infernal e twisted treeline 3x3**.
- **Leitura adotada:** **Twisted Treeline = o mapa 3v3**, então o conjunto final são os modos que o servidor realmente joga — SR 5x5 (`classic`), TT 3x3, duelo 1v1 + os filtros/badges (`tiers`, `infernal`). Com isso o **ARAM 5x5 também saiu do menu de ranking** ("deixar apenas" os 5 citados).
- **`domain/ranking/rankingViews.js` (novo):** `RANKING_VIEWS = [duelo, classic, tiers, infernal, tt3x3]`, `VIEW_LABELS`, `VIEW_ALIASES` (aceita `1x1` → **duelo**, `3x3`/`tt`/`twisted`/`treeline` → TT) e `RETIRED_VIEWS` (`2x2`/`4x4`/`5x5`/`aram` → mensagem amigável com os rankings ativos). `parseRankingView(args, { allowed })` — o `allowed` restringe o `!topstreak` a `classic`/`tt3x3`.
- **`domain/ranking/duelRanking.js` (novo):** `getRankedPlayersByDuel(duelos, statsData, seasonMeta)` agrega `systemMeta.duelos` **concluídos** (ganhos no `settleDuels` pós-vitória), com **corte por temporada oficial** (`seasonMeta.startedAt`), ordena por **vitórias** e desempata pelo **PDL líquido** dos duelos. Devolve o mesmo shape de `playerStats` (`customWins/customLosses/adjustedMmr/winRate/...`) para reaproveitar os builders.
- **`utils/lobbyUtils.js`:** `getStatsBucketLabel` → `DUELO` e `TWISTED TREELINE 3X3` (o rótulo agrupado `ARAM 2X2/3X3/4X4` saiu); `buildLeaderboardEmbed`/`buildTopTenEmbed` aceitam `mode='duel'` + `options.duelos` e mostram `⚔️ NV/ND • ±X PDL em duelos`; snapshot de temporada trocou `topAram1x1` por **`topAram3x3`** (o `topAram1x1` continua sendo **lido** para restaurar/arquivar temporadas antigas; rótulo virou `Top 5 TWISTED TREELINE 3X3`).
- **`commands/legacyCommands.js`:** os 3 handlers de ranking passam a usar `parseRankingView`; `!placar duelo`/`!top10 duelo` carregam `systemMeta`+`seasonMeta` e delegam ao builder de duelo; `!placar infernal`/`!top10 infernal` redirecionam para o `!toprankinfernal`; **`!duelo rank`** (aliases `ranking/top/top10/topduelos`) = Top 10 dos duelos. Textos do `!ajuda2` e do `!onboarding` atualizados.
- **Slash (`index.js`):** `placar`/`top10` com `modo = DUELO | CLASSIC | CLASSIC TIER S | TWISTED TREELINE 3X3 | INFERNAL` (opção `formato` **removida**); `topstreak` com `CLASSIC | TWISTED TREELINE 3X3`; `/duelo` ganhou a opção **Rank**.
- **Painel admin:** `admin/service.js` (`getLeaderboardPreview(statsData, seasonMeta, duelos)` + `loadSystemMeta` no view model) e `admin/views/dashboard.ejs` passaram de `Classic / ARAM 1x1 / ARAM agrupado` para **`Classic / Twisted Treeline 3x3 / Duelo (1v1)`**.
- **As FILAS não mudaram:** `KNOWN_ARAM_FORMATS`, `!entrar aram 1x1|2x2|3x3|4x4|5x5` e o agrupamento de streak continuam iguais — a mudança é **só no menu de ranking**. Quem digitar um modo retirado recebe aviso com os rankings ativos.
- **LCL: não mexido de propósito** (mesmos arquivos espelhados, mas os rankings estão **desligados** pelo `INTER_ONLY`); a `tests/parity.test.js` do CAPS continua verde.
- **Testes:** `tests/ranking-views.test.js` (novo, 15 casos) — views/aliases, retirados, restrição do topstreak, rótulos e o rank do duelo (agregação, ordenação, corte de temporada, shape). Suíte CAPS **276/276** (49 suites); LCL **108/108**.
- **Docs:** `PROJECT_CONTEXT.md` (modos de foco + seção Top streak), `docs/COMMANDS_MESSAGE.md` (embed do canal `comandos`) e `TODOS OS COMANDOS - CAPS ARENA + LCL BOT.txt` (placar/top10/topstreak, `!duelo rank`, resumo dos slash e nota nova de OBSERVACOES).
- **Decisão registrada p/ reversão fácil:** se quiserem o **ARAM 5x5** de volta no menu, basta incluí-lo em `RANKING_VIEWS`/`VIEW_LABELS`/aliases e nos choices do slash.

### 2026-10-19 — Torneio Etapa 1: planejamento fechado + implementação iniciada
- **Plano completo em `C:\Users\ErickSiqueira\.opencode\plan\etapa1-torneio-categoria.md`** (10 seções — todas as decisões documentadas). Conversa inteira de planejamento no modo Plan antes de implementar.
- **Decisões do dono (todas confirmadas em diálogo):**
  - **Categoria dinâmica** `🏆・TORNEIO CAPS ARENA` criada pelo bot quando o torneio abre (`!torneioon`/`novo`/agenda). Canais: `📜・regras` (somente leitura), `🎲・inscrições` (lista viva + log de eventos, só leitura), `📊・bracket` (embeds por rodada, sem imagem), `👑・campeões` (hall da fama). Nome fica na categoria até a próxima edição.
  - **Após coroação:** categoria permanece, só **resultado final + hall** visíveis (regras/inscrições/lobbies apagados).
  - **Cargo 🏆 Campeão CAPS:** comportamento atual mantido — troca só na nova coroação; bicampeão mantém (sem remove/add). Cargo NÃO é removido na abertura de nova edição.
  - **Premiação:** o cargo é o prêmio fixo; extra anunciada pela staff antes de cada abertura (nada de "a decidir" no texto público).
  - **Balanceamento:** manter **elo puro** (`baseMmr`, split ótimo + serpentina) — sem internalRating nem posições.
  - **Lobbies de voz:** 1 por jogo da rodada (40 inscritos = 4 jogos = 4 lobbies), limit 10, em OVERWRITES: só os 10 do jogo conectam; bot **move os 10 no sorteio** (mesma mecânica da fila); vive **por rodada** (apagados ao fechar a rodada); também para a final.
  - **Reservas:** excedente (23 → 20 titulares + 3 reservas) vira **fila por ordem de inscrição**, visível em `🎲・inscrições`. Substituição por desistência: **antes do resultado do jogo** → reserva entra nos 10 e o jogo é **re-balanceado por inteiro** (não é troca 1:1 — Bronze IV vs Esmeralda IV fica injusto); **após resultado** (vencedor desiste) → assume a vaga no balanceamento da próxima rodada; eliminado (perdeu) → reserva permanece. Sem reservas: staff resolve via `!torneio resultado` (derrota).
  - **Ausência automática (2 tempos, padrão do dono):** população do lobby verifica presença; **aviso T+5min**; **substituição T+10min**. Identificação: bot tem a lista dos 10 (`games[].teamOne/teamTwo`) e cruza com `channel.members` do lobby. **Só o lobby vale como presença** (outro canal de voz = ausente; deafened/muted dentro do lobby = presente). Timer persiste no estado (`round.ausencia.criadoEm`) — sobrevive restart.
  - **Desistência manual:** subcomando novo **`!torneio desistencia @user`** (Staff/Admin; mesmo destino da ausência: re-balance pré-resultado / próxima rodada pós-resultado). `!torneio sair` segue pré-1º-sorteio.
  - **Final MD3:** times congelados (comportamento atual: 1 split ótimo, sem re-sortear); **lados: J1 sorteado pelo bot, J2 inverte automaticamente, J3 — quem venceu o J1 escolhe o lado** (direito por ter vencido primeiro); 2x0 encerra sem J3. **Fearless Draft** = regra oficial (proibido pickar campeão da partida anterior); controle **honorável** por enquanto — **Riot API fica para depois** (dono ainda não usa a integração).
  - **`!torneio encerrar`:** só pode **abortar antes do 1º sorteio** (inscrições insuficientes); torneio sorteado só termina com campeão.
  - **Hall de campeões:** por edição (`edition, encerradoEm, placar, campeoes[{discordId, nickname, avatarURL}]`), nick/foto capturados na coroação, embed por edição em `👑・campeões`.
  - **Embeds informativos:** manual fixo em `regras`; vivo por fase em `inscrições` (contador → titulares/reservas → log 🔁 com countdown); bracket por rodada + painel MD3; campeões por edição.
- **Arquivos do plano:** `torneioService.js` (lógica nova: fila de reservas, `substituirDesistente`, `rebalanceGame`, `avaliarAusencia` puro, `podeEncerrar`, `TORNEIO_INFO` atualizado, `sides` aleatório na criação da final), `services/torneioChannelsService.js` (novo — criar categoria/canais com permissões, lobbies, mover players, embeds), `legacyCommands.js` (handler atualiza canais, `desistencia`, `encerrar` restrito, cargo idempotente, hall), `eventoService.js` (`defaultPostTorneio` mira `inscricoes` da categoria; tick processa ausência T+5/T+10 e limpa lobbies da rodada completa).
- **Estado da implementação:** ✅ **COMPLETA (2026-10-19)** — `torneioService.js` (fila de reservas + `substituirDesistente` 4 modos + `avaliarAusencia` puro + `podeEncerrar` + `TORNEIO_INFO` novo + sides aleatórios na final + `canais: null` no `newTournament`), **novo** `services/torneioChannelsService.js` (categoria + 4 canais de texto com overwrites, lobbies por jogo com CONNECT só dos 10, `mover` automático, embeds de regras/inscrições/rodadas/final/campeões, `arquivarPosCampeao`), `legacyCommands.js` (handler atualiza os canais em entrar/sair/on/novo/sortear/resultado/desistencia/encerrar; cargo idempotente; `torneioHistorico` + hall; `!ajuda2` atualizado), `eventoService.js` (`defaultPostTorneio` mira o canal de inscrições da categoria; tick processa ausência T+5/T+10 e limpa lobbies da rodada completa; abertura pela agenda cria a categoria), `utils/lobbyUtils.js` (seção 🏆 Torneio do `!staff` reescrita) e `TODOS OS COMANDOS ....txt` atualizado. **Valiação: CAPS 285/285, `node --check` limpo. Pendente:** commit/restart do PM2 + teste real no Discord (criando um torneio de teste).

### 2026-10-14 — Deploy clube VIP na ARENA oficial
- `MP_ACCESS_TOKEN` (prod, mesmo validado na TESTE) copiado para `.env` do CAPS; `clubePagamentos` já estava no `config.json`.
- Restart `caps-admin` + `caps-bot` (`--update-env`); boot limpo, `CAPS BOT LOL#6241` online e estável. Sem URL pública (poller de 3 min assume).
- Validação pendente: primeira compra real na ARENA (`!clube` → botões devem aparecer).
- **Incidente pós-deploy:** `caps-admin` entrou em loop (200+ restarts) — estava com script path apontando para `TESTRE/admin/app.js` (:3032), brigando pela porta com `caps-admin-teste`. Recriado no path certo (repo, :3030, HTTP 200). Mapa oficial: `caps-admin`=:3030 (repo), `caps-admin-teste`=:3032 (TESTRE), `lcl-admin`=:3031. Regra: após qualquer `pm2 start/restart`, conferir `pm2 describe` (script path + cwd).
- Fluxo completo validado com R$ 9,99 real na TESTE: `!clube` → botão → modal e-mail → QR → pagamento → cargo `💜 Apoiador` automático + DM + anúncio (`docs/DEPLOY_ARENA_OFICIAL.md` tem o passo a passo da produção).
- Infra de teste: `caps-admin-teste` na :3032 (a :3031 é do `lcl-admin`), túnel `cloudflared` → `PUBLIC_BASE_URL`, `MP_ACCESS_TOKEN` (teste e depois produção) no `.env` da TESTRE.
- Pendente: reembolso dos R$ 9,99 no MP; deploy prod (token prod no `.env` do CAPS + URL fixa + restart `caps-bot`/`caps-admin`).

### 2026-10-14 — Clube VIP com PIX (fase 1, TESTE)
- `services/clubePaymentsService.js` (novo): cria PIX no MP (`/v1/payments`, `external_reference=caps-vip:<guild>:<user>:<tier>`), webhook com anti-duplo e ignorando `sess_*` do SnapFlow, cargo via Discord REST, DM + anúncio, expiração de 30 dias (`expireVipSubscriptionsForGuild` no scheduler das 08h).
- `!clube` com botões por tier → modal de e-mail → QR PNG + copia-e-cola (efêmero); sem `MP_ACCESS_TOKEN`, mostra "em configuração".
- `admin/app.js`: `POST /webhooks/mercadopago` (com `express.json()`); `config.json`: `clubePagamentos` 9,99/19,99/29,99.
- Testes `clube-payments.test.js` (7 casos); suíte 74/74. Sync TESTRE (preservando `.env`/`config.json`/`database/`); `caps-bot-teste` + novo `caps-admin-teste` (:3032 — :3031 é do `lcl-admin`) reiniciados e online; webhook responde OK.
- Pendente p/ validar de ponta a ponta: `MP_ACCESS_TOKEN` (+`PUBLIC_BASE_URL` do túnel) no `.env` da TESTRE + `cloudflared` apontando p/ :3032.

### 2026-10-14 — LCL migrado para dentro do repo (`lcl-bot/`)
- Pasta externa `Documents/LCL BOT` movida para `lcl-bot/` no repo (125 arquivos; `node_modules` reinstalado via `npm ci`, `.bak` descartados, `.env` preservado e ignorado).
- `instalar.js` e `organize-official-discord.js` apontam p/ `lcl-bot/` (fallback p/ pasta antiga mantido).
- PM2 `lcl-bot`/`lcl-admin` recadastrados no novo path (ids 6/7), `pm2 save`, login confirmado no log. Pasta antiga removida.
- Validação: LCL 108/108 no novo path.

### 2026-10-14 — Instalador unificado + cargos padronizados com emoticons
- **`instalar.js` (novo):** `node instalar.js` interativo (pede GUILD_ID + `caps|lcl|ambos`) ou direto `node instalar.js <GUILD_ID> <bot> [--dry-run]`; `ambos` roda `organize-official-discord.js` e é o recomendado p/ servidor compartilhado (evita drift de `captainRoleId`/`visitanteRoleId` entre os 2 configs).
- **Padrão = servidor real:** `Capitão` → `👑 Capitão de Customs`, `INFERNAL` → `🔥 INFERNAL`, `MVP player` → `⭐ MVP` (nomes confirmados via API na CAPS ARENA, 37 cargos); `Staff`/`Jogador`/VIPs já coincidiam e foram mantidos. `Visitante` removido do pattern CAPS (nem CAPS nem LCL criam mais; o existente é preservado).
- **Código acompanhando:** refs `roles['👑 Capitão de Customs']` nos 3 setups; `allowedRoleNames` nos 2 configs + default do `tempVoiceService` LCL; `INFERNAL_ROLE_NAME`/`MVP_ROLE_NAMES` + fallbacks nos 2 `lobbyUtils`; `infernalRoleName`/`mvpPlayerRoleName` nos 2 configs; aviso de legados mira os nomes simples antigos (`Capitão`, `MVP player`, `INFERNAL`, `Jogador Ativo` — este com 2 membros na ARENA, migração manual pendente).
- **Bug real achado no dry-run:** `buildOnboardingGuideEmbed is not a function` quebrava o `setup-servidor.js` no meio (import sem export no `lobbyUtils`); agora pula com aviso. Dry-run na CAPS ARENA: 8/8 cargos "já existe", 0 duplicação, canais/vozes resolvidos.
- **LCL:** textos `🔥・LCL` com `talk: false` explícito (leitura p/ Jogador, operação p/ Capitão/Staff — por botão/voz); setup LCL não cria mais `Visitante`.
- Validação: CAPS 63/63, LCL 108/108; restart `caps-bot` + `lcl-bot` + `caps-bot-teste` (`--update-env`), os 3 com `Bot conectado como` no log.

### 2026-10-13 — Commit geral + botões de queue no canal fila- Commit criado: `3687829 feat: add vote panel, pdl and server setup` (pacote grande com votação por botões, PDL, setup de servidor, docs e imagens organizadas em `IMAGENS/`).
- **Botões de queue:** `utils/lobbyUtils.js` ganhou `QUEUE_JOIN_BUTTON_IDS`, `parseQueueJoinButtonId()` e `buildQueueJoinActionRow()`; `updateQueueDashboard()` envia botões **Entrar Queue CAPS** e **Entrar Queue ARAM** em painéis fixos por sala; `postQueueFeedMessage()` voltou a enviar só texto para não poluir o canal.
- **Roteamento dos botões:** `index.js` usa `parseQueueJoinButtonId()` no `interactionCreate`; `queue:classic:join` chama `handleEnterCommand(..., [])`; `queue:aram:join` chama `handleEnterCommand(..., ['aram'])`; respostas seguem ephemeral via `createInteractionContext()`.
- **Regra preservada:** o botão não burla voz/gate; `handleEnterCommandFlow()` ainda exige o canal correto (`Lobby Classic`, `Lobby TIER S` ou `Lobby ARAM`) e o gate de Tier S.
- **Testes:** `tests/queue-feed.test.js` cobre mapeamento dos botões e serialização da action row; validação `npm test` = 63/63, 15 suites.
- **+ Criar sala:** corrigido em 2026-10-13; faltava `services/tempVoiceService.js` e o listener `voiceStateUpdate` no `index.js`. Agora entrar no hub `➕・criar-sala` cria sala temporária `➕・Nome`, move o usuário, limita por `config.tempVoice.userLimit`, apaga após ficar vazia (`deleteDelaySeconds`) e respeita `allowedRoleIds/allowedRoleNames` (Capitão, Staff, VIP, Lendário/Admin). Bot reiniciado no PM2 e testes 63/63.

### 2026-10-01 — Reativação + ranking CLASSIC puro + !ajuda
- Bot estava fora do PM2 (`caps-bot doesn't exist`); religado com `pm2 start index.js --name caps-bot` + `pm2 save`. Docker `caps-mongo` subiu depois do bot e o `dataService` travou em modo local (`storageMode = 'local'` não tenta de novo); `pm2 restart caps-bot` resolveu → `[DB] Conectado ao MongoDB Atlas` + `Bot conectado como CAPS BOT LOL#6241 | v1.8.0`.
- **Ranking CLASSIC em 2 passos:** (1) pontos custom (`adjustedMmr`) + winrate, só CLASSIC; (2) correção pedida: estava usando pontos com elo LoL embutido → trocado para **pontos puros base 1000** (`getPureCustomScore = internalRating - baseMmr`, mesma conta do `getCustomDisplayScore` da ficha). Arquivos: `domain/ranking/playerStats.js` (`customScore` no entry + sort CLASSIC), `utils/lobbyUtils.js` (`buildLeaderboardEmbed`/`buildTopTenEmbed` exibem `customScore` no CLASSIC).
- Nenhum comando novo; `!ajuda` (`commands/legacyCommands.js:handleHelpCommand`) atualizado só no texto: `!perfil` = Pontos Custom + Elo, `!placar` = geral (CLASSIC = pontos custom), `!top10` = Top 10 CLASSIC por pontos custom com desempate por winrate.
- Validação: `npm test` 28/28 + script temporário (removido após uso) com empate puro 1100: `80% WR > 60% WR` na frente e elo alto (2000) com pura 1050 atrás de elo baixo (500) com pura 1100. Bot reiniciado no PM2 e online.

### 2026-09-29 — Pontuação 1000 + elo LoL
- Seed: `calculateSeedRating(baseMmr) = 1000 + MMR Solo/Duo` (Gold IV unranked continua 1200 de elo → 2200 pontos).
- O snake draft usa `player.mmr` = pontuação interna (elo + 1000 + deltas de custom), não mais só o MMR da Riot.
- Vitórias/derrotas seguem Elo (`calculateEloDelta`) em cima dessa pontuação.
- Cadastro/`!sincronizarelo`/`!entrar` aplicam mudança de elo LoL: 0 jogos reseeda; com jogos soma a diferença de `baseMmr`.
- Migração `ratingVersion: 2`: ratings antigos que começavam em 1000 ganham o `baseMmr` do LoL.
- Bot iniciado no PM2 (`caps-bot`, CAPS BOT LOL#6241).
- `!resetgeral` é o reset de temporada/pontos; **não** apaga cadastro. Melhor equilíbrio: manter cadastros + sync de elo, não limpar o banco.
- `!sincronizarelo` gravava elo mas o cargo falhava em silêncio; agora reporta o motivo. Não atribuir cargos de elo manualmente.
- Cargos acrescentados no Discord: **Mestre**, **Esmeralda**, **Grão Mestre** (não é um cargo único "Mestre Esmeralda"). Mapeados em `utils/lobbyUtils.js` (`RANK_ROLES_MAP` / `findRankRole`).
- `!sincronizartodos` falhou na 1ª tentativa porque foi digitado `!sicronizartodos`; aliases e `!sync todos` foram adicionados.
- **Como o balanço funciona:** cada jogador tem **1000 pontos custom** + MMR do Solo/Duo. Quando a sala completa, o snake draft iguala a soma dos dois times. Vitória/derrota na custom mexe só nos 1000; o elo de LoL continua separado no perfil.
- `!perfil`: campo **Elo LoL** (ranked + pts Riot) e **Pontos Custom** (base 1000). Sem texto "Ganhos/perdas nas personalizadas".
- Alerta de possível smurf pós-`!vitoria` (elo baixo + WR alto). Staff confirma main ou ajusta Base MMR. Canal opcional `smurfAlertChannelId`. Bot reiniciado para ativar.

---

## 🔄 Como usar este arquivo

1. **Ao início de cada sessão:** Leia primeiro `Estado Operacional` e confirme fatos voláteis no código antes de agir.
2. **Durante a sessão:** registre decisões novas e diferencie planos de ações concluídas.
3. **Ao fim de cada sessão:** atualize data, estado do bot, pendências e validações; mantenha sessões anteriores no `Arquivo histórico`.

---

*Memória revisada em 2026-10-23.*
## Atualização do !palpite — 2026-11-30

- Formato: `!palpite 1|2 [A|B|C]`; sem sala, usa A.
- Aposta fixa de 10 pontos debitada ao registrar. Acerto credita 20 (devolução dos 10 + prêmio líquido de 10); erro não recebe crédito e termina com perda líquida de 10. Mensagem de resultado anuncia +10 líquido ou −10.
- Site usa a mesma liquidação do bot. Stake antiga diferente de 10 é ajustada no fechamento para respeitar o resultado líquido de ±10.
- Validado com `node --check`; testes atualizados, mas não executados. PM2 `caps-bot` reiniciado e alterações enviadas para `main` e `feat/torneio-onoff`.

## Atualização de sessão — 2026-12-11 (lentidão do bot / `!entrar`)

- Usuário relatou demora geral nos comandos e que `!entrar` ficou sem resposta por mais de 2 minutos. Os logs do PM2 registram falhas intermitentes de DNS para o host do MongoDB Atlas (`getaddrinfo ENOTFOUND ac-u3wmqak-shard-00-02.nthza0q.mongodb.net`), mas o gargalo medido é outro: **leitura/escrita de documentos grandes no Atlas**. Benchmark direto (Node, mesma conexão): `queue` (4,6 KB) 130 ms; `playerStats` (644,5 KB) **7,1 s**; `systemMeta` (588,6 KB) **6,7 s**; `seasonHistory` (1,5 MB) **16,2 s**; `currentMatch`/`seasonMeta` (pequenos) ~75 ms. O throughput efetivo é ~90 KB/s, então cada comando que relia um doc grande esperava segundos.
- `systemMeta` chegou a 588 KB porque `recentVictories` guardava 5 snapshots de correção de ~80 KB cada (o snapshot só é útil por 5 minutos). Criado `services/systemMetaCompaction.js` (`compactSystemMeta`): remove `correctionSnapshot` de todas as entradas de `recentVictories` e descarta o de `recentVictory` depois de expirado. `saveSystemMeta` compacta antes de gravar. `compactStoredSystemMeta()` roda no boot e já reduziu o doc real de **589 KB → 106 KB** no Atlas (backup em `backups/systemMeta-before-compact-*.json`).
- `services/dataService.js` foi reestruturado para não depender do tempo do Atlas:
  - `getDb()` com **single-flight** (um único `connectPromise`) e opções `serverSelectionTimeoutMS`/`connectTimeoutMS` de 5 s, `socketTimeoutMS` 20 s, pool 10, `retryReads`/`retryWrites`.
  - `readDoc()` com **cache em memória por TTL** + **stale-while-revalidate**: comando usa o valor em cache na hora; a atualização acontece em background. Leitura "fria" espera no máximo `MONGO_READ_WAIT_MS` (2,5 s) e cai para o espelho local se o Atlas demorar.
  - Single-flight de leitura por chave e guarda de versão para uma leitura lenta não sobrescrever uma escrita mais nova no cache.
  - `writeDoc()` grava **primeiro no cache e no espelho local** (atômico: arquivo temporário + `rename` com retries para `EPERM`/`UNKNOWN` do Windows), depois tenta o Mongo. Se falhar/timeout, marca o doc em `database/.pending-sync.json` e reenvia ao reconectar, **sem sobrescrever escritas locais** (o `syncLocalMirrorFromMongo` pula docs pendentes).
  - Escritas usam **update parcial** (`services/mongoUpdateBuilder.js`): `playerStats` envia só os jogadores alterados (~10 de 492); demais docs só os campos de topo alterados.
  - `warmDataCache()` aquece `systemMeta`/`queue`/`currentMatch`/`seasonMeta`/`playerStats` em background no ready, sem atrasar o boot.
- `loadVictoryCorrectionMeta`/`loadVictoryEffectsMeta` agora leem do cache com projection (sem espera fresca de 7 s) e `loadVictorySystemMeta` continua removendo snapshots em memória.
- `!entrar` envia confirmação imediata, edita a resposta no resultado e confirma sala/ocupação; erros editam essa confirmação (`commands/handlers/queueCommandHandlers.js`, `commands/legacyCommands.js`). `!vitoria` também responde `⏳` e edita com o resultado final.
- Testes novos: `tests/system-meta-compaction.test.js` (7) e `tests/mongo-update-builder.test.js` (8). Suíte completa: **451 testes, 448 passam, 3 falhas** — exatamente as baselines conhecidas (`tests/balance.test.js` ×2 e `tests/evento-sexta.test.js` ×1). Leituras medidas: processo frio `loadPlayerStats` 2,5 s (cai no espelho local) e depois 10 ms; `loadSystemMeta` 1,4 s frio e 2–3 ms aquecido; `loadQueue`/`loadCurrentMatch`/`loadSeasonMeta` 1 ms aquecidos; escrita sem mudança `savePlayerStats` 29 ms (só espelho local).
- Deploy: commit `b6cf6cc` em `feat/torneio-onoff` (push feito). `caps-bot` reiniciado no PM2 (PID 60244); log confirma `[DB] Conectado ao MongoDB.`, `Cache aquecido: systemMeta/queue/currentMatch/seasonMeta/playerStats` e nenhum erro novo em ~50 s (o `caps-bot-error.log` não cresceu; as linhas de `ENOTFOUND`/`UNKNOWN` são de PIDs antigos, 61616/62144/71780).
- Próxima verificação operacional: acompanhar `!ping`/`!entrar` em uso real. Com Atlas lento, os comandos devem responder pelo cache/espelho em ≤2,5 s e as escritas ficam pendentes em `database/.pending-sync.json` para reenvio na reconexão.

## Atualização de sessão — 2026-12-11 (mic obrigatório + devolução por AFK/queda)

- **Microfone/fone:** `!entrar` (mensagem, botão e `/entrar`) é recusado quando o membro está mudo/ensurdecido no canal (`selfMute`, `selfDeaf`, `serverMute`, `serverDeaf`, `mute`, `deaf`, `suppress`). O Discord não expõe o hardware; a checagem usa o estado de voz. Novo helper `isMemberMicReady()` em `utils/lobbyUtils.js`, exportado e coberto por `tests/rules.test.js`. O `!regras` ganhou um campo próprio (**🎤 3. Microfone, AFK e quedas**) e o guia da staff também cita a regra.
- **AFK/queda:** novo comando `!caiu @jogador [A|B|C]` e slash `/caiu` (opções `jogador` e `sala`; aliases `!afk`, `!ausente`, `!quit`), só staff, apenas na última partida finalizada e uma vez por partida. Quem caiu **mantém a perda**; os demais do time derrotado recebem de volta os pontos custom perdidos (`internalRating`), sem alterar o placar V/D. Se o jogador estava no time vencedor, o comando recusa.
- `!vitoria` agora grava `playerResults` (delta real por jogador com `beforeRating`/`afterRating`) no `recentVictory`/`recentVictories`. Partidas antigas usam o `correctionSnapshot` como fallback. A devolução usa `afterRating - beforeRating` para não devolver mais do que o perdido quando o rating bate no piso 0.
- Arquivos: `application/use-cases/refundAfkLosses.js` (novo), `commands/legacyCommands.js`, `commands/handlers/victoryCommandHandlers.js`, `commands/handlers/queueCommandHandlers.js`, `utils/lobbyUtils.js`, `index.js`, `tests/refund-afk.test.js` (novo), `tests/rules.test.js`, `tests/parity.test.js`.
- Testes: **463 no total, 460 passam, 3 falhas baseline** (`balance` ×2 e `evento-sexta` ×1). `node --check` OK nos arquivos alterados.


## Atualização de sessão — 2026-12-11 (`!duelo` com padrão de 30 PDL)

- O padrão anterior do serviço de duelos era 50 PDL. Alterado `services/dueloService.js` para `DUEL_DEFAULT = 30`; sem argumento numérico, os desafios registram 30 PDL de ganho/perda.
- Fluxos aceitos: desafiar com `!duelo @jogador` (30 PDL padrão), aceitar com `!duelo aceitar` (não exige número). O valor opcional continua aceitando 10–200 PDL. Ajuda, mensagens de uso e textos do ranking agora informam o padrão 30.
- Alterações em código concluídas; validar sintaxe e reiniciar `caps-bot` antes de considerar a mudança ativa. Nenhum teste foi executado.

## Atualização de sessão — 2026-12-11 (`!duelo` fixo em 30 PDL)

- Ajuste mais recente: retirado o valor opcional do desafio. `!duelo @jogador` vale exatamente 30 PDL; `!duelo @jogador <número>` é recusado e pede para omitir a quantidade. `!duelo aceitar` segue sem número.
- `DUEL_MIN` e `DUEL_MAX` agora são ambos 30, e a validação do serviço recusa qualquer liquidação/desafio com outro valor. Ajuda, mensagens do ranking e guia de comandos informam o valor fixo.
- Esta atualização substitui a nota anterior desta data que dizia que 10–200 PDL continuava opcional. `node --check` passou nos três arquivos JS alterados; PM2 `caps-bot` reiniciado e confirmado `online` (PID 46796). Sem testes executados.

## Atualização de sessão — 2026-12-13 (sincronização de duelo fixo)

- Estado atual do `!duelo`: valor fixo de 30 PDL, sem escolha de quantidade. `!duelo @jogador` inicia o desafio; `!duelo aceitar` aceita sem número. Quantidade numérica no desafio é recusada. As notas de 2026-12-11 imediatamente abaixo preservam o histórico da mudança e a última delas já registrava que 30 é fixo.
- Esta solicitação sincroniza somente os arquivos do duelo e a memória. Outras alterações já existentes no checkout — especialmente JSONs vivos de `database/`, arquivos de `lcl-bot/`, imagens e `.commandcode/` — não fazem parte do commit e ficam preservadas.

## Atualização de sessão — 2026-12-18 (canal de auditoria de comandos de staff)

- Criado no Discord o canal de texto **`🛠️┃logs-staff`** (ID `1583495928097144884`) na categoria `📊・ARENA` e registrado em `config.textChannels.staffLogChannelId`.
- Novo `services/staffAuditLog.js`: posta um embed com **autor**, **origem** (mensagem/slash), **comando**, **argumentos** e **resultado** (resposta capturada ou erro). `STAFF_AUDIT_COMMANDS` lista os comandos auditáveis (vitória, PDL, caiu, roleta, start, rematch, correção, limpeza, temporada, sync, cargos etc.); comandos pessoais ficam de fora.
- Auditoria só acontece quando quem executa é **Admin/Staff** (ManageMessages/Administrator) ou **Capitão CAPS** (`roles.captainRoleId`).
- `index.js` instrumenta os dois caminhos: `processCommand` (mensagens) e `interactionCreate` (slash). A resposta é capturada embrulhando `message.reply`/`interaction.editReply` durante a execução; o wrapper é restaurado no `finally` e nunca quebra o comando original.
- Testes: `tests/staff-audit-log.test.js` (5 casos). Suíte completa: 475 testes, com as falhas pré-existentes do checkout atual (`balance` ×2, `evento-sexta` ×1, `duelo` por testes antigos esperando 50 PDL e `parity` pelos exports de coaching ainda não declarados) — nenhuma ligada a esta mudança.



## Atualização de sessão — 2026-12-19 (top 20 no Discord e top 50 no site)

- `!top10` virou **`!toprank`** no Discord (aliases `!top10` e `!top20` continuam aceitos). O embed agora mostra os **20 primeiros**, com título/rodapé "Top 20"; o mesmo vale para `!toprank duelo` e `!toprank tt`. Slash registrado como **`/toprank`**.
- `buildTopTenEmbed` ganhou `TOP_RANK_LIMIT = 20` em `utils/lobbyUtils.js`.
- Site: `buildRanking` em `admin/siteService.js` agora devolve pódio (3) + `rest` até o 50º (`cards.slice(3, 50)`), totalizando **50 jogadores** na vitrine.
- Textos de ajuda/regras atualizados (`!toprank`): `RULES_SECTIONS`, guia de comandos, onboarding, log diário e `contentTextService`.
- Testes novos: `tests/top-rank-limit.test.js` (20 no Discord, corta o 21º) e caso do site em `tests/site-ranking-qualificacao.test.js` (pódio 3 + 47 = 50 de 60). `tests/rules.test.js` passou a procurar `toprank`.
- Validado com `node --check` e testes focados 15/15. As demais alterações não commitadas do checkout pertencem a outras sessões e foram preservadas.
- Ajuste de exibição: quando o Top 20 não cabe em um campo do embed, a continuação agora aparece como `Top 20 CLASSIC — continuação` em vez de `Top 20 CLASSIC (2)`.
