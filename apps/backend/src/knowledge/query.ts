import { conversationalReply } from '../chat/conversation.js';
import type { InputMessage } from '../chat/openai.js';

const overview = new Set([
    'what do you do', 'what can you do for me', 'what can you help me with', 'what kind of work do you do',
    'services', 'what are your services', 'what can you offer', 'what services can i hire you for',
    'aap kya karte hain', 'aap kya kartay hain', 'آپ کیا کرتے ہیں', 'آپ کیا خدمات فراہم کرتے ہیں',
]);
const shortFollowUp = /^(?:(?:and|so|what about) )?(?:prices?|pricing|costs?|how much|how long|availability|tell me more|can you tell me more|more details|kitna|kitni|qeemat|is ki qeemat|مزید بتائیں|اس کی قیمت|قیمت|کتنا|کتنی)$/u;
const referentialQuestion = /^(?:(?:and|so) )?(?:what|when|where|which|why|how|is|are|do|does|can|could|will|would)\b.*\b(?:it|its|that|those|they|them|their)\b/u;

function normalized(text: string) {
    return text.normalize('NFKC').toLowerCase().trim().replace(/[\s\p{P}]+$/u, '').replace(/\s+/gu, ' ');
}

function needsContext(text: string) {
    return shortFollowUp.test(text) || (text.split(' ').length <= 12 && referentialQuestion.test(text));
}

function factualPart(message: string) {
    const match = /^([^,.!?;:،؟؛\n]{1,46})[,.!?;:،؟؛\n]\s*(\S.*)$/su.exec(message);
    return match && conversationalReply(match[1]) ? match[2] : message;
}

export function retrievalQuery(message: string, history: readonly InputMessage[]) {
    const current = factualPart(message);
    const intent = normalized(current);
    if (overview.has(intent)) {
        const question = 'What services does this business offer?';
        return { embedding: `${current}\n${question}`, keywords: question, contextUsed: false };
    }
    const topic = needsContext(intent) && history.slice(-6).reverse().find(item =>
        item.role === 'user' && item.content.trim() && !conversationalReply(item.content)
        && !needsContext(normalized(factualPart(item.content))));
    const context = topic ? Array.from(factualPart(topic.content.trim())).slice(0, 320).join('') : '';
    return {
        embedding: context ? `Current question: ${current}\nPrevious visitor topic: ${context}` : current,
        keywords: current,
        contextUsed: Boolean(context),
    };
}
