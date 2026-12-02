type Language = 'en' | 'ur' | 'ur-Latn';
const phrases = [
    { inputs: ['hello', 'hi', 'hey', 'good morning', 'good afternoon', 'good evening'], reply: 'Hello! How can I help you?' },
    { inputs: ['thanks', 'thank you', 'thanks a lot', 'thank you very much'], reply: 'You’re welcome!' },
    { inputs: ['bye', 'goodbye', 'good bye', 'see you', 'take care'], reply: 'Goodbye! Take care.' },
    { inputs: ['ہیلو', 'آداب'], reply: 'آداب! میں آپ کی کیا مدد کر سکتا ہوں؟' },
    { inputs: ['السلام علیکم', 'اسلام علیکم', 'سلام علیکم', 'سلام'], reply: 'وعلیکم السلام! میں آپ کی کیا مدد کر سکتا ہوں؟' },
    { inputs: ['شکریہ', 'بہت شکریہ', 'آپ کا شکریہ'], reply: 'خوش رہیے!' },
    { inputs: ['خدا حافظ', 'اللہ حافظ', 'پھر ملیں گے'], reply: 'اللہ حافظ!' },
    { inputs: ['assalam o alaikum', 'assalamu alaikum', 'assalam alaikum', 'asalamu alaikum', 'asalam o alaikum', 'as-salamu alaykum', 'salam'],
        reply: 'Wa alaikum assalam! Main aap ki kya madad kar sakta hoon?' },
    { inputs: ['shukriya', 'shukria', 'bohat shukriya', 'bahut shukriya'], reply: 'Khush rahiye!' },
    { inputs: ['allah hafiz', 'allah hafez', 'khuda hafiz', 'khuda hafez', 'phir milenge'], reply: 'Allah hafiz!' },
];

function normalizePhrase(text: string) {
    return text.normalize('NFKC').toLowerCase().replace(/[\p{M}\u0640\u200c\u200d]/gu, '')
        .replace(/[يى]/gu, 'ی').replace(/ك/gu, 'ک').replace(/ه/gu, 'ہ')
        .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '').replace(/[\s-]+/gu, ' ');
}

const socialReplies = new Map(phrases.flatMap(({ inputs, reply }) =>
    inputs.map(phrase => [normalizePhrase(phrase), reply] as const)));

export function conversationalReply(message: string) {
    return socialReplies.get(normalizePhrase(message));
}

const fallbackReplies: Record<Language, { insufficient: string; website: string; contact: string }> = {
    en: { insufficient: 'I don’t have enough verified information to answer this.',
        website: 'Please use the contact page on the business website.', contact: 'Please contact' },
    ur: { insufficient: 'اس سوال کے لیے میرے پاس کافی مستند معلومات نہیں ہیں۔',
        website: 'براہِ کرم کاروبار کی ویب سائٹ کے رابطہ صفحے پر جائیں۔', contact: 'براہِ کرم اس ذریعے سے رابطہ کریں۔' },
    'ur-Latn': { insufficient: 'Is sawal ke liye mere paas kafi tasdeeq shuda maloomat nahin hain.',
        website: 'Barah-e-karam business ki website ka contact page istemal karein.', contact: 'Barah-e-karam is zariye se rabta karein.' },
};

export function noKnowledgeReply(message: string, settings: { supportMessage?: string; contact?: string; language?: Language }) {
    const language = /\p{Script=Arabic}/u.test(message) ? 'ur'
        : /\b(?:salam|kya|hai|hain|kaise|kitna|kitni|chahiye|mujhe|aap|batao|madad)\b/i.test(message) ? 'ur-Latn'
            : /\p{Script=Latin}/u.test(message) ? 'en' : settings.language ?? 'en';
    const reply = fallbackReplies[language];
    const contact = settings.contact?.trim();
    const handoff = settings.supportMessage?.trim() || (contact ? `${reply.contact} ${contact}` : reply.website);
    return `${reply.insufficient} ${handoff}`;
}
