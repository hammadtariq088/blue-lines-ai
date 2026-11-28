import {
    LayoutDashboard, Building2, Globe2, Bot, BookOpen, MessagesSquare,
    ContactRound, ChartNoAxesCombined, Plug, Settings,
} from 'lucide-react';

export const navigation = [
    { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
    { href: '/organizations', label: 'Organizations', icon: Building2 },
    { href: '/websites', label: 'Websites', icon: Globe2 },
    { href: '/chatbots', label: 'Chatbots', icon: Bot },
    { href: '/knowledge-base', label: 'Knowledge Base', icon: BookOpen },
    { href: '/conversations', label: 'Conversations', icon: MessagesSquare },
    { href: '/leads', label: 'Leads', icon: ContactRound },
    { href: '/analytics', label: 'Analytics', icon: ChartNoAxesCombined },
    { href: '/integrations', label: 'Integrations', icon: Plug },
    { href: '/settings', label: 'Settings', icon: Settings },
] as const;
