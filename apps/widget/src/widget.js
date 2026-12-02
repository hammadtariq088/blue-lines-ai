import css from './style.css';
import { widgetColors, widgetContrast } from '../../../packages/shared/src/widget-contract.ts';
import { el, markdown, productCards, safeLink, sourceLinks } from './format.js';
import { httpTransport } from './transport.js';
import { demoTransport } from './demo-data.js';
import { widgetRegistry } from './registry.js';
import { words } from './strings.js';

/** @typedef {import('../../../packages/shared/src/chatbot-builder.ts').WidgetSettings} WidgetSettings */
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const color = /^#[a-f\d]{6}$/i;
const emailFormat = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const icons = {
    message: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-4-.9L3 21l1.9-5.5A8.5 8.5 0 1 1 21 11.5Z',
    sparkles: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3ZM5 3v4M3 5h4m12 12v4m-2-2h4',
    help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 4 2.8c-1 .4-1 1.2-1 2.2m0 3h.01',
    send: 'M22 2 9 15m13-13-7 20-4-9-9-4 20-7Z',
    close: 'm6 6 12 12M18 6 6 18',
};

function glyph(doc, name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', icons[name] ?? icons.message);
    svg.append(path);
    return svg;
}

function iconButton(doc, name, className, label) {
    const node = el(doc, 'button', undefined, className);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.append(glyph(doc, name));
    return node;
}

function pngImage(doc, src) {
    if (typeof src !== 'string' || src.length > 32790 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) return;
    const image = el(doc, 'img', undefined, 'avatar');
    image.alt = '';
    image.width = 34;
    image.height = 34;
    image.decoding = 'async';
    image.src = src;
    return image;
}

function titleCopy(node, label) {
    node.setAttribute('aria-label', label);
    node.title = label;
}

