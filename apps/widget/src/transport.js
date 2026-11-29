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
                if (event === 'error') throw new Error('Reply failed');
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
    try { token = storage?.getItem(key) ?? ''; } catch { /* Storage can be blocked. */ }
    function remember(value) {
        token = value;
        try {
            if (value) storage?.setItem(key, value);
            else storage?.removeItem(key);
        } catch { /* Memory-only session remains usable. */ }
    }
    async function request(path, method, signal, payload) {
        const headers = new Headers();
        if (token && path !== '/init') headers.set('Authorization', 'Bearer ' + token);
        if (payload) headers.set('Content-Type', 'application/json');
        const response = await fetcher(base + apiPrefix + path, { method, signal, headers, body: payload ? JSON.stringify(payload) : undefined,
            credentials: 'omit', cache: 'no-store', redirect: 'error' });
        if (!response.ok) throw Object.assign(new Error('Widget request failed'), { status: response.status });
        return response;
    }
    async function init(signal) {
        const response = await request('/init', 'POST', signal, { botId });
        const result = await response.json();
        if (result.publicId !== botId || typeof result.token !== 'string' || result.token.length > 1500) throw new Error('Invalid widget session');
        remember(result.token);
        return result;
    }
    return {
        async open(signal) {
            if (token) {
                try {
                    const response = await request('/session', 'GET', signal);
                    const result = await response.json();
                    if (result.publicId !== botId) throw Object.assign(new Error('Invalid widget session'), { status: 401 });
                    return result;
                } catch (error) {
                    if (![401,404].includes(error.status)) throw error;
                    remember('');
                }
            }
            return init(signal);
        },
        async reset(signal) {
            if (token) {
                try { await request('/session', 'DELETE', signal); }
                catch (error) { if (![401,404].includes(error.status)) throw error; }
                remember('');
            }
            return init(signal);
        },
        async send(message, signal, onDelta) {
            const response = await request('/messages', 'POST', signal, { message });
            if (!response.headers.get('Content-Type')?.startsWith('text/event-stream')) throw new Error('Unexpected chat response');
            return readEvents(response.body, signal, onDelta);
        },
    };
}
