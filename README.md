# Antigravity Usage — CloudCLI Plugin

**Antigravity Usage** (`antigravity-usage`) is a standalone read-only tab plugin for **CloudCLI Antigravity fork v2.29.1**. It adds a dedicated top-level tab so you can inspect Antigravity account quota limits and recent local session token activity directly, without selecting a conversation or opening the bottom-left Token Usage modal.

## Features

- **Model-Group Quota Cards**: Dynamically renders every model group returned by Antigravity CLI (including `Gemini Models` and `Claude and GPT models`), displaying each group's model scope, collapsible cards, 5-hour rolling window, weekly quota, 4-decimal remaining percentage (`0.0000%`–`100.0000%`, with `<0.0001%` for tiny non-zero balances and `>99.9999%` for near-full balances), exact-ratio progress bar, and live reset countdown.
- **Inactive Quota Windows**: When the CLI marks the 5-hour window inactive during weekly exhaustion, the plugin shows that state and displays each countdown for which the CLI supplies a timestamp.
- **Banked Reset Credits**: Shows the available count by scope when `agy /usage` reports it. An explicit zero and an unreported count have separate display states.
- **Explicit Missing / Error States**: Strictly distinguishes genuine `0.0000%` remaining quota, untouched `100.0000%` buckets whose rolling timer has not started (`agy 1.5.27+` omitted `reset_time` or `<= 1.5.26` epoch-0 placeholder), inactive (`disabled`) windows, missing fields (`数据缺失` / `Unavailable`), invalid numeric values (`数值无效` / `Invalid value`), and query failures (`CLI_NOT_FOUND`, `NOT_LOGGED_IN`, `TIMEOUT`, `EMPTY_QUOTA`, `INVALID_RESPONSE`). Failed refreshes preserve and flag the last valid snapshot rather than zeroing out meters.
- **Recent Session Token Activity Chart**: Summarizes local Antigravity brain transcripts (`transcript.jsonl`, with `token_usage.json` fallback) into a zero-filled 7 / 14 / 30-day daily token bar chart with KPI cards (range total, local lifetime total, peak day, and current streak) and per-day input / cache-read / output breakdown.
- **Theme, Locale & Responsive Layout**: Adapts automatically to CloudCLI's light and dark themes, Chinese (`zh`) and English (`en`) locales, and narrow/mobile screens.
- **Strict Read-Only & Security Boundary**:
  - Uses CloudCLI's authenticated plugin RPC proxy (`/api/plugins/antigravity-usage/rpc/*`). No credentials enter the plugin frontend, logs, or source code.
  - Invokes only the official read-only `agy --output-format json --print /usage` command. Never triggers model inference and never calls quota-reset endpoints or consumes reset credits.
  - Caches quota snapshots for 2 minutes (`120_000 ms`) and coalesces concurrent requests (including rapid manual refreshes) into a single `agy /usage` invocation.
  - Strips `SSH_TTY` / `SSH_CONNECTION` / `SSH_CLIENT` and restores the Linux user D-Bus session socket (`/run/user/<uid>/bus`) when CloudCLI's minimal plugin subprocess environment omits D-Bus variables, ensuring the plugin uses the same logged-in Antigravity keyring account as the fork.

## Architecture Notes

CloudCLI v2.29.1 exposes `PluginAPI = { context, onContextChange, rpc }` to tab plugins and does not provide a supported SDK method for plugin frontends to call JWT-protected host endpoints such as `GET /api/providers/quota?provider=antigravity`. In addition, the host's `api.rpc()` discards response bodies on non-2xx HTTP status codes, and module entries are loaded via `URL.createObjectURL(new Blob(...))`.

Accordingly, this plugin ships:

1. **Zero-import frontend bundle (`dist/index.js`)**: Compiled from `src/index.ts` using `import type` only so it loads cleanly through CloudCLI's Blob URL module loader.
2. **Local read-only RPC backend (`dist/server.js`)**: Listens on `127.0.0.1` (ephemeral port), prints `{ "ready": true, "port": <port> }` on startup, and exposes:
   - `GET /quota` (`?refresh=true` supported) — read-only `agy /usage` query with 2-minute cache, concurrent coalescing, and structured `{ ok, ... }` error envelopes.
   - `GET /activity?days=30` (`1..365`) — read-only numeric token aggregation from local Antigravity brain directories.
   - `GET /health` — liveness check.
   - All non-`GET` methods return `405 Method Not Allowed`.

