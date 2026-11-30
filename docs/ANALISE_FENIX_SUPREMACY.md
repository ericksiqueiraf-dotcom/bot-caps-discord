# Análise — fenixsupremacy.com.br → adaptação para o CAPS ARENA

> Levantamento feito em 2026-11-29 a partir do HTML renderizado, das páginas
> `/liga/partida/0062` e dos chunks de CSS. Serve de referência para criar a
> versão CAPS do site/painel. Nada aqui foi copiado do site: é um estudo de
> estrutura, posicionamento, identidade e dados.

---

## 1. O que o site é

Site público de um **inhouse de League of Legends** (5v5, "Temporada 2027").
O funil é: Discord → fila → bot monta os times → draft no site → resultado,
MVP e ranking. O site existe para **provar atividade** (partida ao vivo,
números, últimas partidas) e **converter visitante em membro do Discord**.

Não é um painel de administração: é vitrine + placar público.

### Estrutura de páginas

| Rota | Papel |
|---|---|
| `/` | Landing completa (hero, ao vivo, contadores, ranking, meta, resultados, como funciona, CTA) |
| `/liga/partida/<id>` | Ficha da partida: resultado, MVP com votos, duelos por rota, tabela de stats, bans e picks |
| `/app/baixar` | Download do app desktop (Windows) |
| `/app`, `/ranking`, `/partidas`, `/meta`, `/regras` | Redirecionam para o painel logado (Discord OAuth) |
| `/liga` | Cai na home (lista de partidas vem por âncora `#partidas`) |

---

## 2. Seção por seção (ordem e posicionamento)

### 2.1 Navbar (fixa no topo, sobre o hero)
- Esquerda: logo (`/icon.png`, 36–40px) + wordmark "FÊNIX SUPREMACY" (Oswald,
  extrabold, tracking largo, uppercase) + subtítulo "INHOUSE" em dourado.
- Centro (só ≥ xl): `Ao vivo · Classificação · Meta · Partidas · Como funciona`
  (âncoras na mesma página).
- Direita: botão "Baixar o app" com ícone de download.

### 2.2 Hero (100svh, full-bleed)
- Fundo: 6 splash arts em crossfade (Karthus, Viktor, Kassadin, Yuumi, Lulu,
  Nami) + vídeo `heroi.mp4` por cima + véu escuro + "luz" dourada + grão.
- Duas barras horizontais animadas (topo/base) tipo scanline.
- Conteúdo centralizado: eyebrow "Fênix Supremacy apresenta" → wordmark gigante
  "INHOUSE" entre duas linhas → "League of Legends / 5v5 / Temporada 2027"
  (as barras "/" em dourado) → subtítulo de uma linha → 3 CTAs
  (Discord verde, Baixar app, "Ver classificação" fantasma).
- Entradas em cascata (`animation-delay` de 0,6s a 1,9s).

