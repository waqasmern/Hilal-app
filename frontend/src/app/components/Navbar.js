'use client';
import React, { useState, useEffect, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { QRCodeSVG } from 'qrcode.react';
import { toggleSidebar } from '../../store';
import { apiUrl, getApiBase } from '../../lib/api';
import { IconMenu, IconClose, IconRefresh } from './Icons';

export default function Navbar() {
    const dispatch = useDispatch();
    const settings = useSelector(state => state.settings);
    const [mounted, setMounted] = useState(false);
    const [lanInfo, setLanInfo] = useState(null);
    const [lanLoading, setLanLoading] = useState(false);
    const [lanModalOpen, setLanModalOpen] = useState(false);
    const [copied, setCopied] = useState(false);

    const fetchLanInfo = useCallback(async () => {
        setLanLoading(true);
        try {
            const res = await fetch(apiUrl('/api/network-info'), { cache: 'no-store' });
            if (res.ok) {
                const data = await res.json();
                setLanInfo(data);
            } else {
                setLanInfo(null);
            }
        } catch (_) {
            setLanInfo(null);
        } finally {
            setLanLoading(false);
        }
    }, []);

    useEffect(() => {
        setMounted(true);
        fetchLanInfo();
        const interval = setInterval(fetchLanInfo, 30000);
        return () => clearInterval(interval);
    }, [fetchLanInfo]);

    const isLanActive = !!(lanInfo && lanInfo.primaryIp && lanInfo.primaryIp !== '127.0.0.1');
    const displayIp = isLanActive
        ? `${lanInfo.primaryIp}:${lanInfo.port || 5000}`
        : (lanInfo ? 'Local Only' : 'Offline');

    const handleCopyUrl = () => {
        if (lanInfo?.lanUrl && typeof navigator !== 'undefined' && navigator.clipboard) {
            navigator.clipboard.writeText(lanInfo.lanUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        }
    };

    return (
        <>
            <header className="h-16 bg-white border-b border-gray-200 px-3 sm:px-6 flex items-center justify-between sticky top-0 z-30 shadow-xs">
                {/* Left: Mobile Hamburger & Brand */}
                <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                    <button
                        onClick={() => dispatch(toggleSidebar())}
                        className="lg:hidden p-2 rounded-xl text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer"
                        aria-label="Toggle Navigation"
                    >
                        <IconMenu className="w-5 h-5" />
                    </button>
                    <div className="w-10 h-10 rounded-xl bg-white border border-gray-100 flex items-center justify-center shrink-0 shadow-2xs overflow-hidden">
                        {settings?.shop_logo ? (
                            <img
                                src={settings.shop_logo}
                                alt={settings?.shop_name || 'Hilal Foods'}
                                className="w-full h-full object-contain p-1"
                            />
                        ) : (
                            <span className="font-black text-[#0B3B7B] text-xs">
                                {settings?.shop_name ? settings.shop_name.slice(0, 3).toUpperCase() : 'HFS'}
                            </span>
                        )}
                    </div>
                    <div className="min-w-0">
                        <h1 className="text-base sm:text-lg font-black text-[#0B3B7B] tracking-tight leading-tight uppercase truncate">
                            {settings?.shop_name || 'Hilal Foods Solutions'}
                        </h1>
                        <p className="text-[11px] font-bold text-gray-400 tracking-wider hidden sm:block truncate">
                            {settings?.shop_tagline || settings?.shop_subtitle || 'Wholesale & Retail Distribution'}
                        </p>
                    </div>
                </div>

                {/* Right: Live LAN Status & Connect Devices QR Button */}
                <div className="flex items-center gap-2 shrink-0">
                    {mounted && (
                        <button
                            type="button"
                            onClick={() => {
                                setLanModalOpen(true);
                                fetchLanInfo();
                            }}
                            className={`flex items-center gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer shadow-2xs active:scale-95 ${
                                isLanActive
                                    ? 'bg-emerald-50 hover:bg-emerald-100/80 border-emerald-200 text-emerald-900'
                                    : 'bg-rose-50 hover:bg-rose-100/80 border-rose-200 text-rose-800'
                            }`}
                            title="Click to open LAN QR Code & connect mobile/other devices"
                        >
                            {/* Live Status Dot */}
                            <span className="relative flex h-2.5 w-2.5 shrink-0">
                                {isLanActive && (
                                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                )}
                                <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${isLanActive ? 'bg-emerald-500' : 'bg-rose-500'}`}></span>
                            </span>

                            {/* Status & IP */}
                            <div className="flex flex-col items-start leading-tight text-left">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider">
                                    {isLanActive ? 'LAN Active' : 'LAN Offline'}
                                </span>
                                <span className="font-mono text-[11px] font-black opacity-90 hidden sm:inline">
                                    {displayIp}
                                </span>
                            </div>

                            {/* QR Code Icon */}
                            <svg className="w-4 h-4 shrink-0 opacity-80 ml-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 013.75 9.375v-4.5zM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 01-1.125-1.125v-4.5zM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0113.5 9.375v-4.5z" />
                                <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 6.75h.75v.75h-.75v-.75zM6.75 16.5h.75v.75h-.75v-.75zM16.5 6.75h.75v.75h-.75v-.75zM13.5 13.5h.75v.75h-.75v-.75zM13.5 19.5h.75v.75h-.75v-.75zM19.5 13.5h.75v.75h-.75v-.75zM19.5 19.5h.75v.75h-.75v-.75zM16.5 16.5h.75v.75h-.75v-.75z" />
                            </svg>
                        </button>
                    )}
                </div>
            </header>

            {/* LAN CONNECT & QR CODE MODAL */}
            {lanModalOpen && (
                <div
                    className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-3 sm:p-4"
                    onClick={() => setLanModalOpen(false)}
                >
                    <div
                        className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl border border-gray-200"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div className="flex items-start justify-between gap-2 border-b border-gray-100 pb-3">
                            <div>
                                <h3 className="font-black text-gray-900 text-base flex items-center gap-2">
                                    <span>🌐</span>
                                    <span>Connect Mobile &amp; LAN Devices</span>
                                </h3>
                                <p className="text-[11px] text-gray-500 mt-0.5">
                                    Scan QR code or open the IP below on any device on the same Wi-Fi / Ethernet router.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setLanModalOpen(false)}
                                className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg cursor-pointer"
                            >
                                <IconClose className="w-4 h-4" />
                            </button>
                        </div>

                        {/* Status Row */}
                        <div className="flex items-center justify-between bg-slate-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs">
                            <div className="flex items-center gap-2">
                                <span className={`w-2.5 h-2.5 rounded-full ${isLanActive ? 'bg-emerald-500' : 'bg-rose-500'}`}></span>
                                <span className={`font-extrabold ${isLanActive ? 'text-emerald-800' : 'text-rose-700'}`}>
                                    {isLanActive ? 'LAN Server Active' : 'LAN Not Detected (Local Only)'}
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={fetchLanInfo}
                                disabled={lanLoading}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-gray-100 border border-gray-200 text-[11px] font-bold text-gray-700 cursor-pointer disabled:opacity-50"
                            >
                                <IconRefresh className={`w-3 h-3 ${lanLoading ? 'animate-spin' : ''}`} />
                                <span>Refresh</span>
                            </button>
                        </div>

                        {/* QR Code Card */}
                        <div className="flex flex-col items-center justify-center bg-blue-50/40 border border-blue-200/80 rounded-2xl p-5 space-y-3">
                            {isLanActive && lanInfo?.lanUrl ? (
                                <>
                                    <div className="p-3 bg-white rounded-2xl border border-gray-200 shadow-xs">
                                        <QRCodeSVG value={lanInfo.lanUrl} size={172} />
                                    </div>
                                    <div className="w-full space-y-2 text-center">
                                        <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#0B3B7B]">
                                            Server PC: {lanInfo.hostname || 'Main PC'}
                                        </div>
                                        <div className="font-mono font-black text-sm text-gray-900 bg-white px-3 py-2 rounded-xl border border-gray-200 break-all">
                                            {lanInfo.lanUrl}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleCopyUrl}
                                            className="w-full py-2 bg-[#0B3B7B] hover:bg-[#072B5C] text-white rounded-xl font-bold text-xs cursor-pointer transition-colors"
                                        >
                                            {copied ? 'Copied LAN URL ✓' : 'Copy LAN URL'}
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <div className="py-6 text-center space-y-1.5">
                                    <div className="text-sm font-extrabold text-rose-700">No LAN Network IP Found</div>
                                    <p className="text-xs text-gray-500 max-w-xs">
                                        Connect this PC to a Wi-Fi or Ethernet router and click <strong>Refresh</strong> to generate the LAN QR code.
                                    </p>
                                    <div className="text-[11px] font-mono text-gray-600 pt-1">
                                        Current API: {getApiBase()}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Extra IPv4 Interfaces (if multiple adapters exist) */}
                        {lanInfo?.ips && lanInfo.ips.length > 1 && (
                            <div className="text-[11px] bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-1">
                                <div className="font-bold text-gray-700">All Detected Network IPs:</div>
                                <div className="flex flex-wrap gap-1.5">
                                    {lanInfo.ips.map((ip, idx) => (
                                        <span key={idx} className="px-2 py-0.5 bg-white border border-gray-200 rounded font-mono font-bold text-[10.5px] text-gray-800">
                                            {ip.interface}: {ip.address}:{lanInfo.port || 5000}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </>
    );
}