## Requirements

- CloudCLI Antigravity fork v2.29.1 (or compatible CloudCLI plugin host supporting `type: "module"`, `slot: "tab"`, and `server`).
- Node.js 20+ (verified on Node.js v22.23.4).
- Official Antigravity CLI (`agy`) installed and signed in on the host (verified on `agy 1.5.26`, `1.5.27`, and `1.6.4`).

## Installation (CloudCLI Antigravity Fork)

### Option 1: Install via CloudCLI Settings UI (Recommended)

1. Open CloudCLI Antigravity fork in your browser.
2. Go to **Settings > Plugins**.
3. Paste the repository URL:
   ```text
   https://github.com/DyeDye-diyung/cloudcli-plugin-antigravity-usage
   ```
4. Click **Install**. CloudCLI will clone the repository into its state plugins directory, run `npm install --ignore-scripts --include=dev`, run `npm run build`, and start the plugin server automatically.
5. Open the **Antigravity Usage** tab in the main navigation bar (no project or conversation selection required).

### Option 2: Manual Installation

Clone into your CloudCLI state plugins directory (`~/.cloudcli/plugins`, or `$CLOUDCLI_STATE_DIR/plugins` when using a custom state directory such as a dedicated Antigravity fork deployment):

```bash
PLUGIN_ROOT="${CLOUDCLI_STATE_DIR:-$HOME/.cloudcli}/plugins"
git clone https://github.com/DyeDye-diyung/cloudcli-plugin-antigravity-usage.git \
  "$PLUGIN_ROOT/cloudcli-plugin-antigravity-usage"
cd "$PLUGIN_ROOT/cloudcli-plugin-antigravity-usage"
npm install --ignore-scripts --include=dev
npm run build
```

CloudCLI scans the plugins directory dynamically and starts the plugin server on demand when the tab calls RPC (no core fork restart or code modification required).

## Uninstallation

### Option 1: Uninstall via CloudCLI Settings UI

Open **Settings > Plugins**, locate **Antigravity Usage** (`antigravity-usage`), and click **Uninstall**. CloudCLI stops the plugin subprocess, removes its directory, and clears its entry from `plugins.json`.

### Option 2: Manual Uninstallation

If you installed manually, disable/uninstall from **Settings > Plugins**, or stop the plugin via Settings and remove the directory:

```bash
rm -rf "${CLOUDCLI_STATE_DIR:-$HOME/.cloudcli}/plugins/cloudcli-plugin-antigravity-usage"
```

## Development & Testing

```bash
npm install --ignore-scripts --include=dev
npm test
npm run build
```

The test suite (`npm test`) covers:

- Normal quota payloads (`Gemini Models`, `Claude and GPT models`, 5-hour and weekly buckets, plus arbitrary dynamic groups/windows)
- 4-decimal percentage formatting with half-up rounding, `<0.0001%` tiny non-zero guard, `>99.9999%` near-full guard, and exact-ratio progress bars
- Genuine `0.0000%` remaining quota vs. missing fields, invalid/out-of-range numeric values, and inactive (`disabled`) windows
- Unauthenticated (`NOT_LOGGED_IN`), timeout (`TIMEOUT`), and missing CLI (`CLI_NOT_FOUND`) states
- Rapid concurrent refresh coalescing and 2-minute TTL caching
- Linux D-Bus socket restoration and `SSH_*` environment stripping
- Local `transcript.jsonl` and `token_usage.json` daily token aggregation and streak calculation
- Read-only HTTP routing (`405` on write methods) and zero-runtime-import verification for `dist/index.js`

## Credits & License

Licensed under the [MIT License](LICENSE).

Portions of the CloudCLI tab plugin layout, server bootstrapping pattern, and 30-day token activity chart design are adapted from [cloudcli-plugin-codex-usage](https://github.com/dongwook-chan/cloudcli-plugin-codex-usage) (MIT License, Copyright (c) 2026 Dongwook Chan). Quota card presentation is modeled after the Token Usage modal in [iazrael/cloudcli](https://github.com/iazrael/cloudcli).
