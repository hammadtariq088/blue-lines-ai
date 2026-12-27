const apiPrefix = '/widget/v1';

export async function readEvents(body, signal, onDelta) {
    if (!body) throw new Error('Missing stream');
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        for (;;) {
            signal.throwIfAborted();
            const { value, done } = await reader.read();
            signal.throwIfAborted();
            if (done) throw new Error('Reply interrupted');
            buffer += decoder.decode(value, { stream: true });
            let boundary;
            while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
                const frame = buffer.slice(0, boundary.index);
                buffer = buffer.slice(boundary.index + boundary[0].length);
                const lines = frame.split(/\r?\n/);
                const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
                if (!event) continue;
                const text = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
                const data = text ? JSON.parse(text) : {};
                if (event === 'delta' && typeof data.text === 'string') onDelta(data.text);
                if (event === 'error') throw Object.assign(new Error('Reply failed'), {
                    requestId: data.requestId, stage: data.stage, code: data.details?.code ?? data.code,
                    status: data.details?.code && data.details.code !== 'ai_policy_missing' ? 429 : 503,
                });
                if (event === 'done') return data;
            }
            if (buffer.length > 64000) throw new Error('Invalid reply');
        }
    } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
    }
}

export function httpTransport(base, botId, storage, fetcher = fetch) {
    const key = `blai:1:${base}:${botId}`;
    let token = '';
    let resume = '';
    let pending;
    try { token = storage?.getItem(key) ?? ''; resume = storage?.getItem(key + ':resume') ?? ''; } catch { /* Storage can be blocked. */ }
    function remember(value) {
        if (!value) pending = undefined;
        token = value;
        try {
            if (value) storage?.setItem(key, value);
            else storage?.removeItem(key);
        } catch { /* Memory-only session remains usable. */ }
    }
    function rememberResume(value) {
        resume = value;
        try {
            if (value) storage?.setItem(key + ':resume', value);
            else storage?.removeItem(key + ':resume');
        } catch { /* Memory-only session remains usable. */ }
    }
    async function request(path, method, signal, payload, retry = true) {
        const headers = new Headers();
        const credential = path === '/resume' ? resume : token;
        if (credential && path !== '/init') headers.set('Authorization', 'Bearer ' + credential);
        if (payload) headers.set('Content-Type', 'application/json');
        const response = await fetcher(base + apiPrefix + path, { method, signal, headers, body: payload ? JSON.stringify(payload) : undefined,
            credentials: 'omit', cache: 'no-store', redirect: 'error', keepalive: path === '/shopping-interaction' });
        if (retry && resume && path !== '/init' && path !== '/resume' && response.status === 401) {
            const renewed = await request('/resume', 'POST', signal, {}, false);
            const data = await renewed.json();
            if (data.publicId !== botId || typeof data.token !== 'string' || data.token.length > 1500) {
                throw Object.assign(new Error('Invalid widget session'), { status: 401 });
            }
            remember(data.token);
            return request(path, method, signal, payload, false);
        }
        if (!response.ok) {
            const body = await response.json().catch(() => null);
            if (body?.error?.details?.code === 'duplicate_message') pending = undefined;
            throw Object.assign(new Error('Widget request failed'), { status: response.status,
                requestId: body?.error?.requestId, code: body?.error?.details?.code });
        }
        return response;
    }
    async function init(signal) {
        const response = await request('/init', 'POST', signal, { botId });
        const result = await response.json();
        if (result.publicId !== botId || typeof result.token !== 'string' || result.token.length > 1500) throw new Error('Invalid widget session');
        remember(result.token);
        rememberResume(typeof result.resume === 'string' && result.resume.length <= 1500 ? result.resume : '');
        return result;
    }
    async function history(signal) {
        const response = await request('/session', 'GET', signal);
        const result = await response.json();
        if (result.publicId !== botId) throw Object.assign(new Error('Invalid widget session'), { status: 401 });
        return result;
    }
    return {
        history,
        async shoppingCartCheck(payload, signal) { await request('/shopping-cart-check', 'POST', signal, payload); },
        async shoppingConsent(enabled, signal) {
            return (await request('/shopping-consent', 'POST', signal, { enabled })).json();
        },
        async shoppingInteraction(payload, signal) { await request('/shopping-interaction', 'POST', signal, payload); },
        async handover(signal) { return (await request('/handover', 'POST', signal, {})).json(); },
        async lead(payload, signal) { return (await request('/lead', 'POST', signal, payload)).json(); },
        async open(signal) {
            if (token) {
                try {
                    return await history(signal);
                } catch (error) {
                    if (![401,404].includes(error.status)) throw error;
                    remember(''); rememberResume('');
                }
            }
            return init(signal);
        },
        async reset(signal) {
            if (token) {
                try { await request('/session', 'DELETE', signal); }
                catch (error) { if (![401,404].includes(error.status)) throw error; }
                remember(''); rememberResume('');
            }
            return init(signal);
        },
        async send(message, signal, onDelta) {
            if (pending?.message !== message) pending = { message, requestId: globalThis.crypto?.randomUUID?.() };
            const response = await request('/messages', 'POST', signal, pending);
            if (!response.headers.get('Content-Type')?.startsWith('text/event-stream')) throw new Error('Unexpected chat response');
            const result = await readEvents(response.body, signal, onDelta);
            pending = undefined;
            return result;
        },
    };
}
