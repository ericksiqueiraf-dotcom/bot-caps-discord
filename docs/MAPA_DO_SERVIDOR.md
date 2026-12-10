# Mapa do servidor e instalação em outro Discord

O CAPS Arena tem **duas coisas separadas**:

| O quê | Arquivo / comando | Para que serve |
|---|---|---|
| **Padrão portátil** | `server-pattern.json` + `instalador-caps.js` / `setup-servidor.js` / `instalar.js` | Cria/ajusta cargos, categorias, canais e permissões em qualquer Discord |
| **Backup completo** | `backups/server-map-<guild>-<data>.json` | Fotografia fiel do servidor (com IDs, tópicos, limites e permissões) para consulta/restauração manual |
| **Backup do banco** | `database/backup-YYYY-MM-DD.json` | Jogadores, filas, temporada, clube VIP etc. (roda sozinho às 07h) |

## 1. Mapear o servidor atual

Use o token de um bot que esteja no servidor (Administrador é o ideal):

```bash
npm run map:server
```

Por padrão ele:

1. Lê o `GUILD_ID` de `config.site.guildId`.
2. Gera `backups/server-map-<guild>-<data>.json` (backup completo, com IDs).
3. **Não altera** o `server-pattern.json`.

Para conferir sem gravar nada:

```bash
node mapear-servidor.js --dry-run
```

## 2. Atualizar o padrão portátil

```bash
npm run map:server -- --pattern
```

Isso gera o backup completo **e** atualiza `server-pattern.json`:

- remove IDs (o padrão serve para qualquer servidor);
- preserva `configKey`, `aliases`, `open/talk/vip/hidden`, `infoEmbed`, `pinNotices`;
- mantém salas que o bot ainda usa mesmo se estiverem ausentes no Discord no momento (ex.: sala de espera Tier S);
- remove cargos legados que sumiram do Discord e não são usados pelo `config.json` (evita recriar cargo de outro bot);
- resolve o cargo de capitão pelo `config.roles.captainRoleId` ou pelo nome `👑 Capitão CAPS`;
- **não** fixa salas dinâmicas de partida (`Lobby CLASSIC A`, `CLASSIC 1 A`…) no padrão;
- salva o padrão anterior em `backups/server-pattern.bak-<data>.json`.

Para escolher o arquivo de saída do backup completo:

```bash
node mapear-servidor.js --pattern --out backups/meu-mapa.json
```

## 3. Aplicar em outro Discord

1. Convide o bot no servidor novo **com Administrador**.
2. Coloque o token no `.env` da pasta do bot.
3. Rode o instalador:

```bash
npm run instalar
```

O menu tem 5 opções:

| Opção | O que faz |
|---|---|
| `1` Instalar em Discord novo | Aplica o padrão completo (cargos, categorias, canais, permissões) |
| `2` Reaplicar no servidor atual | Restaura/manutenção usando o padrão salvo |
| `3` Backup + atualizar padrão | Gera `backups/server-map-*.json` e reescreve `server-pattern.json` |
| `4` Backup + reaplicar | Fotografa o servidor e depois reaplica o padrão |
| `5` CAPS + LCL | Aplica os dois padrões no mesmo servidor |

Ou direto, sem menu:

```bash
node instalador-caps.js <NOVO_GUILD_ID> --instalar
node instalador-caps.js <GUILD_ID> --backup
node instalador-caps.js <GUILD_ID> --restaurar --dry-run
```

O instalador aplica o `server-pattern.json` de forma **idempotente** (pode rodar de novo sem medo), grava os IDs novos no `config.json` e preserva um backup do config anterior.

A sala de fila do padrão é **`🎮・fila`** (categoria `📊・ARENA`, ligada a `queueStatusChannelId`). Ela é criada/ajustada junto com os demais canais.

### Servidor compartilhado CAPS + LCL

```bash
node instalador-caps.js <NOVO_GUILD_ID> --ambos
# ou
node instalar.js <NOVO_GUILD_ID> ambos
```

Isso usa `organize-official-discord.js` e junta os padrões dos dois bots.

## 4. O que o instalador cobre

- Cargos: Staff, Capitão, Jogador, INFERNAL, MVP, Apoiador, Lendário, Ao Vivo + cargos referenciados no `config.json`.
- Categorias, canais de texto e de voz (com limites de sala).
- Permissões por canal (aberto, só leitura, VIP, oculto para não cadastrados).
- Embeds fixos de regras/onboarding e avisos fixados.
- IDs de canais/cargos gravados no `config.json`.

Os **slash commands** (`/ping`, `/corrigirvitoria`, etc.) não ficam no JSON: o bot registra sozinho no `ready` (`registerSlashCommands`). Basta reiniciar o bot depois do setup.

## 5. Quando usar cada um

- **Mudou o layout e quer versionar:** `npm run map:server -- --pattern` e comite o `server-pattern.json`.
- **Quer só uma fotografia antes de mexer:** `npm run map:server` (backup completo).
- **Vai abrir outro servidor:** rode o mapa no servidor oficial, depois `npm run instalar` no servidor novo (opção 1).
- **Perdeu um canal/cargo:** consulte o `backups/server-map-*.json` para ver nome, ID e permissões originais.
