import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { setTimeout as wait } from 'node:timers/promises';
const code = await readFile(new URL('../dist/widget.js', import.meta.url), 'utf8');
class Element {
    constructor(tag) {
        this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {};
        this.style = { values: {}, setProperty(key, value) { this.values[key] = value; } };
        this.classList = { add() {}, remove() {} };
    }
    set textContent(value) { this.valueText = value ?? ''; this.children = []; }
    get childNodes() { return this.children; }
    get textContent() { return (this.valueText ?? '') + this.children.map(x => x.textContent).join(''); }
    append(...parts) { for (const part of parts) if (part) { part.parentElement = this; this.children.push(part); } }
    replaceChildren(...parts) { this.textContent = ''; this.append(...parts); }
    attachShadow({ mode }) { const child = new Element('shadow'); child.mode = mode; this.root = child; return child; }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    setAttribute(key, value) { this.attributes[key] = value; }
    focus() { this.focused = true; }
    remove() { this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
    click() { this.listeners.click?.({ preventDefault() {} }); }
}
const document = {
    body: new Element('body'),
    createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    createTextNode: text => ({ textContent: text }),
    defaultView: { navigator: { onLine: true }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
};
const ctx = createContext({ document, setTimeout, AbortSignal: globalThis.AbortSignal, AbortController: globalThis.AbortController, URL, fetch() { throw Error('Unexpected network call'); } });
function load(id, lang = 'en', device) {
    document.currentScript = { ownerDocument: document, dataset: { blaiDemo: id, blaiLang: lang, blaiDevice: device } };
    runInContext(code, ctx);
}
function find(root, className) {
    if (root.className?.split(' ').includes(className)) return root;
    for (const child of root.children ?? []) { const found = find(child, className); if (found) return found; }
}
load('english'); load('english'); load('urdu','ur','mobile'); load('roman','ur-Latn','desktop');
assert.equal(document.body.children.length, 3);
const [first, second, third] = document.body.children;
assert.equal(first.root.mode, 'closed');
assert.equal(second.dataset.blaiDevice, 'mobile');
assert.equal(third.dataset.blaiDevice, 'desktop');
assert.match(code, /data-blai-device=desktop/);
find(first.root, 'launcher').click();
await wait(5);
assert.equal(find(first.root,'window').hidden, false);
assert.equal(find(first.root,'window').lang, 'en');
assert.match(find(first.root, 'messages').textContent, /Hello/);
find(find(first.root,'suggestions'), 'plain').click();
await wait(1400);
assert.match(find(first.root,'messages').textContent, /mock reply/);
assert.match(find(first.root,'messages').textContent, /Example reference/);
find(second.root, 'launcher').click();
await wait(5);
assert.equal(find(first.root,'window').hidden, true);
assert.equal(find(second.root,'window').dir, 'rtl');
assert.doesNotMatch(find(second.root,'messages').textContent, /Example reference/);
find(third.root, 'launcher').click();
await wait(5);
assert.equal(find(third.root,'window').lang, 'ur-Latn');
assert.equal(third.style.values['--lane'], '1');
assert.match(code, /100dvh/);
console.log('Bundled DOM smoke passed: offline boot, duplicate suppression, independent instances, mock streaming, citations, RTL and viewport-bound CSS.');
