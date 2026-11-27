import { Bot } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
export default function Page() { return <><h1 className='text-3xl font-bold'>Chatbots</h1><p className='mt-3 text-muted-foreground'>A home for your future AI assistants.</p><section className='mt-8 border border-border bg-card rounded-2xl p-12 text-center'><Bot size={44} className='text-primary mx-auto mb-5'/><h2 className='text-2xl font-semibold'>First, lay the groundwork</h2><p className='max-w-lg mx-auto mt-4 mb-6 text-muted-foreground'>Chatbot creation, knowledge ingestion, and AI conversations are planned for future phases. Register your websites now to prepare your workspace.</p><Button asChild><Link href='/websites'>Manage websites</Link></Button></section></>; }
