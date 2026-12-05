'use client';
import React, { useState, useRef } from 'react';
import { apiUrl } from '../../lib/api';

function parseCsvText(text) {
    const rows = [];
    let cur = '';
    let row = [];
    let inQuotes = false;
    const cleaned = String(text || '').replace(/^\uFEFF/, '');

    for (let i = 0; i < cleaned.length; i++) {
        const ch = cleaned[i];
        const next = cleaned[i + 1];
        if (inQuotes) {
            if (ch === '"' && next === '"') {
                cur += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                cur += ch;
            }
        } else {
            if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                row.push(cur.trim());
                cur = '';
            } else if (ch === '\r' && next === '\n') {
                row.push(cur.trim());
                rows.push(row);
                row = [];
                cur = '';
                i++;
            } else if (ch === '\n' || ch === '\r') {
                row.push(cur.trim());
                rows.push(row);
                row = [];
                cur = '';
            } else {
                cur += ch;
            }
        }
    }
    if (cur.length > 0 || row.length > 0) {
        row.push(cur.trim());
        rows.push(row);
    }

    const nonEmpty = rows.filter(r => r.some(c => c !== ''));
    if (nonEmpty.length < 2) return [];

    const headers = nonEmpty[0].map(h => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    const out = [];
    for (let i = 1; i < nonEmpty.length; i++) {
        const cols = nonEmpty[i];
        const obj = {};
        headers.forEach((h, idx) => {
            obj[h] = cols[idx] !== undefined ? cols[idx] : '';
        });
        const name = obj.name || obj.product_name || obj.item_name || obj.title || '';
        if (!name.trim()) continue;
        out.push({
            name: name.trim(),
            category: obj.category || obj.category_name || 'General',
            barcode: obj.barcode || obj.ean || obj.upc || '',
            sku: obj.sku || obj.code || '',
            unit: obj.unit || obj.base_unit || 'Piece',
            purchase_price: parseFloat(obj.purchase_price || obj.cost || obj.buy_price) || 0,
            selling_price: parseFloat(obj.selling_price || obj.wholesale_price || obj.price || obj.sale_price) || 0,
            stock: parseFloat(obj.stock || obj.qty || obj.quantity || obj.opening_stock) || 0,
            minimum_stock: parseFloat(obj.min_stock || obj.minimum_stock) || 5,
            expiry_date: obj.expiry_date || obj.expiry || '',
            secondary_pack_name: obj.secondary_pack_name || obj.carton_name || '',
            secondary_factor: parseFloat(obj.secondary_factor || obj.carton_qty) || 0,
            secondary_purchase_price: parseFloat(obj.secondary_purchase_price) || 0,
            secondary_selling_price: parseFloat(obj.secondary_selling_price) || 0,
            secondary_barcode: obj.secondary_barcode || ''
        });
    }
    return out;
}

const SAMPLE_CSV = [
    'name,category,barcode,sku,unit,purchase_price,selling_price,stock,min_stock,expiry_date,secondary_pack_name,secondary_factor,secondary_purchase_price,secondary_selling_price,secondary_barcode',
    'Nestle Milk Pak 1L,Dairy,8961008211234,MP-1L,Piece,260,290,120,24,2027-06-30,Carton,12,3100,3420,8961008211299',
    'Tapal Danedar 900g,Tea & Beverages,8961003020112,TD-900,Pack,1450,1580,50,10,2027-12-31,,,,,',
    'Lays Classic Salted 34g,Snacks,8961102145011,LAY-34,Piece,42,50,200,30,2027-03-15,Box,24,980,1150,'
].join('\n');

