# yndx-telegram

## Installation

Install Node.js 22.12 or later. On Linux, install `unzip` so Puppeteer can unpack Chrome.

```bash
git clone https://github.com/sbmaxx/yndx-telegram.git
cd yndx-telegram
npm i
```

Get token — https://core.telegram.org/bots#how-do-i-create-a-bot, save token to .env file — `BOT_TOKEN="token"`


## Running

Start PM2 with the same Node.js version used to install the bot. To run directly with long polling:

```bash
TELEGRAM_TRANSPORT=polling node index.js
```

Run one polling instance per token. The bot keeps pending updates when it starts.

For a webhook, set `TELEGRAM_TRANSPORT=webhook` and `WEBHOOK_DOMAIN`. The reverse proxy must forward `/yndx-stocks` to the bot on localhost (`PORT`, default 3000). Without an explicit transport, production uses a configured webhook domain and other configurations use polling.
