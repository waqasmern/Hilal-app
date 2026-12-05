'use client';
import { useEffect } from 'react';

export default function AppError({ error, reset }) {
    useEffect(() => {
        console.error('[AppError Boundary]', error);
        const msg = String(error?.message || error || '');
        const isChunkOrStartupErr =
            /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(msg);

        if (isChunkOrStartupErr && typeof window !== 'undefined') {
            const key = 'hws_auto_reload_once';
            const last = Number(sessionStorage.getItem(key) || 0);
            if (Date.now() - last > 10000) {
                sessionStorage.setItem(key, String(Date.now()));
                window.location.reload();
            }
        }
    }, [error]);

    return (
        <div className="min-h-[70vh] flex items-center justify-center p-4 bg-gray-50">
            <div className="max-w-md w-full bg-white rounded-2xl border border-gray-200 shadow-lg p-6 text-center space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto text-xl font-black">
                    !
                </div>
                <div className="space-y-1">
                    <h2 className="text-lg font-black text-gray-900">Something went wrong</h2>
                    <p className="text-xs text-gray-500">
                        A temporary client error occurred while loading this page. Click Reload to recover cleanly.
                    </p>
                </div>
                {error?.message && (
                    <div className="text-[11px] font-mono text-left bg-slate-50 border border-gray-200 rounded-xl p-3 text-rose-700 break-words max-h-28 overflow-auto">
                        {error.message}
                    </div>
                )}
                <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                        type="button"
                        onClick={() => reset?.()}
                        className="px-4 py-2 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-gray-800 text-xs font-bold cursor-pointer"
                    >
                        Try Again
                    </button>
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="px-4 py-2 rounded-xl bg-[#0B3B7B] hover:bg-[#072B5C] text-white text-xs font-bold cursor-pointer shadow-xs"
                    >
                        Reload App
                    </button>
                </div>
            </div>
        </div>
    );
}
