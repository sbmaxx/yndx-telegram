const assert = require('node:assert/strict');
const test = require('node:test');
const { createBot, getCardUrl } = require('../index');

const username = 'quotes_test_bot';
const sender = { id: 1, is_bot: false, first_name: 'Test' };
const chat = { id: -10, type: 'supergroup' };

function command(text, id) {
    return {
        update_id: id,
        message: { message_id: id, from: sender, chat, text, is_topic_message: true, message_thread_id: 42 },
    };
}

function ok(result) {
    return Response.json({ ok: true, result });
}

test('/img keeps the same tickers and adds the badge only for Telegram Premium', () => {
    const regular = new URL(getCardUrl(sender, 'img')).searchParams;
    const premium = new URL(getCardUrl({ ...sender, is_premium: true }, 'img')).searchParams;
    assert.equal(regular.get('order'), 'ydex,usd');
    assert.equal(premium.get('order'), regular.get('order'));
    assert.equal(regular.has('premium'), false);
    assert.equal(premium.get('premium'), '1');
});

test('polling resumes after retry_after, routes the addressed command and replies with available quotes', async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ quoteResponse: { result: [
        null, 'fetch failed', { ticker: 'USD', regularMarketPrice: 0, regularMarketChangePercent: 0 },
        { ticker: 'YDEX', marketPrice: 42 }, { ticker: 'CNY', marketPrice: 99 },
    ] } }));

    const requests = [];
    const replies = [];
    let failedAt;
    let resumedAt;
    const bot = createBot('test-token', { fetch: async (url, { body }) => {
        const method = new URL(url).pathname.split('/').pop();
        requests.push(method);
        if (method === 'getMe') return ok({ ...sender, is_bot: true, username });
        if (method === 'sendMessage') {
            replies.push(body);
            return ok({ message_id: 4 });
        }
        assert.equal(method, 'getUpdates');
        if (!failedAt) {
            failedAt = performance.now();
            return Response.json({
                ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 },
            }, { status: 429 });
        }
        if (!resumedAt) {
            resumedAt = performance.now();
            return ok([command('/wazzup@another_bot', 1), command('/wazzup@' + username, 2)]);
        }
        assert.equal(body.get('offset'), '3');
        bot.stop();
        return ok([]);
    } });

    const timeout = setTimeout(() => bot.stop(), 6000);
    try {
        await bot.startPolling();
    } finally {
        clearTimeout(timeout);
    }
    assert.ok(resumedAt - failedAt >= 990);
    assert.deepEqual(requests.slice(0, 4), ['getMe', 'getUpdates', 'getUpdates', 'sendMessage']);
    assert.equal(replies.length, 1);
    const reply = replies[0];
    assert.equal(reply.get('chat_id'), String(chat.id));
    assert.equal(reply.get('message_thread_id'), '42');
    assert.match(reply.get('text'), /YDEX\s+\|\s+42\.00/);
    assert.match(reply.get('text'), /USD\s+\|\s+0\.00\s+\|\s+0\.00%/);
    assert.doesNotMatch(reply.get('text'), /CNY|undefined|NaN/);
    assert.deepEqual(JSON.parse(reply.get('entities')), [{ type: 'pre', offset: 0, length: reply.get('text').length }]);
});
