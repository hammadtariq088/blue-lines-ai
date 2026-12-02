import { apiFetch } from './api';
import { describeChatError } from './chat-error';
import { retrievalReport, type RetrievalReport } from '@blue-lines/shared';

export async function sendChat(
    path: string, message: string, signal: AbortSignal, onText: (text: string) => void,
    onRetrieval?: (report: RetrievalReport) => void,
) {
    const response = await apiFetch(path, { method: 'POST', body: JSON.stringify({ message }), signal });
    if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) {
        throw new Error('Unexpected chat response.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) throw new Error('The connection ended before the reply was saved.');
            pending += decoder.decode(value, { stream: true });
            let boundary: number;
            while ((boundary = pending.indexOf('\n\n')) !== -1) {
                const [event, line] = pending.slice(0, boundary).split('\n');
                pending = pending.slice(boundary + 2);
                if (!line?.startsWith('data: ')) continue;
                const payload = JSON.parse(line.slice(6));
                if (event === 'event: delta' && typeof payload.text === 'string') onText(payload.text);
                if (event === 'event: retrieval') {
                    const parsed = retrievalReport.safeParse(payload);
                    if (parsed.success) onRetrieval?.(parsed.data);
                }
                if (event === 'event: done') return { limited: payload.limited === true };
                if (event === 'event: error') throw new Error(
                    describeChatError(typeof payload.message === 'string' ? payload.message : 'The reply could not be completed.',
                        payload.details),
                );
            }
            if (pending.length > 100_000) throw new Error('Invalid chat response.');
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
}
