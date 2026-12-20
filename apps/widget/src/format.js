export function safeLink(raw) {
    try {
        if (typeof raw !== 'string' || raw.length > 2048) return;
        const url = new URL(raw);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* Treat malformed URLs as text. */ }
}

export function el(doc, tag, text, className) {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function link(doc, text, url) {
    const node = el(doc, 'a', text);
    node.href = url;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
}

function inline(doc, target, source) {
    let cursor = 0;
    const pattern = /\[([^\]\n]{1,180})\]\(([^\s)<>]{1,1000})\)|\*\*([^*\n]{1,1000})\*\*|`([^`\n]{1,1000})`/g;
    for (const match of source.matchAll(pattern)) {
        target.append(doc.createTextNode(source.slice(cursor, match.index)));
        if (match[1] !== undefined) {
            const url = safeLink(match[2]);
            target.append(url ? link(doc, match[1], url) : doc.createTextNode(match[1]));
        } else {
            target.append(el(doc, match[3] ? 'strong' : 'code', match[3] ?? match[4]));
        }
        cursor = match.index + match[0].length;
    }
    target.append(doc.createTextNode(source.slice(cursor)));
}

export function markdown(doc, value) {
    const container = el(doc, 'div', undefined, 'markdown');
    let list;
    for (const line of String(value).slice(0, 16000).split('\n').slice(0, 240)) {
        if (!line.trim()) { list = undefined; continue; }
        const bullet = /^[-*] (.+)/.exec(line);
        if (bullet) {
            if (!list) { list = el(doc, 'ul'); container.append(list); }
            const item = el(doc, 'li'); inline(doc, item, bullet[1]); list.append(item);
        } else {
            list = undefined;
            const heading = /^#{1,4} (.+)/.exec(line);
            const node = el(doc, 'p');
            if (heading) { const strong = el(doc, 'strong'); inline(doc, strong, heading[1]); node.append(strong); }
            else inline(doc, node, line);
            container.append(node);
        }
    }
    return container;
}

export function sourceLinks(doc, rows, label) {
    const values = Array.isArray(rows) ? rows.slice(0, 3) : [];
    const list = el(doc, 'ul', undefined, 'sources');
    list.setAttribute('aria-label', label);
    const documents = new Map();
    for (const row of values) {
        if (!row || typeof row.title !== 'string' || !Number.isInteger(row.id) || row.id < 1 || row.id > 3) continue;
        const url = safeLink(row.url);
        const reference = row.documentReference;
        const key = Number.isInteger(reference) && reference >= 1 && reference <= row.id
            ? 'document:' + reference : JSON.stringify([row.title, url]);
        const group = documents.get(key);
        if (group) group.references.push(row.id);
        else documents.set(key, { title: row.title.slice(0, 180), url, references: [row.id] });
    }
    for (const group of documents.values()) {
        const item = el(doc, 'li');
        const title = group.references.map(id => '[' + id + ']').join(' ') + ' ' + group.title;
        item.append(group.url ? link(doc, title, group.url) : doc.createTextNode(title));
        list.append(item);
    }
    return list;
}

export function productCards(doc, rows, cart, track) {
    const cards = el(doc, 'div', undefined, 'products');
    for (const row of Array.isArray(rows) ? rows.slice(0, 3) : []) {
        if (!row || typeof row.title !== 'string') continue;
        const card = el(doc, 'article');
        const title = row.title.slice(0, 120);
        const url = safeLink(row.url);
        const local = raw => {
            const href = safeLink(raw);
            return href && new URL(href).origin === doc.defaultView.location.origin ? href : undefined;
        };
        const imageUrl = row.image && local(row.image);
        if (imageUrl) {
            const image = el(doc, 'img');
            image.alt = '';
            image.src = imageUrl;
            image.loading = 'lazy';
            image.referrerPolicy = 'no-referrer';
            card.append(image);
        }
        const name = url ? link(doc, title, url) : el(doc, 'strong', title);
        if (url && track) name.addEventListener('click', () => track('click', row.id));
        card.append(name);
        if (typeof row.description === 'string') card.append(el(doc, 'p', row.description.slice(0, 240)));
        const money = value => typeof value === 'string' && /^\d{1,16}(?:\.\d{1,8})?$/.test(value);
        if (/^[A-Z]{3}$/.test(row.currency) && money(row.price)) {
            const range = money(row.maxPrice) && row.price !== row.maxPrice;
            const price = el(doc, 'p', row.currency + ' ' + row.price + (range ? ' – ' + row.maxPrice : ''));
            if (!range && row.sale === row.price && money(row.regular) && row.regular !== row.price)
                price.append(doc.createTextNode(' '), el(doc, 'del', row.regular));
            card.append(price);
        }
        if (Array.isArray(row.attributes) && row.attributes.length) card.append(el(doc, 'p', row.attributes.slice(0, 5).join(' · ').slice(0, 300)));
        if (typeof row.available === 'boolean') card.append(el(doc, 'p', row.available ? (row.backorder ? 'Backorder' : 'Check options on store') : 'Unavailable'));
        const choices = Array.isArray(row.choices) ? row.choices.slice(0, 12) : [];
        if (cart?.supported && local(row.url) && row.available && (row.type === 'simple' && row.purchasable || choices.length)) {
            const selection = el(doc, 'select');
            if (choices.length) {
                const optionLabel = el(doc, 'label', 'Variation ');
                selection.append(el(doc, 'option', 'Choose an option'));
                choices.forEach((choice, i) => {
                    const option = el(doc, 'option', String(choice.label).slice(0, 160) + (money(choice.price) ? ' · ' + choice.price : ''));
                    option.value = String(i);
                    selection.append(option);
                });
                optionLabel.append(selection);
                card.append(optionLabel);
            }
            const label = el(doc, 'label', 'Quantity ');
            const quantity = el(doc, 'input');
            quantity.type = 'number'; quantity.min = '1'; quantity.max = '99'; quantity.value = '1';
            label.append(quantity);
            const add = el(doc, 'button', 'Add to cart');
            add.type = 'button';
            const status = el(doc, 'p');
            status.setAttribute('role','status');
            add.addEventListener('click', async () => {
                if (add.disabled || !quantity.reportValidity()) return;
                const choice = choices[selection.value];
                if (choices.length && !choice) { selection.focus(); return; }
                add.disabled = true;
                status.textContent = '';
                try {
                    const ok = await cart.add(row.id, Number(quantity.value), choice);
                    status.textContent = ok ? 'Added to cart' : 'Check your cart before trying again.';
                    if (ok) track?.('add', row.id);
                    const cartLink = cart.link('cart');
                    if (cartLink) status.append(doc.createTextNode(' '), cartLink);
                } catch { status.textContent = 'Check your cart before trying again.'; }
            });
            card.append(label, add, status);
        }
        cards.append(card);
    }
    return cards;
}
