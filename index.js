const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { Bot, InputFile } = require('node-telegram-bot-api');
const { createWebhookServer, run } = require('node-telegram-bot-api/node');
const puppeteer = require('puppeteer');

function getCardUrl() {
    const url = new URL('https://sbmaxx.github.io/yndx/');
    url.searchParams.set('r', String(Math.random()));
    url.searchParams.set('order', 'ydex,usd');
    return url.href;
}

let browserReady;

function getBrowser() {
    if (!browserReady) {
        // The deployed bot runs as root. Other users can keep Chromium's sandbox.
        const args = process.getuid?.() === 0 ? ['--no-sandbox', '--disable-setuid-sandbox'] : [];
        browserReady = puppeteer.launch({ args }).then(browser => {
            browser.once('disconnected', () => { browserReady = undefined; });
            return browser;
        }).catch(error => {
            browserReady = undefined;
            throw error;
        });
    }
    return browserReady;
}

async function getImage(url) {
    const browser = await getBrowser();
    const page = await browser.newPage();
    try {
        await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('body.loaded, body.load-error');
        if (!await page.$('body.loaded .container .row .price')) {
            throw new Error('No quotes rendered');
        }
        await page.evaluate(async () => {
            await document.fonts.ready;
            await Promise.all(document.body.getAnimations().map(animation => animation.finished));
        });
        return await page.screenshot({ type: 'png' });
    } finally {
        await page.close();
    }
}

function logError(action, error) {
    // Telegram request URLs may contain the bot token.
    console.error(action, error?.errorCode ?? error?.cause?.code ?? error?.code ?? error?.name ?? 'Unknown error');
}

function createBot(token, options, renderImage = getImage) {
    const bot = new Bot(token, options);
    bot.command('img', async ctx => {
        if (!ctx.message?.from) return;
        let image;
        try {
            image = await renderImage(getCardUrl());
        } catch (error) {
            logError('Card render failed /img', error);
            return ctx.reply('Не удалось получить карточку с котировками. Попробуйте ещё раз чуть позже.');
        }
        await ctx.api.sendPhoto({
            chat_id: ctx.chatId,
            message_thread_id: ctx.message.is_topic_message ? ctx.message.message_thread_id : undefined,
            photo: new InputFile(image, { filename: 'img.png', contentType: 'image/png' }),
        });
        console.info('Telegram sent /img');
    });
    bot.catch(error => logError('Telegram command failed', error));
    return bot;
}

async function serveWebhook(bot, domain) {
    if (!domain) throw new Error('WEBHOOK_DOMAIN is required');
    const path = '/yndx-stocks';
    const url = new URL(path, domain.includes('://') ? domain : 'https://' + domain);
    const secretToken = randomBytes(32).toString('hex');
    const server = createWebhookServer(bot, { path, secretToken });
    server.listen(Number(process.env.PORT) || 3000, 'localhost');
    await once(server, 'listening');
    const closed = once(server, 'close');
    const stop = () => server.close();
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    try {
        await bot.api.setWebhook({ url: url.href, secret_token: secretToken });
        console.info('Telegram webhook @' + bot.botInfo.username);
        await closed;
    } finally {
        process.removeListener('SIGTERM', stop);
        process.removeListener('SIGINT', stop);
        if (server.listening) {
            stop();
            await closed;
        }
    }
}

async function main() {
    require('dotenv').config();
    if (!process.env.BOT_TOKEN) throw new Error('BOT_TOKEN is required');
    const domain = process.env.WEBHOOK_DOMAIN;
    const transport = process.env.TELEGRAM_TRANSPORT ??
        (process.env.NODE_ENV === 'production' && domain ? 'webhook' : 'polling');
    const bot = createBot(process.env.BOT_TOKEN);
    try {
        await bot.init();
        if (transport === 'webhook') {
            await serveWebhook(bot, domain);
        } else if (transport === 'polling') {
            await bot.api.deleteWebhook({ drop_pending_updates: false });
            console.info('Telegram polling @' + bot.botInfo.username);
            await run(bot, { timeout: 50, onError: error => logError('Telegram polling retry', error) });
        } else {
            throw new Error('Invalid TELEGRAM_TRANSPORT');
        }
    } finally {
        if (browserReady) await (await browserReady).close();
    }
}

if (require.main === module) {
    main().catch(error => {
        logError('Telegram stopped', error);
        setTimeout(() => process.exit(1), 5000);
    });
}

module.exports = { createBot, getCardUrl };
