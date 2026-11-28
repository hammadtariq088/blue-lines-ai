'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { registrationMonths } from '@/lib/dashboard-data';

export function RegistrationChart({ months }: { months: ReturnType<typeof registrationMonths> }) {
    return <figure className="mt-5 min-w-0">
        <figcaption className="sr-only">Website registrations by month, UTC</figcaption>
        <div className="h-52 min-w-0" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <BarChart data={months} accessibilityLayer={false} margin={{ left: -20, right: 6, top: 8 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)"/>
                    <XAxis dataKey="label" tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }} tickLine={false} axisLine={false}/>
                    <YAxis allowDecimals={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }} tickLine={false} axisLine={false}/>
                    <Tooltip cursor={{ fill: 'var(--muted)' }} contentStyle={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}/>
                    <Bar dataKey="count" name="Registrations" fill="var(--primary)" radius={[5, 5, 0, 0]} maxBarSize={42} isAnimationActive={false}/>
                </BarChart>
            </ResponsiveContainer>
        </div>
        <ul className="sr-only">{months.map(month => <li key={month.key}>{month.label}: {month.count} registrations</li>)}</ul>
    </figure>;
}
