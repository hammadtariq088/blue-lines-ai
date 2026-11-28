'use client';

import { Bot, BookOpen, ContactRound, Inbox, MessageSquare, Plug, Globe2 } from 'lucide-react';
import Link from 'next/link';
import { Empty, PageHeading, panel } from './dashboard-ui';
import { Button } from './ui/button';
import { useWorkspace } from './workspace-context';

const modules = {
    chatbots: { title: 'Chatbots', description: 'Review assistant configuration for your websites.', empty: 'Chatbot management is not configured', detail: 'Assistant creation and runtime configuration will be available in a future phase.', icon: Bot },
    'knowledge-base': { title: 'Knowledge Base', description: 'Organize the sources your assistants can reference.', empty: 'Knowledge ingestion is not configured', detail: 'Sources and documents will appear here when ingestion is available.', icon: BookOpen },
    leads: { title: 'Leads', description: 'Review contacts collected by your website assistants.', empty: 'Lead capture is not configured', detail: 'Captured contacts will appear here when a chatbot starts collecting leads.', icon: ContactRound },
    conversations: { title: 'Conversations', description: 'Review conversations across your website assistants.', empty: 'Inbox not configured', detail: 'Conversation history will appear here when the chatbot runtime is enabled.', icon: Inbox },
    integrations: { title: 'Integrations', description: 'Review connection status for your workspace.', empty: 'Integrations are not configured', detail: 'Connections will appear here as they become available.', icon: Plug },
};

export function FutureModule({ module }: { module: keyof typeof modules }) {
    const { website, organization } = useWorkspace();
    const item = modules[module];
    return <>
        <PageHeading title={item.title} description={item.description}/>
        <p className="mb-4 break-words text-sm text-muted-foreground">{website?.name ?? organization?.name ?? 'Workspace'}</p>
        {module === 'conversations' ? <div className={`${panel} grid overflow-hidden md:grid-cols-[minmax(0,1fr)_minmax(0,1.85fr)]`}>
            <section className="border-b border-border md:border-r md:border-b-0"><h2 className="border-b border-border p-4 text-sm font-semibold">Inbox</h2><Empty icon={Inbox} title={item.empty} description={item.detail}/></section>
            <section><h2 className="border-b border-border p-4 text-sm font-semibold">Conversation details</h2><Empty icon={MessageSquare} title="No conversation selected" description="A selected conversation will open here."/></section>
        </div> : module === 'integrations' ? <div className="grid gap-4 md:grid-cols-2">
            <section className={panel}><Empty icon={Plug} title={item.empty} description={item.detail}/></section>
            <section className={panel}><Empty icon={Globe2} title="WordPress connection not configured" description="Website registration stores directory details. Connection setup will be available in a future phase."
                action={<Button asChild variant="outline"><Link href="/websites">View website directory</Link></Button>}/></section>
        </div> : <section className={panel}>
            {module === 'leads' && <div className="hidden grid-cols-3 gap-3 border-b border-border p-4 text-sm font-semibold sm:grid"><span>Contact</span><span>Website</span><span>Captured</span></div>}
            <Empty icon={item.icon} title={item.empty} description={item.detail}/>
        </section>}
    </>;
}
