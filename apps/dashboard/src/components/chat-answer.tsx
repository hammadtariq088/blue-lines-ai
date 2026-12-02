import { safeKnowledgeUrl, type SourceCitation } from '@blue-lines/shared';
import Markdown from 'react-markdown';

const elements = [
    'a', 'blockquote', 'br', 'code', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'ol', 'p', 'pre', 'strong', 'ul',
];

export function ChatAnswer({ text }: { text: string }) {
    return <div dir="auto" className="space-y-2 break-words text-sm [&_blockquote]:border-s-2 [&_blockquote]:ps-3
        [&_code]:rounded [&_code]:bg-background [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold
        [&_li]:my-1 [&_ol]:list-decimal [&_ol]:ps-5 [&_p]:whitespace-pre-wrap [&_pre]:overflow-x-auto
        [&_ul]:list-disc [&_ul]:ps-5">
        <Markdown allowedElements={elements} skipHtml urlTransform={url => safeKnowledgeUrl(url) ?? ''}
            components={{
                a: ({ href, children }) => href
                    ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">{children}</a>
                    : <span>{children}</span>,
            }}>
            {text}
        </Markdown>
    </div>;
}

export function ChatSources({ citations }: { citations: SourceCitation[] }) {
    const documents = new Map<string, { title: string; url: string | null; references: number[] }>();
    for (const citation of citations) {
        const url = safeKnowledgeUrl(citation.url);
        const key = citation.documentId ? `document:${citation.documentId}` : `legacy:${JSON.stringify([citation.title, url])}`;
        const prior = documents.get(key);
        if (prior) prior.references.push(citation.id);
        else documents.set(key, { title: citation.title, url, references: [citation.id] });
    }
    return <ul aria-label="Retrieved sources" className="mt-2 space-y-1 text-xs">
        {[...documents].map(([key, document]) => <li key={key}>
            <span>{document.references.map(id => `[${id}]`).join(' ')}</span>{' '}
            {document.url ? <a href={document.url} target="_blank" rel="noopener noreferrer"
                className="text-primary underline">{document.title}</a> : document.title}
        </li>)}
    </ul>;
}
