'use client';

import { useState } from 'react';
import { Bot, CircleHelp, MessageCircle, Monitor, Send, Smartphone, Sparkles, X } from 'lucide-react';
import { useTheme } from 'next-themes';
import type { WidgetSettings } from '@blue-lines/shared';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { panel } from './dashboard-ui';

const icons = { message: MessageCircle, sparkles: Sparkles, help: CircleHelp };
function contrast(hex: string) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#111827';
    const [r, g, b] = [1, 3, 5].map(offset => {
        const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? '#000000' : '#ffffff';
}

export function WidgetImage({ src, label }: { src: string | null; label: string }) {
    if (!src?.startsWith('data:image/png;base64,')) return null;
    // Inline, validated PNG data. No remote requests or external URLs.
    return <img src={src} width={36} height={36} alt={label} className="size-9 shrink-0 rounded-lg object-contain"/>;
}

export function ChatbotPreview({ widget }: { widget: WidgetSettings }) {
    const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
    const [open, setOpen] = useState(true);
    const [input, setInput] = useState('');
    const [messages, setMessages] = useState<string[]>([]);
    const [showContact, setShowContact] = useState(false);
    const { resolvedTheme } = useTheme();
    const dark = widget.theme === 'dark' || (widget.theme === 'system' && resolvedTheme === 'dark');
    const background = dark && widget.background === '#f5f7fb' ? '#111e38' : widget.background;
    const assistant = dark && widget.assistantBubble === '#ffffff' ? '#263754' : widget.assistantBubble;
    const visitor = dark && widget.visitorBubble === '#dbe7ff' ? '#234b99' : widget.visitorBubble;
    const Icon = icons[widget.icon];
    const direction = widget.language === 'ur' ? 'rtl' : 'ltr';
    function send(text: string) {
        if (!text.trim()) return;
        setMessages(items => [...items.slice(-4), text.trim()]);
        setInput('');
    }
    return <section className={`${panel} min-w-0 overflow-hidden`} aria-labelledby="preview-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
            <div><h2 id="preview-heading" className="font-semibold">Widget preview</h2><p className="mt-1 text-xs text-muted-foreground">Local simulation · No AI calls</p></div>
            <div role="group" aria-label="Preview device" className="flex gap-1">
                <Button variant={device === 'desktop' ? 'default' : 'outline'} aria-label="Desktop preview" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')}><Monitor size={16}/></Button>
                <Button variant={device === 'mobile' ? 'default' : 'outline'} aria-label="Mobile preview" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')}><Smartphone size={16}/></Button>
            </div>
        </div>
        <div data-device={device} className="min-w-0 bg-muted/60 p-3 sm:p-5">
            <div className={`mx-auto flex min-w-0 flex-col gap-3 rounded-2xl border border-border p-2 sm:p-4 ${widget.position === 'left' ? 'items-start' : 'items-end'}`}
                style={{ maxWidth: device === 'mobile' ? 334 : undefined, background: dark ? '#0b1427' : '#e4ecf9' }}>
                {open && <section lang={widget.language} dir={direction} aria-label="Simulated chat window"
                    className="flex min-w-0 flex-col overflow-hidden shadow-xl"
                    style={{ width: `min(100%, ${Math.max(280, widget.width)}px)`, height: Math.max(360, widget.height), maxHeight: device === 'mobile' ? 520 : undefined,
                        borderRadius: widget.radius, background, color: contrast(background) }}>
                    <header className="flex min-w-0 items-center gap-2 p-3" style={{ background: widget.header, color: contrast(widget.header) }}>
                        {widget.logo ? <WidgetImage src={widget.logo} label="Business logo"/> :
                            widget.avatar ? <WidgetImage src={widget.avatar} label="Chatbot avatar"/> : <Bot size={22} className="shrink-0" aria-hidden="true"/>}
                        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{widget.name || 'Website assistant'}</p>
                            {widget.description && <p className="truncate text-xs opacity-90">{widget.description}</p>}</div>
                        <button type="button" aria-label="Close simulated widget" onClick={() => setOpen(false)} className="rounded-md p-2"><X size={17}/></button>
                    </header>
                    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
                        <div className="flex items-start gap-2"><WidgetImage src={widget.avatar} label="Chatbot avatar"/>
                            <p dir="auto" className="break-words rounded-xl p-3" style={{ background: assistant, color: contrast(assistant) }}>{widget.welcome}</p></div>
                        <div className="flex flex-wrap gap-1.5">
                            {widget.suggestions.filter(Boolean).map((question, i) => <button type="button" key={i}
                                className="max-w-full break-words rounded-full border bg-white px-2.5 py-1 text-left text-xs font-medium text-slate-900"
                                style={{ borderColor: widget.primary }} onClick={() => send(question)}>{question}</button>)}
                        </div>
                        {messages.map((message, i) => <p dir="auto" key={i} className="ms-auto w-fit max-w-[90%] break-words rounded-xl p-3"
                            style={{ background: visitor, color: contrast(visitor) }}>{message}</p>)}
                        {!!messages.length && <p role="status" className="text-xs opacity-85">Preview message added. Live replies are available in the separate AI test.</p>}
                        {showContact && <div className="space-y-1 rounded-xl p-2" style={{ background: assistant, color: contrast(assistant) }}>
                            <p dir="auto">{widget.supportMessage}</p>{widget.email && <p className="break-all">{widget.email}</p>}{widget.whatsapp && <p>WhatsApp {widget.whatsapp}</p>}
                        </div>}
                    </div>
                    <form className="flex items-center gap-2 px-3 py-2" onSubmit={e => { e.preventDefault(); send(input); }}>
                        <Input aria-label="Simulated message" value={input} onChange={e => setInput(e.target.value)} maxLength={400} placeholder={widget.placeholder}
                            className="min-w-0 bg-white text-sm text-black"/>
                        <button type="submit" aria-label="Send simulated message" className="grid size-10 shrink-0 place-items-center rounded-lg"
                            style={{ background: widget.primary, color: contrast(widget.primary) }}><Send size={16}/></button>
                    </form>
                    <div className="flex flex-wrap justify-between gap-2 px-3 pb-2 text-xs">
                        <button type="button" className="underline" aria-expanded={showContact} onClick={() => setShowContact(value => !value)}>Support</button>
                        {widget.leads.enabled && <span>Lead capture preview</span>}
                        {widget.showBranding && <span>Blue Lines AI</span>}
                    </div>
                </section>}
                <button type="button" aria-expanded={open} aria-label={open ? 'Close widget preview' : 'Open widget preview'} onClick={() => setOpen(value => !value)}
                    className="grid size-12 shrink-0 place-items-center rounded-full shadow-md"
                    style={{ background: widget.primary, color: contrast(widget.primary) }}><Icon size={22}/></button>
            </div>
        </div>
    </section>;
}
