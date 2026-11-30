# Site público para os jogadores

Página read-only com ranking, partida/fila ao vivo, destaques e últimas partidas,
no visual do inhouse. Fica separada do painel administrativo.

## Arquitetura

| Arquivo | Papel |
|---|---|
| `publicSite.js` | App Express público: serve a página em `/`, assets e `/health` |
| `admin/siteService.js` | Monta o view-model a partir do MongoDB (mesmo usado pelo bot) |
| `admin/views/site.ejs` + `admin/public/site.css` | Página e estilo |
| `admin/app.js` | Painel privado; também expõe `/site` para uso local |

O app público **não tem rotas de escrita**. Qualquer `POST`/`PUT`/`DELETE`
retorna 404. Ele lê o mesmo banco do bot, então lobby/partida criados no
Discord aparecem sozinhos na página — não precisa republicar nada.

## Rodar local

```powershell
npm run site:start
# http://localhost:3040
```

Porta alternativa: `$env:PORT='3041'; npm run site:start`.

## Compartilhar rápido (teste com os jogadores)

Cloudflare Tunnel, sem conta e sem deploy:

```powershell
winget install --id Cloudflare.cloudflared
cloudflared tunnel --url http://localhost:3040
```

Ele imprime uma URL tipo `https://algo-aleatorio.trycloudflare.com` — mande
essa URL no Discord.

- Funciona só enquanto o seu PC e o túnel estiverem ligados.
- A URL muda a cada execução (é um túnel temporário).
- **Nunca** aponte o túnel para a porta `3030` (painel): ele não tem login hoje.

## Publicar de verdade (Railway)

1. No Railway, crie um **serviço novo** no mesmo projeto, apontando para este repositório.
2. Em *Settings → Deploy*, defina o start command:

   ```
   npm run site:start
   ```

3. Em *Variables*, configure as mesmas do bot:
   - `MONGODB_URI`
   - `MONGODB_DB` (ex.: `caps-bot`)
4. Faça o deploy. O Railway injeta `PORT` automaticamente.
5. Opcional: *Settings → Networking → Custom Domain* (ex.: `site.seudominio.com`).
6. Healthcheck (se quiser configurar): caminho `/health`.

Depois de publicado, a página fica disponível na raiz do domínio
(`https://seu-site.up.railway.app/`), com o link da Twitch nos cards de
partida/fila e no CTA.

## Configuração (`config.json`)

```json
"site": {
  "name": "CAPS ARENA",
  "tagline": "Custom 5x5 todo dia",
  "inviteUrl": "https://discord.gg/capsarena",
  "twitchUrl": "https://www.twitch.tv/capsarenatv",
  "logoImage": "IMAGENS/Logo dourado CAPS ARENA LOL SEM FUNDO.png",
  "heroImage": "IMAGENS/banner caps arena.png"
}
```

- `inviteUrl`: botão "Entrar no Discord".
- `twitchUrl`: botão "Assistir ao vivo" no card da partida, "Acompanhar na
  Twitch" na fila e no CTA final. Deixe `""` para esconder.
- Logo e banner são servidos de `IMAGENS/` via `/assets/caps/...`.

## Próximo passo no Discord

Com a URL pública em mãos, criar o comando `!site` que responde com o link
(e um embed com o visual da arena). O comando fica no bot principal.
