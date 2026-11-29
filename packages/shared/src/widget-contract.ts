// Browser-safe presentation primitives shared by the preview and embed.
export const WIDGET_VERSION = '0.6.0';
export const WIDGET_ASSET_PATH = `/widget/assets/${WIDGET_VERSION}/widget.js`;

export function widgetColors(widget: { background: string; assistantBubble: string; visitorBubble: string }, dark: boolean) {
    return {
        background: dark && widget.background === '#f5f7fb' ? '#111e38' : widget.background,
        assistant: dark && widget.assistantBubble === '#ffffff' ? '#263754' : widget.assistantBubble,
        visitor: dark && widget.visitorBubble === '#dbe7ff' ? '#234b99' : widget.visitorBubble,
    };
}

export function widgetContrast(hex: string) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#111827';
    const [r, g, b] = [1, 3, 5].map(offset => {
        const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? '#000000' : '#ffffff';
}

export function widgetSnippet(apiUrl: string, botId: string) {
    const api = new URL(apiUrl);
    if (!['http:', 'https:'].includes(api.protocol) || api.username || api.password ||
        !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(botId)) throw new Error('Invalid deployment configuration');
    return `<script async src="${api.origin}${WIDGET_ASSET_PATH}" data-blai-bot="${botId}"></script>`;
}
