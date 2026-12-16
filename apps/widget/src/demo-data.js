import { words } from './strings.js';

// Synthetic settings only. No database, model provider, or business details.
export function demoTransport(language = 'en') {
    const widget = {
        name: language === 'ur' ? 'چیٹ ڈیمو' : 'Widget demo', description: '', avatar: null, logo: null,
        primary: '#2459e0', header: '#183978', background: '#f5f7fb', assistantBubble: '#ffffff', visitorBubble: '#dbe7ff',
        welcome: language === 'ur' ? 'سلام! یہ ایک نمونہ چیٹ ہے۔' : language === 'ur-Latn' ? 'Salam! Yeh mock chat hai.' : 'Hello! Try the launcher, sources, and support form.',
        suggestions: language === 'ur' ? ['یہ کیسے کام کرتا ہے؟'] : language === 'ur-Latn' ? ['Yeh kaise kaam karta hai?'] : ['How does this demo work?'],
        placeholder: words[language].placeholder, icon: 'message', position: language === 'en' ? 'right' : 'left',
        width: 390, height: 520, radius: 20, theme: 'system', language, supportMessage: words[language].live,
        whatsapp: '', email: '', leads: { enabled: true, name: true, email: true, consent: words[language].consent },
        privacyUrl: '', showBranding: false, domains: [],
    };
    let messages = [];
    return {
        async open() { return { widget, messages: [...messages], demo: true }; },
        async reset() { messages = []; return this.open(); },
        async send(message, signal, onDelta) {
            const answer = language === 'ur' ? 'یہ **ایک فرضی جواب** ہے۔ کوئی بیرونی سروس استعمال نہیں ہوئی۔'
                : language === 'ur-Latn' ? 'Yeh **aik farzi jawab** hai. Kisi bahri service ko call nahin kiya gaya.'
                    : 'This is a **mock reply** with safe Markdown.\n- No AI credits were used.\n- The links are demonstration references.';
            messages.push({ role: 'user', content: message, citations: [] });
            for (const part of answer.match(/\S+\s*/g)) {
                signal.throwIfAborted();
                await new Promise(resolve => setTimeout(resolve, 36));
                signal.throwIfAborted();
                onDelta(part);
            }
            const citations = [{ id: 1, title: 'Example reference', url: 'https://example.org/' }];
            messages.push({ role: 'assistant', content: answer, citations });
            messages = messages.slice(-60);
            return { citations };
        },
    };
}
