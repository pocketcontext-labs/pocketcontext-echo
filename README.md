# PocketContext Echo

Personal passive WhatsApp Web memory archive, full-text FTS5 search, official `.txt` chat export importer, and remote MCP server — packaged as a single binary + Drop guest + 100% passive Chrome MV3 extension.

## Key Features

- **Passive Chrome Extension + Opt-In Read-Only Autopilot (`extension/`):** Strictly passive read-only DOM observation on `https://web.whatsapp.com` by default, plus optional manual read-only Autopilot (normal chats, Archived folder, or current chat; skip-unchanged tracking; older-history & inline photo preview loading; avatar & Group/Contact Info scraping; unread-chat protection & QR/session circuit breakers).
- **One-Click WhatsApp Priority Refresh Backlog:** Every Echo resource (`chat`, `members`, `contact`, `message`) exposes a `whatsapp_url` and `/#/open-wa/<type>/<id>` link that queues a strictly PII-free priority refresh job in Echo (`refresh.queue`) and opens WhatsApp Web so the extension immediately pulls fresh messages, media previews, and metadata on load.
- **WhatsApp-Style Reader & Group Members Directory:** Split master-detail chat reader matching WhatsApp order (including Archived filter, avatars, inline media previews, call cards, neutral mirror message counts, auto-scroll to newest, full hash deep-links with Back/Forward and animated `?msg=<id>` highlight, and a dedicated `#/chats/<id>/members` directory).
- **Official WhatsApp `.txt` Chat Export Backfill:** Upload exported iOS or Android `.txt` files directly in **Chat Export** (or via CLI / MCP). Chats merge cleanly across DOM capture and `.txt` export without splitting, and messages deduplicate across sources.
- **Instant Full-Text Search (FTS5) & Read-Only SQL:** Search across `messages`, `chats`, and `contacts` in the web UI, CLI, or remote MCP.
- **Remote MCP Server (`/mcp`):** Exposes `echo_read`, `echo_write`, `echo_search`, `echo_schema`, and `echo_query` over OAuth 2.1 + PKCE.
- **Write-Only Ingest Tokens (`echo_ing_*`):** Revocable tokens scoped strictly to `GET/HEAD /api/ingest/ping`, `POST /api/ingest/batch`, and PII-free `GET/HEAD /api/ingest/enrichment-queue`, stored only as SHA-256 hashes and scrubbed from portable backups.
- **Single Binary & PocketContext Drop Guest:** Runs locally (`pocketcontext-echo init && pocketcontext-echo open`) or deploys to PocketContext Drop (`drop/build.sh`, `1×` 256 MiB tier).

## Quick Start (Local)

```sh
# 1. Install UI & extension dependencies and generate icons
(cd ui && pnpm install && node scripts/icons.mjs)
(cd extension && pnpm install)

# 2. Build UI, extension, and Go binary
VITE_DROP_WORKSPACE=1 make ui
make ext
make build

# 3. Initialize a local Echo archive and open the web reader
./bin/pocketcontext-echo init --db ./my-echo/echo.db
./bin/pocketcontext-echo open --db ./my-echo/echo.db
```

## Loading the Chrome Extension

1. Run `make ext` to build `extension/dist/`.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** -> select `extension/dist/`.
3. In PocketContext Echo, open **Chrome & MCP**, generate a write-only `echo_ing_*` token, and paste your Server URL + token into the extension popup.
4. Click **Test connection**, then browse `https://web.whatsapp.com` normally.

## License

See [LICENSE](LICENSE).
