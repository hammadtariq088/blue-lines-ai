import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadableStream } from 'node:stream/web';
import { TextEncoder } from 'node:util';
import { markdown, productCards, safeLink, sourceLinks } from '../src/format.js';
import { httpTransport, readEvents } from '../src/transport.js';
import { widgetRegistry } from '../src/registry.js';

function fakeDocument() {
    return {
        createElement(tag) {
            return { tag, children: [], textContent: '', attributes: {}, append(...children) { this.children.push(...children); },
                setAttribute(name, value) { this.attributes[name] = value; } };
        },
        createTextNode(value) { return { value }; },
    };
}

test('Markdown escapes markup and renders only approved link protocols', () => {
    const doc = fakeDocument();
    const rendered = JSON.stringify(markdown(doc, '<img onerror=alert(1)>\n- **Important** [blocked](javascript:foo) [safe](https://example.org/a)'));
    assert.match(rendered, /<img onerror=alert/); // A text node, never an img element.
    assert.doesNotMatch(rendered, /"tag":"img"|javascript:/);
    assert.match(rendered, /"tag":"strong"/);
    assert.match(rendered, /https:\/\/example.org\/a/);
    assert.equal(safeLink('https://attacker@example.org'), undefined);
    const links = sourceLinks(doc, [{ id: 1, title: 'Good', url: 'https://example.org/' }, { id: 2, title: 'Unsafe', url: 'data:text/html,<script>' }], 'Sources');
    assert.match(JSON.stringify(links), /Example|Good/);
    assert.doesNotMatch(JSON.stringify(links), /data:text/);
    assert.doesNotMatch(JSON.stringify(productCards(doc, [{ title: 'Sample', url: 'javascript:alert(1)' }])), /javascript:/);
});

test('registry deduplicates repeated scripts and staggers independent launchers', () => {
    const registry = widgetRegistry();
    const offsets = [], closed = [];
    const widget = (id, side) => ({ position: () => side, offset: n => offsets.push([id,n]), close: () => closed.push(id) });
    const a = widget('a','right'), b = widget('b','right'), c = widget('c','left');
    assert.equal(registry.add('a', a), true);
    assert.equal(registry.add('a', b), false);
    assert.equal(registry.add('b', b), true);
    assert.equal(registry.add('c', c), true);
    registry.layout();
    assert.deepEqual(offsets, [['a',0],['b',1],['c',0]]);
    registry.activate(b);
    assert.deepEqual(closed, ['a','c']);
});

test('groups published document references without merging identically titled documents', () => {
    const list = sourceLinks(fakeDocument(), [
        { id: 1, documentReference: 1, title: 'Guide', url: null },
        { id: 2, documentReference: 1, title: 'Guide', url: null },
        { id: 3, documentReference: 3, title: 'Guide', url: null },
    ], 'Sources');
    assert.deepEqual(list.children.map(item => item.children[0].value), ['[1] [2] Guide', '[3] Guide']);
});

test('SSE preserves split Unicode and returns citations only on completion', async () => {
    const bytes = new TextEncoder().encode('event: delta\r\ndata: {"text":"سلام"}\r\n\r\nevent: done\ndata: {"citations":[{"id":1}]}\n\n');
    const stream = new ReadableStream({ start(controller) {
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i,i+2));
        controller.close();
    } });
    let output = '';
    const result = await readEvents(stream, new globalThis.AbortController().signal, text => { output += text; });
    assert.equal(output, 'سلام');
    assert.deepEqual(result, { citations: [{ id: 1 }] });
});

test('cancel interrupts a stalled read and incomplete streams report failure', async () => {
    let cancelled = false;
    const controller = new globalThis.AbortController();
    const stream = new ReadableStream({ cancel() { cancelled = true; } });
    const pending = readEvents(stream, controller.signal, () => {});
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(cancelled, true);
    const ended = new ReadableStream({ start(value) { value.close(); } });
    await assert.rejects(readEvents(ended, new globalThis.AbortController().signal, () => {}), /interrupted/);
});

