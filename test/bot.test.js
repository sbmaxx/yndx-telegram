const assert = require('node:assert/strict');
const test = require('node:test');
const { createBot } = require('../index');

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

test('polling retries and sends a card only for the addressed /img command', async () => {
    const card = Buffer.from('test image');
    const cardUrls = [];
    const renderImage = async url => {
        cardUrls.push(new URL(url));
        return card;
    };
    const requests = [];
    const replies = [];
    let failedAt;
    let resumedAt;
    const bot = createBot('test-token', { fetch: async (url, { body, headers }) => {
        const method = new URL(url).pathname.split('/').pop();
        requests.push(method);
        if (method === 'getMe') return ok({ ...sender, is_bot: true, username });
        if (method === 'sendPhoto') {
            replies.push(await new Response(body, { headers }).formData());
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
            return ok([
                command('/bee', 1),
                command('/wazzup', 2),
                command('/img@another_bot', 3),
                command('/img@' + username, 4),
            ]);
        }
        assert.equal(body.get('offset'), '5');
        bot.stop();
        return ok([]);
    } }, renderImage);

    const timeout = setTimeout(() => bot.stop(), 6000);
    try {
        await bot.startPolling();
    } finally {
        clearTimeout(timeout);
    }
    assert.ok(resumedAt - failedAt >= 990);
    assert.deepEqual(requests, ['getMe', 'getUpdates', 'getUpdates', 'sendPhoto', 'getUpdates']);
    assert.equal(replies.length, 1);
    const reply = replies[0];
    assert.equal(reply.get('chat_id'), String(chat.id));
    assert.equal(reply.get('message_thread_id'), '42');
    const photo = reply.get('photo');
    assert.equal(photo.name, 'img.png');
    assert.deepEqual(Buffer.from(await photo.arrayBuffer()), card);
    assert.equal(cardUrls.length, 1);
    assert.equal(cardUrls[0].searchParams.get('order'), 'ydex,usd');
    assert.equal(cardUrls[0].searchParams.has('premium'), false);
});
