'use client';

import { useState } from 'react';
import type { RetrievalReport, RetrievalStatus } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { LoadError, panel } from './dashboard-ui';
import { Button } from './ui/button';

const reasons: Record<RetrievalReport['reason'], string> = {
    no_sources: 'This chatbot has no knowledge sources on this website.',
    excluded_by_draft: 'The saved draft does not select any of this chatbot’s sources.',
    source_not_ready: 'None of the selected sources is Ready.',
    website_url_changed: 'The registered website URL changed after indexing.',
    no_indexed_documents: 'The selected Ready sources have no indexed documents.',
    embedding_model_mismatch: 'The indexed documents use a different embedding model or have no model recorded.',
    no_eligible_chunks: 'There are no searchable chunks in the eligible documents.',
    awaiting_query: 'The corpus is eligible. Send a factual test question to see similarity scores.',
    below_threshold: 'No eligible passage met the configured similarity threshold.',
    matched: 'At least one passage met the configured similarity threshold.',
};

function Metrics({ report }: { report: RetrievalReport }) {
    const hybrid = report.strategy === 'hybrid';
    const outcome = hybrid && report.reason === 'below_threshold' ? 'No passage passed the semantic cutoff or the keyword coverage requirement.'
        : hybrid && report.reason === 'matched' ? 'Passages passed the semantic cutoff, keyword coverage requirement, or both.'
            : reasons[report.reason];
    return <div className="space-y-2 text-sm">
        <p>{outcome}</p>
        {report.contextUsed && <p className="text-muted-foreground">Semantic search used a previous visitor topic.</p>}
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">
            <div><dt>Eligible documents</dt><dd>{report.eligibleDocumentCount}</dd></div>
            <div><dt>Eligible chunks</dt><dd>{report.eligibleChunkCount}</dd></div>
            <div><dt>Highest semantic similarity</dt><dd>{report.highestSimilarity?.toFixed(4) ?? '—'}</dd></div>
            <div><dt>Semantic threshold</dt><dd>{report.threshold}</dd></div>
            <div><dt>Matched passages</dt><dd>{report.matchedPassageCount}
                {Boolean(report.keywordOnlyPassageCount) && ` (${report.keywordOnlyPassageCount} keyword-only)`}</dd></div>
        </dl>
        {!!report.comparison.length && <table className="text-left">
            <caption className="mb-1 text-left text-muted-foreground">Semantic-only passage counts at each threshold</caption>
            <thead><tr><th scope="col" className="pr-5">Threshold</th><th scope="col">Matched passages</th></tr></thead>
            <tbody>{report.comparison.map(item => <tr key={item.threshold}>
                <td>{item.threshold}{item.threshold === report.threshold && ' (configured)'}</td><td>{item.matchedPassageCount}</td>
            </tr>)}</tbody>
        </table>}
        {!!report.candidates.length && <div className="overflow-x-auto">
            <table className="w-full text-left">
                <caption className="mb-1 text-left text-muted-foreground">Ranked candidate passages</caption>
                <thead><tr><th scope="col" className="pr-3">Document</th><th scope="col" className="pr-3">Semantic</th>
                    {hybrid && <><th scope="col" className="pr-3">Keyword</th><th scope="col" className="pr-3">Combined</th>
                        <th scope="col">Admission</th></>}</tr></thead>
                <tbody>{report.candidates.map((candidate, index) => <tr key={index}>
                    <td className="pr-3">{candidate.title}</td><td className="pr-3">{candidate.score.toFixed(4)}</td>
                    {hybrid && <><td className="pr-3">{candidate.keywordScore?.toFixed(4) ?? '—'}</td>
                        <td className="pr-3">{candidate.combinedScore?.toFixed(4) ?? '—'}</td>
                        <td className="capitalize">{candidate.admission ?? '—'}</td></>}
                </tr>)}</tbody>
            </table>
        </div>}
    </div>;
}

export function RetrievalDiagnostics({ path, report }: { path: string; report?: RetrievalReport }) {
    const [result, setResult] = useState<{ enabled: boolean; status: RetrievalStatus | null }>();
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    async function refresh() {
        setLoading(true);
        setError('');
        try { setResult(await api(path)); }
        catch (error) { setError(error instanceof Error ? error.message : 'Retrieval diagnostics are unavailable.'); }
        finally { setLoading(false); }
    }

    return <details className={`${panel} space-y-4 p-5`} onToggle={event => {
        if (event.currentTarget.open && !result && !loading && !error) void refresh();
    }}>
        <summary className="cursor-pointer font-semibold">Retrieval diagnostics</summary>
        <Button variant="outline" type="button" disabled={loading} onClick={() => void refresh()}>
            {loading ? 'Checking corpus…' : 'Refresh corpus'}
        </Button>
        {error && <LoadError message={error}/>}
        {result && !result.enabled && <p className="text-sm">Retrieval is disabled in this development environment.</p>}
        {result?.status && <div className="space-y-3">
            <h3 className="font-medium">Indexed corpus</h3>
            <p className="text-sm text-muted-foreground">{result.status.selectionMode === 'draft' ? 'Saved draft selection' : 'Legacy chatbot assignment'}
                {' · '}{result.status.embeddingModel}{' · '}{result.status.vectorDimensions} vector dimensions</p>
            <Metrics report={result.status.report}/>
            <ul className="space-y-2 text-sm">
                {result.status.sources.map(source => <li key={source.id} className="rounded-lg border border-border p-3">
                    <p className="font-medium">{source.title} · {source.type} · {source.status}</p>
                    <p>{source.selected ? 'Selected' : 'Excluded from saved draft'}
                        {!source.currentWebsite && ' · Website URL changed'}</p>
                    <p>{source.indexedDocumentCount} indexed documents · {source.indexedChunkCount} indexed chunks
                        {' · '}{source.embeddingCount} embeddings · {source.eligibleChunkCount} eligible chunks</p>
                    <p className="text-muted-foreground">Indexed models {source.embeddingModels.join(', ') || '—'}</p>
                    {source.type === 'pdf' && <p className="text-muted-foreground">{source.indexedCharacters} indexed characters
                        {' · '}{source.suspectTextChunkCount} chunks with replacement characters or no letters or numbers</p>}
                </li>)}
            </ul>
        </div>}
        {report && <div className="space-y-2">
            <h3 className="font-medium">Latest retrieval attempt</h3>
            <Metrics report={report}/>
        </div>}
    </details>;
}