function mount(script, registry, key, transport, languageHint) {
    const doc = script.ownerDocument;
    const host = el(doc, 'blai-chat-widget');
    const device = script.dataset.blaiDevice;
    if (device === 'desktop' || device === 'mobile') host.dataset.blaiDevice = device;
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = el(doc, 'style', css);
    if (script.nonce) style.nonce = script.nonce;
    const shell = el(doc, 'div', undefined, 'shell');
    const panel = el(doc, 'section', undefined, 'window');
    panel.id = 'chat';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'title');
    const head = el(doc, 'header', undefined, 'header');
    const headingGraphic = el(doc, 'div', undefined, 'graphic');
    const heading = el(doc, 'div', undefined, 'heading');
    const name = el(doc, 'h2');
    name.id = 'title';
    const description = el(doc, 'p');
    heading.append(name, description);
    const close = iconButton(doc, 'close', 'close', '');
    head.append(headingGraphic, heading, close);
    const list = el(doc, 'div', undefined, 'messages');
    list.tabIndex = 0;
    const activity = el(doc, 'p', undefined, 'activity');
    activity.setAttribute('role', 'status');
    const retry = el(doc, 'button', undefined, 'plain retry');
    retry.type = 'button';
    retry.hidden = true;
    const footer = el(doc, 'footer');
    const compose = el(doc, 'form', undefined, 'compose');
    const input = el(doc, 'input');
    input.maxLength = 2000;
    input.type = 'text';
    input.autocomplete = 'off';
    input.dir = 'auto';
    const send = iconButton(doc, 'send', 'accent send', '');
    send.type = 'submit';
    const stop = el(doc, 'button', undefined, 'plain stop');
    stop.type = 'button';
    stop.hidden = true;
    compose.append(input, send, stop);
    const controls = el(doc, 'div', undefined, 'controls');
    const reset = el(doc, 'button', undefined, 'plain');
    const contact = el(doc, 'button', undefined, 'plain');
    reset.type = contact.type = 'button';
    contact.setAttribute('aria-expanded', 'false');
    const branding = el(doc, 'span', 'Blue Lines AI', 'brand');
    controls.append(reset, contact, branding);
    const support = el(doc, 'section', undefined, 'support');
    support.hidden = true;
    footer.append(compose, controls, support);
    const demoMark = el(doc, 'small', undefined, 'demo');
    demoMark.hidden = true;
    panel.append(head, demoMark, list, activity, retry, footer);
    const launcher = iconButton(doc, 'message', 'accent launcher', '');
    launcher.setAttribute('aria-controls', 'chat');
    shell.append(panel, launcher);
    shadow.append(style, shell);
    const media = doc.defaultView.matchMedia('(prefers-color-scheme: dark)');
    let locale = words[languageHint] ?? words.en;
    /** @type {WidgetSettings | undefined} */
    let widget;
    let isDemo = false;
    let showing = false;
    let busy = false;
    let controller;
    let ready = false;

    const entry = {
        position: () => widget?.position === 'left' ? 'left' : 'right',
        offset: lane => host.style.setProperty('--lane', String(lane)),
        close: () => { if (showing) toggle(false, false); },
    };
    if (!registry.add(key, entry)) return;
    function scroll() { list.scrollTop = list.scrollHeight; }
    function status(text) { activity.textContent = text; }
    function updateLabels() {
        panel.lang = widget?.language ?? languageHint;
        panel.dir = panel.lang === 'ur' ? 'rtl' : 'ltr';
        titleCopy(launcher, showing ? locale.close : locale.chat);
        launcher.setAttribute('aria-expanded', String(showing));
        titleCopy(close, locale.close);
        titleCopy(send, locale.send);
        input.setAttribute('aria-label', locale.send);
        input.placeholder = widget?.placeholder ?? locale.placeholder;
        list.setAttribute('aria-label', locale.messages);
        reset.textContent = locale.newChat;
        contact.textContent = locale.support;
        stop.textContent = locale.stop;
        retry.textContent = locale.retry;
        demoMark.textContent = locale.live;
        demoMark.hidden = !isDemo;
    }
    function appearance() {
        if (!widget) return;
        const dark = widget.theme === 'dark' || (widget.theme === 'system' && media.matches);
        const { background, assistant, visitor } = widgetColors(widget, dark);
        for (const [key, value] of Object.entries({ primary: widget.primary, header: widget.header, background, assistant, visitor })) {
            if (typeof value === 'string' && color.test(value)) {
                host.style.setProperty('--' + key, value);
                host.style.setProperty('--on-' + key, widgetContrast(value));
            }
        }
        for (const [key, min, max, value] of [['width',280,480,widget.width],['height',360,720,widget.height],['radius',0,32,widget.radius]]) {
            if (Number.isInteger(value) && value >= min && value <= max) host.style.setProperty('--' + key, value + 'px');
        }
        host.dataset.side = entry.position();
        registry.layout();
    }
    function supportLink(text, url) {
        const a = el(doc, 'a', text);
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        return a;
    }
    function buildSupport() {
        support.replaceChildren(el(doc, 'p', widget.supportMessage));
        if (typeof widget.email === 'string' && emailFormat.test(widget.email)) {
            support.append(supportLink(widget.email, 'mailto:' + widget.email));
        }
        if (typeof widget.whatsapp === 'string' && /^\+[1-9][0-9]{6,14}$/.test(widget.whatsapp)) {
            support.append(supportLink('WhatsApp', 'https://wa.me/' + widget.whatsapp.slice(1)));
        }
        const privacy = safeLink(widget.privacyUrl);
        if (privacy) support.append(supportLink(locale.privacy, privacy));
        if (!widget.leads?.enabled || (!isDemo && (!privacy || !emailFormat.test(widget.email)))) return;
        const form = el(doc, 'form', undefined, 'lead');
        function field(label, type) {
            const wrapper = el(doc, 'label', label);
            const control = el(doc, 'input');
            control.type = type;
            control.maxLength = 160;
            control.required = true;
            wrapper.append(control);
            form.append(wrapper);
            return control;
        }
        const leadName = widget.leads.name ? field(locale.name, 'text') : undefined;
        const leadEmail = widget.leads.email ? field(locale.email, 'email') : undefined;
        const consent = el(doc, 'label', undefined, 'consent');
        const check = el(doc, 'input');
        check.type = 'checkbox';
        check.required = true;
        consent.append(check, doc.createTextNode(widget.leads.consent || locale.consent));
        const prepare = el(doc, 'button', locale.prepare, 'plain');
        prepare.disabled = isDemo;
        form.append(consent, prepare);
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (!check.checked || isDemo) return;
            // Client-side handoff only. No fields enter the widget transcript or API.
            const body = [leadName && `${locale.name}: ${leadName.value}`, leadEmail && `${locale.email}: ${leadEmail.value}`].filter(Boolean).join('\n');
            doc.defaultView.location.href = `mailto:${widget.email}?subject=${encodeURIComponent(locale.support)}&body=${encodeURIComponent(body)}`;
            form.reset();
        });
        support.append(form);
    }
    function bubble(role, value = '', citations, cards) {
        const row = el(doc, 'div', undefined, role === 'user' ? 'row user' : 'row assistant');
        if (role === 'assistant') { const avatar = pngImage(doc, widget?.avatar); if (avatar) row.append(avatar); }
        const body = el(doc, 'div', undefined, 'bubble');
        body.dir = 'auto';
        if (role === 'assistant') body.append(markdown(doc, value));
        else body.textContent = value;
        if (citations?.length) body.append(sourceLinks(doc, citations, locale.sources));
        if (cards?.length) body.append(productCards(doc, cards));
        row.append(body); list.append(row);
        return body;
    }
    function apply(result) {
        widget = result.widget;
        isDemo = result.demo === true || result.mock === true;
        locale = words[widget.language] ?? words.en;
        name.textContent = widget.name;
        description.textContent = widget.description;
        headingGraphic.replaceChildren(pngImage(doc, widget.logo) ?? pngImage(doc, widget.avatar) ?? glyph(doc, 'message'));
        launcher.replaceChildren(glyph(doc, widget.icon));
        appearance();
        updateLabels();
        branding.hidden = !widget.showBranding;
        buildSupport();
        list.replaceChildren();
        bubble('assistant', widget.welcome);
        const suggestions = el(doc, 'div', undefined, 'suggestions');
        for (const value of widget.suggestions.slice(0, 5)) {
            const button = el(doc, 'button', value, 'plain');
            button.type = 'button';
            button.addEventListener('click', () => void submit(value));
            suggestions.append(button);
        }
        list.append(suggestions);
        for (const row of result.messages.slice(-60)) bubble(row.role, row.content, row.citations);
        ready = true;
        scroll();
    }
    function busyState(value, streaming = false) {
        busy = value;
        input.disabled = send.disabled = reset.disabled = !ready || busy;
        stop.hidden = !streaming;
    }
    function requestError(error) {
        if (doc.defaultView.navigator.onLine === false) return locale.offline;
        return error?.status === 429 ? locale.limited : locale.error;
    }
    async function open(resetHistory = false) {
        if (busy) return;
        retry.hidden = true;
        status(locale.loading);
        busyState(true);
        const signal = AbortSignal.timeout(10000);
        try {
            apply(await (resetHistory ? transport.reset(signal) : transport.open(signal)));
            status('');
        } catch (error) {
            status(requestError(error));
            retry.hidden = false;
        } finally {
            busyState(false);
            if (ready && showing) input.focus();
        }
    }
    async function submit(value) {
        const message = value.trim().slice(0, 2000);
        if (!message || !ready || busy) return;
        retry.hidden = true;
        const controllerNow = new AbortController();
        controller = controllerNow;
        busyState(true, true);
        if (showing) stop.focus();
        input.value = '';
        bubble('user', message);
        const response = bubble('assistant');
        response.replaceChildren();
        response.classList.add('typing');
        let output = '';
        status(locale.replying);
        scroll();
        try {
            const done = await transport.send(message, AbortSignal.any([controllerNow.signal, AbortSignal.timeout(35000)]), text => {
                output = (output + text).slice(0, 16000);
                response.textContent = output;
                scroll();
            });
            response.replaceChildren(markdown(doc, output));
            if (done.citations?.length) response.append(sourceLinks(doc, done.citations, locale.sources));
            if (done.products?.length) response.append(productCards(doc, done.products));
            status(locale.answered);
        } catch (error) {
            if (!output) {
                response.parentElement.remove();
                if (!controllerNow.signal.aborted) input.value = message;
            }
            status(controllerNow.signal.aborted ? locale.stopped : requestError(error));
            if ([401,404].includes(error?.status)) { ready = false; retry.hidden = false; }
        } finally {
            response.classList.remove('typing');
            controller = undefined;
            busyState(false);
            if (ready && showing) input.focus();
        }
    }
    function toggle(value, restoreFocus = true) {
        if (value) registry.activate(entry);
        showing = value;
        panel.hidden = !value;
        updateLabels();
        if (value) { close.focus(); if (!ready) void open(); }
        else {
            controller?.abort();
            if (restoreFocus) launcher.focus();
        }
    }
    updateLabels();
    name.textContent = locale.chat;
    busyState(false);
    launcher.addEventListener('click', () => toggle(!showing));
    close.addEventListener('click', () => toggle(false));
    shadow.addEventListener('keydown', event => {
        if (showing && event.key === 'Escape') { event.stopPropagation(); toggle(false); }
    });
    compose.addEventListener('submit', event => { event.preventDefault(); void submit(input.value); });
    retry.addEventListener('click', () => void open());
    stop.addEventListener('click', () => controller?.abort());
    reset.addEventListener('click', () => void open(true));
    contact.addEventListener('click', () => {
        support.hidden = !support.hidden;
        contact.setAttribute('aria-expanded', String(!support.hidden));
    });
    media.addEventListener('change', appearance);
    doc.body.append(host);
    registry.layout();
}

function initialize(script) {
    const doc = script.ownerDocument;
    const win = doc.defaultView;
    const registryKey = Symbol.for('bluelines.ai.widget.instances');
    const registry = win[registryKey] ??= widgetRegistry();
    const demo = script.dataset.blaiDemo;
    const lang = Object.hasOwn(words, script.dataset.blaiLang) ? script.dataset.blaiLang : 'en';
    if (demo) {
        mount(script, registry, 'demo:' + demo, demoTransport(lang), lang);
        return;
    }
    const bot = script.dataset.blaiBot?.toLowerCase();
    if (!bot || !uuid.test(bot)) return;
    const url = new URL(script.src, doc.baseURI);
    if (!['https:', 'http:'].includes(url.protocol)) return;
    let storage;
    try { storage = win.sessionStorage; } catch { /* Disabled cookies/storage. */ }
    mount(script, registry, url.origin + ':' + bot, httpTransport(url.origin, bot, storage), lang);
}

const script = document.currentScript;
if (script) {
    if (document.body) initialize(script);
    else document.addEventListener('DOMContentLoaded', () => initialize(script), { once: true });
}