const BulkImportModal = React.memo(function BulkImportModal({ isOpen, onClose, onSuccess, showAlert }) {
    const [parsedItems, setParsedItems] = useState([]);
    const [fileName, setFileName] = useState('');
    const [importing, setImporting] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [progressText, setProgressText] = useState('');
    const fileInputRef = useRef(null);

    if (!isOpen) return null;

    const csvEscape = (val) => {
        const s = val === null || val === undefined ? '' : String(val);
        if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
            return `"${s.replace(/"/g, '""')}"`;
        }
        return s;
    };

    const handleDownloadTemplate = async () => {
        setDownloading(true);
        try {
            const res = await fetch(apiUrl('/api/products'));
            const data = res.ok ? await res.json() : [];
            const list = Array.isArray(data) ? data : (data?.data || []);

            let csvContent = SAMPLE_CSV;
            let downloadName = 'products_bulk_import_template.csv';

            if (list.length > 0) {
                const headerRow = 'name,category,barcode,sku,unit,purchase_price,selling_price,stock,min_stock,expiry_date,secondary_pack_name,secondary_factor,secondary_purchase_price,secondary_selling_price,secondary_barcode';
                const rows = list.map((p) => {
                    const packs = Array.isArray(p.packagings) ? [...p.packagings].sort((a, b) => (Number(a.conversion_factor) || 1) - (Number(b.conversion_factor) || 1)) : [];
                    const basePack = packs.find(pk => Number(pk.conversion_factor) === 1) || packs[0] || {};
                    const secPack = packs.find(pk => Number(pk.conversion_factor) > 1) || null;

                    const cols = [
                        p.product_name || '',
                        p.category_name || 'General',
                        p.variant_barcode || basePack.barcode || '',
                        p.sku || '',
                        p.unit_name || p.unit_symbol || 'Piece',
                        basePack.purchase_price ?? 0,
                        basePack.selling_price ?? 0,
                        p.current_stock ?? 0,
                        p.minimum_stock ?? 5,
                        p.expiry_date || '',
                        secPack ? (secPack.packaging_name || 'Carton') : '',
                        secPack ? (secPack.conversion_factor || '') : '',
                        secPack ? (secPack.purchase_price ?? '') : '',
                        secPack ? (secPack.selling_price ?? '') : '',
                        secPack ? (secPack.barcode || '') : ''
                    ];
                    return cols.map(csvEscape).join(',');
                });
                csvContent = [headerRow, ...rows].join('\n');
                const today = new Date().toISOString().slice(0, 10);
                downloadName = `all_products_${list.length}_${today}.csv`;
            }

            const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = downloadName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            showAlert?.(err.message || 'Failed to download products CSV', 'error', 'Download Error');
        } finally {
            setDownloading(false);
        }
    };

    const handleFileChange = (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setFileName(file.name);
        const reader = new FileReader();
        reader.onload = (ev) => {
            const items = parseCsvText(ev.target?.result || '');
            setParsedItems(items);
            if (items.length === 0) {
                showAlert?.('No valid product rows found in CSV. Make sure the file has a "name" column.', 'warning', 'Empty CSV');
            }
        };
        reader.readAsText(file);
    };

    const handleRunImport = async () => {
        if (parsedItems.length === 0) return;
        setImporting(true);
        let totalImported = 0;
        let totalSkipped = 0;
        const BATCH_SIZE = 3000;

        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token && token !== 'null' && token !== 'undefined') headers['Authorization'] = `Bearer ${token}`;

            for (let start = 0; start < parsedItems.length; start += BATCH_SIZE) {
                const batch = parsedItems.slice(start, start + BATCH_SIZE);
                setProgressText(`Importing ${Math.min(start + batch.length, parsedItems.length).toLocaleString()} / ${parsedItems.length.toLocaleString()} products...`);

                const res = await fetch(apiUrl('/api/products/bulk-import'), {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ items: batch })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Bulk import failed');
                totalImported += Number(data.imported || 0);
                totalSkipped += Number(data.skipped || 0);
            }

            setParsedItems([]);
            setFileName('');
            setProgressText('');
            onSuccess?.();
            onClose();
            showAlert?.(
                `Imported ${totalImported.toLocaleString()} products successfully!${totalSkipped > 0 ? ` (${totalSkipped.toLocaleString()} duplicates/empty rows skipped)` : ''}`,
                'success',
                'Bulk Import Complete'
            );
        } catch (err) {
            showAlert?.(err.message || 'Bulk import failed', 'error', 'Import Error');
        } finally {
            setImporting(false);
            setProgressText('');
        }
    };

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[110] p-3 sm:p-5">
            <div className="bg-white rounded-2xl max-w-3xl w-full p-4 sm:p-6 shadow-2xl border border-gray-200 max-h-[92vh] flex flex-col gap-4">
                <div className="flex items-start justify-between border-b border-gray-100 pb-3">
                    <div>
                        <h3 className="font-black text-gray-900 text-base sm:text-lg">
                            Bulk Import Products (CSV / Excel)
                        </h3>
                        <p className="text-xs text-gray-500 mt-0.5">
                            Upload 100 to 10,000+ mini-mart items in seconds. Missing categories &amp; units are auto-created.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={importing}
                        className="px-2.5 py-1 rounded-lg text-xs font-bold text-gray-500 hover:bg-gray-100 cursor-pointer"
                    >
                        ✕
                    </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-gray-200 rounded-xl p-3">
                    <div className="text-xs text-gray-600">
                        <span className="font-bold text-gray-900">Step 1:</span> Save your Excel sheet as <code className="font-mono bg-white px-1 py-0.5 rounded border border-gray-200">.csv</code> using our template columns.
                    </div>
                    <button
                        type="button"
                        onClick={handleDownloadTemplate}
                        disabled={downloading}
                        className="px-3 py-1.5 rounded-lg bg-[#0B3B7B] hover:bg-[#072B5C] text-white text-xs font-bold cursor-pointer shadow-2xs disabled:opacity-50"
                    >
                        {downloading ? 'Exporting CSV...' : 'Download Sample CSV (All Products)'}
                    </button>
                </div>

                <div className="border-2 border-dashed border-gray-300 rounded-xl p-5 text-center bg-gray-50/60 hover:border-[#0B3B7B] transition-colors">
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept=".csv,text/csv"
                        onChange={handleFileChange}
                        className="hidden"
                    />
                    <button
                        type="button"
                        disabled={importing}
                        onClick={() => fileInputRef.current?.click()}
                        className="px-4 py-2 rounded-xl bg-white hover:bg-blue-50 text-[#0B3B7B] border border-blue-200 font-bold text-xs cursor-pointer shadow-2xs"
                    >
                        {fileName ? `Selected: ${fileName} (Change File)` : 'Choose CSV File to Upload'}
                    </button>
                    {parsedItems.length > 0 && (
                        <div className="mt-2 text-xs font-bold text-emerald-700">
                            ✓ Parsed {parsedItems.length.toLocaleString()} valid product(s) ready to import
                        </div>
                    )}
                </div>

                {parsedItems.length > 0 && (
                    <div className="overflow-auto border border-gray-200 rounded-xl max-h-60">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead className="bg-gray-50 sticky top-0 border-b border-gray-200 text-gray-600 font-bold uppercase text-[10px]">
                                <tr>
                                    <th className="p-2">Name</th>
                                    <th className="p-2">Category</th>
                                    <th className="p-2">Barcode / SKU</th>
                                    <th className="p-2 text-right">Purchase</th>
                                    <th className="p-2 text-right">Sale</th>
                                    <th className="p-2 text-right">Stock</th>
                                    <th className="p-2">Expiry</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {parsedItems.slice(0, 10).map((it, idx) => (
                                    <tr key={idx}>
                                        <td className="p-2 font-bold text-gray-900">{it.name}</td>
                                        <td className="p-2 text-gray-600">{it.category}</td>
                                        <td className="p-2 font-mono text-[11px] text-gray-600">{it.barcode || it.sku || 'Auto'}</td>
                                        <td className="p-2 text-right font-mono">Rs. {it.purchase_price}</td>
                                        <td className="p-2 text-right font-mono font-bold text-emerald-700">Rs. {it.selling_price}</td>
                                        <td className="p-2 text-right font-mono">{it.stock} {it.unit}</td>
                                        <td className="p-2 font-mono text-[11px]">{it.expiry_date || '-'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {parsedItems.length > 10 && (
                            <div className="p-2 text-center text-[11px] text-gray-500 bg-gray-50 border-t border-gray-100">
                                ...and {(parsedItems.length - 10).toLocaleString()} more products
                            </div>
                        )}
                    </div>
                )}

                {progressText && (
                    <div className="text-xs font-bold text-[#0B3B7B] bg-blue-50 border border-blue-200 rounded-xl px-3 py-2 text-center">
                        {progressText}
                    </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={importing}
                        className="px-4 py-2 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50 cursor-pointer"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={handleRunImport}
                        disabled={importing || parsedItems.length === 0}
                        className="px-5 py-2 rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-bold shadow-2xs cursor-pointer disabled:opacity-50"
                    >
                        {importing ? 'Importing...' : `Import ${parsedItems.length.toLocaleString()} Product(s)`}
                    </button>
                </div>
            </div>
        </div>
    );
});

export default BulkImportModal;
