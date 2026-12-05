'use client';
import { useEffect } from 'react';

export default function GlobalError({ error, reset }) {
    useEffect(() => {
        console.error('[GlobalError Boundary]', error);
        const msg = String(error?.message || error || '');
        const isChunkOrStartupErr =
            /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(msg);

        if (isChunkOrStartupErr && typeof window !== 'undefined') {
            const key = 'hws_global_reload_once';
            const last = Number(sessionStorage.getItem(key) || 0);
            if (Date.now() - last > 10000) {
                sessionStorage.setItem(key, String(Date.now()));
                window.location.reload();
            }
        }
    }, [error]);

    return (
        <html>
            <body style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', background: '#f9fafb', margin: 0, minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
                <div style={{ maxWidth: 420, width: '100%', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 16, padding: 24, textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,0.06)' }}>
                    <h2 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 800, color: '#111827' }}>Recovering Application</h2>
                    <p style={{ margin: '0 0 14px', fontSize: 12, color: '#6b7280' }}>
                        A startup error occurred while loading the interface. Click Reload App to continue.
                    </p>
                    {error?.message && (
                        <div style={{ fontSize: 11, fontFamily: 'monospace', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, color: '#b91c1c', textAlign: 'left', marginBottom: 14, wordBreak: 'break-word' }}>
                            {error.message}
                        </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
                        <button
                            type="button"
                            onClick={() => reset?.()}
                            style={{ padding: '8px 16px', borderRadius: 10, border: '1px solid #d1d5db', background: '#fff', color: '#1f2937', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                        >
                            Try Again
                        </button>
                        <button
                            type="button"
                            onClick={() => window.location.reload()}
                            style={{ padding: '8px 16px', borderRadius: 10, border: 'none', background: '#0B3B7B', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                        >
                            Reload App
                        </button>
                    </div>
                </div>
            </body>
        </html>
    );
}