### 2.3 Letreiro "AO VIVO NO SERVIDOR" (marquee)
Faixa horizontal com loop infinito de fatos: partidas jogadas, jogadores no
ranking, líder + pontos, campeão mais jogado, últimos resultados (#0062…),
membros no Discord.

### 2.4 Partida ao vivo (âncora `#ao-vivo`)
Card largo com splash do campeão de fundo (CommunityDragon, centralizado):
- Cabeçalho: badge pulsante "● Ao vivo", "Partida #0064", "Draft em andamento · 28 min".
- Grid `1fr auto 1fr`: **Time azul** (5 linhas: avatar Discord 40px com anel
  azul, nick, rota) × **VS / MD1** × **Time vermelho** (espelhado).
- Cores dos times: azul `#4d8dff`, vermelho `#ff4d5e`.

### 2.5 Contadores (4 colunas)
`Partidas jogadas` (38, "+18 na semana") · `Jogadores no ranking` (51, "líder com
585 pts") · `Membros no Discord` (393, "134 online agora") · `Drafts no site`
(20, "picks e bans igual ao LOL"). Números grandes, rótulo pequeno em caixa alta.

### 2.6 Classificação (`#classificacao`, seção "01 Ranking")
- Cabeçalho de seção: número "01" + "RANKING" + linha em gradiente + título
  "Classificação" + subtítulo ("Vitória sobe, derrota desce, MVP ganha bônus").
- **Pódio 1-2-3** (grid de 3, o #1 no centro e maior): card com splash de
  campeão no topo, véu, faixa "#1" e título ("Líder", "Vice-líder", "3º lugar"),
  avatar 84–96px com anel na cor da posição, nick, ícone+nome do elo, 3 caixas
  (Pontos / Winrate / V-D) e "N vezes MVP".
  Cores: ouro `#e9c46a`, prata `#cfd6df`, bronze `#d08a58`.
- **Linhas 4–10**: fundo com splash do campeão + véu; posição ("04"), avatar
  48px, nick, "N partidas · N MVP", elo com ícone, bloco de winrate (número
  grande + barra + "5V · 1D") e pontos à direita.
- Cor da barra de winrate: verde `#4ade80` (alto), ouro `#e9c46a` (médio),
  rosa `#fb7185` (baixo).
- "Sem elo" é um estado válido (jogador sem ranked).

### 2.7 Meta do servidor (`#meta`, "02 Meta do servidor")
Título "Os mais jogados". 6 cards em fita horizontal: arte de loading do
campeão, "#1", nome, winrate grande + barra, pílulas "12 jogos" e "60% pick".
Borda/realce colorido conforme o winrate.

### 2.8 Últimas partidas (`#partidas`, "03 Resultados")
5 cards de partida. Cada um: splash de campeão de fundo, "PARTIDA #0062",
"Vitória do vermelho" (cor do lado), data, MVP (avatar + nome), colunas
Azul/Vermelho com 5 picks (splash + campeão + jogador), "VS MD1" e link
"Ver partida →".

### 2.9 Como funciona (`#como-funciona`, "04 Como funciona")
4 capítulos em cards com splash (Ahri, Garen, Thresh, Jinx), numerados
"01 Capítulo 01":
1. **A fila** — escolhe a rota no Discord, pode chamar duo.
2. **Os times** — com 10 na fila o bot divide pelo nível e cria as calls.
3. **O draft** — bans/picks no site, com tempo, sons e troca, igual ao cliente.
4. **A glória** — votação do vencedor, MVP e pontos no ranking.

### 2.10 CTA final + rodapé
"Todo dia tem jogo / Chama o duo e entra na fila" + botão Discord.
Rodapé: logo + "© 2026 Fênix Supremacy".

### 2.11 Ficha da partida (`/liga/partida/0062`)
- Hero com splash do MVP; navegação anterior/"Últimas partidas".
- Cabeçalho: "PARTIDA #0062", "Vitória do vermelho", "Encerrada · MD1 ·
  29 de nov, 20:32 · 38 min de jogo".
- Card do MVP: avatar, "MVP da partida", nick, "Illaoi · 4 votos".
- Dois times (5 picks cada) com "VS MD1".
- **Tabela de jogadores** por lado: Campeão+avatar+nick, Elo (ícone + nome +
  link op.gg com rank real no title), K/D/A, CS, Dano, Ouro, Visão, Pontos
  (+45 vencedor / -30 perdedor). Stats ficam "—" quando ninguém usou o app
  (dados vêm do cliente via LCU).
- **Draft**: bans (5 por lado, ícones quadrados) e picks (splash + nome +
  jogador) por lado.

---

## 3. Identidade visual (design system)

| Token | Valor / uso |
|---|---|
| Fundo | quase preto (`#0a0a12`–`#111`), seções alternando com "seção escura" |
| Ouro (marca) | `#d8b66e` (theme-color), `#e9c46a` (destaque), `#C9A227` (referência antiga) |
| Texto | branco puro em títulos; creme `#f0e6d2`; branco a 40–70% no corpo |
| Azul / Vermelho | `#4d8dff` / `#ff4d5e` (times) |
| Pódio | ouro `#e9c46a`, prata `#cfd6df`, bronze `#d08a58` |
| Winrate | verde `#4ade80`, ouro `#e9c46a`, rosa `#fb7185` |
| Títulos | **Oswald** (condensada, uppercase, tracking 0.05–0.4em) |
| Corpo | **Geist** / Geist Mono (números tabulares) |
| Layout | `max-w-7xl` (1280px), padding lateral 20px, grids de 2/3/4 colunas |
| Ritmo | seções com eyebrow numerado + título + subtítulo + respiro grande |
| Movimento | `surgir`, `deslizar-cima`, `pulso-suave`; delays em cascata; respeita `prefers-reduced-motion` |
| Imagens | splash/loading de campeão (ddragon + CommunityDragon), badges de elo `/elos/*.png`, avatar Discord `?size=128`, vídeo de fundo, OG 1200×630 |

**Padrões de composição que valem copiar:**
- card com arte de fundo + véu escuro em gradiente (legibilidade sem perder cor);
- avatar com anel colorido por contexto (time, posição, elo);
- número grande + rótulo minúsculo em caixa alta (dados escaneáveis);
- barra de winrate como micrográfico;
- seção numerada ("01 Ranking") para dar ritmo de revista.

---

## 4. Modelo de dados que o site revela

```
partida
  id (#0062), modo (MD1), vencedor (azul|vermelho), status (ao vivo|encerrada)
  inicio, duracaoMin, data
  times: { azul: [5], vermelho: [5] }
    jogador: discordId, nick, avatarURL, rota, campeao, pontosDelta, isMVP
  bans: { azul: [5], vermelho: [5] }
  mvp: { discordId, campeao, votos }
  stats opcionais por jogador: kda, cs, dano, ouro, visao

ranking (por temporada)
  jogador: pontos, vitorias, derrotas, winrate, mvps, partidas, elo

meta
  campeao: jogos, winrate, pickRate

contadores
  partidas, jogadores, membrosDiscord/online, drafts
```

---

## 5. O que o CAPS ARENA já tem (e onde encaixa)

| Elemento do site | Fonte no bot | Situação |
|---|---|---|
| Partida ao vivo | `currentMatch` + filas/lobbies | ✅ existe (sem campeões) |
| Ranking / pódio | `domain/ranking/playerStats` + `rankingViews` (classic, tiers, infernal, duelo, tt3x3) | ✅ existe |
| V-D / winrate / pontos | `customWins/customLosses/customScore` | ✅ existe |
| MVP | votação pós-partida + cargo `⭐ MVP` | ✅ existe |
| Elo + ícone | `baseMmr` / `rankRoleIds` | ✅ existe (faltam badges) |
| Últimas partidas | `seasonHistory` / `recentVictories` | ✅ existe |
| Contadores | `playerStats` + `seasonMeta` + guild | ✅ dá para calcular |
| Duelos | `systemMeta.duelos` | ✅ existe (ranking próprio) |
| **Meta de campeões** | — | ❌ o bot não registra pick/ban |
| **Draft (bans/picks)** | — | ❌ não existe no fluxo |
| **Stats K/D/A, CS, dano** | — | ❌ depende de app/LCU |
| Duo na fila | — | ❌ não existe |
| App desktop | — | ❌ não existe |

---

## 6. Adaptação proposta (CAPS, não cópia)

### O que manter
Hero cinematográfico, letreiro de fatos, card de partida ao vivo, contadores,
pódio + tabela do ranking, últimas partidas com MVP, "como funciona", CTA
Discord. É exatamente o que o bot já produz.

### O que trocar
| Fênix | CAPS |
|---|---|
| "Inhouse · Temporada 2027" | "CAPS ARENA · Temporada Oficial #N" (lê `seasonMeta`) |
| "Baixar o app" | "Entrar no Discord" / "Painel" / "!entrar" |
| Meta de campeões | **Ranking de destaques**: TOP 1 INFERNAL, líder de streak, TOP Voz, TOP Convites (dados que já existem) |
| Draft/bans | Fase 2: registrar picks no `!vitoria` (opcional) e aí sim montar o "meta" |
| Duo | Remover |
| Stats K/D/A | Fase 2 (Riot API match-v5) |
| Elo badges `/elos/*.png` | Reaproveitar os mesmos ícones (Ferro→Desafiante) |

### Duas formas de entregar

**A) Página pública no painel admin (Express + EJS) — recomendado**
- Nova rota `/site` (ou app separado) lendo `services/dataService` + `domain/ranking`.
- Zero dependência nova; reaproveita o `admin/app.js` (já tem Express/EJS/static).
- Assets locais em `admin/public/` (logo, elo badges, banner) + splash via CDN.
- Deploy junto com o painel que já roda na porta 3030.
- Esforço: 1 view + 1 service de view-model + CSS.

**B) Embeds e painéis no Discord**
- Ranking em pódio (3 embeds ou imagem gerada com `@napi-rs/canvas`, que já é dependência).
- Card de partida ao vivo, resultado com splash do campeão e MVP.
- Não precisa de hospedagem; limite é o formato do Discord (sem CSS/arte livre).

**C) Ambos** — site primeiro (vitrine), embeds depois (dentro do servidor).

