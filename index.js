const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { Bot, InputFile } = require('node-telegram-bot-api');
const { createWebhookServer, run } = require('node-telegram-bot-api/node');
const puppeteer = require('puppeteer');
const jokes = require('./jokes.json');
const users = require('./users');

const clubs = {
    ydex: true,
    nbis: [users.vadimP, users.mfurzikov, users.sbmaxx, users.xxxxxx, users.igorS, users.vitaly, users.ternos],
    moex: true,
    oil: true,
    usd: true,
    eur: true,
    cny: [users.vitaly, users.mfurzikov, users.igorS, users.nikitaP],
    thb: [users.nazarkin],
    kzt: [users.nazarkin],
    rsd: [users.luckjanov],
    sbux: [users.bstrukov],
};

function getOrderForUserId(userId) {
    if (userId === users.vitaly) {
        return ['ydex', 'nbis', 'moex', 'oil', 'eur', 'usd', 'cny'];
    }
    return Object.keys(clubs).filter(ticker => clubs[ticker] === true || clubs[ticker].includes(userId));
}

function getCardUrl(user, command) {
    const url = new URL('https://sbmaxx.github.io/yndx/');
    url.searchParams.set('r', String(Math.random()));
    if (user.is_premium) url.searchParams.set('premium', '1');
    if (command === 'img') {
        url.searchParams.set('order', 'ydex,usd');
        return url.href;
    }
    if (user.id === users.xxxxxx) url.searchParams.set('percents', '1');
    if (user.id === users.ternos) url.searchParams.set('typo', '1');
    if (command === 'bee') url.searchParams.set('bee', '1');
    url.searchParams.set('order', getOrderForUserId(user.id).join(','));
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

function formatQuotes(quotes, userId) {
    const byTicker = new Map();
    for (const quote of quotes) {
        if (typeof quote?.ticker === 'string') byTicker.set(quote.ticker.toLowerCase(), quote);
    }
    const rows = [];
    for (const ticker of getOrderForUserId(userId)) {
        const quote = byTicker.get(ticker);
        const price = quote?.regularMarketPrice ?? quote?.marketPrice;
        if (!Number.isFinite(price)) continue;

        const percent = quote.regularMarketChangePercent;
        let change = '—';
        if (Number.isFinite(percent)) {
            const rounded = percent.toFixed(2);
            change = (Number(rounded) > 0 ? '+' : '') + rounded.replace('-', '−') + '%';
        }
        rows.push(`| ${ticker.toUpperCase().padEnd(6)} | ${price.toFixed(2).padStart(8)} | ${change.padStart(6)} |`);
    }
    if (!rows.length) throw new Error('No quotes available');
    const line = '+--------+----------+--------+';
    return [line, '| Ticker | Price    | Change |', line, ...rows, line].join('\n');
}

function logError(action, error) {
    // Telegram request URLs may contain the bot token.
    console.error(action, error?.errorCode ?? error?.cause?.code ?? error?.code ?? error?.name ?? 'Unknown error');
}

function createBot(token, options) {
    const bot = new Bot(token, options);
    for (const command of ['img', 'bee']) {
        bot.command(command, async ctx => {
            if (!ctx.message?.from) return;
            let image;
            try {
                image = await getImage(getCardUrl(ctx.from, command));
            } catch (error) {
                logError('Card render failed /' + command, error);
                const joke = jokes[Math.floor(Math.random() * jokes.length)];
                return ctx.reply(command === 'bee'
                    ? 'Камера снова не работает, поэтому почитайте «смешную» шутку:\n\n' + joke
                    : 'Не удалось получить карточку с котировками. Попробуйте ещё раз чуть позже.');
            }
            await ctx.api.sendPhoto({
                chat_id: ctx.chatId,
                message_thread_id: ctx.message.is_topic_message ? ctx.message.message_thread_id : undefined,
                photo: new InputFile(image, { filename: command + '.png', contentType: 'image/png' }),
            });
            console.info('Telegram sent /' + command);
        });
    }

    bot.command('wazzup', async ctx => {
        if (!ctx.message?.from) return;
        let table;
        try {
            const response = await fetch('https://rozhdestvenskiy.ru/yndx-stock-server', {
                signal: AbortSignal.timeout(20000),
            });
            if (!response.ok) throw new Error('Quotes HTTP ' + response.status);
            const data = await response.json();
            table = formatQuotes(data.quoteResponse.result, ctx.from.id);
        } catch (error) {
            logError('Quote lookup failed', error);
            return ctx.reply('Не удалось получить котировки. Попробуйте ещё раз чуть позже.');
        }
        await ctx.reply(table, { entities: [{ type: 'pre', offset: 0, length: table.length }] });
        console.info('Telegram sent /wazzup');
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
