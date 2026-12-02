import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatAnswer, ChatSources } from '../src/components/chat-answer';

test('renders common assistant Markdown and emits only safe outbound links', () => {
    const html = renderToStaticMarkup(<ChatAnswer text={[
        '### Services', '', '**Design** and *consulting*', '', '1. First', '2. Second', '',
        '[safe](https://example.test/help) [unsafe](javascript:alert%281%29) [relative](/admin) [creds](https://a:b@example.test/)',
        '![tracking](https://example.test/pixel.png)', '<img src=x onerror=alert(1)>',
        '<iframe src="https://example.test"></iframe>', '', '`<img src=x>`', '',
        '```html', '<script>alert(1)</script>', '```',
    ].join('\n')}/>);
    assert.match(html, /<h3>Services<\/h3>/);
    assert.match(html, /<strong>Design<\/strong> and <em>consulting<\/em>/);
    assert.match(html, /<ol>\s*<li>First<\/li>\s*<li>Second<\/li>/);
    assert.match(html, /href="https:\/\/example.test\/help" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /<span>unsafe<\/span> <span>relative<\/span> <span>creds<\/span>/);
    assert.match(html, /<code>&lt;img src=x&gt;<\/code>/);
    assert.doesNotMatch(html, /<img|<iframe|<script|pixel\.png|onerror=|javascript:/);
});

test('groups evidence by document while retaining each passage number', () => {
    const html = renderToStaticMarkup(<ChatSources citations={[
        { id: 1, documentId: 'first', title: 'Services PDF', url: null },
        { id: 2, documentId: 'second', title: 'Services PDF', url: null },
        { id: 3, documentId: 'first', title: 'Services PDF', url: null },
    ]}/>);
    assert.match(html, /<li><span>\[1\] \[3\]<\/span> Services PDF<\/li>/);
    assert.match(html, /<li><span>\[2\]<\/span> Services PDF<\/li>/);
});

test('groups legacy citations and renders unsafe citation URLs as text', () => {
    const html = renderToStaticMarkup(<ChatSources citations={[
        { id: 1, title: 'Existing PDF', url: null },
        { id: 2, title: 'Existing PDF', url: null },
        { id: 3, title: 'Other source', url: 'https://x:y@example.test/' },
    ]}/>);
    assert.match(html, /<li><span>\[1\] \[2\]<\/span> Existing PDF<\/li>/);
    assert.doesNotMatch(html, /href=/);
});
