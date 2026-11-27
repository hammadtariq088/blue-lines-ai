import './globals.css';
import { Providers } from '@/components/providers';
export const metadata = { title: 'Blue Lines AI | Blue Lines Tech', description: 'Your workspace for connected customer experiences.' };
export default function RootLayout({ children }: {
    children: React.ReactNode;
}) { return <html lang='en' suppressHydrationWarning><body><Providers>{children}</Providers></body></html>; }
