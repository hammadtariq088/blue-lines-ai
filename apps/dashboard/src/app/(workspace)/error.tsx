'use client';
import { Button } from '@/components/ui/button';
export default function ErrorPage({ reset }: {
    reset: () => void;
}) { return <div role='alert'><h1 className='text-2xl font-bold'>Unable to load this page</h1><p className='my-4'>Check your connection and try again.</p><Button onClick={reset}>Try again</Button></div>; }