test('transport never resends a failed request and rejects cross-bot resume tokens', async () => {
    const calls = [];
    const fetcher = async (url, init) => {
        calls.push([url, init]);
        if (url.endsWith('/session')) return globalThis.Response.json({ publicId: 'other-bot' });
        if (url.endsWith('/init')) return globalThis.Response.json({ publicId: 'this-bot', token: 'test-token' });
        throw new TypeError('Offline');
    };
    const storage = { getItem: () => 'old-token', setItem() {}, removeItem() {} };
    const transport = httpTransport('https://widget.example', 'this-bot', storage, fetcher);
    const signal = new globalThis.AbortController().signal;
    await transport.open(signal);
    assert.equal(calls[0][1].headers.get('Authorization'), 'Bearer old-token');
    assert.equal(calls[1][1].headers.get('Authorization'), null);
    await assert.rejects(transport.send('hello', signal, () => {}), /Offline/);
    assert.equal(calls.length, 3);
    assert.equal(calls[2][1].headers.get('Authorization'), 'Bearer test-token');
});

test('a manual retry reuses the delivery key and keeps the safe error reference', async () => {
    const requests = [];
    const requestId = '71f6355d-b2ff-41e5-ad72-2288884eb930';
    const transport = httpTransport('https://widget.example', 'bot', undefined, async (_url, init) => {
        requests.push(JSON.parse(init.body));
        return new globalThis.Response('event: error\ndata: ' + JSON.stringify({ requestId, stage: 'context',
            details: { code: 'ai_chat_daily_tokens' } }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    });
    const send = () => transport.send('hello', new globalThis.AbortController().signal, () => {});
    await assert.rejects(send(), { requestId, stage: 'context', status: 429, code: 'ai_chat_daily_tokens' });
    await assert.rejects(send());
    assert.equal(requests.length, 2);
    assert.match(requests[0].requestId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(requests[0], requests[1]);
});

test('product cards show precise amounts and ignore external product images', () => {
    const doc = { ...fakeDocument(), defaultView: { location: new URL('https://store.example.com') } };
    const result = productCards(doc, [{ id: 42, title: '<b>Fixture product</b>', price: '15.25', maxPrice: '15.25',
        sale: '15.25', regular: '20.00', currency: 'PKR', url: 'https://store.example.com/item', image: 'https://other.example.com/item.jpg' }]);
    assert.match(JSON.stringify(result), /PKR 15\.25/);
    assert.match(JSON.stringify(result), /20\.00/);
    assert.doesNotMatch(JSON.stringify(result), /other\.example\.com|"tag":"b"/);
});

test('cart requires a current chatbot check and uses the same store session and Woo nonce', async () => {
    const { cartActions } = await import('../src/commerce.js');
    const base = 'https://store.example.com';
    const script = { ownerDocument: { defaultView: { location: new URL(base) } },
        dataset: { blaiCartApi: base + '/cart-api', blaiCartAdd: base + '/cart-add', blaiWpNonce: 'fixture-wp' } };
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push([url, { nonce: init.headers.get('Nonce'), wp: init.headers.get('X-WP-Nonce'),
            credentials: init.credentials, method: init.method, body: init.body }]);
        if (!init.method) return new globalThis.Response('{}', { headers: { Nonce: 'fixture-woo' } });
        return globalThis.Response.json({ items: [{ id: 52 }] });
    };
    const checks = [];
    try {
        const cart = cartActions(script, async input => { checks.push(input); });
        const selected = { id: 52, attrs: [{ attribute: 'pa_size', value: 'small' }] };
        const pending = cart.add(42, 2, selected);
        assert.equal(await cart.add(42, 2, selected), false);
        assert.equal(await pending, true);
        assert.deepEqual(checks, [{ id: 42, variation: 52 }]);
        assert.deepEqual(calls, [
            [base + '/cart-api', { nonce: null, wp: 'fixture-wp', credentials: 'same-origin', method: undefined, body: undefined }],
            [base + '/cart-add', { nonce: 'fixture-woo', wp: 'fixture-wp', credentials: 'same-origin', method: 'POST',
                body: JSON.stringify({ id: 52, quantity: 2, variation: selected.attrs }) }],
        ]);
        assert.equal(cartActions({ ...script, dataset: { ...script.dataset, blaiCartAdd: 'https://other.example.com/cart' } },
            async () => {}).supported, false);
    } finally { globalThis.fetch = original; }
});