---

## 7. Pendências de decisão

1. Página pública (A), embeds (B) ou os dois (C)?
2. Nome/identidade: "CAPS ARENA" com ouro + preto (o banner atual já é dourado).
3. Meta de campeões: começar com "destaques" (sem pick/ban) ou já instrumentar o draft?
4. Onde publicar: mesma porta do admin (`:3030/site`) ou app separado (`:3033`)?

---

## 8. Implementação — opção A (feita em 2026-11-29)

Decisão do dono: **A agora, C quando solicitado** (site primeiro, embeds depois).

### Arquivos

| Arquivo | Papel |
|---|---|
| `admin/siteService.js` | Monta o view-model a partir de `dataService` + `domain/ranking` (ranking, ao vivo, contadores, destaques, últimas partidas) |
| `admin/views/site.ejs` | Landing pública (hero, ticker, ao vivo/fila, contadores, pódio + top 10, destaques, resultados, como funciona, CTA) |
| `admin/public/site.css` | Design system próprio (preto + ouro, Oswald + Inter, responsivo, `prefers-reduced-motion`) |
| `admin/app.js` | Rota `GET /site` + estático `GET /assets/caps/*` (serve `IMAGENS/`) |
| `config.json` | Bloco novo `site` (nome, tagline, `inviteUrl`, logo, banner) |

