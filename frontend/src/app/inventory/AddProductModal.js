'use client';
import React, { useState, useEffect, useRef, memo } from 'react';
import { apiUrl, resolveMediaUrl } from '../../lib/api';
import { playBarcodeBeep } from '../../lib/barcodeGenerator';
import {
    IconClose, IconProducts, IconCheck, IconSync,
    IconBox, IconBolt, IconLayers, IconPackage,
    IconArrowRight, IconSparkles, IconTag, IconReceipt, IconBarcode
} from '../components/Icons';

const generateBarcode = (prefix = '896') => {
    const timestamp = Date.now().toString().slice(-7);
    const random = Math.floor(100 + Math.random() * 900);
    return `${prefix}${timestamp}${random}`;
};

const AddProductModal = memo(function AddProductModal({
    isOpen,
    onClose,
    categories = [],
    units = [],
    packagingTypes = [],
    onSuccess,
    showAlert
}) {
    const [newProductName, setNewProductName] = useState('');
    const [newProductImage, setNewProductImage] = useState('');
    const [uploadingImage, setUploadingImage] = useState(false);
    const [saving, setSaving] = useState(false);
    const [newVariantName, setNewVariantName] = useState('Standard');
    const [newCategoryId, setNewCategoryId] = useState('');
    const [newBaseUnitId, setNewBaseUnitId] = useState('');
    const [newBaseBarcode, setNewBaseBarcode] = useState('');
    const [newPieceBuyPrice, setNewPieceBuyPrice] = useState('');
    const [newPieceSalePrice, setNewPieceSalePrice] = useState('');
    const [newIsEssential, setNewIsEssential] = useState(false);
    const [newInitialStock, setNewInitialStock] = useState('0');
    const [newExpiryDate, setNewExpiryDate] = useState('');

    // Bulk / Carton Packaging State
    const [hasCartonPackaging, setHasCartonPackaging] = useState(true);
    const [newBulkPackagingTypeId, setNewBulkPackagingTypeId] = useState('');
    const [newConversionFactor, setNewConversionFactor] = useState('4');
    const [newCartonBuyPrice, setNewCartonBuyPrice] = useState('');
    const [newCartonSalePrice, setNewCartonSalePrice] = useState('');
    const [newCartonBarcode, setNewCartonBarcode] = useState('');

    // Inner Packaging State
    const [hasInnerPackaging, setHasInnerPackaging] = useState(false);
    const [newInnerPackagingTypeId, setNewInnerPackagingTypeId] = useState('');
    const [newCartonPacketsCount, setNewCartonPacketsCount] = useState('4');
    const [newInnerPiecesCount, setNewInnerPiecesCount] = useState('50');
    const [newInnerBuyPrice, setNewInnerBuyPrice] = useState('');
    const [newInnerSalePrice, setNewInnerSalePrice] = useState('');
    const [newInnerBarcode, setNewInnerBarcode] = useState('');

    // Barcode Scanner State & Refs (supports USB/wireless barcode gun without submitting form)
    const [scanningField, setScanningField] = useState(null); // 'base' | 'carton' | 'inner' | null
    const [scannedField, setScannedField] = useState(null);
    const baseBarcodeRef = useRef(null);
    const cartonBarcodeRef = useRef(null);
    const innerBarcodeRef = useRef(null);

    const startBarcodeScan = (field, setter, inputRef) => {
        setScanningField(field);
        setScannedField(null);
        setter('');
        setTimeout(() => {
            if (inputRef?.current) {
                inputRef.current.focus();
                inputRef.current.select();
            }
        }, 20);
    };

    const handleBarcodeKeyDown = (e, field, setter) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const cleaned = String(e.currentTarget.value || '').trim().replace(/^\*+|\*+$/g, '').trim();
            if (cleaned) {
                setter(cleaned);
                playBarcodeBeep();
                setScanningField(null);
                setScannedField(field);
                setTimeout(() => setScannedField(prev => (prev === field ? null : prev)), 1800);
            } else {
                setScanningField(null);
            }
        } else if (e.key === 'Escape' && scanningField === field) {
            setScanningField(null);
        }
    };

    // Reset form with fresh barcodes whenever modal opens
    useEffect(() => {
        if (!isOpen) return;
        setNewProductName('');
        setNewProductImage('');
        setNewVariantName('Standard');
        setNewInitialStock('0');
        setNewExpiryDate('');
        setNewBaseBarcode(generateBarcode('896'));
        setNewCartonBarcode(generateBarcode('897'));
        setNewInnerBarcode(generateBarcode('898'));
        setNewPieceBuyPrice('');
        setNewPieceSalePrice('');
        setHasCartonPackaging(true);
        setHasInnerPackaging(false);
        setNewConversionFactor('4');
        setNewCartonPacketsCount('4');
        setNewInnerPiecesCount('50');
        setNewCartonBuyPrice('');
        setNewCartonSalePrice('');
        setNewInnerBuyPrice('');
        setNewInnerSalePrice('');
        setNewIsEssential(false);
        if (categories.length > 0) setNewCategoryId(categories[0].id);
        if (units.length > 0) setNewBaseUnitId(units[0].id);
        if (packagingTypes.length > 0) {
            const ctn = packagingTypes.find(p => p.name.toLowerCase() === 'carton') || packagingTypes[0];
            const pkt = packagingTypes.find(p => p.name.toLowerCase() === 'packet') || packagingTypes[0];
            setNewBulkPackagingTypeId(ctn.id);
            setNewInnerPackagingTypeId(pkt.id);
        }
    }, [isOpen, categories, units, packagingTypes]);

    if (!isOpen) return null;

    const handleImageUpload = async (file) => {
        if (!file) return;
        if (!file.type || !file.type.startsWith('image/')) {
            showAlert('Please select an image file (PNG, JPG, WebP, etc.)', 'warning');
            return;
        }
        if (file.size > 10 * 1024 * 1024) {
            showAlert('Image file size must be less than 10MB', 'warning');
            return;
        }
        setUploadingImage(true);
        const formData = new FormData();
        formData.append('image', file);
        try {
            const token = localStorage.getItem('token');
            const headers = {};
            if (token) headers['Authorization'] = `Bearer ${token}`;
            const res = await fetch(apiUrl('/api/upload'), { method: 'POST', headers, body: formData });
            const data = await res.json();
            if (res.ok && data.url) {
                setNewProductImage(data.url);
            } else {
                showAlert(data.error || 'Failed to upload image', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        } finally {
            setUploadingImage(false);
        }
    };

    const handleBulkBuyChange = (val) => {
        setNewCartonBuyPrice(val);
        const cBuy = parseFloat(val);
        if (isNaN(cBuy) || val === '') {
            if (val === '') {
                if (hasInnerPackaging) setNewInnerBuyPrice('');
                setNewPieceBuyPrice('');
            }
            return;
        }
        if (hasInnerPackaging) {
            const pkts = parseFloat(newCartonPacketsCount) || 1;
            const pcs = parseFloat(newInnerPiecesCount) || 1;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setNewInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
            setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        } else {
            const factor = parseFloat(newConversionFactor) || 1;
            if (factor > 0) {
                const calcBuy = cBuy / factor;
                setNewPieceBuyPrice(String(calcBuy % 1 === 0 ? calcBuy : Math.round(calcBuy * 100) / 100));
            }
        }
    };

    const handleBulkSaleChange = (val) => {
        setNewCartonSalePrice(val);
        const cSale = parseFloat(val);
        if (isNaN(cSale) || val === '') {
            if (val === '') {
                if (hasInnerPackaging) setNewInnerSalePrice('');
                setNewPieceSalePrice('');
            }
            return;
        }
        if (hasInnerPackaging) {
            const pkts = parseFloat(newCartonPacketsCount) || 1;
            const pcs = parseFloat(newInnerPiecesCount) || 1;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setNewInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
            setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else {
            const factor = parseFloat(newConversionFactor) || 1;
            if (factor > 0) {
                const calcSale = cSale / factor;
                setNewPieceSalePrice(String(calcSale % 1 === 0 ? calcSale : Math.round(calcSale * 100) / 100));
            }
        }
    };

    const handleInnerBuyChange = (val) => {
        setNewInnerBuyPrice(val);
        const inBuy = parseFloat(val);
        if (isNaN(inBuy) || val === '') return;
        const pkts = parseFloat(newCartonPacketsCount) || 1;
        const pcs = parseFloat(newInnerPiecesCount) || 1;
        const cBuy = inBuy * pkts;
        const pcBuy = pcs > 0 ? inBuy / pcs : 0;
        setNewCartonBuyPrice(String(Math.round(cBuy)));
        setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
    };

    const handleInnerSaleChange = (val) => {
        setNewInnerSalePrice(val);
        const inSale = parseFloat(val);
        if (isNaN(inSale) || val === '') return;
        const pkts = parseFloat(newCartonPacketsCount) || 1;
        const pcs = parseFloat(newInnerPiecesCount) || 1;
        const cSale = inSale * pkts;
        const pcSale = pcs > 0 ? inSale / pcs : 0;
        setNewCartonSalePrice(String(Math.round(cSale)));
        setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
    };

    const handleCartonPacketsCountChange = (val) => {
        setNewCartonPacketsCount(val);
        const pkts = parseFloat(val) || 1;
        const pcs = parseFloat(newInnerPiecesCount) || 1;
        setNewConversionFactor(String(pkts * pcs));
        if (newCartonBuyPrice !== '') {
            const cBuy = parseFloat(newCartonBuyPrice) || 0;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setNewInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
            setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        } else if (newInnerBuyPrice !== '') {
            const inBuy = parseFloat(newInnerBuyPrice) || 0;
            setNewCartonBuyPrice(String(Math.round(inBuy * pkts)));
        }
        if (newCartonSalePrice !== '') {
            const cSale = parseFloat(newCartonSalePrice) || 0;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setNewInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
            setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else if (newInnerSalePrice !== '') {
            const inSale = parseFloat(newInnerSalePrice) || 0;
            setNewCartonSalePrice(String(Math.round(inSale * pkts)));
        }
    };

    const handleInnerPiecesCountChange = (val) => {
        setNewInnerPiecesCount(val);
        const pkts = parseFloat(newCartonPacketsCount) || 1;
        const pcs = parseFloat(val) || 1;
        setNewConversionFactor(String(pkts * pcs));
        if (newInnerBuyPrice !== '') {
            const inBuy = parseFloat(newInnerBuyPrice) || 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        } else if (newCartonBuyPrice !== '') {
            const cBuy = parseFloat(newCartonBuyPrice) || 0;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        }
        if (newInnerSalePrice !== '') {
            const inSale = parseFloat(newInnerSalePrice) || 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else if (newCartonSalePrice !== '') {
            const cSale = parseFloat(newCartonSalePrice) || 0;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        }
    };

    const handleConversionFactorChange = (val) => {
        setNewConversionFactor(val);
        const factor = parseFloat(val) || 1;
        if (factor > 0) {
            if (newCartonBuyPrice !== '') {
                const cBuy = parseFloat(newCartonBuyPrice) || 0;
                const calcBuy = cBuy / factor;
                setNewPieceBuyPrice(String(calcBuy % 1 === 0 ? calcBuy : Math.round(calcBuy * 100) / 100));
            }
            if (newCartonSalePrice !== '') {
                const cSale = parseFloat(newCartonSalePrice) || 0;
                const calcSale = cSale / factor;
                setNewPieceSalePrice(String(calcSale % 1 === 0 ? calcSale : Math.round(calcSale * 100) / 100));
            }
        }
    };

    const handleCalculatePieceFromCarton = () => {
        if (hasInnerPackaging) {
            const pkts = parseFloat(newCartonPacketsCount) || 1;
            const pcs = parseFloat(newInnerPiecesCount) || 1;
            const cBuy = parseFloat(newCartonBuyPrice) || 0;
            const cSale = parseFloat(newCartonSalePrice) || 0;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setNewInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
            setNewInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
            setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
            setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else {
            const factor = parseFloat(newConversionFactor) || 1;
            if (factor > 0) {
                const cBuy = parseFloat(newCartonBuyPrice) || 0;
                const cSale = parseFloat(newCartonSalePrice) || 0;
                const calcBuy = cBuy / factor;
                const calcSale = cSale / factor;
                setNewPieceBuyPrice(String(calcBuy % 1 === 0 ? calcBuy : Math.round(calcBuy * 100) / 100));
                setNewPieceSalePrice(String(calcSale % 1 === 0 ? calcSale : Math.round(calcSale * 100) / 100));
            }
        }
    };

    const handleCalculateCartonFromPiece = () => {
        if (hasInnerPackaging) {
            const pkts = parseFloat(newCartonPacketsCount) || 1;
            const pcs = parseFloat(newInnerPiecesCount) || 1;
            const pBuy = parseFloat(newPieceBuyPrice) || 0;
            const pSale = parseFloat(newPieceSalePrice) || 0;
            const inBuy = pBuy * pcs;
            const inSale = pSale * pcs;
            setNewInnerBuyPrice(String(Math.round(inBuy)));
            setNewInnerSalePrice(String(Math.round(inSale)));
            setNewCartonBuyPrice(String(Math.round(inBuy * pkts)));
            setNewCartonSalePrice(String(Math.round(inSale * pkts)));
        } else {
            const factor = parseFloat(newConversionFactor) || 1;
            if (factor > 0) {
                const pBuy = parseFloat(newPieceBuyPrice) || 0;
                const pSale = parseFloat(newPieceSalePrice) || 0;
                setNewCartonBuyPrice(String(Math.round(pBuy * factor)));
                setNewCartonSalePrice(String(Math.round(pSale * factor)));
            }
        }
    };

    const handleSaveNewItem = async (e) => {
        e.preventDefault();
        if (saving) return;
        if (!newProductName.trim()) return showAlert('Product Name is required', 'warning');

        const catId = newCategoryId || categories[0]?.id || 1;
        const baseUnitId = newBaseUnitId || units[0]?.id || 1;

        const pieceType = packagingTypes.find(p => p.name.toLowerCase() === 'piece') || packagingTypes[0];
        const pieceTypeId = pieceType ? pieceType.id : 1;

        const baseBarcode = newBaseBarcode.trim() || generateBarcode('896');
        const packagingsList = [];

        if (hasCartonPackaging) {
            const cartonPackType = packagingTypes.find(p => p.id === parseInt(newBulkPackagingTypeId))
                || packagingTypes.find(p => p.name.toLowerCase() === 'carton')
                || packagingTypes[1]
                || pieceType;
            const cartonBarcode = newCartonBarcode.trim() || generateBarcode('897');

            packagingsList.push({
                packaging_type_id: pieceTypeId,
                conversion_factor: 1,
                is_default: 0,
                purchase_price: parseFloat(newPieceBuyPrice) || 0,
                selling_price: parseFloat(newPieceSalePrice) || 0,
                barcode: baseBarcode
            });

            if (hasInnerPackaging) {
                const innerPackType = packagingTypes.find(p => p.id === parseInt(newInnerPackagingTypeId))
                    || packagingTypes.find(p => p.name.toLowerCase() === 'packet')
                    || packagingTypes[0];
                const innerPcs = parseFloat(newInnerPiecesCount) || 50;
                const innerBarcode = newInnerBarcode.trim() || generateBarcode('898');

                packagingsList.push({
                    packaging_type_id: innerPackType.id,
                    conversion_factor: innerPcs,
                    is_default: 0,
                    purchase_price: parseFloat(newInnerBuyPrice) || 0,
                    selling_price: parseFloat(newInnerSalePrice) || 0,
                    barcode: innerBarcode
                });

                const packetsCount = parseFloat(newCartonPacketsCount) || 4;
                const totalCartonPieces = packetsCount * innerPcs;

                packagingsList.push({
                    packaging_type_id: cartonPackType.id,
                    conversion_factor: totalCartonPieces,
                    is_default: 1,
                    purchase_price: parseFloat(newCartonBuyPrice) || 0,
                    selling_price: parseFloat(newCartonSalePrice) || 0,
                    barcode: cartonBarcode
                });
            } else {
                const factor = parseFloat(newConversionFactor) || 1;
                packagingsList.push({
                    packaging_type_id: cartonPackType.id,
                    conversion_factor: factor,
                    is_default: 1,
                    purchase_price: parseFloat(newCartonBuyPrice) || 0,
                    selling_price: parseFloat(newCartonSalePrice) || 0,
                    barcode: cartonBarcode
                });
            }
        } else {
            const standAloneType = packagingTypes.find(p => p.id === parseInt(newBulkPackagingTypeId)) || pieceType;
            packagingsList.push({
                packaging_type_id: standAloneType.id,
                conversion_factor: 1,
                is_default: 1,
                purchase_price: parseFloat(newPieceBuyPrice) || 0,
                selling_price: parseFloat(newPieceSalePrice) || 0,
                barcode: baseBarcode
            });
        }

        const sku = `SKU-${newProductName.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'PROD'}-${Date.now().toString().slice(-4)}`;

        setSaving(true);
        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;

            const initStockQty = parseFloat(newInitialStock) || 0;

            const res = await fetch(apiUrl('/api/products'), {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    name: newProductName.trim(),
                    image: newProductImage || '',
                    category_id: catId,
                    variant_name: newVariantName.trim() || 'Standard',
                    sku,
                    barcode: baseBarcode,
                    base_unit_id: baseUnitId,
                    minimum_stock: 10,
                    reorder_level: 20,
                    is_loose_allowed: true,
                    is_essential: newIsEssential ? 1 : 0,
                    initial_stock: initStockQty,
                    expiry_date: newExpiryDate || null,
                    packagings: packagingsList
                })
            });

            if (res.ok) {
                const addResData = await res.json().catch(() => ({}));
                if (newIsEssential && addResData?.variantId && typeof window !== 'undefined') {
                    try {
                        const saved = localStorage.getItem('pos_essential_ids');
                        let ids = saved ? JSON.parse(saved) : [];
                        if (!ids.includes(addResData.variantId)) ids.push(addResData.variantId);
                        localStorage.setItem('pos_essential_ids', JSON.stringify(ids));
                        window.dispatchEvent(new Event('storage'));
                    } catch (e) { }
                }

                onClose();
                if (onSuccess) onSuccess(newProductName.trim(), initStockQty);
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to add item', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        } finally {
            setSaving(false);
        }
    };

    return (
                <div className="fixed inset-0 bg-black/65 flex items-center justify-center z-[100] p-2 sm:p-4 md:p-6 overflow-y-auto" style={{ zIndex: 100 }}>
                    <form onSubmit={handleSaveNewItem} className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full p-3.5 sm:p-6 md:p-7 space-y-4 sm:space-y-5 shadow-2xl border border-gray-200 max-h-[96vh] sm:max-h-[92vh] flex flex-col">
                        {/* Header */}
                        <div className="flex justify-between items-start border-b border-gray-100 pb-3 sm:pb-3.5 shrink-0 gap-2">
                            <div className="min-w-0">
                                <h3 className="font-black text-gray-900 text-base sm:text-lg flex items-center gap-2 truncate">
                                    <IconProducts className="w-5 h-5 text-[#0B3B7B] shrink-0" />
                                    <span className="truncate">Define Wholesale Product & Packaging Hierarchy</span>
                                </h3>
                                <p className="text-[11px] sm:text-xs text-gray-500 mt-0.5">
                                    Auto barcodes, dual Carton & Piece pricing, conversion ratios & 0 initial stock (Inwarded from suppliers)
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => onClose()}
                                className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-xl transition-all cursor-pointer shrink-0"
                            >
                                <IconClose className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Scrollable Form Body */}
                        <div className="space-y-3.5 sm:space-y-4 text-xs overflow-y-auto flex-1 pr-0.5 sm:pr-1">
                            {/* Section 1: Basic Product Information */}
                            <div className="bg-gray-50/70 p-3 sm:p-4 rounded-xl sm:rounded-2xl border border-gray-200 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="text-xs font-black uppercase text-[#0B3B7B] tracking-wider flex items-center gap-1.5">
                                        <span>1. Basic Product & Base Unit</span>
                                    </div>
                                    <label className="flex items-center gap-1.5 cursor-pointer select-none bg-amber-50 border border-amber-300 px-2.5 py-1 rounded-xl text-amber-950 font-bold hover:bg-amber-100 transition-colors shadow-2xs">
                                        <input
                                            type="checkbox"
                                            checked={newIsEssential}
                                            onChange={(e) => setNewIsEssential(e.target.checked)}
                                            className="w-3.5 h-3.5 rounded text-amber-600 accent-amber-600 cursor-pointer"
                                        />
                                        <span className="text-[11px] flex items-center gap-1">
                                            <span className="text-amber-600">★</span> Essential Item
                                        </span>
                                    </label>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Product Name *</label>
                                        <input
                                            type="text"
                                            required
                                            value={newProductName}
                                            onChange={(e) => setNewProductName(e.target.value)}
                                            placeholder="e.g. Sugar / Lays Chips / Oil Gallon"
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Variant / Size Label *</label>
                                        <input
                                            type="text"
                                            required
                                            value={newVariantName}
                                            onChange={(e) => setNewVariantName(e.target.value)}
                                            placeholder="e.g. 40kg Bag / 50g / 300ml / Standard"
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-semibold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Category *</label>
                                        <select
                                            value={newCategoryId}
                                            onChange={(e) => setNewCategoryId(parseInt(e.target.value))}
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        >
                                            {categories.map(c => (
                                                <option key={c.id} value={c.id}>
                                                    {c.parent_name ? `${c.parent_name} / ${c.name}` : c.name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Base Measurement Unit *</label>
                                        <select
                                            value={newBaseUnitId}
                                            onChange={(e) => setNewBaseUnitId(parseInt(e.target.value))}
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        >
                                            {units.map(u => (
                                                <option key={u.id} value={u.id}>
                                                    {u.name} ({u.symbol || 'Unit'}){u.description ? ` — ${u.description}` : ''}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                {/* Expiry Date (Optional) */}
                                <div className="pt-1">
                                    <label className="block font-bold text-gray-700 mb-1">Expiry Date (Optional)</label>
                                    <input
                                        type="date"
                                        value={newExpiryDate}
                                        onChange={(e) => setNewExpiryDate(e.target.value)}
                                        className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-xs bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                    />
                                </div>

                                {/* Product Photo Upload */}
                                <div className="pt-1">
                                    <label className="block font-bold text-gray-700 mb-1">Product Photo (Optional)</label>
                                    <div className="flex items-center gap-3 bg-white p-2.5 rounded-xl border border-gray-200">
                                        <div className="w-14 h-14 rounded-xl border border-gray-200 overflow-hidden bg-gray-50 shrink-0 flex items-center justify-center relative shadow-2xs">
                                            {newProductImage ? (
                                                <img
                                                    src={resolveMediaUrl(newProductImage)}
                                                    alt="Preview"
                                                    className="w-full h-full object-cover"
                                                />
                                            ) : (
                                                <IconBox className="w-6 h-6 text-gray-300" />
                                            )}
                                            {uploadingImage && (
                                                <div className="absolute inset-0 bg-white/80 flex items-center justify-center">
                                                    <div className="w-4 h-4 border-2 border-[#0B3B7B] border-t-transparent rounded-full animate-spin"></div>
                                                </div>
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <input
                                                type="file"
                                                accept="image/*"
                                                onChange={(e) => handleImageUpload(e.target.files[0])}
                                                disabled={uploadingImage}
                                                className="block w-full text-[11px] text-gray-500 file:mr-2.5 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-[11px] file:font-bold file:bg-[#0B3B7B] file:text-white hover:file:bg-blue-800 file:cursor-pointer cursor-pointer"
                                            />
                                            {newProductImage ? (
                                                <button
                                                    type="button"
                                                    onClick={() => setNewProductImage('')}
                                                    className="mt-1 text-[10.5px] text-rose-600 font-bold hover:underline cursor-pointer"
                                                >
                                                    Remove Photo
                                                </button>
                                            ) : (
                                                <p className="text-[10px] text-gray-400 mt-0.5">Stored on disk — keeps database fast & small</p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div>
                                    <div className="flex justify-between items-center mb-1 gap-2 flex-wrap">
                                        <label className="font-bold text-gray-700 flex items-center gap-1.5">
                                            <span>Individual Unit / Piece Barcode</span>
                                            {scannedField === 'base' && <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">Scanned ✓</span>}
                                        </label>
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => startBarcodeScan('base', setNewBaseBarcode, baseBarcodeRef)}
                                                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-all ${scanningField === 'base' ? 'bg-emerald-600 text-white ring-2 ring-emerald-300' : 'bg-emerald-600 hover:bg-emerald-700 text-white'}`}
                                                title="Click and scan product barcode with your scanner"
                                            >
                                                <IconBarcode className="w-3 h-3 text-white" />
                                                <span>{scanningField === 'base' ? 'Scanning...' : 'Scan Barcode'}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => { setScanningField(null); setNewBaseBarcode(generateBarcode('896')); }}
                                                className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-[#0B3B7B] hover:bg-[#072B5C] text-white flex items-center gap-1.5 cursor-pointer transition-all"
                                            >
                                                <IconBolt className="w-3 h-3 text-white" />
                                                <span>Auto Generate</span>
                                            </button>
                                        </div>
                                    </div>
                                    <div className="flex gap-2">
                                        <input
                                            ref={baseBarcodeRef}
                                            type="text"
                                            value={newBaseBarcode}
                                            onChange={(e) => setNewBaseBarcode(e.target.value)}
                                            onFocus={(e) => e.target.select()}
                                            onBlur={() => setScanningField(prev => (prev === 'base' ? null : prev))}
                                            onKeyDown={(e) => handleBarcodeKeyDown(e, 'base', setNewBaseBarcode)}
                                            placeholder={scanningField === 'base' ? 'Ready — Scan product barcode now...' : 'Scan product barcode or auto-generated'}
                                            className={`flex-1 p-2.5 border rounded-xl font-mono text-xs font-bold text-gray-900 bg-white outline-none transition-all ${scanningField === 'base' ? 'border-emerald-500 ring-2 ring-emerald-200' : 'border-gray-200 focus:border-[#0B3B7B]'}`}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => { setScanningField(null); setNewBaseBarcode(generateBarcode('896')); }}
                                            className="px-3.5 py-2 rounded-xl font-bold text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white cursor-pointer flex items-center gap-1 transition-all"
                                        >
                                            <IconSync className="w-3.5 h-3.5 text-white" />
                                            <span>Regenerate</span>
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Section 2: Wholesale Packaging Tier Configuration */}
                            {(() => {
                                const selectedBulkPack = packagingTypes.find(p => p.id === parseInt(newBulkPackagingTypeId));
                                const bulkPackName = selectedBulkPack?.name || 'Carton';
                                const selectedInnerPack = packagingTypes.find(p => p.id === parseInt(newInnerPackagingTypeId));
                                const innerPackName = selectedInnerPack?.name || 'Packet';
                                const selectedBaseUnit = units.find(u => u.id === parseInt(newBaseUnitId));
                                const baseUnitName = selectedBaseUnit?.name || 'Pieces';
                                const baseUnitSymbol = selectedBaseUnit?.symbol || baseUnitName || 'Unit';

                                const totalCartonPieces = hasInnerPackaging
                                    ? ((parseFloat(newCartonPacketsCount) || 1) * (parseFloat(newInnerPiecesCount) || 1))
                                    : (parseFloat(newConversionFactor) || 1);

                                return (
                                    <>
                                        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 space-y-4 shadow-xs">
                                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
                                                <div>
                                                    <div className="text-xs font-black uppercase text-[#0B3B7B] tracking-wider flex items-center gap-1.5">
                                                        <IconLayers className="w-4 h-4 text-[#0B3B7B]" />
                                                        <span>2. Wholesale Packaging & Bulk Tiers</span>
                                                    </div>
                                                    <div className="text-[11px] text-gray-500 mt-0.5">
                                                        {hasInnerPackaging ? (
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span className="font-semibold text-gray-700">3-Tier Wholesale Hierarchy:</span>
                                                                <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-900 border border-blue-200 px-2 py-0.5 rounded-md font-bold text-[10.5px]">
                                                                    <IconBox className="w-3 h-3 text-[#0B3B7B]" /> {bulkPackName}
                                                                    <IconArrowRight className="w-2.5 h-2.5 text-blue-500" />
                                                                    <IconPackage className="w-3 h-3 text-blue-700" /> {innerPackName}
                                                                    <IconArrowRight className="w-2.5 h-2.5 text-blue-500" />
                                                                    <IconTag className="w-3 h-3 text-gray-700" /> {baseUnitSymbol}
                                                                </span>
                                                            </div>
                                                        ) : (
                                                            `Define wholesale bulk units (e.g. ${bulkPackName} of ${newConversionFactor || 4} ${baseUnitSymbol})`
                                                        )}
                                                    </div>
                                                </div>
                                                <label className="flex items-center gap-2 cursor-pointer select-none bg-gray-50 px-3 py-1.5 rounded-xl border border-gray-200">
                                                    <input
                                                        type="checkbox"
                                                        checked={hasCartonPackaging}
                                                        onChange={(e) => setHasCartonPackaging(e.target.checked)}
                                                        className="w-4 h-4 text-[#0B3B7B] rounded focus:ring-0 cursor-pointer"
                                                    />
                                                    <span className="font-bold text-gray-800 text-xs">Enable Wholesale Bulk</span>
                                                </label>
                                            </div>

                                            {hasCartonPackaging ? (
                                                <div className="space-y-4 pt-1">
                                                    {/* 3-Tier Multi-Packaging Toggle */}
                                                    <div className="bg-gradient-to-r from-blue-50 to-indigo-50/50 p-3 rounded-2xl border border-blue-200 flex flex-wrap items-center justify-between gap-2">
                                                        <div className="flex items-center gap-2.5">
                                                            <div className="w-8 h-8 rounded-xl bg-blue-100 flex items-center justify-center text-blue-800 shrink-0 border border-blue-200">
                                                                <IconLayers className="w-4 h-4 text-blue-800" />
                                                            </div>
                                                            <div>
                                                                <span className="font-extrabold text-blue-950 text-xs inline-flex items-center gap-1.5 flex-wrap">
                                                                    <span>3-Tier Packaging Hierarchy</span>
                                                                    <span className="inline-flex items-center gap-1 text-[10.5px] font-bold text-blue-800 bg-blue-200/60 px-2 py-0.5 rounded-md">
                                                                        <span>{bulkPackName}</span>
                                                                        <IconArrowRight className="w-2.5 h-2.5 text-blue-700 inline" />
                                                                        <span>{innerPackName}s</span>
                                                                        <IconArrowRight className="w-2.5 h-2.5 text-blue-700 inline" />
                                                                        <span>{baseUnitSymbol}</span>
                                                                    </span>
                                                                </span>
                                                                <p className="text-[10.5px] text-blue-800">
                                                                    Enable when {bulkPackName} contains multiple {innerPackName}s, and each {innerPackName} contains {baseUnitSymbol}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <label className="flex items-center gap-2 cursor-pointer bg-white px-3 py-1.5 rounded-xl border border-blue-300 shadow-2xs">
                                                            <input
                                                                type="checkbox"
                                                                checked={hasInnerPackaging}
                                                                onChange={(e) => {
                                                                    const checked = e.target.checked;
                                                                    setHasInnerPackaging(checked);
                                                                    if (checked) {
                                                                        if (!newInnerPackagingTypeId && packagingTypes.length > 0) {
                                                                            const pkt = packagingTypes.find(p => p.name.toLowerCase() === 'packet') || packagingTypes[0];
                                                                            setNewInnerPackagingTypeId(pkt.id);
                                                                        }
                                                                        if (!newInnerBarcode) setNewInnerBarcode(generateBarcode('898'));
                                                                        const pkts = parseFloat(newCartonPacketsCount) || 4;
                                                                        const pcs = parseFloat(newInnerPiecesCount) || 50;
                                                                        setNewConversionFactor(String(pkts * pcs));
                                                                        if (newCartonBuyPrice) {
                                                                            const c = parseFloat(newCartonBuyPrice) || 0;
                                                                            const inBuy = pkts > 0 ? c / pkts : 0;
                                                                            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
                                                                            setNewInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
                                                                            setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
                                                                        }
                                                                        if (newCartonSalePrice) {
                                                                            const s = parseFloat(newCartonSalePrice) || 0;
                                                                            const inSale = pkts > 0 ? s / pkts : 0;
                                                                            const pcSale = pcs > 0 ? inSale / pcs : 0;
                                                                            setNewInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
                                                                            setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
                                                                        }
                                                                    }
                                                                }}
                                                                className="w-4 h-4 text-[#0B3B7B] rounded focus:ring-0 cursor-pointer"
                                                            />
                                                            <span className="font-extrabold text-gray-900 text-xs">Has Inner {innerPackName}s?</span>
                                                        </label>
                                                    </div>

                                                    {/* Hierarchy Configuration */}
                                                    {hasInnerPackaging ? (
                                                        <div className="space-y-3">
                                                            {/* Tier 1 & 2 Units Setup */}
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 bg-blue-50/40 p-3.5 rounded-2xl border border-blue-200">
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">Outer Bulk Unit</label>
                                                                    <select
                                                                        value={newBulkPackagingTypeId}
                                                                        onChange={(e) => setNewBulkPackagingTypeId(parseInt(e.target.value))}
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 text-xs"
                                                                    >
                                                                        {packagingTypes.map(pt => (
                                                                            <option key={pt.id} value={pt.id}>{pt.name}</option>
                                                                        ))}
                                                                    </select>
                                                                </div>
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">
                                                                        {innerPackName}s in 1 {bulkPackName} *
                                                                    </label>
                                                                    <input
                                                                        type="number"
                                                                        min="1"
                                                                        required
                                                                        value={newCartonPacketsCount}
                                                                        onChange={(e) => handleCartonPacketsCountChange(e.target.value)}
                                                                        placeholder="4"
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-black text-xs text-[#0B3B7B] bg-white text-center"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">Inner Unit Type</label>
                                                                    <select
                                                                        value={newInnerPackagingTypeId}
                                                                        onChange={(e) => setNewInnerPackagingTypeId(parseInt(e.target.value))}
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 text-xs"
                                                                    >
                                                                        {packagingTypes.map(pt => (
                                                                            <option key={pt.id} value={pt.id}>{pt.name}</option>
                                                                        ))}
                                                                    </select>
                                                                </div>
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">
                                                                        {baseUnitSymbol} in 1 {innerPackName} *
                                                                    </label>
                                                                    <input
                                                                        type="number"
                                                                        min="1"
                                                                        required
                                                                        value={newInnerPiecesCount}
                                                                        onChange={(e) => handleInnerPiecesCountChange(e.target.value)}
                                                                        placeholder="50"
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-black text-xs text-[#0B3B7B] bg-white text-center"
                                                                    />
                                                                </div>
                                                            </div>

                                                            {/* Formula Visual Banner */}
                                                            <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-blue-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between text-xs gap-1.5 sm:gap-2">
                                                                <div className="font-extrabold text-gray-800 flex items-center gap-1.5 flex-wrap">
                                                                    <IconBox className="w-4 h-4 text-[#0B3B7B] shrink-0" />
                                                                    <span>Hierarchy Formula:</span>
                                                                    <span className="text-[#0B3B7B] font-black">
                                                                        1 {bulkPackName} = {newCartonPacketsCount || 4} {innerPackName}s = {totalCartonPieces} {baseUnitSymbol}
                                                                    </span>
                                                                </div>
                                                                <span className="text-[11px] text-gray-500 font-medium">
                                                                    (Each {innerPackName} = {newInnerPiecesCount || 50} {baseUnitSymbol})
                                                                </span>
                                                            </div>

                                                            {/* Barcodes Grid (Carton Barcode & Packet Barcode) */}
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                {/* Outer Carton Barcode */}
                                                                <div className="p-3 bg-gray-50/80 rounded-xl border border-gray-200">
                                                                    <div className="flex justify-between items-center mb-1 gap-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconBox className="w-3.5 h-3.5 text-blue-700" />
                                                                            <span>Outer {bulkPackName} Barcode</span>
                                                                            {scannedField === 'carton' && <span className="text-[9px] font-black text-emerald-700 bg-emerald-50 px-1 rounded">✓</span>}
                                                                        </label>
                                                                        <div className="flex items-center gap-1">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => startBarcodeScan('carton', setNewCartonBarcode, cartonBarcodeRef)}
                                                                                className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer flex items-center gap-1"
                                                                            >
                                                                                <IconBarcode className="w-2.5 h-2.5 text-white" />
                                                                                <span>{scanningField === 'carton' ? 'Scan...' : 'Scan'}</span>
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => { setScanningField(null); setNewCartonBarcode(generateBarcode('897')); }}
                                                                                className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                            >
                                                                                <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                                <span>Auto</span>
                                                                            </button>
                                                                        </div>
                                                                    </div>
                                                                    <input
                                                                        ref={cartonBarcodeRef}
                                                                        type="text"
                                                                        value={newCartonBarcode}
                                                                        onChange={(e) => setNewCartonBarcode(e.target.value)}
                                                                        onFocus={(e) => e.target.select()}
                                                                        onBlur={() => setScanningField(prev => (prev === 'carton' ? null : prev))}
                                                                        onKeyDown={(e) => handleBarcodeKeyDown(e, 'carton', setNewCartonBarcode)}
                                                                        placeholder={scanningField === 'carton' ? 'Ready — Scan carton barcode...' : `Scan or type ${bulkPackName} barcode`}
                                                                        className={`w-full p-2 border rounded-lg font-mono text-xs font-bold text-gray-900 bg-white outline-none ${scanningField === 'carton' ? 'border-emerald-500 ring-2 ring-emerald-200' : 'border-gray-200'}`}
                                                                    />
                                                                </div>

                                                                {/* Inner Packet Barcode */}
                                                                <div className="p-3 bg-gray-50/80 rounded-xl border border-gray-200">
                                                                    <div className="flex justify-between items-center mb-1 gap-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconPackage className="w-3.5 h-3.5 text-blue-700" />
                                                                            <span>Inner {innerPackName} Barcode</span>
                                                                            {scannedField === 'inner' && <span className="text-[9px] font-black text-emerald-700 bg-emerald-50 px-1 rounded">✓</span>}
                                                                        </label>
                                                                        <div className="flex items-center gap-1">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => startBarcodeScan('inner', setNewInnerBarcode, innerBarcodeRef)}
                                                                                className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer flex items-center gap-1"
                                                                            >
                                                                                <IconBarcode className="w-2.5 h-2.5 text-white" />
                                                                                <span>{scanningField === 'inner' ? 'Scan...' : 'Scan'}</span>
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => { setScanningField(null); setNewInnerBarcode(generateBarcode('898')); }}
                                                                                className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                            >
                                                                                <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                                <span>Auto</span>
                                                                            </button>
                                                                        </div>
                                                                    </div>
                                                                    <input
                                                                        ref={innerBarcodeRef}
                                                                        type="text"
                                                                        value={newInnerBarcode}
                                                                        onChange={(e) => setNewInnerBarcode(e.target.value)}
                                                                        onFocus={(e) => e.target.select()}
                                                                        onBlur={() => setScanningField(prev => (prev === 'inner' ? null : prev))}
                                                                        onKeyDown={(e) => handleBarcodeKeyDown(e, 'inner', setNewInnerBarcode)}
                                                                        placeholder={scanningField === 'inner' ? 'Ready — Scan packet barcode...' : `Scan or type ${innerPackName} barcode`}
                                                                        className={`w-full p-2 border rounded-lg font-mono text-xs font-bold text-gray-900 bg-white outline-none ${scanningField === 'inner' ? 'border-emerald-500 ring-2 ring-emerald-200' : 'border-gray-200'}`}
                                                                    />
                                                                </div>
                                                            </div>

                                                            {/* 3-Tier Synchronized Pricing Cards */}
                                                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                                                {/* 1. Carton Pricing */}
                                                                <div className="p-3 bg-blue-50/50 rounded-2xl border border-blue-200 space-y-2">
                                                                    <div className="flex justify-between items-center">
                                                                        <span className="font-black text-xs text-blue-900 flex items-center gap-1.5">
                                                                            <IconBox className="w-3.5 h-3.5 text-blue-800" />
                                                                            <span>{bulkPackName} (x{totalCartonPieces})</span>
                                                                        </span>
                                                                        {parseFloat(newCartonSalePrice) > parseFloat(newCartonBuyPrice) && (
                                                                            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                                                                +Rs. {(parseFloat(newCartonSalePrice) - parseFloat(newCartonBuyPrice)).toLocaleString()}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Cost / Buy (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newCartonBuyPrice}
                                                                            onChange={(e) => handleBulkBuyChange(e.target.value)}
                                                                            placeholder="e.g. 4000"
                                                                            className="w-full p-2 border border-gray-200 rounded-lg font-bold font-mono text-xs bg-white"
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Wholesale Sale (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newCartonSalePrice}
                                                                            onChange={(e) => handleBulkSaleChange(e.target.value)}
                                                                            placeholder="e.g. 4800"
                                                                            className="w-full p-2 border border-gray-200 rounded-lg font-bold font-mono text-xs text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>

                                                                {/* 2. Packet Pricing */}
                                                                <div className="p-3 bg-indigo-50/50 rounded-2xl border border-indigo-200 space-y-2">
                                                                    <div className="flex justify-between items-center">
                                                                        <span className="font-black text-xs text-indigo-900 flex items-center gap-1.5">
                                                                            <IconPackage className="w-3.5 h-3.5 text-indigo-800" />
                                                                            <span>{innerPackName} (x{newInnerPiecesCount || 50})</span>
                                                                        </span>
                                                                        {parseFloat(newInnerSalePrice) > parseFloat(newInnerBuyPrice) && (
                                                                            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                                                                +Rs. {(parseFloat(newInnerSalePrice) - parseFloat(newInnerBuyPrice)).toLocaleString()}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Cost / Buy (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newInnerBuyPrice}
                                                                            onChange={(e) => handleInnerBuyChange(e.target.value)}
                                                                            placeholder="e.g. 1000"
                                                                            className="w-full p-2 border border-gray-200 rounded-lg font-bold font-mono text-xs bg-white"
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Wholesale Sale (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newInnerSalePrice}
                                                                            onChange={(e) => handleInnerSaleChange(e.target.value)}
                                                                            placeholder="e.g. 1200"
                                                                            className="w-full p-2 border border-gray-200 rounded-lg font-bold font-mono text-xs text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>

                                                                {/* 3. Piece Pricing */}
                                                                <div className="p-3 bg-gray-50/80 rounded-2xl border border-gray-200 space-y-2">
                                                                    <div className="flex justify-between items-center">
                                                                        <span className="font-black text-xs text-gray-900 flex items-center gap-1.5">
                                                                            <IconTag className="w-3.5 h-3.5 text-gray-700" />
                                                                            <span>Loose {baseUnitSymbol} (x1)</span>
                                                                        </span>
                                                                        {parseFloat(newPieceSalePrice) > parseFloat(newPieceBuyPrice) && (
                                                                            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                                                                +Rs. {(parseFloat(newPieceSalePrice) - parseFloat(newPieceBuyPrice)).toLocaleString()}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Cost / Buy (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newPieceBuyPrice}
                                                                            onChange={(e) => setNewPieceBuyPrice(e.target.value)}
                                                                            placeholder="e.g. 20"
                                                                            className="w-full p-2 border border-gray-200 rounded-lg font-bold font-mono text-xs bg-white"
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Wholesale Sale (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newPieceSalePrice}
                                                                            onChange={(e) => setNewPieceSalePrice(e.target.value)}
                                                                            placeholder="e.g. 24"
                                                                            className="w-full p-2 border border-gray-200 rounded-lg font-bold font-mono text-xs text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>
                                                            </div>

                                                            {/* Quick Calculation Helper Buttons */}
                                                            <div className="flex flex-col sm:flex-row justify-end gap-2 pt-1 w-full">
                                                                <button
                                                                    type="button"
                                                                    onClick={handleCalculatePieceFromCarton}
                                                                    className="w-full sm:w-auto px-3 py-1.5 rounded-xl font-bold text-[11px] sm:text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white flex items-center justify-center gap-1.5 cursor-pointer shadow-xs text-center"
                                                                >
                                                                    <IconBolt className="w-3.5 h-3.5 text-white shrink-0" />
                                                                    <span>Auto-Calculate {innerPackName} & {baseUnitSymbol} from {bulkPackName}</span>
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={handleCalculateCartonFromPiece}
                                                                    className="w-full sm:w-auto px-3 py-1.5 rounded-xl font-bold text-[11px] sm:text-xs bg-slate-700 hover:bg-slate-800 text-white flex items-center justify-center gap-1.5 cursor-pointer shadow-xs text-center"
                                                                >
                                                                    <IconBolt className="w-3.5 h-3.5 text-white shrink-0" />
                                                                    <span>Auto-Calculate {bulkPackName} from {baseUnitSymbol}</span>
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        /* Standard 2-Tier: Bulk Carton + Piece */
                                                        <div className="space-y-4">
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-blue-50/40 p-3.5 rounded-2xl border border-blue-200">
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">Bulk Packaging Type</label>
                                                                    <select
                                                                        value={newBulkPackagingTypeId}
                                                                        onChange={(e) => setNewBulkPackagingTypeId(parseInt(e.target.value))}
                                                                        className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900"
                                                                    >
                                                                        {packagingTypes.map(pt => (
                                                                            <option key={pt.id} value={pt.id}>{pt.name}</option>
                                                                        ))}
                                                                    </select>
                                                                </div>
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">
                                                                        Pieces / Units per {bulkPackName} (Conversion) *
                                                                    </label>
                                                                    <input
                                                                        type="number"
                                                                        min="1"
                                                                        required
                                                                        value={newConversionFactor}
                                                                        onChange={(e) => handleConversionFactorChange(e.target.value)}
                                                                        placeholder="4"
                                                                        className="w-full p-2.5 border border-gray-200 rounded-xl font-black text-sm text-[#0B3B7B] bg-white text-center"
                                                                    />
                                                                    <span className="text-[10px] text-gray-500 font-medium mt-1 block">
                                                                        1 {bulkPackName} = {newConversionFactor || 1} {baseUnitName}
                                                                    </span>
                                                                </div>
                                                            </div>

                                                            {/* Bulk Barcode */}
                                                            <div>
                                                                <div className="flex justify-between items-center mb-1 gap-2 flex-wrap">
                                                                    <label className="font-bold text-gray-700 flex items-center gap-1.5">
                                                                        <IconBox className="w-3.5 h-3.5 text-blue-700" />
                                                                        <span>Bulk / {bulkPackName} Barcode (Outer {bulkPackName})</span>
                                                                        {scannedField === 'carton' && <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">Scanned ✓</span>}
                                                                    </label>
                                                                    <div className="flex items-center gap-1.5">
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => startBarcodeScan('carton', setNewCartonBarcode, cartonBarcodeRef)}
                                                                            className={`px-2.5 py-1 rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-all ${scanningField === 'carton' ? 'bg-emerald-600 text-white ring-2 ring-emerald-300' : 'bg-emerald-600 hover:bg-emerald-700 text-white'}`}
                                                                            title="Click and scan carton barcode with your scanner"
                                                                        >
                                                                            <IconBarcode className="w-3 h-3 text-white" />
                                                                            <span>{scanningField === 'carton' ? 'Scanning...' : 'Scan Barcode'}</span>
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => { setScanningField(null); setNewCartonBarcode(generateBarcode('897')); }}
                                                                            className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-[#0B3B7B] hover:bg-[#072B5C] text-white flex items-center gap-1.5 cursor-pointer"
                                                                        >
                                                                            <IconBolt className="w-3 h-3 text-white" />
                                                                            <span>Auto Generate</span>
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                                <div className="flex gap-2">
                                                                    <input
                                                                        ref={cartonBarcodeRef}
                                                                        type="text"
                                                                        value={newCartonBarcode}
                                                                        onChange={(e) => setNewCartonBarcode(e.target.value)}
                                                                        onFocus={(e) => e.target.select()}
                                                                        onBlur={() => setScanningField(prev => (prev === 'carton' ? null : prev))}
                                                                        onKeyDown={(e) => handleBarcodeKeyDown(e, 'carton', setNewCartonBarcode)}
                                                                        placeholder={scanningField === 'carton' ? 'Ready — Scan carton barcode now...' : `Scan or type ${bulkPackName} barcode`}
                                                                        className={`flex-1 p-2.5 border rounded-xl font-mono text-xs font-bold text-gray-900 bg-white outline-none transition-all ${scanningField === 'carton' ? 'border-emerald-500 ring-2 ring-emerald-200' : 'border-gray-200 focus:border-[#0B3B7B]'}`}
                                                                    />
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => { setScanningField(null); setNewCartonBarcode(generateBarcode('897')); }}
                                                                        className="px-3.5 py-2 rounded-xl font-bold text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white cursor-pointer flex items-center gap-1"
                                                                    >
                                                                        <IconSync className="w-3.5 h-3.5 text-white" />
                                                                        <span>Regenerate</span>
                                                                    </button>
                                                                </div>
                                                            </div>

                                                            {/* Bulk Pricing Tier */}
                                                            <div className="p-3.5 bg-gray-50/80 rounded-2xl border border-gray-200 space-y-2.5">
                                                                <div className="flex justify-between items-center">
                                                                    <span className="font-extrabold text-gray-800 text-xs flex items-center gap-1.5">
                                                                        <IconBox className="w-3.5 h-3.5 text-[#0B3B7B]" />
                                                                        <span>Bulk / {bulkPackName} Pricing (Per {bulkPackName})</span>
                                                                    </span>
                                                                    {parseFloat(newCartonSalePrice) > parseFloat(newCartonBuyPrice) && (
                                                                        <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200">
                                                                            Profit: +Rs. {(parseFloat(newCartonSalePrice || 0) - parseFloat(newCartonBuyPrice || 0)).toLocaleString()} / {bulkPackName.toLowerCase()}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{bulkPackName} Buy / Cost Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newCartonBuyPrice}
                                                                            onChange={(e) => handleBulkBuyChange(e.target.value)}
                                                                            placeholder="e.g. 20000"
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm bg-white"
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{bulkPackName} Wholesale Sale Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newCartonSalePrice}
                                                                            onChange={(e) => handleBulkSaleChange(e.target.value)}
                                                                            placeholder="e.g. 22000"
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>

                                                                {/* Auto Calculate Piece Prices Helper Button */}
                                                                <div className="pt-1 flex justify-end">
                                                                    <button
                                                                        type="button"
                                                                        onClick={handleCalculatePieceFromCarton}
                                                                        className="px-3.5 py-1.5 rounded-xl font-bold text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white shadow-xs cursor-pointer flex items-center gap-1.5 transition-all"
                                                                    >
                                                                        <IconBolt className="w-3.5 h-3.5 text-white" />
                                                                        <span>
                                                                            Auto-Calculate {baseUnitSymbol} Rates
                                                                        </span>
                                                                    </button>
                                                                </div>
                                                            </div>

                                                            {/* Individual Piece / Base Unit Pricing Tier */}
                                                            <div className="p-3.5 bg-gray-50/80 rounded-2xl border border-gray-200 space-y-2.5">
                                                                <div className="flex justify-between items-center">
                                                                    <span className="font-extrabold text-gray-800 text-xs flex items-center gap-1.5">
                                                                        <IconTag className="w-3.5 h-3.5 text-gray-700" />
                                                                        <span>Individual {baseUnitSymbol} / Base Unit Pricing (Per {baseUnitSymbol})</span>
                                                                    </span>
                                                                    {parseFloat(newPieceSalePrice) > parseFloat(newPieceBuyPrice) && (
                                                                        <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200">
                                                                            Profit: +Rs. {(parseFloat(newPieceSalePrice || 0) - parseFloat(newPieceBuyPrice || 0)).toLocaleString()} / {baseUnitSymbol}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{baseUnitSymbol} Buy / Cost Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newPieceBuyPrice}
                                                                            onChange={(e) => setNewPieceBuyPrice(e.target.value)}
                                                                            placeholder="e.g. 500"
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm bg-white"
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{baseUnitSymbol} Wholesale Sale Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={newPieceSalePrice}
                                                                            onChange={(e) => setNewPieceSalePrice(e.target.value)}
                                                                            placeholder="e.g. 550"
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                /* Standalone Single Item (No Bulk) */
                                                <div className="p-3.5 bg-gray-50/80 rounded-2xl border border-gray-200 space-y-3">
                                                    <div className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
                                                        <IconTag className="w-3.5 h-3.5 text-gray-600" />
                                                        <span>Standalone Single Item Pricing (e.g. Gallon 300ml, Standalone Bag, or Direct {baseUnitSymbol})</span>
                                                    </div>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                        <div>
                                                            <label className="block font-bold text-gray-700 mb-1">Unit Buy / Cost Price (Rs.) *</label>
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                required
                                                                value={newPieceBuyPrice}
                                                                onChange={(e) => setNewPieceBuyPrice(e.target.value)}
                                                                placeholder="e.g. 2500"
                                                                className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm bg-white"
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className="block font-bold text-gray-700 mb-1">Unit Wholesale Sale Price (Rs.) *</label>
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                required
                                                                value={newPieceSalePrice}
                                                                onChange={(e) => setNewPieceSalePrice(e.target.value)}
                                                                placeholder="e.g. 3000"
                                                                className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm text-emerald-800 bg-white"
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        {/* Section 3: Live Wholesale Preview Summary */}
                                        <div className="bg-slate-50 p-4 sm:p-5 rounded-2xl border border-gray-200 space-y-2.5">
                                            <div className="text-[11px] uppercase font-black text-gray-600 tracking-wider flex items-center gap-1.5">
                                                <IconReceipt className="w-4 h-4 text-[#0B3B7B]" />
                                                <span>Product Summary Preview</span>
                                            </div>
                                            <div className="space-y-2">
                                                {hasCartonPackaging ? (
                                                    <>
                                                        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-gray-200 gap-1 sm:gap-2">
                                                            <span className="font-bold text-[#0B3B7B] flex items-center gap-1.5">
                                                                <IconBox className="w-4 h-4 text-[#0B3B7B] shrink-0" />
                                                                <span>1 {bulkPackName} ({totalCartonPieces} {baseUnitName})</span>
                                                            </span>
                                                            <span className="font-semibold text-gray-700">
                                                                Buy: <strong className="text-gray-900 font-mono">Rs. {Number(newCartonBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(newCartonSalePrice || 0).toLocaleString()}</strong>
                                                            </span>
                                                        </div>
                                                        {hasInnerPackaging && (
                                                            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-blue-200 gap-1 sm:gap-2">
                                                                <span className="font-bold text-blue-900 flex items-center gap-1.5">
                                                                    <IconPackage className="w-4 h-4 text-blue-700 shrink-0" />
                                                                    <span>1 {innerPackName} ({newInnerPiecesCount || 50} {baseUnitSymbol})</span>
                                                                </span>
                                                                <span className="font-semibold text-gray-700">
                                                                    Buy: <strong className="text-gray-900 font-mono">Rs. {Number(newInnerBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(newInnerSalePrice || 0).toLocaleString()}</strong>
                                                                </span>
                                                            </div>
                                                        )}
                                                        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-gray-200 gap-1 sm:gap-2">
                                                            <span className="font-bold text-gray-800 flex items-center gap-1.5">
                                                                <IconTag className="w-4 h-4 text-gray-600 shrink-0" />
                                                                <span>1 {baseUnitSymbol} (Loose Piece)</span>
                                                            </span>
                                                            <span className="font-semibold text-gray-700">
                                                                Buy: <strong className="text-gray-900 font-mono">Rs. {Number(newPieceBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(newPieceSalePrice || 0).toLocaleString()}</strong>
                                                            </span>
                                                        </div>
                                                    </>
                                                ) : (
                                                    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-gray-200 gap-1 sm:gap-2">
                                                        <span className="font-bold text-[#0B3B7B] flex items-center gap-1.5">
                                                            <IconTag className="w-4 h-4 text-[#0B3B7B] shrink-0" />
                                                            <span>1 {baseUnitName} (Standalone)</span>
                                                        </span>
                                                        <span className="font-semibold text-gray-700">
                                                            Buy: <strong className="text-gray-900 font-mono">Rs. {Number(newPieceBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(newPieceSalePrice || 0).toLocaleString()}</strong>
                                                        </span>
                                                    </div>
                                                )}
                                                <div className="pt-2 border-t border-gray-200 flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs text-gray-700 gap-2 bg-blue-50/50 p-2.5 rounded-xl border border-blue-200">
                                                    <div>
                                                        <div className="font-bold text-gray-900 flex items-center gap-1.5">
                                                            <span>Opening Warehouse Stock:</span>
                                                            <span className="text-[10px] text-gray-500 font-normal">({baseUnitName})</span>
                                                        </div>
                                                        <div className="text-[10px] text-gray-500 mt-0.5">
                                                            Enter physical units on hand, or leave 0 to inward from supplier
                                                        </div>
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <input
                                                            type="number"
                                                            min="0"
                                                            step="any"
                                                            value={newInitialStock}
                                                            onChange={(e) => setNewInitialStock(e.target.value)}
                                                            placeholder="0"
                                                            className="w-24 px-2.5 py-1.5 bg-white border border-gray-300 focus:border-[#0B3B7B] focus:ring-1 focus:ring-[#0B3B7B] rounded-lg text-right font-black text-sm text-gray-900 shadow-2xs outline-none"
                                                        />
                                                        <span className="font-bold text-xs text-gray-600 uppercase font-mono">{baseUnitName}</span>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    </>
                                );
                            })()}
                        </div>

                        {/* Modal Action Buttons */}
                        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:gap-3 pt-3 border-t border-gray-100 shrink-0">
                            <button
                                type="button"
                                onClick={() => onClose()}
                                className="w-full sm:flex-1 py-2.5 sm:py-3 rounded-xl font-bold text-xs border border-gray-300 text-gray-700 hover:bg-gray-50 transition-all cursor-pointer flex items-center justify-center text-center"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="w-full sm:flex-1 py-2.5 sm:py-3 rounded-xl font-bold text-xs bg-[#16A34A] hover:bg-[#15803D] text-white shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                            >
                                <IconCheck className="w-4 h-4 text-white" />
                                <span>Save Product Item</span>
                            </button>
                        </div>
                    </form>
                </div>
    );
});

export default AddProductModal;
