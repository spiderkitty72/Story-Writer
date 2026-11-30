# Story Writer

A self-hosted, multi-user web app for planning, writing and exporting books. It runs in Docker behind your own reverse proxy and handles its own accounts and security. It works on phones and installs as an app (PWA).

**Status:** AI release. Accounts, security, the installable app, writing, export, backup, sharing, planning tools and AI help are done. See the [spec](https://claude.ai/artifact/3Mw7FsEuCd3JApkZ7uFvdu) for the full plan.

## Writing

- **Books, chapters and scenes.** Each chapter holds one or more scenes; move them up and down or between chapters from the binder, and mark each as idea, draft, revised or final.
- **Markdown editor.** Formatting shows as you type, with a toolbar for bold, italic, headings, quotes, lists, links and scene breaks, plus preview, focus mode, find in scene (Ctrl+F) and word counts per scene, chapter and book.
- **Autosave that survives going offline.** Every keystroke is kept on your device until the server has it. If you write offline, it syncs when you reconnect. If the same scene was changed on another device, you choose which version to keep and the other goes into History.
- **History.** Snapshots about every 10 minutes while you write and before big changes; preview and restore any of them.
- **Book-wide find and replace** with match case, whole words and regular expressions, a preview of every match, and one-click undo.
- **Export to Markdown** as one file or one file per chapter (zipped), with optional title page, contents, scene headings and synopses.
- **Backup and restore.** Download a .zip of the whole book (scenes as .md, everything else as JSON) and import it on any Story Writer server.
- **Sharing.** The owner can add other users as editors or viewers. Books are private otherwise, including from admins.

## Planning

Open **Plan** in any book.

- **Codex.** Sheets for characters, locations, items, factions, cultures, magic or tech systems and lore, each with a picture, aliases, a summary and fields you can change, plus your own entry types. Characters include an interview questionnaire. Link entries to each other ("sister of", "lives in").
- **Writing and planning are linked both ways.** Type `[[` while writing to link a codex entry (it autocompletes). Hover a link for a summary card. Right-click any entry's name, linked or not, to open its sheet, show it beside the text, or turn it into a link; on a phone, tap a link. Select a name and press the add-to-codex button to create an entry from it. Each sheet lists every scene it appears in, and clicking one opens the scene at that spot. Links are removed from Markdown exports.
- **Structure.** Ten planning methods: Save the Cat, Three-Act Structure, Hero's Journey, Seven-Point, Story Circle, Fichtean Curve, Kishōtenketsu, Freytag's Pyramid, the Snowflake Method, and Scene and Sequel, plus custom beat lists. Use several at once and view two side by side. Link beats to the scenes that deliver them; a bar shows where each beat should land against where its scenes really fall.
- **Scene details while writing.** The side panel shows the point-of-view character, who is in the scene, the beats it delivers, attached notes and Scene and Sequel fields, each a click away from its planning page.
- **Timeline.** A grid of plotlines by chapters with cards you drag between cells, and a list sorted by story date.
- **Corkboard.** Every scene as an index card; drag to reorder or move between chapters.
- **Notes** for research, with tags, `[[links]]` and attachments to scenes.
- **Find** can also search the codex, notes, beats and timeline.
- Backups include all of this, pictures too.

## AI

Bring your own model. Nothing is sent anywhere until you press Run, and no AI reply changes your book until you press a button to use it.

- **Your own providers.** Add Ollama, OpenAI, Gemini, Anthropic or any OpenAI-compatible server (LM Studio, vLLM, OpenRouter and so on) under **Settings → AI providers**. Keys are encrypted on the server and never sent back to the browser. Pick a default model for writing and one for background reading.
- **Beside the editor.** Press **AI** while writing: rewrite, expand, shorten, change tone, fix grammar or make the selected text more vivid; continue the scene, draft from beats, summarize, critique, check continuity or suggest what comes next; summarize or critique a chapter. Replies stream in; you can Replace, Insert, use a summary as the synopsis, copy, or save it as a note.
- **See exactly what is sent.** **Preview prompt** shows the full text, the provider and a token estimate, and what was shortened to fit the model.
- **Knowledge tree.** Under the book's **AI** tab, the AI reads each scene once, summarizes it and notes who and what appears, then rolls that up into chapter and book summaries. Only changed scenes are read again. Runs in the background with progress and cancel; you can edit any summary.
- **Codex suggestions.** Characters, places and things the AI finds that aren't in the codex yet, or new facts about ones that are. Accept or dismiss each.
- **Ask the book** about plot holes, character arcs or anything else, with the knowledge tree as background. Export a **context pack** (.md or JSON) to use with any other AI tool.
- **Planning help.** Fill a codex sheet from the prose, answer a character interview in their voice, or convert a plan from one method to another (for example Three-Act to Save the Cat) as a new plan you review first.
- **Your own prompts** with `{{placeholders}}` such as `{{selection}}`, `{{scene}}`, `{{before}}`, `{{chapter}}`, `{{outline}}`, `{{characters}}` and `{{knowledge}}`.
- AI summaries are included in backups.

## Accounts and security

- **Admin-created accounts.** There is no public sign-up. The first account is made at setup and becomes the admin; the admin creates everyone else with a temporary password that must be changed at first sign-in.
- **Security for the open internet.** Argon2id password hashing, server-side sessions in secure HttpOnly cookies, CSRF protection, per-IP rate limits and per-account lockout on sign-in, strict security headers (CSP, HSTS, frame blocking), and an audit log.
- **Two-factor sign-in.** TOTP authenticator apps plus one-time recovery codes. Admins can require it for everyone.
- **Admin page.** Create users, reset passwords, remove 2FA, disable, unlock or delete accounts, sign users out everywhere, and see recent activity.
- **Light and dark themes** that follow your device by default, with a per-user override.
- **Mobile and PWA.** Responsive layout with bottom navigation on phones, installable to the home screen.

## Running it

You need Docker with the Compose plugin and a reverse proxy that terminates HTTPS (Caddy, Nginx, Traefik, Nginx Proxy Manager, etc.).

```bash
git clone https://github.com/spiderkitty72/Story-Writer.git story-writer
cd story-writer
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD and APP_SECRET (openssl rand -base64 48), PUBLIC_URL, TRUST_PROXY
docker compose up -d --build
docker compose logs app   # copy the setup token printed here
```

Then open your `PUBLIC_URL`, paste the setup token, and create the admin account. The token only works while no accounts exist.

### Reverse proxy

Point your proxy at `http://127.0.0.1:3000` (or `APP_PORT`). The Compose file binds the app to localhost only, so it is not reachable except through the proxy. If your proxy runs on a different machine, change the port mapping to `"3000:3000"` and firewall it.

Set `TRUST_PROXY=1` (one proxy hop) so rate limiting and the audit log see real client IPs. Example Caddyfile:

```
write.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

### Important settings

| Variable | What it does |
| --- | --- |
| `APP_SECRET` | Encrypts 2FA secrets and AI keys. 32+ random characters. **Back it up and never change it.** |
| `POSTGRES_PASSWORD` | Password for the bundled database. |
| `PUBLIC_URL` | The HTTPS address users visit. Used for origin checks and to decide on secure cookies. |
| `TRUST_PROXY` | `1` for one reverse proxy, `false` for none, or a comma list of proxy IPs. |
| `SETUP_TOKEN` | Optional fixed first-run token instead of the random one in the logs. |
| `AI_ALLOWED_HOSTS` | Comma list of extra AI servers users may connect to, such as `ollama:11434` or `*.example.com`. OpenAI, Gemini and Anthropic are always allowed. Admins can add more on the Admin page. Anything else is refused, so the server can't be used to reach your private network. |
| `AI_RUNS_PER_MINUTE` | AI runs each user may start per minute (default 30). |
| `AI_MIN_INTERVAL_MS` | Optional pause between background AI calls, to go easy on a small local server. |

### Upgrading and backups

`git pull && docker compose up -d --build`. Database migrations run automatically on start.

Your data lives in the `db-data` Docker volume. Back it up with:

```bash
docker compose exec db pg_dump -U storywriter storywriter > story-writer-$(date +%F).sql
```

Each book can also be downloaded as a zip backup from its Book page and restored from the Library.

### Locked out?

If the only admin loses their 2FA device and recovery codes, reset it from the database:

```bash
docker compose exec db psql -U storywriter -c "update users set totp_enabled=false, totp_secret_enc=null where username='YOUR_NAME';"
```

## Development

Requires Node 22+ and a local Postgres.

```bash
npm install
createdb storywriter && createdb storywriter_test
cd server && DATABASE_URL=postgres://localhost/storywriter APP_SECRET=dev-secret-at-least-32-characters-long COOKIE_SECURE=false npm run dev
cd web && npm run dev     # http://localhost:5173, proxies /api to :3000
npm test                  # server tests (uses TEST_DATABASE_URL or storywriter_test)
```

After changing `server/src/db/schema.ts`, run `npm run db:generate` to create a migration.

Layout: `server/` is the Fastify API (TypeScript, Drizzle ORM, Postgres). `web/` is the React app (Vite, Tailwind, vite-plugin-pwa). In production the server serves the built web app on one port.