### O que a página mostra (com dados reais)

- **Ao vivo:** `currentMatch` ativo (times + elo somado) ou estado de fila com `queue.lobbies`.
- **Contadores:** cadastrados, no ranking Classic, MVPs distribuídos (`mvpCount`) e duelos concluídos (`systemMeta.duelos`).
- **Ranking:** `getRankedPlayersByMode(CLASSIC)` — pódio 1-3 + linhas 4-10, com elo derivado de `baseMmr`, V-D, winrate e MVPs.
- **Destaques (no lugar do "Meta de campeões"):** mais INFERNAL, maior sequência, mais MVPs, mais jogos.
- **Últimas partidas:** `systemMeta.recentVictories` (até 5) com os dois times e o vencedor.
- **Como funciona:** cadastro → fila → times → glória (fluxo real do bot).

### Como usar

1. Suba o painel: `npm run admin:start` (porta `ADMIN_PORT`, padrão 3030).
2. Abra `http://localhost:3030/site`.
3. Para o botão "Entrar no Discord", preencha `site.inviteUrl` no `config.json`.
4. Logo/banner são lidos de `IMAGENS/` via `/assets/caps/` (sem duplicar arquivos).

### Limitações conscientes

- Sem pick/ban, campeões e K/D/A (o bot não registra) — por isso não há "meta de campeões" nem arte de campeão.
- Avatares são iniciais coloridas (o painel não tem cliente Discord para buscar avatar).
- A página é read-only e não exige login; o restante do admin continua como estava.

### Próximo passo (opção C)

- Embeds/painéis no Discord reaproveitando o mesmo view-model (ranking em pódio, card ao vivo, resultado com MVP).

