'use client';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSelector } from 'react-redux';
import CustomModalAlert from '../components/CustomModalAlert';
import { apiUrl, resolveMediaUrl } from '../../lib/api';
import { renderCode39ToCanvas, generateCode39Svg, printBarcodeStickers, playBarcodeBeep, BARCODE_SIZES, generateProductStickerCanvas } from '../../lib/barcodeGenerator';
import {
    IconPlus, IconClose, IconInventory, IconSuppliers,
    IconProducts, IconCheck, IconWarning, IconSearch,
    IconBill, IconPOS, IconPrinter, IconEye, IconSync,
    IconReceipt, IconEdit, IconTrash, IconDotsVertical,
    IconBox, IconBolt, IconLayers, IconPackage, IconTag,
    IconBarcode, IconArrowRight, IconSparkles, IconSpinner,
    IconChevronLeft, IconChevronRight, IconChevronDoubleLeft, IconChevronDoubleRight,
    IconDownload
} from '../components/Icons';

function getPageNumbers(current, total) {
    if (total <= 7) {
        return Array.from({ length: total }, (_, i) => i + 1);
    }
    if (current <= 4) {
        return [1, 2, 3, 4, 5, '...', total];
    }
    if (current >= total - 3) {
        return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
    }
    return [1, '...', current - 1, current, current + 1, '...', total];
}

export default function InventoryPage() {
    const [stocks, setStocks] = useState([]);
    const [kpis, setKpis] = useState({
        total_items: 0,
        total_quantity: 0,
        low_stock_count: 0,
        out_of_stock_count: 0,
        total_valuation: 0
    });
    const [selectedVariant, setSelectedVariant] = useState(null);
    const [movements, setMovements] = useState([]);
    const [loading, setLoading] = useState(true);

    // Search & Filter
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCategoryFilter, setSelectedCategoryFilter] = useState('ALL');
    const [stockStatusFilter, setStockStatusFilter] = useState('ALL'); // 'ALL' | 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK'

    // Server-Side Pagination State
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);
    const [totalServerItems, setTotalServerItems] = useState(0);
    const [totalServerPages, setTotalServerPages] = useState(1);
    const [tableLoading, setTableLoading] = useState(false);

    // Master lists for inward & item creation
    const [suppliers, setSuppliers] = useState([]);
    const [categories, setCategories] = useState([]);
    const [units, setUnits] = useState([]);
    const [packagingTypes, setPackagingTypes] = useState([]);

    // Modals
    const [inwardModalOpen, setInwardModalOpen] = useState(false);
    const [addItemModalOpen, setAddItemModalOpen] = useState(false);
    const [editItemModalOpen, setEditItemModalOpen] = useState(false);
    const [addSupplierModalOpen, setAddSupplierModalOpen] = useState(false);
    const [adjustmentModalOpen, setAdjustmentModalOpen] = useState(false);
    const [movementsModalOpen, setMovementsModalOpen] = useState(false);
    const [actionModalItem, setActionModalItem] = useState(null);

    // Global Redux Settings for Shop Profile & Printing
    const settings = useSelector(state => state?.settings || {});

    // Barcode Sticker Print Modal State
    const [barcodeModalItem, setBarcodeModalItem] = useState(null);
    const [barcodeSelectedPackId, setBarcodeSelectedPackId] = useState('');
    const [barcodeSize, setBarcodeSize] = useState('small'); // 'micro' (25x15mm) | 'mini' (30x20mm) | 'small' (38x25mm) | 'standard' (50x30mm)
    const [barcodeCopies, setBarcodeCopies] = useState(10);
    const [barcodeLayout, setBarcodeLayout] = useState('dual'); // 'dual' (2-in-a-row 38x25mm) | 'single' (50x30mm)
    const [barcodeRotate90, setBarcodeRotate90] = useState(false);
    const [barcodePrinting, setBarcodePrinting] = useState(false);
    const [barcodeFeedback, setBarcodeFeedback] = useState(null);
    const barcodeCanvasRef = useRef(null);
    const [inventoryScanToast, setInventoryScanToast] = useState(null);

    // Direct Add Stock (Without Supplier) State
    const [addStockModalOpen, setAddStockModalOpen] = useState(false);
    const [addStockItem, setAddStockItem] = useState(null);
    const [addStockPackagingId, setAddStockPackagingId] = useState('');
    const [addStockQuantity, setAddStockQuantity] = useState('10');
    const [addStockPurchasePrice, setAddStockPurchasePrice] = useState('');
    const [addStockNotes, setAddStockNotes] = useState('');
    const [addStockSubmitting, setAddStockSubmitting] = useState(false);

    // Edit Item Form State
    const [editVariantId, setEditVariantId] = useState(null);
    const [editProductName, setEditProductName] = useState('');
    const [editProductImage, setEditProductImage] = useState('');
    const [editVariantName, setEditVariantName] = useState('Standard');
    const [editCategoryId, setEditCategoryId] = useState('');
    const [editBaseUnitId, setEditBaseUnitId] = useState('');
    const [editBaseBarcode, setEditBaseBarcode] = useState('');
    const [editSku, setEditSku] = useState('');
    const [editMinStock, setEditMinStock] = useState('10');
    const [editReorderLevel, setEditReorderLevel] = useState('20');
    const [editPieceBuyPrice, setEditPieceBuyPrice] = useState('');
    const [editPieceSalePrice, setEditPieceSalePrice] = useState('');
    const [editIsEssential, setEditIsEssential] = useState(false);

    // Edit Bulk / Carton Packaging State
    const [editHasCartonPackaging, setEditHasCartonPackaging] = useState(true);
    const [editBulkPackagingTypeId, setEditBulkPackagingTypeId] = useState('');
    const [editConversionFactor, setEditConversionFactor] = useState('4');
    const [editCartonBuyPrice, setEditCartonBuyPrice] = useState('');
    const [editCartonSalePrice, setEditCartonSalePrice] = useState('');
    const [editCartonBarcode, setEditCartonBarcode] = useState('');

    // Edit Inner Packaging State (e.g. 1 Carton = 4 Packets = 200 Pieces)
    const [editHasInnerPackaging, setEditHasInnerPackaging] = useState(false);
    const [editInnerPackagingTypeId, setEditInnerPackagingTypeId] = useState('');
    const [editCartonPacketsCount, setEditCartonPacketsCount] = useState('4');
    const [editInnerPiecesCount, setEditInnerPiecesCount] = useState('50');
    const [editInnerBuyPrice, setEditInnerBuyPrice] = useState('');
    const [editInnerSalePrice, setEditInnerSalePrice] = useState('');
    const [editInnerBarcode, setEditInnerBarcode] = useState('');

    // Inward Stock Form State
    const [inwardSupplierId, setInwardSupplierId] = useState('');
    const [inwardInvoiceNo, setInwardInvoiceNo] = useState('');
    const [inwardVariantId, setInwardVariantId] = useState('');
    const [inwardPackagingId, setInwardPackagingId] = useState('');
    const [inwardQuantity, setInwardQuantity] = useState('10');
    const [inwardPurchasePrice, setInwardPurchasePrice] = useState('1000');
    const [inwardAmountPaid, setInwardAmountPaid] = useState('0');
    const [inwardPaymentMethod, setInwardPaymentMethod] = useState('cash');

    // Barcode Generator Utility
    const generateBarcode = (prefix = '896') => {
        const timestamp = Date.now().toString().slice(-7);
        const random = Math.floor(100 + Math.random() * 900);
        return `${prefix}${timestamp}${random}`;
    };

    // Add Product Item Form State (Starts with 0 stock)
    const [newProductName, setNewProductName] = useState('');
    const [newProductImage, setNewProductImage] = useState('');
    const [uploadingImage, setUploadingImage] = useState(false);
    const [newVariantName, setNewVariantName] = useState('Standard');
    const [newCategoryId, setNewCategoryId] = useState('');
    const [newBaseUnitId, setNewBaseUnitId] = useState('');
    const [newBaseBarcode, setNewBaseBarcode] = useState('');
    const [newPieceBuyPrice, setNewPieceBuyPrice] = useState('');
    const [newPieceSalePrice, setNewPieceSalePrice] = useState('');
    const [newIsEssential, setNewIsEssential] = useState(false);
    const [newInitialStock, setNewInitialStock] = useState('0');

    // Bulk / Carton Packaging State
    const [hasCartonPackaging, setHasCartonPackaging] = useState(true);
    const [newBulkPackagingTypeId, setNewBulkPackagingTypeId] = useState('');
    const [newConversionFactor, setNewConversionFactor] = useState('4');
    const [newCartonBuyPrice, setNewCartonBuyPrice] = useState('');
    const [newCartonSalePrice, setNewCartonSalePrice] = useState('');
    const [newCartonBarcode, setNewCartonBarcode] = useState('');

    // Inner Packaging State (e.g. 1 Carton = 4 Packets = 200 Pieces)
    const [hasInnerPackaging, setHasInnerPackaging] = useState(false);
    const [newInnerPackagingTypeId, setNewInnerPackagingTypeId] = useState('');
    const [newCartonPacketsCount, setNewCartonPacketsCount] = useState('4');
    const [newInnerPiecesCount, setNewInnerPiecesCount] = useState('50');
    const [newInnerBuyPrice, setNewInnerBuyPrice] = useState('');
    const [newInnerSalePrice, setNewInnerSalePrice] = useState('');
    const [newInnerBarcode, setNewInnerBarcode] = useState('');

    // Modal Trigger with fresh auto-generated barcodes
    const handleOpenAddItemModal = () => {
        setNewProductName('');
        setNewProductImage('');
        setNewVariantName('Standard');
        setNewInitialStock('0');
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
        if (categories.length > 0 && !newCategoryId) setNewCategoryId(categories[0].id);
        if (units.length > 0 && !newBaseUnitId) setNewBaseUnitId(units[0].id);
        if (packagingTypes.length > 0) {
            const ctn = packagingTypes.find(p => p.name.toLowerCase() === 'carton') || packagingTypes[0];
            const pkt = packagingTypes.find(p => p.name.toLowerCase() === 'packet') || packagingTypes[0];
            setNewBulkPackagingTypeId(ctn.id);
            setNewInnerPackagingTypeId(pkt.id);
        }
        setNewIsEssential(false);
        setAddItemModalOpen(true);
    };

    // Live update when Bulk / Carton Buy Price is typed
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

    // Live update when Bulk / Carton Sale Price is typed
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

    // Live update when Inner Packaging Buy Price (e.g. Packet) is typed
    const handleInnerBuyChange = (val) => {
        setNewInnerBuyPrice(val);
        const inBuy = parseFloat(val);
        if (isNaN(inBuy) || val === '') {
            return;
        }
        const pkts = parseFloat(newCartonPacketsCount) || 1;
        const pcs = parseFloat(newInnerPiecesCount) || 1;
        const cBuy = inBuy * pkts;
        const pcBuy = pcs > 0 ? inBuy / pcs : 0;
        setNewCartonBuyPrice(String(Math.round(cBuy)));
        setNewPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
    };

    // Live update when Inner Packaging Sale Price (e.g. Packet) is typed
    const handleInnerSaleChange = (val) => {
        setNewInnerSalePrice(val);
        const inSale = parseFloat(val);
        if (isNaN(inSale) || val === '') {
            return;
        }
        const pkts = parseFloat(newCartonPacketsCount) || 1;
        const pcs = parseFloat(newInnerPiecesCount) || 1;
        const cSale = inSale * pkts;
        const pcSale = pcs > 0 ? inSale / pcs : 0;
        setNewCartonSalePrice(String(Math.round(cSale)));
        setNewPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
    };

    // Live update when Packets Per Carton is changed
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

    // Live update when Pieces Per Packet is changed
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

    // Live update when Conversion Factor is changed (for standard 2-tier)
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

    // Auto-calculate piece rates from carton rates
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

    // Auto-calculate carton rates from piece rates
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

    // Open Edit Item Modal
    const handleOpenEditItemModal = (item) => {
        setEditVariantId(item.variant_id);
        setEditProductName(item.product_name || '');
        setEditProductImage(item.image || '');
        setEditVariantName(item.variant_name || 'Standard');

        // Robust category matching: by ID or by name
        let matchedCategoryId = item.category_id;
        if (!matchedCategoryId && item.category_name) {
            const foundCat = categories.find(c => c.name && c.name.toLowerCase() === item.category_name.toLowerCase());
            if (foundCat) matchedCategoryId = foundCat.id;
        }
        setEditCategoryId(matchedCategoryId ? Number(matchedCategoryId) : (categories[0]?.id || ''));

        // Robust base unit matching: by base_unit_id, unit_id, or symbol/name
        let matchedUnitId = item.base_unit_id || item.unit_id;
        if (!matchedUnitId && (item.unit_symbol || item.unit_name)) {
            const sym = (item.unit_symbol || '').trim().toLowerCase();
            const nm = (item.unit_name || '').trim().toLowerCase();
            const foundUnit = units.find(u => {
                const uSym = (u.symbol || '').trim().toLowerCase();
                const uNm = (u.name || '').trim().toLowerCase();
                return (sym && uSym === sym) ||
                    (nm && uNm === nm) ||
                    (sym && uNm === sym) ||
                    (nm && uSym === nm) ||
                    (sym === 'pcs' && (uNm === 'piece' || uNm === 'pieces')) ||
                    (nm === 'piece' && uSym === 'pcs') ||
                    (nm === 'pieces' && uSym === 'pcs') ||
                    (sym === 'pc' && (uSym === 'pcs' || uNm === 'piece'));
            });
            if (foundUnit) matchedUnitId = foundUnit.id;
        }
        setEditBaseUnitId(matchedUnitId ? Number(matchedUnitId) : (units[0]?.id || ''));
        setEditSku(item.sku || '');
        setEditBaseBarcode(item.variant_barcode || '');
        setEditMinStock(String(item.minimum_stock ?? 10));
        setEditReorderLevel(String(item.reorder_level ?? 20));
        let isEss = item.is_essential === 1 || item.is_essential === true;
        if (typeof window !== 'undefined') {
            try {
                const saved = localStorage.getItem('pos_essential_ids');
                if (saved) {
                    const ids = JSON.parse(saved);
                    if (ids.includes(item.variant_id) || ids.includes(item.product_id)) {
                        isEss = true;
                    }
                }
            } catch (e) { }
        }
        setEditIsEssential(isEss);

        const packList = item.packagings || [];
        const basePack = packList.find(p => (p.conversion_factor || 1) === 1) || packList[0];
        const bulkPacks = packList.filter(p => (p.conversion_factor || 1) > 1).sort((a, b) => b.conversion_factor - a.conversion_factor);

        if (basePack) {
            setEditPieceBuyPrice(String(basePack.purchase_price ?? ''));
            setEditPieceSalePrice(String(basePack.selling_price ?? ''));
            setEditBaseBarcode(basePack.barcode || item.variant_barcode || '');
        } else {
            setEditPieceBuyPrice('');
            setEditPieceSalePrice('');
            setEditBaseBarcode(item.variant_barcode || '');
        }

        if (bulkPacks.length >= 2) {
            // Multi-tier (e.g. Outer Carton x200 and Inner Packet x50)
            const outerPack = bulkPacks[0]; // Carton
            const innerPack = bulkPacks[1]; // Packet
            setEditHasCartonPackaging(true);
            setEditHasInnerPackaging(true);

            setEditBulkPackagingTypeId(outerPack.packaging_type_id);
            setEditCartonBuyPrice(String(outerPack.purchase_price ?? ''));
            setEditCartonSalePrice(String(outerPack.selling_price ?? ''));
            setEditCartonBarcode(outerPack.barcode || generateBarcode('897'));

            setEditInnerPackagingTypeId(innerPack.packaging_type_id);
            const innerPcs = innerPack.conversion_factor || 50;
            const outerPcs = outerPack.conversion_factor || 200;
            const pktCount = Math.round(outerPcs / innerPcs) || 4;
            setEditCartonPacketsCount(String(pktCount));
            setEditInnerPiecesCount(String(innerPcs));
            setEditInnerBuyPrice(String(innerPack.purchase_price ?? ''));
            setEditInnerSalePrice(String(innerPack.selling_price ?? ''));
            setEditInnerBarcode(innerPack.barcode || generateBarcode('898'));
            setEditConversionFactor(String(outerPcs));
        } else if (bulkPacks.length === 1) {
            // Standard 2-tier (e.g. Carton x4)
            const bulkPack = bulkPacks[0];
            setEditHasCartonPackaging(true);
            setEditHasInnerPackaging(false);
            setEditBulkPackagingTypeId(bulkPack.packaging_type_id);
            setEditConversionFactor(String(bulkPack.conversion_factor || 4));
            setEditCartonBuyPrice(String(bulkPack.purchase_price ?? ''));
            setEditCartonSalePrice(String(bulkPack.selling_price ?? ''));
            setEditCartonBarcode(bulkPack.barcode || generateBarcode('897'));

            const pkt = packagingTypes.find(p => p.name.toLowerCase() === 'packet') || packagingTypes[0];
            setEditInnerPackagingTypeId(pkt?.id || '');
            setEditCartonPacketsCount('4');
            setEditInnerPiecesCount('50');
            setEditInnerBuyPrice('');
            setEditInnerSalePrice('');
            setEditInnerBarcode(generateBarcode('898'));
        } else {
            // Standalone single item
            setEditHasCartonPackaging(false);
            setEditHasInnerPackaging(false);
            const ctn = packagingTypes.find(p => p.name.toLowerCase() === 'carton') || packagingTypes[0];
            const pkt = packagingTypes.find(p => p.name.toLowerCase() === 'packet') || packagingTypes[0];
            setEditBulkPackagingTypeId(ctn?.id || '');
            setEditInnerPackagingTypeId(pkt?.id || '');
            setEditConversionFactor('4');
            setEditCartonPacketsCount('4');
            setEditInnerPiecesCount('50');
            setEditCartonBuyPrice('');
            setEditCartonSalePrice('');
            setEditInnerBuyPrice('');
            setEditInnerSalePrice('');
            setEditCartonBarcode(generateBarcode('897'));
            setEditInnerBarcode(generateBarcode('898'));
        }

        setEditItemModalOpen(true);
    };

    // Live update when Edit Bulk / Carton Buy Price is typed
    const handleEditBulkBuyChange = (val) => {
        setEditCartonBuyPrice(val);
        const cBuy = parseFloat(val);
        if (isNaN(cBuy) || val === '') {
            if (val === '') {
                if (editHasInnerPackaging) setEditInnerBuyPrice('');
                setEditPieceBuyPrice('');
            }
            return;
        }

        if (editHasInnerPackaging) {
            const pkts = parseFloat(editCartonPacketsCount) || 1;
            const pcs = parseFloat(editInnerPiecesCount) || 1;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setEditInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
            setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        } else {
            const factor = parseFloat(editConversionFactor) || 1;
            if (factor > 0) {
                const calcBuy = cBuy / factor;
                setEditPieceBuyPrice(String(calcBuy % 1 === 0 ? calcBuy : Math.round(calcBuy * 100) / 100));
            }
        }
    };

    // Live update when Edit Bulk / Carton Sale Price is typed
    const handleEditBulkSaleChange = (val) => {
        setEditCartonSalePrice(val);
        const cSale = parseFloat(val);
        if (isNaN(cSale) || val === '') {
            if (val === '') {
                if (editHasInnerPackaging) setEditInnerSalePrice('');
                setEditPieceSalePrice('');
            }
            return;
        }

        if (editHasInnerPackaging) {
            const pkts = parseFloat(editCartonPacketsCount) || 1;
            const pcs = parseFloat(editInnerPiecesCount) || 1;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setEditInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
            setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else {
            const factor = parseFloat(editConversionFactor) || 1;
            if (factor > 0) {
                const calcSale = cSale / factor;
                setEditPieceSalePrice(String(calcSale % 1 === 0 ? calcSale : Math.round(calcSale * 100) / 100));
            }
        }
    };

    // Live update when Edit Inner Buy Price is typed
    const handleEditInnerBuyChange = (val) => {
        setEditInnerBuyPrice(val);
        const inBuy = parseFloat(val);
        if (isNaN(inBuy) || val === '') return;
        const pkts = parseFloat(editCartonPacketsCount) || 1;
        const pcs = parseFloat(editInnerPiecesCount) || 1;
        const cBuy = inBuy * pkts;
        const pcBuy = pcs > 0 ? inBuy / pcs : 0;
        setEditCartonBuyPrice(String(Math.round(cBuy)));
        setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
    };

    // Live update when Edit Inner Sale Price is typed
    const handleEditInnerSaleChange = (val) => {
        setEditInnerSalePrice(val);
        const inSale = parseFloat(val);
        if (isNaN(inSale) || val === '') return;
        const pkts = parseFloat(editCartonPacketsCount) || 1;
        const pcs = parseFloat(editInnerPiecesCount) || 1;
        const cSale = inSale * pkts;
        const pcSale = pcs > 0 ? inSale / pcs : 0;
        setEditCartonSalePrice(String(Math.round(cSale)));
        setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
    };

    // Live update when Edit Packets Per Carton is changed
    const handleEditCartonPacketsCountChange = (val) => {
        setEditCartonPacketsCount(val);
        const pkts = parseFloat(val) || 1;
        const pcs = parseFloat(editInnerPiecesCount) || 1;
        setEditConversionFactor(String(pkts * pcs));
        if (editCartonBuyPrice !== '') {
            const cBuy = parseFloat(editCartonBuyPrice) || 0;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setEditInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
            setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        } else if (editInnerBuyPrice !== '') {
            const inBuy = parseFloat(editInnerBuyPrice) || 0;
            setEditCartonBuyPrice(String(Math.round(inBuy * pkts)));
        }
        if (editCartonSalePrice !== '') {
            const cSale = parseFloat(editCartonSalePrice) || 0;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setEditInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
            setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else if (editInnerSalePrice !== '') {
            const inSale = parseFloat(editInnerSalePrice) || 0;
            setEditCartonSalePrice(String(Math.round(inSale * pkts)));
        }
    };

    // Live update when Edit Pieces Per Packet is changed
    const handleEditInnerPiecesCountChange = (val) => {
        setEditInnerPiecesCount(val);
        const pkts = parseFloat(editCartonPacketsCount) || 1;
        const pcs = parseFloat(val) || 1;
        setEditConversionFactor(String(pkts * pcs));
        if (editInnerBuyPrice !== '') {
            const inBuy = parseFloat(editInnerBuyPrice) || 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        } else if (editCartonBuyPrice !== '') {
            const cBuy = parseFloat(editCartonBuyPrice) || 0;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
        }
        if (editInnerSalePrice !== '') {
            const inSale = parseFloat(editInnerSalePrice) || 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else if (editCartonSalePrice !== '') {
            const cSale = parseFloat(editCartonSalePrice) || 0;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        }
    };

    // Live update when Edit Conversion Factor is changed
    const handleEditConversionFactorChange = (val) => {
        setEditConversionFactor(val);
        const factor = parseFloat(val) || 1;
        if (factor > 0) {
            if (editCartonBuyPrice !== '') {
                const cBuy = parseFloat(editCartonBuyPrice) || 0;
                const calcBuy = cBuy / factor;
                setEditPieceBuyPrice(String(calcBuy % 1 === 0 ? calcBuy : Math.round(calcBuy * 100) / 100));
            }
            if (editCartonSalePrice !== '') {
                const cSale = parseFloat(editCartonSalePrice) || 0;
                const calcSale = cSale / factor;
                setEditPieceSalePrice(String(calcSale % 1 === 0 ? calcSale : Math.round(calcSale * 100) / 100));
            }
        }
    };

    // Auto-calculate piece rates from carton rates in Edit Modal
    const handleEditCalculatePieceFromCarton = () => {
        if (editHasInnerPackaging) {
            const pkts = parseFloat(editCartonPacketsCount) || 1;
            const pcs = parseFloat(editInnerPiecesCount) || 1;
            const cBuy = parseFloat(editCartonBuyPrice) || 0;
            const cSale = parseFloat(editCartonSalePrice) || 0;
            const inBuy = pkts > 0 ? cBuy / pkts : 0;
            const inSale = pkts > 0 ? cSale / pkts : 0;
            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
            const pcSale = pcs > 0 ? inSale / pcs : 0;
            setEditInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
            setEditInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
            setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
            setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
        } else {
            const factor = parseFloat(editConversionFactor) || 1;
            if (factor > 0) {
                const cBuy = parseFloat(editCartonBuyPrice) || 0;
                const cSale = parseFloat(editCartonSalePrice) || 0;
                const calcBuy = cBuy / factor;
                const calcSale = cSale / factor;
                setEditPieceBuyPrice(String(calcBuy % 1 === 0 ? calcBuy : Math.round(calcBuy * 100) / 100));
                setEditPieceSalePrice(String(calcSale % 1 === 0 ? calcSale : Math.round(calcSale * 100) / 100));
            }
        }
    };

    // Auto-calculate carton rates from piece rates in Edit Modal
    const handleEditCalculateCartonFromPiece = () => {
        if (editHasInnerPackaging) {
            const pkts = parseFloat(editCartonPacketsCount) || 1;
            const pcs = parseFloat(editInnerPiecesCount) || 1;
            const pBuy = parseFloat(editPieceBuyPrice) || 0;
            const pSale = parseFloat(editPieceSalePrice) || 0;
            const inBuy = pBuy * pcs;
            const inSale = pSale * pcs;
            setEditInnerBuyPrice(String(Math.round(inBuy)));
            setEditInnerSalePrice(String(Math.round(inSale)));
            setEditCartonBuyPrice(String(Math.round(inBuy * pkts)));
            setEditCartonSalePrice(String(Math.round(inSale * pkts)));
        } else {
            const factor = parseFloat(editConversionFactor) || 1;
            if (factor > 0) {
                const pBuy = parseFloat(editPieceBuyPrice) || 0;
                const pSale = parseFloat(editPieceSalePrice) || 0;
                setEditCartonBuyPrice(String(Math.round(pBuy * factor)));
                setEditCartonSalePrice(String(Math.round(pSale * factor)));
            }
        }
    };

    // Product Image Upload to Disk (keeps DB small & lightweight)
    const handleImageUpload = async (file, isEdit = false) => {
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

            const res = await fetch(apiUrl('/api/upload'), {
                method: 'POST',
                headers,
                body: formData
            });
            const data = await res.json();
            if (res.ok && data.url) {
                if (isEdit) {
                    setEditProductImage(data.url);
                } else {
                    setNewProductImage(data.url);
                }
            } else {
                showAlert(data.error || 'Failed to upload image', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        } finally {
            setUploadingImage(false);
        }
    };

    // Save Edit Item
    const handleSaveEditItem = async (e) => {
        e.preventDefault();
        if (!editProductName.trim()) return showAlert('Product Name is required', 'warning');

        const catId = editCategoryId || categories[0]?.id || 1;
        const baseUnitId = editBaseUnitId || units[0]?.id || 1;

        const pieceType = packagingTypes.find(p => p.name.toLowerCase() === 'piece') || packagingTypes[0];
        const pieceTypeId = pieceType ? pieceType.id : 1;

        const baseBarcode = editBaseBarcode.trim() || generateBarcode('896');
        const packagingsList = [];

        if (editHasCartonPackaging) {
            const cartonPackType = packagingTypes.find(p => p.id === parseInt(editBulkPackagingTypeId))
                || packagingTypes.find(p => p.name.toLowerCase() === 'carton')
                || packagingTypes[1]
                || pieceType;
            const cartonBarcode = editCartonBarcode.trim() || generateBarcode('897');

            // 1. Base Unit / Piece packaging
            packagingsList.push({
                packaging_type_id: pieceTypeId,
                conversion_factor: 1,
                is_default: 0,
                purchase_price: parseFloat(editPieceBuyPrice) || 0,
                selling_price: parseFloat(editPieceSalePrice) || 0,
                barcode: baseBarcode
            });

            // 2. Inner Packaging (e.g. Packet of 50 pcs) if enabled
            if (editHasInnerPackaging) {
                const innerPackType = packagingTypes.find(p => p.id === parseInt(editInnerPackagingTypeId))
                    || packagingTypes.find(p => p.name.toLowerCase() === 'packet')
                    || packagingTypes[0];
                const innerPcs = parseFloat(editInnerPiecesCount) || 50;
                const innerBarcode = editInnerBarcode.trim() || generateBarcode('898');

                packagingsList.push({
                    packaging_type_id: innerPackType.id,
                    conversion_factor: innerPcs,
                    is_default: 0,
                    purchase_price: parseFloat(editInnerBuyPrice) || 0,
                    selling_price: parseFloat(editInnerSalePrice) || 0,
                    barcode: innerBarcode
                });

                const packetsCount = parseFloat(editCartonPacketsCount) || 4;
                const totalCartonPieces = packetsCount * innerPcs;

                // 3. Outer Bulk / Carton packaging (is_default: 1)
                packagingsList.push({
                    packaging_type_id: cartonPackType.id,
                    conversion_factor: totalCartonPieces,
                    is_default: 1,
                    purchase_price: parseFloat(editCartonBuyPrice) || 0,
                    selling_price: parseFloat(editCartonSalePrice) || 0,
                    barcode: cartonBarcode
                });
            } else {
                const factor = parseFloat(editConversionFactor) || 1;
                packagingsList.push({
                    packaging_type_id: cartonPackType.id,
                    conversion_factor: factor,
                    is_default: 1,
                    purchase_price: parseFloat(editCartonBuyPrice) || 0,
                    selling_price: parseFloat(editCartonSalePrice) || 0,
                    barcode: cartonBarcode
                });
            }
        } else {
            packagingsList.push({
                packaging_type_id: pieceTypeId,
                conversion_factor: 1,
                is_default: 1,
                purchase_price: parseFloat(editPieceBuyPrice) || 0,
                selling_price: parseFloat(editPieceSalePrice) || 0,
                barcode: baseBarcode
            });
        }

        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;

            const res = await fetch(apiUrl(`/api/products/${editVariantId}`), {
                method: 'PUT',
                headers,
                body: JSON.stringify({
                    name: editProductName.trim(),
                    image: editProductImage || '',
                    category_id: catId,
                    variant_name: editVariantName.trim() || 'Standard',
                    sku: editSku.trim(),
                    barcode: baseBarcode,
                    base_unit_id: baseUnitId,
                    minimum_stock: parseFloat(editMinStock) || 10,
                    reorder_level: parseFloat(editReorderLevel) || 20,
                    is_loose_allowed: true,
                    is_essential: editIsEssential ? 1 : 0,
                    packagings: packagingsList
                })
            });

            if (res.ok) {
                // Immediately synchronize essential status in localStorage for POS
                if (typeof window !== 'undefined') {
                    try {
                        const saved = localStorage.getItem('pos_essential_ids');
                        let ids = saved ? JSON.parse(saved) : [];
                        const targetVId = editVariantId;
                        if (editIsEssential) {
                            if (!ids.includes(targetVId)) ids.push(targetVId);
                        } else {
                            ids = ids.filter(id => id !== targetVId);
                        }
                        localStorage.setItem('pos_essential_ids', JSON.stringify(ids));
                        window.dispatchEvent(new Event('storage'));
                    } catch (e) { }
                }

                setEditItemModalOpen(false);
                fetchStock();
                fetchKpis();
                showAlert(`Product "${editProductName}" updated successfully!`, 'success', 'Item Updated');
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to update item', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        }
    };

    // Delete Item
    const handleDeleteItem = (item) => {
        showConfirm(
            `Are you sure you want to delete "${item.product_name}" (${item.variant_name || 'Standard'})? This will remove the item from Inventory and POS catalogs.`,
            async () => {
                try {
                    const token = localStorage.getItem('token');
                    const headers = {};
                    if (token) headers['Authorization'] = `Bearer ${token}`;

                    const res = await fetch(apiUrl(`/api/products/${item.variant_id}`), {
                        method: 'DELETE',
                        headers
                    });

                    if (res.ok) {
                        fetchStock();
                        fetchKpis();
                        showAlert(`Product "${item.product_name}" deleted successfully.`, 'success', 'Item Deleted');
                    } else {
                        const data = await res.json();
                        showAlert(data.error || 'Failed to delete product', 'error');
                    }
                } catch (err) {
                    showAlert(err.message, 'error');
                }
            },
            'Delete Product Confirmation'
        );
    };

    // Add Supplier Form State
    const [supName, setSupName] = useState('');
    const [supCompanyName, setSupCompanyName] = useState('');
    const [supPhone, setSupPhone] = useState('');
    const [supAddress, setSupAddress] = useState('Timergara');
    const [supOpeningBal, setSupOpeningBal] = useState('0');

    // Adjustment Form State
    const [adjustmentType, setAdjustmentType] = useState('ADD');
    const [adjustmentQuantity, setAdjustmentQuantity] = useState('1');
    const [adjustmentNotes, setAdjustmentNotes] = useState('');

    // Custom Non-Blocking Alert / Confirm Modal (Replaces native alert() that freezes the UI)
    const [modalAlert, setModalAlert] = useState({
        isOpen: false,
        type: 'info',
        title: '',
        message: '',
        confirmText: 'Got It',
        cancelText: 'Cancel',
        onConfirm: null
    });

    const showAlert = (message, type = 'info', title = '') => {
        setModalAlert({
            isOpen: true,
            type,
            title: title || (type === 'error' ? 'Notice / Error' : type === 'success' ? 'Success' : 'Attention'),
            message,
            confirmText: 'Got It',
            cancelText: 'Cancel',
            onConfirm: null
        });
    };

    const showConfirm = (message, onConfirm, title = 'Please Confirm') => {
        setModalAlert({
            isOpen: true,
            type: 'confirm',
            title,
            message,
            confirmText: 'Yes, Proceed',
            cancelText: 'Cancel',
            onConfirm
        });
    };

    useEffect(() => {
        loadData();
    }, []);

    const loadData = async () => {
        setLoading(true);
        try {
            await Promise.all([
                fetchStock(),
                fetchKpis(),
                fetchSuppliers(),
                fetchCategories(),
                fetchUnits(),
                fetchPackagingTypes()
            ]);
        } catch (err) {
            console.error('Error loading inventory data:', err);
        } finally {
            setLoading(false);
        }
    };

    const fetchStock = async (page = currentPage, limit = pageSize, search = searchQuery, cat = selectedCategoryFilter, status = stockStatusFilter) => {
        try {
            setTableLoading(true);
            const params = new URLSearchParams({
                page: String(page),
                limit: String(limit),
                paginate: 'true'
            });
            if (search && search.trim()) params.append('search', search.trim());
            if (cat && cat !== 'ALL') params.append('category', cat);
            if (status && status !== 'ALL') params.append('status', status);

            const res = await fetch(apiUrl(`/api/inventory/stock?${params.toString()}`));
            if (res.ok) {
                const result = await res.json();
                if (result && result.pagination) {
                    const rows = result.data || [];
                    setStocks(rows);
                    setTotalServerItems(result.pagination.total);
                    setTotalServerPages(result.pagination.totalPages);
                    if (rows.length > 0 && !inwardVariantId) {
                        setInwardVariantId(rows[0].variant_id);
                    }
                } else if (Array.isArray(result)) {
                    // Graceful fallback if unpaginated backend
                    const q = (search || '').toLowerCase().trim();
                    const filtered = result.filter(item => {
                        const matches = !q ||
                            (item.product_name && item.product_name.toLowerCase().includes(q)) ||
                            (item.variant_name && item.variant_name.toLowerCase().includes(q)) ||
                            (item.sku && item.sku.toLowerCase().includes(q)) ||
                            (item.variant_barcode && item.variant_barcode.toLowerCase().includes(q)) ||
                            (item.category_name && item.category_name.toLowerCase().includes(q));
                        if (!matches) return false;
                        if (cat !== 'ALL' && item.category_name !== cat) return false;
                        if (status === 'IN_STOCK') return item.current_stock > item.minimum_stock;
                        if (status === 'LOW_STOCK') return item.current_stock <= item.minimum_stock && item.current_stock > 0;
                        if (status === 'OUT_OF_STOCK') return item.current_stock <= 0;
                        return true;
                    });
                    setTotalServerItems(filtered.length);
                    setTotalServerPages(Math.max(1, Math.ceil(filtered.length / limit)));
                    const start = (page - 1) * limit;
                    setStocks(filtered.slice(start, start + limit));
                }
            }
        } catch (err) {
            console.error('Failed to fetch stock:', err);
        } finally {
            setTableLoading(false);
        }
    };

    // Auto-fetch with 200ms debounce when search or filters or page change
    useEffect(() => {
        const handler = setTimeout(() => {
            fetchStock(currentPage, pageSize, searchQuery, selectedCategoryFilter, stockStatusFilter);
        }, 200);
        return () => clearTimeout(handler);
    }, [searchQuery, selectedCategoryFilter, stockStatusFilter, currentPage, pageSize]);

    // Auto-refresh inventory & KPIs whenever cloud sync completes
    useEffect(() => {
        const handleSyncEvent = () => {
            fetchStock(currentPage, pageSize, searchQuery, selectedCategoryFilter, stockStatusFilter);
            fetchKpis();
        };
        window.addEventListener('app:synced', handleSyncEvent);
        return () => window.removeEventListener('app:synced', handleSyncEvent);
    }, [currentPage, pageSize, searchQuery, selectedCategoryFilter, stockStatusFilter]);

    // ─────────────────────────────────────────────────────────────
    // HARDWARE BARCODE SCANNER LISTENER FOR INVENTORY SEARCH
    // ─────────────────────────────────────────────────────────────
    useEffect(() => {
        let buffer = '';
        let lastKeyTime = Date.now();

        const handleScannerKeyDown = (e) => {
            const activeEl = document.activeElement;
            const isTyping = activeEl && (
                activeEl.tagName === 'INPUT' ||
                activeEl.tagName === 'TEXTAREA' ||
                activeEl.isContentEditable
            );

            const now = Date.now();
            const timeDiff = now - lastKeyTime;
            lastKeyTime = now;

            // Scanner terminates sequence with Enter key
            if (e.key === 'Enter') {
                if (buffer.length >= 3) {
                    e.preventDefault();
                    const scanned = buffer.trim();
                    buffer = '';
                    handleInventoryBarcodeScanned(scanned);
                    return;
                }
                buffer = '';
            } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
                if (timeDiff > 70 && isTyping) {
                    buffer = e.key;
                } else if (timeDiff > 130 && !isTyping) {
                    buffer = e.key;
                } else {
                    buffer += e.key;
                }
            }
        };

        window.addEventListener('keydown', handleScannerKeyDown);
        return () => window.removeEventListener('keydown', handleScannerKeyDown);
    }, [stocks]);

    const handleInventoryBarcodeScanned = (scannedCode) => {
        if (!scannedCode) return;
        playBarcodeBeep(true);
        setSearchQuery(scannedCode);
        setCurrentPage(1);
        setInventoryScanToast({
            type: 'success',
            message: `✓ Scanned Barcode: "${scannedCode}" - Searching catalog...`
        });
        setTimeout(() => setInventoryScanToast(null), 3500);
    };

    // ─────────────────────────────────────────────────────────────
    // BARCODE PRINTING ENGINE & MODAL HANDLERS
    // ─────────────────────────────────────────────────────────────
    const handleOpenBarcodeModal = (item) => {
        if (!item) return;
        setBarcodeModalItem(item);
        const packs = item.packagings || [];
        const defaultPack = packs.find(p => p.conversion_factor === 1) || packs[0] || null;
        setBarcodeSelectedPackId(defaultPack ? String(defaultPack.packaging_type_id || defaultPack.id) : '');
        setBarcodeCopies(10);
        setBarcodeFeedback(null);
    };

    const selectedBarcodePack = useMemo(() => {
        if (!barcodeModalItem) return null;
        const packs = barcodeModalItem.packagings || [];
        return packs.find(p => String(p.packaging_type_id || p.id) === String(barcodeSelectedPackId)) || packs[0] || null;
    }, [barcodeModalItem, barcodeSelectedPackId]);

    const activeBarcodeText = useMemo(() => {
        if (!barcodeModalItem) return '000000';
        return (
            selectedBarcodePack?.barcode ||
            barcodeModalItem.variant_barcode ||
            barcodeModalItem.barcode ||
            barcodeModalItem.sku ||
            String(barcodeModalItem.variant_id)
        ).toUpperCase().trim();
    }, [barcodeModalItem, selectedBarcodePack]);

    useEffect(() => {
        if (barcodeModalItem && barcodeCanvasRef.current) {
            renderCode39ToCanvas(barcodeCanvasRef.current, activeBarcodeText, barcodeSize);
        }
    }, [barcodeModalItem, activeBarcodeText, barcodeSize]);

    const handlePrintBarcodeStickerSubmit = async (copiesToPrint = barcodeCopies) => {
        if (!barcodeModalItem) return;
        const copies = Math.min(200, Math.max(1, parseInt(copiesToPrint, 10) || 1));
        setBarcodePrinting(true);
        setBarcodeFeedback({ type: 'loading', message: `Sending ${copies} barcode sticker(s) to printer...` });

        const price = selectedBarcodePack?.selling_price || barcodeModalItem.selling_price || 0;
        const packName = selectedBarcodePack?.packaging_name || barcodeModalItem.unit_symbol || barcodeModalItem.unit_name || 'Piece';

        try {
            const res = await printBarcodeStickers({
                productName: barcodeModalItem.product_name,
                packagingName: packName,
                barcode: activeBarcodeText,
                price,
                quantity: copies,
                sizeKey: barcodeSize,
                layoutMode: barcodeLayout,
                rotate90: barcodeRotate90
            }, settings);

            if (res.success) {
                setBarcodeFeedback({
                    type: 'success',
                    message: `✓ ${copies} Barcode sticker(s) sent to printer!`
                });
                setTimeout(() => setBarcodeFeedback(null), 4000);
            } else {
                setBarcodeFeedback({
                    type: 'error',
                    message: res.error || 'Printing failed'
                });
                setTimeout(() => setBarcodeFeedback(null), 5000);
            }
        } catch (err) {
            setBarcodeFeedback({
                type: 'error',
                message: err.message || 'Printing error'
            });
            setTimeout(() => setBarcodeFeedback(null), 5000);
        } finally {
            setBarcodePrinting(false);
        }
    };

    const handleDownloadProductSticker = (item = barcodeModalItem, sizeKey = barcodeSize) => {
        if (!item) return;
        const price = selectedBarcodePack?.selling_price || item.selling_price || 0;
        const packName = selectedBarcodePack?.packaging_name || item.unit_symbol || item.unit_name || 'Piece';
        const canvas = generateProductStickerCanvas({
            productName: item.product_name,
            packagingName: packName,
            barcode: activeBarcodeText,
            price,
            shopName: settings.shop_name || 'HILAL FOODS SOLUTIONS',
            sizeKey
        });
        const link = document.createElement('a');
        link.download = `Product_Sticker_${(item.product_name || 'Item').replace(/\s+/g, '_')}_${activeBarcodeText}_${sizeKey}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    };

    const handleDownloadBarcodeOnly = (item = barcodeModalItem, sizeKey = barcodeSize) => {
        if (!item || !barcodeCanvasRef.current) return;
        const canvas = document.createElement('canvas');
        renderCode39ToCanvas(canvas, activeBarcodeText, sizeKey);
        const link = document.createElement('a');
        link.download = `Barcode_${(item.product_name || 'Item').replace(/\s+/g, '_')}_${activeBarcodeText}_${sizeKey}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    };

    const handleDownloadStickerPng = () => {
        handleDownloadProductSticker(barcodeModalItem, barcodeSize);
    };

    const handleQuickPrintSingleSticker = async (item) => {
        if (!item) return;
        const defaultPack = item.packagings?.[0];
        const bc = (defaultPack?.barcode || item.variant_barcode || item.barcode || item.sku || String(item.variant_id)).toUpperCase().trim();
        const price = defaultPack?.selling_price || item.selling_price || 0;
        const packName = defaultPack?.packaging_name || item.unit_symbol || item.unit_name || 'Piece';

        try {
            await printBarcodeStickers({
                productName: item.product_name,
                packagingName: packName,
                barcode: bc,
                price,
                quantity: 1,
                layoutMode: 'dual'
            }, settings);
            showAlert('Barcode Printed', `Sent 1 barcode sticker for "${item.product_name}" to printer.`, 'success');
        } catch (err) {
            showAlert('Print Error', err.message, 'error');
        }
    };

    const fetchKpis = async () => {
        try {
            const res = await fetch(apiUrl('/api/inventory/kpis'));
            if (res.ok) {
                const data = await res.json();
                setKpis(data);
            }
        } catch (err) {
            console.error('Failed to fetch KPIs:', err);
        }
    };

    const fetchMovements = async (variantId) => {
        try {
            const res = await fetch(apiUrl(`/api/inventory/movements/${variantId}`));
            if (res.ok) {
                const data = await res.json();
                setMovements(data);
            }
        } catch (err) {
            console.error('Failed to fetch stock movements:', err);
        }
    };

    const fetchSuppliers = async () => {
        try {
            const res = await fetch(apiUrl('/api/suppliers'));
            if (res.ok) {
                const data = await res.json();
                setSuppliers(data);
                if (data.length > 0 && !inwardSupplierId) {
                    setInwardSupplierId(data[0].id);
                }
            }
        } catch (err) {
            console.error('Failed to fetch suppliers:', err);
        }
    };

    const fetchCategories = async () => {
        try {
            const res = await fetch(apiUrl('/api/categories'));
            if (res.ok) {
                const data = await res.json();
                setCategories(data);
                if (data.length > 0 && !newCategoryId) setNewCategoryId(data[0].id);
            }
        } catch (err) { }
    };

    const fetchUnits = async () => {
        try {
            const res = await fetch(apiUrl('/api/units'));
            if (res.ok) {
                const data = await res.json();
                setUnits(data);
                if (data.length > 0 && !newBaseUnitId) setNewBaseUnitId(data[0].id);
            }
        } catch (err) { }
    };

    const fetchPackagingTypes = async () => {
        try {
            const res = await fetch(apiUrl('/api/packaging-types'));
            if (res.ok) {
                const data = await res.json();
                setPackagingTypes(data);
                if (data.length > 0) {
                    if (!inwardPackagingId) setInwardPackagingId(data[0].id);
                    if (!newPackagingTypeId) setNewPackagingTypeId(data[0].id);
                }
            }
        } catch (err) { }
    };

    // Helper to format stock into wholesale breakdown: e.g. "3 Ctns + 2 Pkts + 11 pcs (Total: 711 pcs)"
    const formatStockBreakdown = (stockItem) => {
        if (!stockItem) return { formatted: '0 pcs', ctnCount: 0, looseCount: 0, totalPcs: 0, bulkName: 'Ctn', unitName: 'pcs', hasBulk: false };

        const totalPcs = parseFloat(stockItem.current_stock) || 0;
        const unitName = stockItem.unit_symbol || stockItem.unit_name || 'pcs';

        // Find all bulk packagings with factor > 1 sorted descending (Carton x200, Packet x50, etc.)
        const bulkPacks = (stockItem.packagings || [])
            .filter(p => (p.conversion_factor || 1) > 1)
            .sort((a, b) => (b.conversion_factor || 1) - (a.conversion_factor || 1));

        if (bulkPacks.length === 0) {
            return {
                formatted: `${Number(totalPcs).toLocaleString()} ${unitName}`,
                breakdownStr: `${Number(totalPcs).toLocaleString()} ${unitName}`,
                ctnCount: 0,
                looseCount: totalPcs,
                totalPcs,
                bulkName: '',
                unitName,
                hasBulk: false
            };
        }

        const isNegative = totalPcs < 0;
        let rem = Math.abs(totalPcs);
        let parts = [];
        let primaryBulkCount = 0;

        bulkPacks.forEach((bp, index) => {
            const f = bp.conversion_factor || 1;
            const count = Math.floor(rem / f);
            rem = rem % f;
            if (index === 0) primaryBulkCount = count;
            if (count > 0) {
                const rawBulkName = bp.packaging_name || 'Carton';
                const bulkName = rawBulkName.replace(/s$/i, '');
                parts.push(`${count} ${bulkName}${count > 1 ? 's' : ''}`);
            }
        });

        if (rem > 0) {
            parts.push(`${rem} ${unitName}`);
        }
        if (parts.length === 0) {
            const primaryBulk = bulkPacks[0];
            const rawBulkName = primaryBulk.packaging_name || 'Carton';
            const bulkName = rawBulkName.replace(/s$/i, '');
            parts.push(`0 ${bulkName}s`);
        }

        const prefix = isNegative ? '-' : '';
        const breakdownStr = prefix + parts.join(' + ');
        const fullDisplay = `${breakdownStr} (Total: ${Number(totalPcs).toLocaleString()} ${unitName})`;

        const primaryBulk = bulkPacks[0];
        const rawBulkName = primaryBulk.packaging_name || 'Carton';
        const bulkName = rawBulkName.replace(/s$/i, '');

        return {
            formatted: fullDisplay,
            breakdownStr,
            ctnCount: isNegative ? -primaryBulkCount : primaryBulkCount,
            looseCount: isNegative ? -rem : rem,
            totalPcs,
            bulkName,
            unitName,
            factor: primaryBulk.conversion_factor,
            hasBulk: true
        };
    };

    // Helper to calculate exact stock valuation based on wholesale bulk tiers and packaging conversions
    const calculateStockValuation = (stockItem) => {
        if (!stockItem) return 0;
        const totalUnits = parseFloat(stockItem.current_stock) || 0;
        if (totalUnits === 0) return 0;

        const packagings = stockItem.packagings || [];
        if (packagings.length === 0) {
            return totalUnits * (parseFloat(stockItem.cost_price) || 0);
        }

        const bulkPacks = packagings
            .filter(p => (p.conversion_factor || 1) > 1)
            .sort((a, b) => (b.conversion_factor || 1) - (a.conversion_factor || 1));

        if (bulkPacks.length > 0) {
            let rem = Math.abs(totalUnits);
            let totalVal = 0;

            for (const bp of bulkPacks) {
                const factor = bp.conversion_factor || 1;
                const count = Math.floor(rem / factor);
                rem = rem % factor;
                const bulkCost = parseFloat(bp.purchase_price) || (parseFloat(bp.selling_price) ? bp.selling_price * 0.8 : 0);
                totalVal += count * bulkCost;
            }

            const basePack = packagings.find(p => (p.conversion_factor || 1) === 1);
            let looseCost = 0;
            if (basePack && parseFloat(basePack.purchase_price) > 0) {
                looseCost = parseFloat(basePack.purchase_price);
            } else {
                const primaryBulk = bulkPacks[0];
                const bulkCost = parseFloat(primaryBulk.purchase_price) || 0;
                looseCost = primaryBulk.conversion_factor > 0 ? (bulkCost / primaryBulk.conversion_factor) : 0;
            }

            totalVal += rem * looseCost;
            return totalUnits < 0 ? -totalVal : totalVal;
        } else {
            const singlePack = packagings.find(p => p.is_default === 1) || packagings[0];
            const factor = singlePack?.conversion_factor || 1;
            const singleCost = parseFloat(singlePack?.purchase_price) || (parseFloat(singlePack?.selling_price) ? singlePack.selling_price * 0.8 : 0);
            const unitCost = factor > 0 ? (singleCost / factor) : singleCost;
            return totalUnits * unitCost;
        }
    };

    // Open Movements Ledger Modal for a variant
    const handleOpenMovementsModal = (item) => {
        setSelectedVariant(item);
        fetchMovements(item.variant_id);
        setMovementsModalOpen(true);
    };

    // Open Direct Add Stock Modal (Without Supplier)
    const handleOpenAddStockModal = (item) => {
        if (!item) return;
        setAddStockItem(item);
        const defaultPack = item.packagings?.find(p => p.is_default === 1) || item.packagings?.[0];
        if (defaultPack) {
            setAddStockPackagingId(String(defaultPack.packaging_type_id));
            setAddStockPurchasePrice(defaultPack.purchase_price > 0 ? String(defaultPack.purchase_price) : '');
        } else {
            setAddStockPackagingId('');
            setAddStockPurchasePrice('');
        }
        setAddStockQuantity('10');
        setAddStockNotes('');
        setAddStockModalOpen(true);
    };

    const handleAddStockPackagingChange = (pkgId) => {
        setAddStockPackagingId(pkgId);
        const pack = addStockItem?.packagings?.find(p => String(p.packaging_type_id) === String(pkgId));
        if (pack && pack.purchase_price > 0) {
            setAddStockPurchasePrice(String(pack.purchase_price));
        }
    };

    const handleSaveAddStock = async (e) => {
        e.preventDefault();
        if (!addStockItem) return;

        const qty = parseFloat(addStockQuantity);
        if (isNaN(qty) || qty <= 0) {
            return showAlert('Please enter a valid positive quantity', 'warning');
        }

        const selectedPack = addStockItem.packagings?.find(
            p => String(p.packaging_type_id) === String(addStockPackagingId)
        ) || addStockItem.packagings?.[0];

        const conversionFactor = (selectedPack && selectedPack.conversion_factor > 0) ? selectedPack.conversion_factor : 1;
        const packName = selectedPack?.packaging_name || addStockItem.unit_symbol || addStockItem.unit_name || 'Units';
        const totalBaseUnits = qty * conversionFactor;

        setAddStockSubmitting(true);
        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;

            const res = await fetch(apiUrl('/api/inventory/add-stock'), {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    variant_id: addStockItem.variant_id,
                    packaging_type_id: addStockPackagingId ? parseInt(addStockPackagingId) : (selectedPack?.packaging_type_id || null),
                    quantity: qty,
                    purchase_price: parseFloat(addStockPurchasePrice) || 0,
                    notes: addStockNotes.trim() || 'Direct stock addition (No supplier)'
                })
            });

            if (res.ok) {
                setAddStockModalOpen(false);
                setAddStockItem(null);
                setAddStockQuantity('10');
                setAddStockNotes('');
                fetchStock();
                fetchKpis();
                if (selectedVariant && selectedVariant.variant_id === addStockItem.variant_id) {
                    fetchMovements(addStockItem.variant_id);
                }
                showAlert(
                    `Successfully added ${qty} ${packName} (+${totalBaseUnits} ${addStockItem.unit_symbol || addStockItem.unit_name || 'units'}) to warehouse inventory without supplier!`,
                    'success',
                    'Stock Added'
                );
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to add stock', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        } finally {
            setAddStockSubmitting(false);
        }
    };

    // Open Inward Modal for a specific variant
    const handleOpenInwardForVariant = (item) => {
        setInwardVariantId(item.variant_id);
        const defaultPack = item.packagings?.find(p => p.is_default === 1) || item.packagings?.[0];
        if (defaultPack) {
            setInwardPackagingId(defaultPack.packaging_type_id);
            setInwardPurchasePrice(defaultPack.purchase_price > 0 ? String(defaultPack.purchase_price) : '1000');
        }
        setInwardQuantity('10');
        setInwardAmountPaid('0');
        setInwardInvoiceNo(`INV-${Date.now().toString().slice(-5)}`);
        setInwardModalOpen(true);
    };

    // Open Adjustment Modal for a specific variant
    const handleOpenAdjustmentForVariant = (item) => {
        setSelectedVariant(item);
        setAdjustmentType('DAMAGE');
        setAdjustmentQuantity('1');
        setAdjustmentNotes('');
        setAdjustmentModalOpen(true);
    };

    // 1. INWARD STOCK FROM SUPPLIER
    const handleSaveInwardStock = async (e) => {
        e.preventDefault();
        if (!inwardSupplierId || !inwardVariantId) return showAlert('Supplier and Product Variant required', 'warning');

        const qty = parseFloat(inwardQuantity) || 1;
        const rate = parseFloat(inwardPurchasePrice) || 0;
        const gross = qty * rate;
        const paid = parseFloat(inwardAmountPaid) || 0;

        const currentItem = stocks.find(s => s.variant_id === inwardVariantId);
        const selectedPack = currentItem?.packagings?.find(p => p.packaging_type_id === inwardPackagingId) || currentItem?.packagings?.[0];
        const conversionFactor = selectedPack?.conversion_factor || 1;

        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;

            const res = await fetch(apiUrl('/api/purchases'), {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    supplier_id: inwardSupplierId,
                    supplier_invoice_no: inwardInvoiceNo || `SUP-${Date.now().toString().slice(-5)}`,
                    items: [{
                        variant_id: inwardVariantId,
                        packaging_type_id: inwardPackagingId || 1,
                        quantity: qty,
                        purchase_price: rate,
                        total: gross,
                        conversion_factor: conversionFactor
                    }],
                    gross_amount: gross,
                    discount: 0,
                    additional_charges: 0,
                    net_amount: gross,
                    amount_paid: paid,
                    payment_method: inwardPaymentMethod,
                    invoice_date: (() => {
                        const d = new Date();
                        const pad = (n) => String(n).padStart(2, '0');
                        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
                    })()
                })
            });

            if (res.ok) {
                setInwardModalOpen(false);
                setInwardInvoiceNo('');
                fetchStock();
                fetchKpis();
                if (selectedVariant && selectedVariant.variant_id === inwardVariantId) {
                    fetchMovements(inwardVariantId);
                }
                const addedUnits = qty * conversionFactor;
                showAlert(`Stock inward recorded successfully! +${addedUnits} ${currentItem?.unit_symbol || currentItem?.unit_name || 'units'} added to warehouse inventory.`, 'success', 'Stock Inwarded');
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to inward stock', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        }
    };

    // 2. ADD PRODUCT ITEM (0 INITIAL STOCK)
    const handleSaveNewItem = async (e) => {
        e.preventDefault();
        if (!newProductName.trim()) return showAlert('Product Name is required', 'warning');

        const catId = newCategoryId || categories[0]?.id || 1;
        const baseUnitId = newBaseUnitId || units[0]?.id || 1;
        const baseUnitObj = units.find(u => u.id === baseUnitId) || units[0];

        // Piece packaging type ID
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

            // 1. Base / Piece packaging
            packagingsList.push({
                packaging_type_id: pieceTypeId,
                conversion_factor: 1,
                is_default: 0,
                purchase_price: parseFloat(newPieceBuyPrice) || 0,
                selling_price: parseFloat(newPieceSalePrice) || 0,
                barcode: baseBarcode
            });

            // 2. Inner Packaging (e.g. Packet of 50 pcs) if enabled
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

                // 3. Outer Bulk / Carton packaging (is_default: 1)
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
                // Standard 2-tier Bulk / Carton packaging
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
            // Standalone single packaging (e.g. Gallon, Bottle, Piece)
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

                setAddItemModalOpen(false);
                setNewProductName('');
                setNewProductImage('');
                setNewBaseBarcode('');
                setNewCartonBarcode('');
                setNewIsEssential(false);
                setNewInitialStock('0');
                fetchStock();
                fetchKpis();
                if (initStockQty > 0) {
                    showAlert(`Product "${newProductName}" registered with ${initStockQty} units opening stock!`, 'success', 'Product Registered');
                } else {
                    showAlert(`Product "${newProductName}" registered successfully! Use "Inward Stock from Supplier" to add inventory.`, 'success', 'Product Registered');
                }
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to add item', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        }
    };

    // 3. ADD SUPPLIER
    const handleSaveSupplier = async (e) => {
        e.preventDefault();
        if (!supName.trim()) return showAlert('Supplier Name required', 'warning');

        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;

            const res = await fetch(apiUrl('/api/suppliers'), {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    name: supName,
                    company_name: supCompanyName,
                    phone: supPhone,
                    address: supAddress,
                    opening_balance: parseFloat(supOpeningBal) || 0
                })
            });

            if (res.ok) {
                setAddSupplierModalOpen(false);
                setSupName('');
                setSupCompanyName('');
                setSupPhone('');
                fetchSuppliers();
                showAlert('Supplier profile added successfully!', 'success', 'Supplier Added');
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to add supplier', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        }
    };

    // 4. MANUAL STOCK ADJUSTMENT (DAMAGE / RECONCILIATION)
    const handleSaveAdjustment = async (e) => {
        e.preventDefault();
        if (!selectedVariant) return;
        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;

            const res = await fetch(apiUrl('/api/inventory/adjustments'), {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    variant_id: selectedVariant.variant_id,
                    adjustment_type: adjustmentType,
                    quantity: parseFloat(adjustmentQuantity) || 1,
                    notes: adjustmentNotes
                })
            });

            if (res.ok) {
                setAdjustmentModalOpen(false);
                setAdjustmentQuantity('1');
                setAdjustmentNotes('');
                fetchStock();
                fetchKpis();
                fetchMovements(selectedVariant.variant_id);
                showAlert('Stock adjustment recorded successfully!', 'success', 'Adjustment Recorded');
            } else {
                const data = await res.json();
                showAlert(data.error || 'Failed to record stock adjustment', 'error');
            }
        } catch (err) {
            showAlert(err.message, 'error');
        }
    };

    // Dynamic calculations from server KPI master metrics
    const totalCatalogItems = kpis.total_items || totalServerItems;
    const totalUnitsOnHand = kpis.total_quantity || 0;
    const lowStockCount = kpis.low_stock_count || 0;
    const outOfStockCount = kpis.out_of_stock_count || 0;
    const totalValuation = kpis.total_valuation || 0;
    const inStockCount = Math.max(0, totalCatalogItems - lowStockCount - outOfStockCount);

    // Active stock items for current page (Server-Side Paginated)
    const filteredStocks = stocks;
    const paginatedStocks = stocks;
    const totalPages = Math.max(1, totalServerPages);
    const validCurrentPage = Math.min(currentPage, totalPages);
    const startItemIndex = totalServerItems === 0 ? 0 : (validCurrentPage - 1) * pageSize + 1;
    const endItemIndex = Math.min(validCurrentPage * pageSize, totalServerItems);

    return (
        <div className="space-y-2.5 sm:space-y-3 pb-8">
            {/* TOP HEADER: Title & Action Triggers */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center bg-white p-2.5 sm:p-3 rounded-xl border border-gray-200 shadow-2xs gap-2.5">
                <div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                        <h1 className="text-xs sm:text-sm font-bold text-gray-900 tracking-tight leading-none flex items-center gap-1.5">
                            <IconInventory className="w-4 h-4 text-gray-700" />
                            <span>Inventory & Warehouse Stock Management</span>
                        </h1>
                    </div>
                    <p className="text-[10px] sm:text-[11px] text-gray-500 mt-0.5">
                        Real-time warehouse stock tracking, packaging conversions, reorder alerts, and stock audits
                    </p>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap shrink-0 w-full sm:w-auto">
                    <button
                        onClick={handleOpenAddItemModal}
                        className="flex-1 sm:flex-initial px-3.5 py-1.5 sm:py-1.5 bg-[#16A34A] hover:bg-[#15803D] text-white rounded-xl font-bold text-[11px] shadow-2xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                        <IconPlus className="w-3.5 h-3.5 text-white" />
                        <span>+ Add Item</span>
                    </button>

                    <button
                        onClick={() => setAddSupplierModalOpen(true)}
                        className="flex-1 sm:flex-initial px-2.5 py-1.5 sm:py-1 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-lg font-semibold text-[11px] transition-all flex items-center justify-center gap-1 cursor-pointer shadow-2xs"
                    >
                        <IconSuppliers className="w-3.5 h-3.5 text-gray-500" />
                        <span>+ Add Supplier</span>
                    </button>
                </div>
            </div>

            {/* 5 KPI SUMMARY CARDS */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                {/* KPI 1: Stock Valuation */}
                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-blue-100 hover:border-blue-300 shadow-2xs transition-all flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                        <span className="text-[9px] sm:text-[9.5px] font-bold uppercase tracking-wider text-gray-500 truncate">Stock Valuation</span>
                        <div className="w-6 h-6 rounded-md bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                            <IconInventory className="w-3 h-3" />
                        </div>
                    </div>
                    <div className="mt-1.5">
                        <div className="text-sm sm:text-base font-black text-gray-900 tracking-tight truncate">
                            Rs. {Math.round(totalValuation).toLocaleString()}
                        </div>
                        <div className="text-[8.5px] sm:text-[9px] text-gray-400 font-medium mt-0.5 truncate">
                            At purchase cost
                        </div>
                    </div>
                </div>

                {/* KPI 2: Total Items Catalog */}
                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-indigo-100 hover:border-indigo-300 shadow-2xs transition-all flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                        <span className="text-[9px] sm:text-[9.5px] font-bold uppercase tracking-wider text-gray-500 truncate">Total SKUs</span>
                        <div className="w-6 h-6 rounded-md bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                            <IconProducts className="w-3 h-3" />
                        </div>
                    </div>
                    <div className="mt-1.5">
                        <div className="text-sm sm:text-base font-black text-gray-900 tracking-tight truncate">
                            {totalCatalogItems} Products
                        </div>
                        <div className="text-[8.5px] sm:text-[9px] text-gray-400 font-medium mt-0.5 truncate">
                            Registered variants
                        </div>
                    </div>
                </div>

                {/* KPI 3: Units in Stock */}
                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-emerald-100 hover:border-emerald-300 shadow-2xs transition-all flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                        <span className="text-[9px] sm:text-[9.5px] font-bold uppercase tracking-wider text-gray-500 truncate">In Stock Units</span>
                        <div className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                            <IconCheck className="w-3 h-3" />
                        </div>
                    </div>
                    <div className="mt-1.5">
                        <div className="text-sm sm:text-base font-black text-emerald-700 tracking-tight truncate">
                            {totalUnitsOnHand.toLocaleString()}
                        </div>
                        <div className="text-[8.5px] sm:text-[9px] text-gray-400 font-medium mt-0.5 truncate">
                            Total warehouse units
                        </div>
                    </div>
                </div>

                {/* KPI 4: Low Stock Alert */}
                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-amber-100 hover:border-amber-300 shadow-2xs transition-all flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                        <span className="text-[9px] sm:text-[9.5px] font-bold uppercase tracking-wider text-gray-500 truncate">Low Stock</span>
                        <div className="w-6 h-6 rounded-md bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                            <IconWarning className="w-3 h-3" />
                        </div>
                    </div>
                    <div className="mt-1.5">
                        <div className="text-sm sm:text-base font-black text-amber-600 tracking-tight truncate">
                            {lowStockCount} Items
                        </div>
                        <div className="text-[8.5px] sm:text-[9px] text-gray-400 font-medium mt-0.5 truncate">
                            Below reorder point
                        </div>
                    </div>
                </div>

                {/* KPI 5: Out of Stock */}
                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-rose-100 hover:border-rose-300 shadow-2xs transition-all flex flex-col justify-between col-span-2 sm:col-span-1">
                    <div className="flex items-center justify-between">
                        <span className="text-[9px] sm:text-[9.5px] font-bold uppercase tracking-wider text-gray-500 truncate">Out of Stock</span>
                        <div className="w-6 h-6 rounded-md bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                            <IconClose className="w-3 h-3" />
                        </div>
                    </div>
                    <div className="mt-1.5">
                        <div className="text-sm sm:text-base font-black text-rose-600 tracking-tight truncate">
                            {outOfStockCount} Items
                        </div>
                        <div className="text-[8.5px] sm:text-[9px] text-gray-400 font-medium mt-0.5 truncate">
                            Zero warehouse stock
                        </div>
                    </div>
                </div>
            </div>

            {/* SEARCH & FILTERS BAR */}
            <div className="bg-white p-2 sm:p-2.5 rounded-xl border border-gray-200 shadow-2xs space-y-2">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 w-full">
                    {/* Search Bar */}
                    <div className="relative w-full md:max-w-xs">
                        <IconSearch className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                        <input
                            type="text"
                            placeholder="Search item, variant, SKU, barcode..."
                            value={searchQuery}
                            onChange={(e) => {
                                setSearchQuery(e.target.value);
                                setCurrentPage(1);
                            }}
                            className="w-full pl-8 pr-7 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-medium text-gray-800 placeholder:text-gray-400 outline-none focus:bg-white focus:border-blue-400 transition-all"
                        />
                        {searchQuery && (
                            <button
                                onClick={() => {
                                    setSearchQuery('');
                                    setCurrentPage(1);
                                }}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5 cursor-pointer"
                            >
                                <IconClose className="w-3 h-3" />
                            </button>
                        )}
                    </div>

                    {/* Filters */}
                    <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto max-w-full pb-1 sm:pb-0 no-scrollbar w-full md:w-auto">
                        {/* Category Selector */}
                        <div className="shrink-0">
                            <select
                                value={selectedCategoryFilter}
                                onChange={(e) => {
                                    setSelectedCategoryFilter(e.target.value);
                                    setCurrentPage(1);
                                }}
                                className="px-2 py-1 bg-gray-50 border border-gray-200 rounded-lg text-[10.5px] font-semibold text-gray-700 outline-none cursor-pointer"
                            >
                                <option value="ALL">All Categories</option>
                                {categories.map(c => (
                                    <option key={c.id} value={c.name}>
                                        {c.parent_name ? `${c.parent_name} / ${c.name}` : c.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Stock Status Buttons */}
                        <div className="flex items-center p-0.5 bg-gray-100 rounded-lg border border-gray-200 text-[10px] font-semibold overflow-x-auto max-w-full shrink-0">
                            <button
                                onClick={() => {
                                    setStockStatusFilter('ALL');
                                    setCurrentPage(1);
                                }}
                                className={`px-2 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${stockStatusFilter === 'ALL'
                                    ? 'bg-[#0B3B7B] text-white font-bold shadow-2xs'
                                    : 'text-gray-600 hover:text-gray-900'
                                    }`}
                            >
                                All ({totalCatalogItems})
                            </button>
                            <button
                                onClick={() => {
                                    setStockStatusFilter('IN_STOCK');
                                    setCurrentPage(1);
                                }}
                                className={`px-2 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${stockStatusFilter === 'IN_STOCK'
                                    ? 'bg-emerald-700 text-white font-bold shadow-2xs'
                                    : 'text-gray-600 hover:text-gray-900'
                                    }`}
                            >
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                                In Stock ({inStockCount})
                            </button>
                            <button
                                onClick={() => {
                                    setStockStatusFilter('LOW_STOCK');
                                    setCurrentPage(1);
                                }}
                                className={`px-2 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${stockStatusFilter === 'LOW_STOCK'
                                    ? 'bg-amber-600 text-white font-bold shadow-2xs'
                                    : 'text-gray-600 hover:text-gray-900'
                                    }`}
                            >
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                                Low Stock ({lowStockCount})
                            </button>
                            <button
                                onClick={() => {
                                    setStockStatusFilter('OUT_OF_STOCK');
                                    setCurrentPage(1);
                                }}
                                className={`px-2 py-1 rounded-md  transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${stockStatusFilter === 'OUT_OF_STOCK'
                                    ? 'bg-rose-700 text-white font-bold shadow-2xs'
                                    : 'text-gray-600 hover:text-gray-900'
                                    }`}
                            >
                                <span className="w-1.5 h-1.5 rounded-full bg-rose-400"></span>
                                Out of Stock ({outOfStockCount})
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {/* FULL-WIDTH STOCK CONTAINER */}
            <div className="bg-slate-50/70 rounded-2xl border border-gray-200/80 shadow-xs overflow-hidden">
                <div className="p-3 sm:p-4 bg-white border-b border-gray-200/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[11px]">
                    <div>
                        <h2 className="font-bold text-sm text-gray-900 tracking-tight">Warehouse Inventory Register</h2>
                        <p className="text-[11px] text-gray-500 mt-0.5">
                            Current balances, packaging conversions, reorder triggers & movements
                        </p>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-bold text-gray-700 bg-gray-100/90 border border-gray-200 px-2.5 py-1 rounded-lg">
                            {totalServerItems} Items Listed
                        </span>
                        {totalPages > 1 && (
                            <span className="text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-1 rounded-lg">
                                Page {validCurrentPage} of {totalPages}
                            </span>
                        )}
                        {tableLoading && (
                            <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping" title="Loading..."></span>
                        )}
                    </div>
                </div>

                {/* 1. MOBILE RESPONSIVE CARD VIEW (SHOWN ON MOBILE SCREENS < md) */}
                <div className="block md:hidden p-3 space-y-3 bg-slate-50/60">
                    {filteredStocks.length === 0 ? (
                        <div className="py-10 text-center text-gray-400 bg-white rounded-xl border border-gray-200 shadow-xs">
                            <IconInventory className="w-8 h-8 mx-auto text-gray-300 mb-2" />
                            <div className="font-bold text-xs text-gray-700">No inventory items found</div>
                            <div className="text-[10px] text-gray-400 mt-0.5">No matching stock items for selected criteria</div>
                        </div>
                    ) : (
                        paginatedStocks.map((item) => {
                            const isOut = item.current_stock <= 0;
                            const isLow = item.current_stock <= item.minimum_stock && item.current_stock > 0;
                            const itemValuation = calculateStockValuation(item);
                            const isNonStandardVariant = item.variant_name && item.variant_name.toLowerCase() !== 'standard' && item.variant_name.toLowerCase() !== item.product_name.toLowerCase();
                            const stockInfo = formatStockBreakdown(item);

                            return (
                                <div
                                    key={item.variant_id}
                                    className="p-3.5 space-y-2.5 bg-white rounded-xl border border-gray-200/80 shadow-[0_2px_8px_rgba(0,0,0,0.04)] hover:shadow-[0_4px_14px_rgba(0,0,0,0.08)] transition-all"
                                >
                                    {/* Top Row: Product Name + Category + Status */}
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <div className="font-bold text-gray-900 text-xs sm:text-sm">
                                                {item.product_name}
                                                {isNonStandardVariant && (
                                                    <span className="text-[10px] text-blue-700 bg-blue-50 font-semibold px-1.5 py-0.5 rounded border border-blue-200/60 ml-1">
                                                        {item.variant_name}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                                <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200/80 text-[9.5px] font-semibold text-slate-700">
                                                    {item.category_name}
                                                </span>
                                                {item.is_essential ? (
                                                    <span className="px-1.5 py-0.5 rounded-md bg-amber-100 border border-amber-300 text-[9px] font-black text-amber-900 flex items-center gap-0.5 shadow-2xs">
                                                        ★ Essential
                                                    </span>
                                                ) : null}
                                                <span className="text-[9.5px] text-gray-400 font-mono">
                                                    {item.sku}
                                                </span>
                                            </div>
                                        </div>

                                        <div className="shrink-0">
                                            {isOut ? (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-rose-50 text-rose-700 border border-rose-200 shadow-2xs">
                                                    <span className="w-1.5 h-1.5 rounded-full bg-rose-600"></span> Out of Stock
                                                </span>
                                            ) : isLow ? (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-amber-50 text-amber-800 border border-amber-200 shadow-2xs">
                                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Low Stock
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-2xs">
                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600"></span> In Stock
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {/* Middle Grid: Stock & Valuation */}
                                    <div className="grid grid-cols-3 gap-1.5 bg-slate-50/80 p-2 rounded-xl border border-slate-200/60 text-[10px]">
                                        <div>
                                            <div className="text-gray-400 uppercase text-[8px] font-bold tracking-wider">Current Stock</div>
                                            <div className={`font-black text-xs leading-tight mt-0.5 ${isOut ? 'text-rose-600' : isLow ? 'text-amber-600' : 'text-emerald-700'
                                                }`}>
                                                {stockInfo.hasBulk ? stockInfo.breakdownStr : `${Number(item.current_stock).toLocaleString()} ${item.unit_symbol || 'Units'}`}
                                            </div>
                                            {stockInfo.hasBulk && (
                                                <div className="text-[9px] text-gray-400 font-medium">
                                                    {Number(stockInfo.totalPcs).toLocaleString()} {stockInfo.unitName}
                                                </div>
                                            )}
                                        </div>

                                        <div>
                                            <div className="text-gray-400 uppercase text-[8px] font-bold tracking-wider">Valuation</div>
                                            <div className="font-black text-gray-900 text-xs font-mono leading-tight mt-0.5">
                                                Rs. {Math.round(itemValuation).toLocaleString()}
                                            </div>
                                            <div className="text-[8.5px] text-gray-400">At cost</div>
                                        </div>

                                        <div>
                                            <div className="text-gray-400 uppercase text-[8px] font-bold tracking-wider">Min / Reorder</div>
                                            <div className="font-bold text-gray-800 text-xs leading-tight mt-0.5">
                                                {item.minimum_stock || 10} / <span className="text-amber-700 font-black">{item.reorder_level || 20}</span>
                                            </div>
                                            <div className="text-[8.5px] text-gray-400">Units</div>
                                        </div>
                                    </div>

                                    {/* Packaging Rates Preview */}
                                    {item.packagings && item.packagings.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                            {item.packagings.map((pk, idx) => {
                                                const pkCost = Number(pk.purchase_price || 0);
                                                const pkSell = Number(pk.selling_price || 0);
                                                const pkProfit = pkSell - pkCost;
                                                return (
                                                    <span key={idx} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 text-[9.5px] text-gray-700 font-mono border border-slate-200/80">
                                                        <span className="font-bold text-gray-900">{pk.packaging_name}</span>
                                                        <span className="text-gray-400">x{pk.conversion_factor}</span>
                                                        <span className="text-emerald-700 font-extrabold">Rs.{pkSell.toLocaleString()}</span>
                                                        <span className={`font-extrabold px-1 rounded ${pkProfit > 0 ? 'bg-blue-50 text-blue-700' : pkProfit < 0 ? 'bg-rose-50 text-rose-700' : 'bg-gray-200 text-gray-600'}`}>
                                                            {pkProfit > 0 ? `+Rs.${pkProfit.toLocaleString()}` : pkProfit < 0 ? `-Rs.${Math.abs(pkProfit).toLocaleString()}` : 'Rs.0'}
                                                        </span>
                                                    </span>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {/* Actions Row */}
                                    <div className="flex items-center justify-between pt-1 border-t border-gray-100">
                                        <span className="text-[10px] text-gray-400 font-medium">Quick Operations</span>
                                        <button
                                            type="button"
                                            onClick={() => setActionModalItem(item)}
                                            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-bold text-[11px] border border-slate-200/90 transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs hover:shadow-xs active:scale-95"
                                        >
                                            <IconDotsVertical className="w-3.5 h-3.5 text-slate-700" />
                                            <span>Actions Menu</span>
                                        </button>
                                    </div>
                                </div>
                            );
                        })
                    )}
                </div>

                {/* 2. DESKTOP / TABLET DATA TABLE (VISIBLE ON md+ SCREENS) */}
                <div className="hidden md:block overflow-x-auto w-full p-2 sm:p-3">
                    <table className="w-full text-left text-xs border-separate border-spacing-y-1">
                        <thead>
                            <tr className="text-gray-500 font-bold uppercase tracking-wider text-[9.5px]">
                                <th className="pb-1 px-2.5 min-w-[170px]">Product</th>
                                <th className="pb-1 px-2 text-center min-w-[120px]">Current Stock</th>
                                <th className="pb-1 px-2.5 min-w-[320px]">Packaging & Rates</th>
                                <th className="pb-1 px-2 text-center min-w-[90px]">Min / Reorder</th>
                                <th className="pb-1 px-2 text-right min-w-[95px]">Valuation</th>
                                <th className="pb-1 px-2 text-center min-w-[85px]">Status</th>
                                <th className="pb-1 px-2 w-12 min-w-[48px] text-center">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredStocks.length === 0 ? (
                                <tr>
                                    <td colSpan={7} className="py-12 text-center text-gray-400 bg-white rounded-xl border border-gray-200/80 shadow-xs">
                                        <IconInventory className="w-9 h-9 mx-auto text-gray-300 mb-2" />
                                        <div className="text-sm font-bold text-gray-700">No inventory stock items matching criteria</div>
                                        <div className="text-xs text-gray-400 mt-1">Try adjusting your search query or filters above</div>
                                    </td>
                                </tr>
                            ) : (
                                paginatedStocks.map((item) => {
                                    const isOut = item.current_stock <= 0;
                                    const isLow = item.current_stock <= item.minimum_stock && item.current_stock > 0;
                                    const itemValuation = calculateStockValuation(item);
                                    const isNonStandardVariant = item.variant_name && item.variant_name.toLowerCase() !== 'standard' && item.variant_name.toLowerCase() !== item.product_name.toLowerCase();

                                    return (
                                        <tr
                                            key={item.variant_id}
                                            className="bg-white hover:bg-blue-50/20 transition-all duration-150 group shadow-[0_1px_4px_rgba(0,0,0,0.03)] hover:shadow-[0_3px_10px_rgba(0,0,0,0.06)]"
                                        >
                                            {/* Column 1: Product & SKU */}
                                            <td className="py-1.5 px-2.5 bg-white group-hover:bg-blue-50/20 border-y border-l border-gray-200/80 group-hover:border-blue-200/80 rounded-l-xl transition-all duration-150">
                                                <div className="flex items-center gap-2">
                                                    {item.image ? (
                                                        <img
                                                            src={resolveMediaUrl(item.image)}
                                                            alt={item.product_name}
                                                            className="w-7 h-7 rounded-md object-cover border border-gray-200 shrink-0 shadow-2xs"
                                                            loading="lazy"
                                                            onError={(e) => { e.target.style.display = 'none'; }}
                                                        />
                                                    ) : (
                                                        <div className="w-7 h-7 rounded-md bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-300 shrink-0">
                                                            <IconBox className="w-3.5 h-3.5 opacity-40" />
                                                        </div>
                                                    )}
                                                    <div className="min-w-0">
                                                        <div className="font-bold text-gray-900 text-xs leading-tight truncate max-w-[200px]" title={item.product_name}>
                                                            {item.product_name}
                                                            {isNonStandardVariant && (
                                                                <span className="text-[9px] text-blue-700 bg-blue-50 font-semibold px-1 py-0.2 rounded border border-blue-200/60 ml-1">
                                                                    {item.variant_name}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 mt-0.5">
                                                            <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200/80 text-[9px] font-semibold text-slate-700">
                                                                {item.category_name}
                                                            </span>
                                                            {item.is_essential ? (
                                                                <span className="px-1 py-0.2 rounded bg-amber-100 border border-amber-300 text-[8.5px] font-black text-amber-900 flex items-center gap-0.5">
                                                                    ★ Essential
                                                                </span>
                                                            ) : null}
                                                            <span className="text-[9px] text-gray-400 font-mono">
                                                                {item.sku}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>

                                            {/* Column 2: Current Stock */}
                                            <td className="py-1.5 px-2 text-center bg-white group-hover:bg-blue-50/20 border-y border-gray-200/80 group-hover:border-blue-200/80 transition-all duration-150">
                                                {(() => {
                                                    const stockInfo = formatStockBreakdown(item);
                                                    const badgeBg = isOut ? 'bg-rose-50/80 border-rose-200/70 text-rose-700' : isLow ? 'bg-amber-50/80 border-amber-200/70 text-amber-800' : 'bg-emerald-50/70 border-emerald-200/60 text-emerald-800';
                                                    return (
                                                        <div className="inline-flex flex-col items-center">
                                                            <div className={`px-2 py-0.5 rounded-md border font-black text-[11px] tracking-tight ${badgeBg}`}>
                                                                {stockInfo.hasBulk ? stockInfo.breakdownStr : `${Number(item.current_stock).toLocaleString()} ${item.unit_symbol || item.unit_name || 'Units'}`}
                                                            </div>
                                                            {stockInfo.hasBulk && (
                                                                <div className="text-[8.5px] text-gray-400 font-medium leading-none mt-0.5">
                                                                    {Number(stockInfo.totalPcs).toLocaleString()} {stockInfo.unitName} total
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                            </td>

                                            {/* Column 3: Packaging & Rates (Horizontal, Space-Efficient) */}
                                            <td className="py-1.5 px-2.5 bg-white group-hover:bg-blue-50/20 border-y border-gray-200/80 group-hover:border-blue-200/80 transition-all duration-150">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {item.packagings && item.packagings.length > 0 ? (
                                                        item.packagings.map((pk, idx) => {
                                                            const pkCost = Number(pk.purchase_price || 0);
                                                            const pkSell = Number(pk.selling_price || 0);
                                                            const pkProfit = pkSell - pkCost;
                                                            return (
                                                                <div
                                                                    key={idx}
                                                                    className="inline-flex items-center gap-1.5 text-[9.5px] py-0.5 px-2 rounded-md bg-slate-50/90 border border-slate-200/70 whitespace-nowrap"
                                                                >
                                                                    <div className="flex items-center gap-1">
                                                                        <span className="font-bold text-gray-900">{pk.packaging_name}</span>
                                                                        <span className="text-[8.5px] text-gray-500 font-mono bg-white px-1 rounded border border-gray-200">
                                                                            x{pk.conversion_factor}
                                                                        </span>
                                                                    </div>
                                                                    <span className="text-gray-300 font-light">|</span>
                                                                    <span className="text-gray-500">
                                                                        Cost: <strong className="text-gray-700 font-semibold font-mono">Rs.{pkCost.toLocaleString()}</strong>
                                                                    </span>
                                                                    <span className="text-gray-300 font-light">|</span>
                                                                    <span className="font-extrabold text-emerald-700 font-mono bg-emerald-50 px-1 rounded border border-emerald-200/60">
                                                                        Sell: Rs.{pkSell.toLocaleString()}
                                                                    </span>
                                                                    <span
                                                                        className={`font-extrabold font-mono text-[9px] px-1 py-0.2 rounded border ${
                                                                            pkProfit > 0
                                                                                ? 'text-blue-700 bg-blue-50 border-blue-200/70'
                                                                                : pkProfit < 0
                                                                                ? 'text-rose-700 bg-rose-50 border-rose-200/70'
                                                                                : 'text-gray-600 bg-gray-100 border-gray-200'
                                                                        }`}
                                                                        title={`Profit per ${pk.packaging_name}: Rs.${pkProfit.toLocaleString()}`}
                                                                    >
                                                                        Profit: {pkProfit > 0 ? `+Rs.${pkProfit.toLocaleString()}` : pkProfit < 0 ? `-Rs.${Math.abs(pkProfit).toLocaleString()}` : 'Rs.0'}
                                                                    </span>
                                                                </div>
                                                            );
                                                        })
                                                    ) : (
                                                        <span className="text-gray-400 text-[10px] italic">1 {item.unit_name || 'Piece'} (Standard)</span>
                                                    )}
                                                </div>
                                            </td>

                                            {/* Column 4: Min / Reorder */}
                                            <td className="py-1.5 px-2 text-center bg-white group-hover:bg-blue-50/20 border-y border-gray-200/80 group-hover:border-blue-200/80 transition-all duration-150">
                                                <div className="inline-flex items-center gap-1 font-bold text-[11px] text-gray-800 bg-gray-50/80 px-1.5 py-0.5 rounded-md border border-gray-200/60 font-mono">
                                                    <span>{item.minimum_stock || 10}</span>
                                                    <span className="text-gray-300 font-normal">/</span>
                                                    <span className="text-amber-700 font-extrabold">{item.reorder_level || 20}</span>
                                                </div>
                                                <div className="text-[8px] text-gray-400 uppercase tracking-wider font-medium leading-none mt-0.5">
                                                    Min / Reorder
                                                </div>
                                            </td>

                                            {/* Column 5: Valuation */}
                                            <td className="py-1.5 px-2 text-right bg-white group-hover:bg-blue-50/20 border-y border-gray-200/80 group-hover:border-blue-200/80 transition-all duration-150">
                                                <div className="font-bold text-xs text-gray-900 font-mono tracking-tight">
                                                    Rs. {Math.round(itemValuation).toLocaleString()}
                                                </div>
                                                <div className="text-[8px] text-gray-400 font-medium leading-none mt-0.5">
                                                    At cost
                                                </div>
                                            </td>

                                            {/* Column 6: Status */}
                                            <td className="py-1.5 px-2 text-center bg-white group-hover:bg-blue-50/20 border-y border-gray-200/80 group-hover:border-blue-200/80 transition-all duration-150">
                                                {isOut ? (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-rose-50 text-rose-700 border border-rose-200 shadow-2xs whitespace-nowrap">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-rose-600 animate-pulse shrink-0"></span>
                                                        Out of Stock
                                                    </span>
                                                ) : isLow ? (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-amber-50 text-amber-800 border border-amber-200 shadow-2xs whitespace-nowrap">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"></span>
                                                        Low Stock
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-2xs whitespace-nowrap">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0"></span>
                                                        In Stock
                                                    </span>
                                                )}
                                            </td>

                                            {/* Column 7: Actions */}
                                            <td className="py-1.5 px-2 text-center bg-white group-hover:bg-blue-50/20 border-y border-r border-gray-200/80 group-hover:border-blue-200/80 rounded-r-xl transition-all duration-150">
                                                <div className="flex items-center justify-center">
                                                    <button
                                                        type="button"
                                                        onClick={() => setActionModalItem(item)}
                                                        className="w-7 h-7 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 border border-slate-200/90 transition-all flex items-center justify-center cursor-pointer shadow-2xs hover:shadow-xs active:scale-95"
                                                        title="Click to view all actions"
                                                    >
                                                        <IconDotsVertical className="w-3.5 h-3.5 text-slate-700" />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>

                {/* PAGINATION CONTROLS BAR */}
                <div className="p-3 sm:p-4 bg-white border-t border-gray-200/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
                    {/* Left: Range and total count info */}
                    <div className="flex items-center gap-2 text-gray-600 text-[11px] font-medium text-center sm:text-left flex-wrap justify-center sm:justify-start">
                        <span>
                            Showing <strong className="text-gray-900 font-bold">{startItemIndex}</strong> to <strong className="text-gray-900 font-bold">{endItemIndex}</strong> of <strong className="text-gray-900 font-bold">{totalServerItems}</strong> items
                        </span>
                        {(searchQuery || selectedCategoryFilter !== 'ALL' || stockStatusFilter !== 'ALL') && totalServerItems < totalCatalogItems && (
                            <span className="text-[10px] text-gray-500 bg-gray-100 border border-gray-200 px-1.5 py-0.5 rounded">
                                (filtered from {totalCatalogItems})
                            </span>
                        )}
                    </div>

                    {/* Right: Rows per page selector + Page Jump Buttons */}
                    <div className="flex flex-wrap items-center justify-center sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto">
                        {/* Rows per page dropdown */}
                        <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                            <span className="text-gray-400 font-medium">Per page:</span>
                            <select
                                value={pageSize}
                                onChange={(e) => {
                                    setPageSize(Number(e.target.value));
                                    setCurrentPage(1);
                                }}
                                className="px-2 py-1 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg text-xs font-bold text-gray-800 outline-none cursor-pointer transition-colors"
                            >
                                <option value={25}>25</option>
                                <option value={50}>50</option>
                                <option value={100}>100</option>
                                <option value={200}>200</option>
                            </select>
                        </div>

                        {/* Page navigation controls */}
                        <div className="flex items-center gap-1 flex-wrap justify-center">
                            {/* First Page */}
                            <button
                                onClick={() => setCurrentPage(1)}
                                disabled={validCurrentPage <= 1}
                                className={`p-1.5 rounded-lg border text-xs transition-all ${validCurrentPage <= 1
                                    ? 'bg-gray-50 border-gray-200 text-gray-300 cursor-not-allowed'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100 hover:text-gray-900 cursor-pointer shadow-2xs active:scale-95'
                                    }`}
                                title="First Page"
                            >
                                <IconChevronDoubleLeft className="w-3.5 h-3.5" />
                            </button>

                            {/* Previous Page */}
                            <button
                                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                                disabled={validCurrentPage <= 1}
                                className={`p-1.5 rounded-lg border text-xs transition-all ${validCurrentPage <= 1
                                    ? 'bg-gray-50 border-gray-200 text-gray-300 cursor-not-allowed'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100 hover:text-gray-900 cursor-pointer shadow-2xs active:scale-95'
                                    }`}
                                title="Previous Page"
                            >
                                <IconChevronLeft className="w-3.5 h-3.5" />
                            </button>

                            {/* Page Numbers */}
                            <div className="flex items-center gap-1 px-1 flex-wrap justify-center">
                                {getPageNumbers(validCurrentPage, totalPages).map((p, idx) => {
                                    if (p === '...') {
                                        return (
                                            <span key={`ellipsis-${idx}`} className="px-1 text-gray-400 text-xs font-bold select-none">
                                                ...
                                            </span>
                                        );
                                    }
                                    const isActive = p === validCurrentPage;
                                    return (
                                        <button
                                            key={`page-${p}`}
                                            onClick={() => setCurrentPage(p)}
                                            className={`min-w-[28px] h-7 px-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${isActive
                                                ? 'bg-[#0B3B7B] text-white shadow-2xs font-bold'
                                                : 'bg-white border border-gray-200 text-gray-700 hover:bg-blue-50 hover:text-[#0B3B7B]'
                                                }`}
                                        >
                                            {p}
                                        </button>
                                    );
                                })}
                            </div>

                            {/* Next Page */}
                            <button
                                onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                                disabled={validCurrentPage >= totalPages}
                                className={`p-1.5 rounded-lg border text-xs transition-all ${validCurrentPage >= totalPages
                                    ? 'bg-gray-50 border-gray-200 text-gray-300 cursor-not-allowed'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100 hover:text-gray-900 cursor-pointer shadow-2xs active:scale-95'
                                    }`}
                                title="Next Page"
                            >
                                <IconChevronRight className="w-3.5 h-3.5" />
                            </button>

                            {/* Last Page */}
                            <button
                                onClick={() => setCurrentPage(totalPages)}
                                disabled={validCurrentPage >= totalPages}
                                className={`p-1.5 rounded-lg border text-xs transition-all ${validCurrentPage >= totalPages
                                    ? 'bg-gray-50 border-gray-200 text-gray-300 cursor-not-allowed'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100 hover:text-gray-900 cursor-pointer shadow-2xs active:scale-95'
                                    }`}
                                title="Last Page"
                            >
                                <IconChevronDoubleRight className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL: ITEM ROW ACTIONS MODAL (CLICKED FROM 3-DOTS)           */}
            {/* ───────────────────────────────────────────────────────────── */}
            {actionModalItem && (
                <div
                    className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-[75] p-2 sm:p-4 animate-in fade-in duration-150 overflow-y-auto"
                    onClick={() => setActionModalItem(null)}
                >
                    <div
                        className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-gray-200 overflow-hidden transform transition-all max-h-[94vh] flex flex-col"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Header */}
                        <div className="p-3.5 sm:p-4 border-b border-gray-100 bg-slate-50/80 flex items-start justify-between gap-2.5 shrink-0">
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <span className="px-2 py-0.5 rounded-md bg-blue-100/90 text-blue-800 text-[10px] font-bold uppercase tracking-wider">
                                        Item Actions
                                    </span>
                                    <span className="text-xs text-gray-400 font-mono truncate">
                                        {actionModalItem.sku}
                                    </span>
                                </div>
                                <h3 className="font-extrabold text-gray-900 text-sm sm:text-base mt-1 truncate">
                                    {actionModalItem.product_name}
                                </h3>
                                {actionModalItem.variant_name && actionModalItem.variant_name.toLowerCase() !== 'standard' && (
                                    <p className="text-[11px] text-gray-500 mt-0.5 truncate">
                                        Variant: <span className="font-semibold text-gray-800">{actionModalItem.variant_name}</span>
                                    </p>
                                )}
                            </div>
                            <button
                                onClick={() => setActionModalItem(null)}
                                className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-200/60 rounded-xl transition-colors cursor-pointer shrink-0"
                                title="Close"
                            >
                                <IconClose className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Quick Info Bar */}
                        <div className="px-3.5 sm:px-4 py-2 bg-slate-100/60 border-b border-gray-100 flex flex-wrap items-center justify-between gap-1.5 text-xs shrink-0">
                            <div className="flex items-center gap-1.5 truncate">
                                <span className="text-gray-500 text-[11px]">In-Hand:</span>
                                <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200/60 text-[11px] truncate">
                                    {formatStockBreakdown(actionModalItem).breakdownStr || `${actionModalItem.current_stock} Units`}
                                </span>
                            </div>
                            <div className="text-gray-500 font-mono text-[11px] shrink-0">
                                Val: <strong className="text-gray-900">Rs. {Math.round(calculateStockValuation(actionModalItem)).toLocaleString()}</strong>
                            </div>
                        </div>

                        {/* Modal Action Buttons List */}
                        <div className="p-3 sm:p-3.5 space-y-2 overflow-y-auto flex-1">
                            {/* 0. Add Stock (Without Supplier) Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleOpenAddStockModal(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-blue-50/90 hover:bg-blue-100 text-[#0B3B7B] border border-blue-200/90 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-[#0B3B7B] text-white flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform">
                                        <IconPlus className="w-4 h-4 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-extrabold text-xs text-[#0B3B7B] flex items-center gap-1.5">
                                            <span>Add Stock</span>
                                            <span className="px-1.5 py-0.5 rounded text-[9.5px] bg-blue-100 text-[#0B3B7B] font-black uppercase tracking-wider">
                                                No Supplier
                                            </span>
                                        </div>
                                        <div className="text-[10px] sm:text-[10.5px] text-gray-600 truncate">
                                            Direct warehouse stock addition without supplier
                                        </div>
                                    </div>
                                </div>
                                <span className="text-xs font-extrabold text-[#0B3B7B] shrink-0 flex items-center gap-1">
                                    Add Stock <IconArrowRight className="w-3.5 h-3.5" />
                                </span>
                            </button>

                            {/* 1. Inward Stock Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleOpenInwardForVariant(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100/80 text-emerald-900 border border-emerald-200/80 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-emerald-700 text-white flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform">
                                        <IconBill className="w-4 h-4 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-xs text-emerald-950 truncate">Inward Stock</div>
                                        <div className="text-[10px] sm:text-[10.5px] text-emerald-700 truncate">Receive new purchase / inward quantity</div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-emerald-800 shrink-0 flex items-center gap-1">Inward <IconArrowRight className="w-3.5 h-3.5" /></span>
                            </button>

                            {/* 2. Movements Ledger Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleOpenMovementsModal(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-white hover:bg-slate-50 text-gray-800 border border-gray-200 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-slate-100 text-gray-700 flex items-center justify-center shrink-0 border border-gray-200 group-hover:bg-slate-200 transition-colors">
                                        <IconEye className="w-4 h-4 text-gray-600" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-xs text-gray-900 truncate">Movements Ledger</div>
                                        <div className="text-[10px] sm:text-[10.5px] text-gray-500 truncate">View complete audit trail of movements</div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-gray-600 shrink-0 flex items-center gap-1">View <IconArrowRight className="w-3.5 h-3.5" /></span>
                            </button>

                            {/* 3. Adjustment / Damage Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleOpenAdjustmentForVariant(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-amber-50/70 hover:bg-amber-100 text-amber-900 border border-amber-200/80 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform">
                                        <IconWarning className="w-4 h-4 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-xs text-amber-950 truncate">Stock Adjustment / Damage</div>
                                        <div className="text-[10px] sm:text-[10.5px] text-amber-700 truncate">Reconcile physical counts, damage, or loss</div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-amber-800 shrink-0 flex items-center gap-1">Adjust <IconArrowRight className="w-3.5 h-3.5" /></span>
                            </button>

                            {/* 4. Edit Product Item Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleOpenEditItemModal(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-blue-50/70 hover:bg-blue-100 text-blue-900 border border-blue-200/80 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform">
                                        <IconEdit className="w-4 h-4 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-xs text-blue-950 truncate">Edit Product & Packaging</div>
                                        <div className="text-[10px] sm:text-[10.5px] text-blue-700 truncate">Modify name, packaging, prices, barcodes</div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-blue-800 shrink-0 flex items-center gap-1">Edit <IconArrowRight className="w-3.5 h-3.5" /></span>
                            </button>

                            {/* 5. Print Barcode Sticker Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleOpenBarcodeModal(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-purple-50/70 hover:bg-purple-100 text-purple-900 border border-purple-200/80 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform">
                                        <IconBarcode className="w-4 h-4 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-xs text-purple-950 truncate">Print Barcode Sticker</div>
                                        <div className="text-[10px] sm:text-[10.5px] text-purple-700 truncate">Thermal sticker labels (50×30mm / 38×25mm 2-in-a-row)</div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-purple-800 shrink-0 flex items-center gap-1">Print <IconArrowRight className="w-3.5 h-3.5" /></span>
                            </button>

                            {/* 5. Delete Item Button */}
                            <button
                                type="button"
                                onClick={() => {
                                    const item = actionModalItem;
                                    setActionModalItem(null);
                                    handleDeleteItem(item);
                                }}
                                className="w-full p-2.5 rounded-xl bg-rose-50/70 hover:bg-rose-100 text-rose-900 border border-rose-200/80 transition-all flex items-center justify-between gap-2.5 group cursor-pointer text-left shadow-2xs hover:shadow-xs"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-lg bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform">
                                        <IconTrash className="w-4 h-4 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-xs text-rose-950 truncate">Delete Product</div>
                                        <div className="text-[10px] sm:text-[10.5px] text-rose-700 truncate">Permanently delete this product item</div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-rose-700 shrink-0 flex items-center gap-1">Delete <IconArrowRight className="w-3.5 h-3.5" /></span>
                            </button>
                        </div>

                        {/* Modal Footer */}
                        <div className="p-3 bg-slate-50 border-t border-gray-100 flex justify-end shrink-0">
                            <button
                                type="button"
                                onClick={() => setActionModalItem(null)}
                                className="px-4 py-1.5 rounded-xl bg-white hover:bg-gray-100 text-gray-700 text-xs font-bold border border-gray-200 transition-colors cursor-pointer"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 1: STOCK MOVEMENTS AUDIT TRAIL LEDGER                   */}
            {/* ───────────────────────────────────────────────────────────── */}
            {movementsModalOpen && selectedVariant && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[70] p-2 sm:p-4 md:p-6 overflow-y-auto">
                    <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[94vh] flex flex-col shadow-2xl overflow-hidden border border-gray-200">
                        {/* Header */}
                        <div className="p-3 sm:p-4 border-b border-gray-100 bg-gray-50/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shrink-0">
                            <div className="min-w-0">
                                <h3 className="font-bold text-gray-900 text-sm sm:text-base flex items-center gap-1.5 truncate">
                                    <IconInventory className="w-4 h-4 text-gray-700 shrink-0" />
                                    <span className="truncate">Stock Movement Ledger: {selectedVariant.product_name}</span>
                                </h3>
                                <div className="text-xs text-gray-500 mt-1 flex flex-wrap items-center gap-1.5 sm:gap-2">
                                    <span>Variant: <strong className="text-gray-800">{selectedVariant.variant_name}</strong></span>
                                    <span>•</span>
                                    <span>Stock In-Hand: <strong className="text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">{formatStockBreakdown(selectedVariant).formatted}</strong></span>
                                    <span>•</span>
                                    <span className="font-mono text-gray-500">SKU: {selectedVariant.sku}</span>
                                </div>
                            </div>
                            <div className="flex items-center gap-2 w-full sm:w-auto justify-end shrink-0">
                                <button
                                    onClick={() => handleOpenInwardForVariant(selectedVariant)}
                                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-xs cursor-pointer flex-1 sm:flex-initial text-center"
                                >
                                    + Inward Stock
                                </button>
                                <button
                                    onClick={() => setMovementsModalOpen(false)}
                                    className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer shrink-0"
                                >
                                    <IconClose className="w-5 h-5" />
                                </button>
                            </div>
                        </div>

                        {/* Movements Table */}
                        <div className="flex-1 overflow-y-auto p-2.5 sm:p-4 min-h-0">
                            {movements.length === 0 ? (
                                <div className="text-center py-12 text-gray-400 text-xs">
                                    No stock movements recorded for this item yet. Use "Inward Stock" to add quantity.
                                </div>
                            ) : (
                                <div className="overflow-x-auto w-full border border-gray-200 rounded-xl">
                                    <table className="w-full min-w-[640px] text-left text-xs border-collapse">
                                        <thead>
                                            <tr className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase text-[10px]">
                                                <th className="p-2.5">Date & Time</th>
                                                <th className="p-2.5">Movement Type</th>
                                                <th className="p-2.5">Packaging Type</th>
                                                <th className="p-2.5 text-right">Quantity</th>
                                                <th className="p-2.5 text-right">Base Eq. Qty</th>
                                                <th className="p-2.5">User / Cashier</th>
                                                <th className="p-2.5">Reference / Notes</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-100">
                                            {movements.map((m) => {
                                                const isIn = m.movement_type === 'PURCHASE' || (m.movement_type === 'ADJUSTMENT' && m.equivalent_qty > 0);
                                                return (
                                                    <tr key={m.id} className="hover:bg-gray-50/50">
                                                        <td className="p-2.5 text-gray-600 whitespace-nowrap">
                                                            {new Date(m.created_at).toLocaleString()}
                                                        </td>
                                                        <td className="p-2.5">
                                                            <span className={`px-2 py-0.5 rounded text-[10px] font-black whitespace-nowrap ${m.movement_type === 'PURCHASE' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' :
                                                                m.movement_type === 'SALE' ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                                                                    m.movement_type === 'DAMAGE' ? 'bg-rose-50 text-rose-700 border border-rose-200' :
                                                                        'bg-amber-50 text-amber-800 border border-amber-200'
                                                                }`}>
                                                                {m.movement_type}
                                                            </span>
                                                        </td>
                                                        <td className="p-2.5 font-semibold text-gray-700 whitespace-nowrap">
                                                            {m.packaging_name || 'Base Unit'}
                                                        </td>
                                                        <td className="p-2.5 text-right font-bold text-gray-900 whitespace-nowrap">
                                                            {m.quantity}
                                                        </td>
                                                        <td className={`p-2.5 text-right font-black whitespace-nowrap ${isIn ? 'text-emerald-700' : 'text-rose-600'}`}>
                                                            {isIn ? `+${m.equivalent_qty}` : `-${m.equivalent_qty}`}
                                                        </td>
                                                        <td className="p-2.5 text-gray-600 whitespace-nowrap">
                                                            {m.username || 'System'}
                                                        </td>
                                                        <td className="p-2.5 text-gray-500 font-mono text-[11px] whitespace-nowrap">
                                                            {m.reference_id || m.notes || '-'}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        {/* Footer */}
                        <div className="p-3 border-t border-gray-100 bg-gray-50 flex justify-end shrink-0">
                            <button
                                onClick={() => setMovementsModalOpen(false)}
                                className="w-full sm:w-auto px-4 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-100 cursor-pointer text-center"
                            >
                                Close Ledger
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 2: INWARD STOCK FROM SUPPLIER                           */}
            {/* ───────────────────────────────────────────────────────────── */}
            {inwardModalOpen && (
                <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center z-[100] p-2 sm:p-4 md:p-6 overflow-y-auto" style={{ zIndex: 100 }}>
                    <form onSubmit={handleSaveInwardStock} className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full p-3.5 sm:p-6 md:p-7 space-y-4 sm:space-y-5 shadow-2xl border border-gray-200 max-h-[96vh] sm:max-h-[92vh] flex flex-col">
                        {/* Header */}
                        <div className="flex justify-between items-start border-b border-gray-100 pb-3 sm:pb-3.5 shrink-0 gap-2">
                            <div className="min-w-0">
                                <h3 className="font-black text-gray-900 text-base sm:text-lg flex items-center gap-2 truncate">
                                    <IconBill className="w-5 h-5 text-[#0B3B7B] shrink-0" />
                                    <span className="truncate">Inward Stock from Supplier</span>
                                </h3>
                                <p className="text-[11px] sm:text-xs text-gray-500 mt-0.5">
                                    Record incoming vendor stock invoice to increase physical warehouse inventory & update supplier ledger
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setInwardModalOpen(false)}
                                className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-xl transition-all cursor-pointer shrink-0"
                            >
                                <IconClose className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Scrollable Form Body */}
                        <div className="space-y-3.5 sm:space-y-4 text-xs overflow-y-auto flex-1 pr-0.5 sm:pr-1">
                            {/* 2-Column Inputs Grid */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
                                {/* Left Column: Supplier & Invoice Details */}
                                <div className="space-y-3 bg-gray-50/70 p-3 sm:p-4 rounded-xl sm:rounded-2xl border border-gray-200">
                                    <div className="font-extrabold text-gray-800 text-xs flex items-center gap-1.5">
                                        <IconSuppliers className="w-4 h-4 text-[#0B3B7B]" />
                                        <span>Supplier & Invoice Information</span>
                                    </div>

                                    {/* Supplier Select */}
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Select Supplier *</label>
                                        <select
                                            required
                                            value={inwardSupplierId}
                                            onChange={(e) => setInwardSupplierId(parseInt(e.target.value))}
                                            className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-bold text-xs bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        >
                                            {suppliers.map(s => (
                                                <option key={s.id} value={s.id}>
                                                    {s.name} ({s.company_name || 'Vendor'}) — Due: Rs. {Number(s.balance || 0).toLocaleString()}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Invoice No */}
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Supplier Bill / Invoice # *</label>
                                        <input
                                            type="text"
                                            required
                                            value={inwardInvoiceNo}
                                            onChange={(e) => setInwardInvoiceNo(e.target.value)}
                                            placeholder="e.g. BILL-90184"
                                            className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-xs bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        />
                                    </div>

                                    {/* Immediate Paid */}
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Immediate Cash Paid on Bill (Rs.)</label>
                                        <input
                                            type="number"
                                            min="0"
                                            value={inwardAmountPaid}
                                            onChange={(e) => setInwardAmountPaid(e.target.value)}
                                            placeholder="0 (or direct cash paid at delivery)"
                                            className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-xs bg-white text-emerald-800 focus:outline-none"
                                        />
                                    </div>
                                </div>

                                {/* Right Column: Product & Quantity Specifications */}
                                <div className="space-y-3 bg-gray-50/70 p-3 sm:p-4 rounded-xl sm:rounded-2xl border border-gray-200">
                                    <div className="font-extrabold text-gray-800 text-xs flex items-center gap-1.5">
                                        <IconInventory className="w-4 h-4 text-[#0B3B7B]" />
                                        <span>Product & Quantity Selection</span>
                                    </div>

                                    {/* Product Item Select */}
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Product Item *</label>
                                        <select
                                            required
                                            value={inwardVariantId}
                                            onChange={(e) => {
                                                const vId = parseInt(e.target.value);
                                                setInwardVariantId(vId);
                                                const item = stocks.find(s => s.variant_id === vId);
                                                if (item?.packagings?.[0]) {
                                                    setInwardPackagingId(item.packagings[0].packaging_type_id);
                                                    setInwardPurchasePrice(item.packagings[0].purchase_price || '1000');
                                                }
                                            }}
                                            className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-bold text-xs bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        >
                                            {stocks.map(s => {
                                                const sb = formatStockBreakdown(s);
                                                return (
                                                    <option key={s.variant_id} value={s.variant_id}>
                                                        {s.product_name} ({s.variant_name}) — Stock: {sb.hasBulk ? `${sb.breakdownStr} (Total: ${sb.totalPcs})` : `${sb.totalPcs} ${sb.unitName}`}
                                                    </option>
                                                );
                                            })}
                                        </select>
                                    </div>

                                    {/* Packaging Unit & Inward Qty */}
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Packaging Unit *</label>
                                            {(() => {
                                                const currentItem = stocks.find(s => s.variant_id === inwardVariantId);
                                                const availablePacks = currentItem?.packagings?.length > 0
                                                    ? currentItem.packagings
                                                    : packagingTypes.map(pt => ({ packaging_type_id: pt.id, packaging_name: pt.name, conversion_factor: 1, purchase_price: 0 }));
                                                return (
                                                    <select
                                                        value={inwardPackagingId}
                                                        onChange={(e) => {
                                                            const pId = parseInt(e.target.value);
                                                            setInwardPackagingId(pId);
                                                            const pk = availablePacks.find(p => p.packaging_type_id === pId);
                                                            if (pk && pk.purchase_price > 0) {
                                                                setInwardPurchasePrice(String(pk.purchase_price));
                                                            }
                                                        }}
                                                        className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-bold text-xs bg-white text-[#0B3B7B] focus:outline-none"
                                                    >
                                                        {availablePacks.map(pk => (
                                                            <option key={pk.packaging_type_id} value={pk.packaging_type_id}>
                                                                {pk.packaging_name} {pk.conversion_factor > 1 ? `(x${pk.conversion_factor})` : `(Piece)`} — Rs. {Number(pk.purchase_price || 0).toLocaleString()}
                                                            </option>
                                                        ))}
                                                    </select>
                                                );
                                            })()}
                                        </div>

                                        <div>
                                            {(() => {
                                                const currentItem = stocks.find(s => s.variant_id === inwardVariantId);
                                                const selectedPack = currentItem?.packagings?.find(p => p.packaging_type_id === inwardPackagingId) || currentItem?.packagings?.[0];
                                                return (
                                                    <label className="block font-bold text-gray-700 mb-1">
                                                        Quantity ({selectedPack?.packaging_name || 'Units'}) *
                                                    </label>
                                                );
                                            })()}
                                            <input
                                                type="number"
                                                required
                                                min="1"
                                                value={inwardQuantity}
                                                onChange={(e) => setInwardQuantity(e.target.value)}
                                                placeholder="e.g. 10"
                                                className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-black text-sm text-[#0B3B7B] bg-white text-center focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                            />
                                        </div>
                                    </div>

                                    {/* Cost Rate */}
                                    <div>
                                        {(() => {
                                            const currentItem = stocks.find(s => s.variant_id === inwardVariantId);
                                            const selectedPack = currentItem?.packagings?.find(p => p.packaging_type_id === inwardPackagingId) || currentItem?.packagings?.[0];
                                            return (
                                                <label className="block font-bold text-gray-700 mb-1">
                                                    Rate Per {selectedPack?.packaging_name || 'Unit'} (Rs.) *
                                                </label>
                                            );
                                        })()}
                                        <input
                                            type="number"
                                            required
                                            min="0"
                                            value={inwardPurchasePrice}
                                            onChange={(e) => setInwardPurchasePrice(e.target.value)}
                                            placeholder="e.g. 1000"
                                            className="w-full p-2 sm:p-2.5 border border-gray-200 rounded-xl font-black font-mono text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Detailed Wholesale Inward Bill Breakdown Card */}
                            {(() => {
                                const currentItem = stocks.find(s => s.variant_id === inwardVariantId);
                                const selectedPack = currentItem?.packagings?.find(p => p.packaging_type_id === inwardPackagingId) || currentItem?.packagings?.[0];
                                const factor = selectedPack?.conversion_factor || 1;
                                const qty = parseFloat(inwardQuantity || 0);
                                const price = parseFloat(inwardPurchasePrice || 0);
                                const gross = qty * price;
                                const paid = parseFloat(inwardAmountPaid || 0);
                                const pendingDue = Math.max(0, gross - paid);
                                const totalPhysicalUnits = qty * factor;
                                const costPerPiece = totalPhysicalUnits > 0 ? (gross / totalPhysicalUnits) : 0;
                                const unitSymbol = currentItem?.unit_symbol || currentItem?.unit_name || 'pcs';
                                const packName = selectedPack?.packaging_name || 'Unit';

                                // Project new stock on hand
                                const currentOnHand = parseFloat(currentItem?.current_stock || 0);
                                const newOnHand = currentOnHand + totalPhysicalUnits;
                                const projectedStock = formatStockBreakdown({ ...currentItem, current_stock: newOnHand });

                                return (
                                    <div className="bg-slate-50 p-3 sm:p-4 md:p-5 rounded-xl sm:rounded-2xl border border-gray-200 space-y-3 sm:space-y-3.5 text-xs">
                                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2 sm:pb-2.5">
                                            <span className="font-black text-[#0B3B7B] uppercase text-xs tracking-wider flex items-center gap-1.5">
                                                <IconReceipt className="w-4 h-4 text-[#0B3B7B]" />
                                                <span>Supplier Bill & Stock Inward Summary</span>
                                            </span>
                                            <span className="font-bold text-xs text-gray-600 bg-white px-2.5 py-1 rounded-lg border border-gray-200">
                                                1 {packName} = {factor} {unitSymbol}
                                            </span>
                                        </div>

                                        {/* 4 Financial KPI Cards */}
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 text-center">
                                            <div className="bg-white p-2 sm:p-3 rounded-xl sm:rounded-2xl border border-gray-200 shadow-xs">
                                                <div className="text-[9.5px] sm:text-[10px] text-gray-500 font-bold uppercase truncate">Rate per {packName}</div>
                                                <div className="text-xs sm:text-base font-black text-[#0B3B7B] font-mono mt-0.5 truncate">Rs. {price.toLocaleString()}</div>
                                            </div>
                                            <div className="bg-white p-2 sm:p-3 rounded-xl sm:rounded-2xl border border-gray-200 shadow-xs">
                                                <div className="text-[9.5px] sm:text-[10px] text-gray-500 font-bold uppercase truncate">Cost per {unitSymbol}</div>
                                                <div className="text-xs sm:text-base font-black text-blue-700 font-mono mt-0.5 truncate">Rs. {Number(costPerPiece.toFixed(2)).toLocaleString()}</div>
                                            </div>
                                            <div className="bg-white p-2 sm:p-3 rounded-xl sm:rounded-2xl border border-gray-200 shadow-xs">
                                                <div className="text-[9.5px] sm:text-[10px] text-gray-500 font-bold uppercase truncate">Physical Added</div>
                                                <div className="text-xs sm:text-base font-black text-emerald-700 mt-0.5 truncate">+{totalPhysicalUnits} {unitSymbol}</div>
                                            </div>
                                            <div className="bg-white p-2 sm:p-3 rounded-xl sm:rounded-2xl border border-gray-200 shadow-xs">
                                                <div className="text-[9.5px] sm:text-[10px] text-gray-500 font-bold uppercase truncate">Total Bill Value</div>
                                                <div className="text-xs sm:text-base font-black text-gray-900 font-mono mt-0.5 truncate">Rs. {gross.toLocaleString()}</div>
                                            </div>
                                        </div>

                                        {/* Projected Warehouse Balance Banner */}
                                        <div className="bg-white p-2.5 sm:p-3 rounded-xl sm:rounded-2xl border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                            <div className="text-xs text-gray-700 font-bold flex items-center gap-1.5">
                                                <IconInventory className="w-4 h-4 text-[#0B3B7B] shrink-0" />
                                                <span>Warehouse Stock After Inward:</span>
                                            </div>
                                            <div className="font-black text-xs sm:text-sm text-[#0B3B7B] bg-blue-50 px-2.5 py-1 rounded-xl border border-blue-200">
                                                {projectedStock.hasBulk ? `${projectedStock.breakdownStr} (Total: ${newOnHand} ${unitSymbol})` : `${newOnHand} ${unitSymbol}`}
                                            </div>
                                        </div>

                                        {/* Ledger Impact */}
                                        <div className="flex flex-wrap justify-between items-center pt-1 text-xs border-t border-gray-200 gap-1">
                                            <span className="font-bold text-gray-700">Pending Amount Added to Supplier Ledger:</span>
                                            <span className="text-sm sm:text-base font-black text-rose-600 font-mono">
                                                Rs. {pendingDue.toLocaleString()}
                                            </span>
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>

                        {/* Action Buttons */}
                        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:gap-3 pt-3 border-t border-gray-100 shrink-0">
                            <button
                                type="button"
                                onClick={() => setInwardModalOpen(false)}
                                className="w-full sm:flex-1 py-2.5 sm:py-3 rounded-xl font-bold text-xs border border-gray-300 text-gray-700 hover:bg-gray-50 transition-all cursor-pointer flex items-center justify-center text-center"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="w-full sm:flex-1 py-2.5 sm:py-3 rounded-xl font-bold text-xs bg-[#16A34A] hover:bg-[#15803D] text-white shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                            >
                                <IconCheck className="w-4 h-4 text-white" />
                                <span>Save & Inward Stock Bill</span>
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 3: + ADD NEW PRODUCT ITEM (Starts with 0 Stock)         */}
            {/* ───────────────────────────────────────────────────────────── */}
            {addItemModalOpen && (
                <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center z-[100] p-2 sm:p-4 md:p-6 overflow-y-auto" style={{ zIndex: 100 }}>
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
                                onClick={() => setAddItemModalOpen(false)}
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
                                                onChange={(e) => handleImageUpload(e.target.files[0], false)}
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
                                    <div className="flex justify-between items-center mb-1">
                                        <label className="font-bold text-gray-700">Individual Unit / Piece Barcode</label>
                                        <button
                                            type="button"
                                            onClick={() => setNewBaseBarcode(generateBarcode('896'))}
                                            className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-[#0B3B7B] hover:bg-[#072B5C] text-white flex items-center gap-1.5 cursor-pointer transition-all"
                                        >
                                            <IconBolt className="w-3 h-3 text-white" />
                                            <span>Auto Generate</span>
                                        </button>
                                    </div>
                                    <div className="flex gap-2">
                                        <input
                                            type="text"
                                            value={newBaseBarcode}
                                            onChange={(e) => setNewBaseBarcode(e.target.value)}
                                            placeholder="Auto-generated barcode"
                                            className="flex-1 p-2.5 border border-gray-200 rounded-xl font-mono text-xs font-bold text-gray-900 bg-white"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setNewBaseBarcode(generateBarcode('896'))}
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
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconBox className="w-3.5 h-3.5 text-blue-700" />
                                                                            <span>Outer {bulkPackName} Barcode</span>
                                                                        </label>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setNewCartonBarcode(generateBarcode('897'))}
                                                                            className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                        >
                                                                            <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                            <span>Auto</span>
                                                                        </button>
                                                                    </div>
                                                                    <input
                                                                        type="text"
                                                                        value={newCartonBarcode}
                                                                        onChange={(e) => setNewCartonBarcode(e.target.value)}
                                                                        placeholder={`${bulkPackName} barcode`}
                                                                        className="w-full p-2 border border-gray-200 rounded-lg font-mono text-xs font-bold text-gray-900 bg-white"
                                                                    />
                                                                </div>

                                                                {/* Inner Packet Barcode */}
                                                                <div className="p-3 bg-gray-50/80 rounded-xl border border-gray-200">
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconPackage className="w-3.5 h-3.5 text-blue-700" />
                                                                            <span>Inner {innerPackName} Barcode</span>
                                                                        </label>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setNewInnerBarcode(generateBarcode('898'))}
                                                                            className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                        >
                                                                            <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                            <span>Auto</span>
                                                                        </button>
                                                                    </div>
                                                                    <input
                                                                        type="text"
                                                                        value={newInnerBarcode}
                                                                        onChange={(e) => setNewInnerBarcode(e.target.value)}
                                                                        placeholder={`${innerPackName} barcode`}
                                                                        className="w-full p-2 border border-gray-200 rounded-lg font-mono text-xs font-bold text-gray-900 bg-white"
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
                                                                <div className="flex justify-between items-center mb-1">
                                                                    <label className="font-bold text-gray-700 flex items-center gap-1">
                                                                        <IconBox className="w-3.5 h-3.5 text-blue-700" />
                                                                        <span>Bulk / {bulkPackName} Barcode (Outer {bulkPackName})</span>
                                                                    </label>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setNewCartonBarcode(generateBarcode('897'))}
                                                                        className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-[#0B3B7B] hover:bg-[#072B5C] text-white flex items-center gap-1.5 cursor-pointer"
                                                                    >
                                                                        <IconBolt className="w-3 h-3 text-white" />
                                                                        <span>Auto Generate</span>
                                                                    </button>
                                                                </div>
                                                                <div className="flex gap-2">
                                                                    <input
                                                                        type="text"
                                                                        value={newCartonBarcode}
                                                                        onChange={(e) => setNewCartonBarcode(e.target.value)}
                                                                        placeholder={`${bulkPackName} barcode`}
                                                                        className="flex-1 p-2.5 border border-gray-200 rounded-xl font-mono text-xs font-bold text-gray-900 bg-white"
                                                                    />
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setNewCartonBarcode(generateBarcode('897'))}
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
                                onClick={() => setAddItemModalOpen(false)}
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
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 3.5: EDIT PRODUCT ITEM & PACKAGING HIERARCHY             */}
            {/* ───────────────────────────────────────────────────────────── */}
            {editItemModalOpen && (
                <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center z-[100] p-2 sm:p-4 md:p-6 overflow-y-auto" style={{ zIndex: 100 }}>
                    <form onSubmit={handleSaveEditItem} className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full p-3.5 sm:p-6 md:p-7 space-y-4 sm:space-y-5 shadow-2xl border border-blue-200 max-h-[96vh] sm:max-h-[92vh] flex flex-col">
                        {/* Header */}
                        <div className="flex justify-between items-start border-b border-gray-100 pb-3 sm:pb-3.5 shrink-0 gap-2">
                            <div className="min-w-0">
                                <h3 className="font-black text-gray-900 text-base sm:text-lg flex items-center gap-2 truncate">
                                    <IconEdit className="w-5 h-5 text-blue-600 shrink-0" />
                                    <span className="truncate">Edit Wholesale Product & Packaging Rates</span>
                                </h3>
                                <p className="text-[11px] sm:text-xs text-gray-500 mt-0.5">
                                    Update product name, classification, packaging conversion rules, barcodes, and buy/sell pricing tiers
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setEditItemModalOpen(false)}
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
                                    <div className="text-xs font-black uppercase text-blue-700 tracking-wider flex items-center gap-1.5">
                                        <span>1. Basic Product & Base Unit</span>
                                    </div>
                                    <label className="flex items-center gap-1.5 cursor-pointer select-none bg-amber-50 border border-amber-300 px-2.5 py-1 rounded-xl text-amber-950 font-bold hover:bg-amber-100 transition-colors shadow-2xs">
                                        <input
                                            type="checkbox"
                                            checked={editIsEssential}
                                            onChange={(e) => setEditIsEssential(e.target.checked)}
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
                                            value={editProductName}
                                            onChange={(e) => setEditProductName(e.target.value)}
                                            placeholder="e.g. Sugar / Lays Chips / Oil Gallon"
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Variant / Size Label *</label>
                                        <input
                                            type="text"
                                            required
                                            value={editVariantName}
                                            onChange={(e) => setEditVariantName(e.target.value)}
                                            placeholder="e.g. 40kg Bag / 50g / 300ml / Standard"
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-semibold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Category *</label>
                                        <select
                                            value={editCategoryId}
                                            onChange={(e) => setEditCategoryId(parseInt(e.target.value))}
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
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
                                            value={editBaseUnitId}
                                            onChange={(e) => setEditBaseUnitId(parseInt(e.target.value))}
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                                        >
                                            {units.map(u => (
                                                <option key={u.id} value={u.id}>
                                                    {u.name} ({u.symbol || 'Unit'}){u.description ? ` — ${u.description}` : ''}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                {/* Edit Product Photo Upload */}
                                <div className="pt-1">
                                    <label className="block font-bold text-gray-700 mb-1">Product Photo (Optional)</label>
                                    <div className="flex items-center gap-3 bg-white p-2.5 rounded-xl border border-gray-200">
                                        <div className="w-14 h-14 rounded-xl border border-gray-200 overflow-hidden bg-gray-50 shrink-0 flex items-center justify-center relative shadow-2xs">
                                            {editProductImage ? (
                                                <img
                                                    src={resolveMediaUrl(editProductImage)}
                                                    alt="Preview"
                                                    className="w-full h-full object-cover"
                                                />
                                            ) : (
                                                <IconBox className="w-6 h-6 text-gray-300" />
                                            )}
                                            {uploadingImage && (
                                                <div className="absolute inset-0 bg-white/80 flex items-center justify-center">
                                                    <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                                                </div>
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <input
                                                type="file"
                                                accept="image/*"
                                                onChange={(e) => handleImageUpload(e.target.files[0], true)}
                                                disabled={uploadingImage}
                                                className="block w-full text-[11px] text-gray-500 file:mr-2.5 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-[11px] file:font-bold file:bg-[#0B3B7B] file:text-white hover:file:bg-blue-800 file:cursor-pointer cursor-pointer"
                                            />
                                            {editProductImage ? (
                                                <button
                                                    type="button"
                                                    onClick={() => setEditProductImage('')}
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

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">SKU Code</label>
                                        <input
                                            type="text"
                                            value={editSku}
                                            onChange={(e) => setEditSku(e.target.value)}
                                            placeholder="SKU-XXXX-XXXX"
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-mono text-xs font-bold text-gray-900 bg-white"
                                        />
                                    </div>
                                    <div>
                                        <div className="flex justify-between items-center mb-1">
                                            <label className="font-bold text-gray-700">Individual Unit Barcode</label>
                                            <button
                                                type="button"
                                                onClick={() => setEditBaseBarcode(generateBarcode('896'))}
                                                className="px-2 py-0.5 rounded text-[10px] font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 cursor-pointer flex items-center gap-1"
                                            >
                                                <IconBolt className="w-2.5 h-2.5 text-gray-700" />
                                                <span>Generate</span>
                                            </button>
                                        </div>
                                        <input
                                            type="text"
                                            value={editBaseBarcode}
                                            onChange={(e) => setEditBaseBarcode(e.target.value)}
                                            placeholder="Barcode"
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-mono text-xs font-bold text-gray-900 bg-white"
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Minimum Alert Stock</label>
                                        <input
                                            type="number"
                                            min="0"
                                            value={editMinStock}
                                            onChange={(e) => setEditMinStock(e.target.value)}
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-xs bg-white text-gray-900"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-bold text-gray-700 mb-1">Reorder Level Stock</label>
                                        <input
                                            type="number"
                                            min="0"
                                            value={editReorderLevel}
                                            onChange={(e) => setEditReorderLevel(e.target.value)}
                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-xs bg-white text-gray-900"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Section 2: Wholesale Packaging & Dynamic Pricing Tiers */}
                            {(() => {
                                const baseUnitObj = units.find(u => u.id === parseInt(editBaseUnitId)) || units[0];
                                const baseUnitSymbol = baseUnitObj?.symbol || baseUnitObj?.name || 'pcs';
                                const baseUnitName = baseUnitObj?.name || 'Piece';
                                const selectedBulkType = packagingTypes.find(p => p.id === parseInt(editBulkPackagingTypeId)) || packagingTypes[1] || packagingTypes[0];
                                const bulkPackName = selectedBulkType?.name || 'Carton';
                                const selectedInnerType = packagingTypes.find(p => p.id === parseInt(editInnerPackagingTypeId)) || packagingTypes[0];
                                const innerPackName = selectedInnerType?.name || 'Packet';

                                const totalCartonPieces = editHasInnerPackaging
                                    ? ((parseFloat(editCartonPacketsCount) || 1) * (parseFloat(editInnerPiecesCount) || 1))
                                    : (parseFloat(editConversionFactor) || 1);

                                return (
                                    <>
                                        <div className="bg-gray-50/70 p-4 rounded-2xl border border-gray-200 space-y-3.5">
                                            <div className="flex flex-wrap justify-between items-center gap-2">
                                                <div>
                                                    <div className="text-xs font-black uppercase text-blue-700 tracking-wider flex items-center gap-1.5">
                                                        <IconLayers className="w-4 h-4 text-blue-600" />
                                                        <span>2. Packaging Configurations & Hierarchy</span>
                                                    </div>
                                                    <div className="text-[11px] text-gray-500 mt-0.5">
                                                        {editHasInnerPackaging ? (
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span className="font-semibold text-gray-700">3-Tier Wholesale Hierarchy:</span>
                                                                <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-900 border border-blue-200 px-2 py-0.5 rounded-md font-bold text-[10.5px]">
                                                                    <IconBox className="w-3 h-3 text-blue-700" /> {bulkPackName}
                                                                    <IconArrowRight className="w-2.5 h-2.5 text-blue-500" />
                                                                    <IconPackage className="w-3 h-3 text-indigo-700" /> {innerPackName}
                                                                    <IconArrowRight className="w-2.5 h-2.5 text-blue-500" />
                                                                    <IconTag className="w-3 h-3 text-gray-700" /> {baseUnitSymbol}
                                                                </span>
                                                            </div>
                                                        ) : (
                                                            `Configure wholesale conversion and dual pricing`
                                                        )}
                                                    </div>
                                                </div>
                                                <label className="flex items-center gap-2 cursor-pointer font-bold text-gray-800 text-xs bg-white px-3 py-1 rounded-xl border border-gray-200 shadow-2xs hover:bg-gray-50">
                                                    <input
                                                        type="checkbox"
                                                        checked={editHasCartonPackaging}
                                                        onChange={(e) => setEditHasCartonPackaging(e.target.checked)}
                                                        className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                                    />
                                                    <span>Enable Wholesale Bulk</span>
                                                </label>
                                            </div>

                                            {editHasCartonPackaging ? (
                                                <div className="space-y-3">
                                                    {/* 3-Tier Multi-Packaging Toggle */}
                                                    <div className="bg-blue-50/60 p-3 rounded-2xl border border-blue-200/80 flex flex-wrap items-center justify-between gap-2">
                                                        <div className="flex items-center gap-2.5">
                                                            <div className="w-8 h-8 rounded-xl bg-blue-100 flex items-center justify-center text-blue-800 shrink-0 border border-blue-200">
                                                                <IconLayers className="w-4 h-4 text-blue-800" />
                                                            </div>
                                                            <div>
                                                                <span className="font-extrabold text-blue-950 text-xs inline-flex items-center gap-1.5 flex-wrap">
                                                                    <span>3-Tier Packaging Hierarchy</span>
                                                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-800 bg-blue-200/60 px-2 py-0.5 rounded-md">
                                                                        <span>{bulkPackName}</span>
                                                                        <IconArrowRight className="w-2.5 h-2.5 text-blue-700 inline" />
                                                                        <span>{innerPackName}s</span>
                                                                        <IconArrowRight className="w-2.5 h-2.5 text-blue-700 inline" />
                                                                        <span>{baseUnitSymbol}</span>
                                                                    </span>
                                                                </span>
                                                                <p className="text-[10px] text-blue-800">
                                                                    Enable when {bulkPackName} contains multiple {innerPackName}s, and each {innerPackName} contains {baseUnitSymbol}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <label className="flex items-center gap-2 cursor-pointer bg-white px-3 py-1.5 rounded-lg border border-blue-300 shadow-2xs">
                                                            <input
                                                                type="checkbox"
                                                                checked={editHasInnerPackaging}
                                                                onChange={(e) => {
                                                                    const checked = e.target.checked;
                                                                    setEditHasInnerPackaging(checked);
                                                                    if (checked) {
                                                                        if (!editInnerPackagingTypeId && packagingTypes.length > 0) {
                                                                            const pkt = packagingTypes.find(p => p.name.toLowerCase() === 'packet') || packagingTypes[0];
                                                                            setEditInnerPackagingTypeId(pkt.id);
                                                                        }
                                                                        if (!editInnerBarcode) setEditInnerBarcode(generateBarcode('898'));
                                                                        const pkts = parseFloat(editCartonPacketsCount) || 4;
                                                                        const pcs = parseFloat(editInnerPiecesCount) || 50;
                                                                        setEditConversionFactor(String(pkts * pcs));
                                                                        if (editCartonBuyPrice) {
                                                                            const c = parseFloat(editCartonBuyPrice) || 0;
                                                                            const inBuy = pkts > 0 ? c / pkts : 0;
                                                                            const pcBuy = pcs > 0 ? inBuy / pcs : 0;
                                                                            setEditInnerBuyPrice(String(inBuy % 1 === 0 ? inBuy : Math.round(inBuy * 100) / 100));
                                                                            setEditPieceBuyPrice(String(pcBuy % 1 === 0 ? pcBuy : Math.round(pcBuy * 100) / 100));
                                                                        }
                                                                        if (editCartonSalePrice) {
                                                                            const s = parseFloat(editCartonSalePrice) || 0;
                                                                            const inSale = pkts > 0 ? s / pkts : 0;
                                                                            const pcSale = pcs > 0 ? inSale / pcs : 0;
                                                                            setEditInnerSalePrice(String(inSale % 1 === 0 ? inSale : Math.round(inSale * 100) / 100));
                                                                            setEditPieceSalePrice(String(pcSale % 1 === 0 ? pcSale : Math.round(pcSale * 100) / 100));
                                                                        }
                                                                    }
                                                                }}
                                                                className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                                            />
                                                            <span className="font-extrabold text-gray-900 text-xs">Has Inner {innerPackName}s?</span>
                                                        </label>
                                                    </div>

                                                    {editHasInnerPackaging ? (
                                                        <div className="space-y-3">
                                                            {/* Tier 1 & 2 Units Setup */}
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 bg-blue-50/40 p-3.5 rounded-2xl border border-blue-200/60">
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">Outer Bulk Unit</label>
                                                                    <select
                                                                        value={editBulkPackagingTypeId}
                                                                        onChange={(e) => setEditBulkPackagingTypeId(parseInt(e.target.value))}
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-bold bg-white text-gray-900 text-xs"
                                                                    >
                                                                        {packagingTypes.map(p => (
                                                                            <option key={p.id} value={p.id}>{p.name}</option>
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
                                                                        value={editCartonPacketsCount}
                                                                        onChange={(e) => handleEditCartonPacketsCountChange(e.target.value)}
                                                                        placeholder="4"
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-black text-xs text-blue-900 bg-white text-center"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block font-bold text-gray-700 mb-1">Inner Unit Type</label>
                                                                    <select
                                                                        value={editInnerPackagingTypeId}
                                                                        onChange={(e) => setEditInnerPackagingTypeId(parseInt(e.target.value))}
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
                                                                        value={editInnerPiecesCount}
                                                                        onChange={(e) => handleEditInnerPiecesCountChange(e.target.value)}
                                                                        placeholder="50"
                                                                        className="w-full p-2 border border-gray-200 rounded-xl font-black text-xs text-blue-900 bg-white text-center"
                                                                    />
                                                                </div>
                                                            </div>

                                                            {/* Formula Visual Banner */}
                                                            <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-blue-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between text-xs gap-1.5 sm:gap-2">
                                                                <div className="font-extrabold text-gray-800 flex items-center gap-1.5 flex-wrap">
                                                                    <IconBox className="w-4 h-4 text-blue-700 shrink-0" />
                                                                    <span>Hierarchy Formula:</span>
                                                                    <span className="text-blue-900 font-black">
                                                                        1 {bulkPackName} = {editCartonPacketsCount || 4} {innerPackName}s = {totalCartonPieces} {baseUnitSymbol}
                                                                    </span>
                                                                </div>
                                                                <span className="text-[11px] text-gray-500 font-medium">
                                                                    (Each {innerPackName} = {editInnerPiecesCount || 50} {baseUnitSymbol})
                                                                </span>
                                                            </div>

                                                            {/* Barcodes Grid */}
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                <div className="p-3 bg-white rounded-xl border border-gray-200">
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconBox className="w-3.5 h-3.5 text-blue-700" />
                                                                            <span>Outer {bulkPackName} Barcode</span>
                                                                        </label>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setEditCartonBarcode(generateBarcode('897'))}
                                                                            className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                        >
                                                                            <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                            <span>Auto</span>
                                                                        </button>
                                                                    </div>
                                                                    <input
                                                                        type="text"
                                                                        value={editCartonBarcode}
                                                                        onChange={(e) => setEditCartonBarcode(e.target.value)}
                                                                        placeholder={`${bulkPackName} barcode`}
                                                                        className="w-full p-2 border border-gray-200 rounded-lg font-mono text-xs font-bold text-gray-900 bg-white"
                                                                    />
                                                                </div>

                                                                <div className="p-3 bg-white rounded-xl border border-gray-200">
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconPackage className="w-3.5 h-3.5 text-indigo-700" />
                                                                            <span>Inner {innerPackName} Barcode</span>
                                                                        </label>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setEditInnerBarcode(generateBarcode('898'))}
                                                                            className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                        >
                                                                            <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                            <span>Auto</span>
                                                                        </button>
                                                                    </div>
                                                                    <input
                                                                        type="text"
                                                                        value={editInnerBarcode}
                                                                        onChange={(e) => setEditInnerBarcode(e.target.value)}
                                                                        placeholder={`${innerPackName} barcode`}
                                                                        className="w-full p-2 border border-gray-200 rounded-lg font-mono text-xs font-bold text-gray-900 bg-white"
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
                                                                        {parseFloat(editCartonSalePrice) > parseFloat(editCartonBuyPrice) && (
                                                                            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                                                                +Rs. {(parseFloat(editCartonSalePrice) - parseFloat(editCartonBuyPrice)).toLocaleString()}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Cost / Buy (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={editCartonBuyPrice}
                                                                            onChange={(e) => handleEditBulkBuyChange(e.target.value)}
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
                                                                            value={editCartonSalePrice}
                                                                            onChange={(e) => handleEditBulkSaleChange(e.target.value)}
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
                                                                            <span>{innerPackName} (x{editInnerPiecesCount || 50})</span>
                                                                        </span>
                                                                        {parseFloat(editInnerSalePrice) > parseFloat(editInnerBuyPrice) && (
                                                                            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                                                                +Rs. {(parseFloat(editInnerSalePrice) - parseFloat(editInnerBuyPrice)).toLocaleString()}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Cost / Buy (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={editInnerBuyPrice}
                                                                            onChange={(e) => handleEditInnerBuyChange(e.target.value)}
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
                                                                            value={editInnerSalePrice}
                                                                            onChange={(e) => handleEditInnerSaleChange(e.target.value)}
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
                                                                        {parseFloat(editPieceSalePrice) > parseFloat(editPieceBuyPrice) && (
                                                                            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                                                                +Rs. {(parseFloat(editPieceSalePrice) - parseFloat(editPieceBuyPrice)).toLocaleString()}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div>
                                                                        <label className="block text-[11px] font-bold text-gray-600 mb-0.5">Cost / Buy (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={editPieceBuyPrice}
                                                                            onChange={(e) => setEditPieceBuyPrice(e.target.value)}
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
                                                                            value={editPieceSalePrice}
                                                                            onChange={(e) => setEditPieceSalePrice(e.target.value)}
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
                                                                    onClick={handleEditCalculatePieceFromCarton}
                                                                    className="w-full sm:w-auto px-3 py-1.5 rounded-xl font-bold text-[11px] sm:text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white flex items-center justify-center gap-1.5 cursor-pointer shadow-xs text-center"
                                                                >
                                                                    <IconBolt className="w-3.5 h-3.5 text-white shrink-0" />
                                                                    <span>Auto-Calculate {innerPackName} & {baseUnitSymbol} from {bulkPackName}</span>
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={handleEditCalculateCartonFromPiece}
                                                                    className="w-full sm:w-auto px-3 py-1.5 rounded-xl font-bold text-[11px] sm:text-xs bg-slate-700 hover:bg-slate-800 text-white flex items-center justify-center gap-1.5 cursor-pointer shadow-xs text-center"
                                                                >
                                                                    <IconBolt className="w-3.5 h-3.5 text-white shrink-0" />
                                                                    <span>Auto-Calculate {bulkPackName} from {baseUnitSymbol}</span>
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        /* Standard 2-Tier: Bulk Carton + Piece */
                                                        <div className="space-y-3">
                                                            <div className="p-3.5 bg-blue-50/40 rounded-2xl border border-blue-200/60 space-y-3">
                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">Bulk Packaging Type *</label>
                                                                        <select
                                                                            value={editBulkPackagingTypeId}
                                                                            onChange={(e) => setEditBulkPackagingTypeId(parseInt(e.target.value))}
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white text-gray-900"
                                                                        >
                                                                            {packagingTypes.map(p => (
                                                                                <option key={p.id} value={p.id}>{p.name} ({p.description || 'Bulk Wholesale'})</option>
                                                                            ))}
                                                                        </select>
                                                                    </div>
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">
                                                                            Conversion: How many {baseUnitSymbol} per 1 {bulkPackName}? *
                                                                        </label>
                                                                        <div className="flex items-center gap-2">
                                                                            <span className="text-xs font-bold text-gray-500">1 {bulkPackName} =</span>
                                                                            <input
                                                                                type="number"
                                                                                min="1"
                                                                                step="any"
                                                                                required
                                                                                value={editConversionFactor}
                                                                                onChange={(e) => handleEditConversionFactorChange(e.target.value)}
                                                                                className="w-24 p-2 border border-gray-200 rounded-xl font-black font-mono text-center text-sm bg-white text-blue-900"
                                                                            />
                                                                            <span className="text-xs font-bold text-gray-700">{baseUnitSymbol}</span>
                                                                        </div>
                                                                    </div>
                                                                </div>

                                                                {/* Bulk Barcode */}
                                                                <div className="p-3 bg-white rounded-xl border border-gray-200">
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <label className="font-bold text-gray-700 text-xs flex items-center gap-1">
                                                                            <IconBox className="w-3.5 h-3.5 text-blue-700" />
                                                                            <span>Bulk / {bulkPackName} Barcode</span>
                                                                        </label>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setEditCartonBarcode(generateBarcode('897'))}
                                                                            className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0B3B7B] text-white cursor-pointer hover:bg-[#072B5C] flex items-center gap-1"
                                                                        >
                                                                            <IconBolt className="w-2.5 h-2.5 text-white" />
                                                                            <span>Auto</span>
                                                                        </button>
                                                                    </div>
                                                                    <input
                                                                        type="text"
                                                                        value={editCartonBarcode}
                                                                        onChange={(e) => setEditCartonBarcode(e.target.value)}
                                                                        placeholder={`${bulkPackName} barcode`}
                                                                        className="w-full p-2 border border-gray-200 rounded-lg font-mono text-xs font-bold text-gray-900 bg-white"
                                                                    />
                                                                </div>

                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{bulkPackName} Buy / Cost Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={editCartonBuyPrice}
                                                                            onChange={(e) => handleEditBulkBuyChange(e.target.value)}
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
                                                                            value={editCartonSalePrice}
                                                                            onChange={(e) => handleEditBulkSaleChange(e.target.value)}
                                                                            placeholder="e.g. 22000"
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>

                                                                <div className="pt-1 flex justify-end">
                                                                    <button
                                                                        type="button"
                                                                        onClick={handleEditCalculatePieceFromCarton}
                                                                        className="px-3.5 py-1.5 rounded-xl font-bold text-xs shadow-xs cursor-pointer flex items-center gap-1.5 transition-all bg-[#0B3B7B] text-white hover:bg-[#072B5C]"
                                                                    >
                                                                        <IconBolt className="w-3.5 h-3.5 text-white" />
                                                                        <span>Auto-Calculate {baseUnitSymbol} Rates</span>
                                                                    </button>
                                                                </div>
                                                            </div>

                                                            {/* Base Unit Pricing Tier */}
                                                            <div className="p-3.5 bg-gray-50/80 rounded-2xl border border-gray-200 space-y-2.5">
                                                                <div className="flex justify-between items-center">
                                                                    <span className="font-extrabold text-gray-800 text-xs flex items-center gap-1.5">
                                                                        <IconTag className="w-3.5 h-3.5 text-gray-700" />
                                                                        <span>Individual {baseUnitSymbol} / Base Unit Pricing (Per {baseUnitSymbol})</span>
                                                                    </span>
                                                                </div>
                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{baseUnitSymbol} Buy / Cost Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={editPieceBuyPrice}
                                                                            onChange={(e) => setEditPieceBuyPrice(e.target.value)}
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm bg-white"
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <label className="block font-bold text-gray-700 mb-1">{baseUnitSymbol} Wholesale Sale Price (Rs.) *</label>
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            required
                                                                            value={editPieceSalePrice}
                                                                            onChange={(e) => setEditPieceSalePrice(e.target.value)}
                                                                            className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm text-emerald-800 bg-white"
                                                                        />
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                <div className="p-3.5 bg-gray-50/80 rounded-2xl border border-gray-200 space-y-3">
                                                    <span className="font-extrabold text-gray-800 text-xs flex items-center gap-1.5">
                                                        <IconTag className="w-3.5 h-3.5 text-gray-700" />
                                                        <span>Standalone Pricing per {baseUnitName}</span>
                                                    </span>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                        <div>
                                                            <label className="block font-bold text-gray-700 mb-1">Buy / Cost Price (Rs.) *</label>
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                required
                                                                value={editPieceBuyPrice}
                                                                onChange={(e) => setEditPieceBuyPrice(e.target.value)}
                                                                className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm bg-white"
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className="block font-bold text-gray-700 mb-1">Wholesale Sale Price (Rs.) *</label>
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                required
                                                                value={editPieceSalePrice}
                                                                onChange={(e) => setEditPieceSalePrice(e.target.value)}
                                                                className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono text-sm text-emerald-800 bg-white"
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        {/* Section 3: Live Wholesale Preview Summary */}
                                        <div className="bg-slate-50 p-4 sm:p-5 rounded-2xl border border-gray-200 space-y-2.5 mt-3">
                                            <div className="text-[11px] uppercase font-black text-gray-600 tracking-wider flex items-center gap-1.5">
                                                <IconReceipt className="w-4 h-4 text-[#0B3B7B]" />
                                                <span>Product Summary Preview</span>
                                            </div>
                                            <div className="space-y-2">
                                                {editHasCartonPackaging ? (
                                                    <>
                                                        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-gray-200 gap-1 sm:gap-2">
                                                            <span className="font-bold text-[#0B3B7B] flex items-center gap-1.5">
                                                                <IconBox className="w-4 h-4 text-[#0B3B7B] shrink-0" />
                                                                <span>1 {bulkPackName} ({totalCartonPieces} {baseUnitName})</span>
                                                            </span>
                                                            <span className="font-semibold text-gray-700">
                                                                Buy: <strong className="text-gray-900 font-mono">Rs. {Number(editCartonBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(editCartonSalePrice || 0).toLocaleString()}</strong>
                                                            </span>
                                                        </div>
                                                        {editHasInnerPackaging && (
                                                            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-blue-200 gap-1 sm:gap-2">
                                                                <span className="font-bold text-blue-900 flex items-center gap-1.5">
                                                                    <IconPackage className="w-4 h-4 text-blue-700 shrink-0" />
                                                                    <span>1 {innerPackName} ({editInnerPiecesCount || 50} {baseUnitSymbol})</span>
                                                                </span>
                                                                <span className="font-semibold text-gray-700">
                                                                    Buy: <strong className="text-gray-900 font-mono">Rs. {Number(editInnerBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(editInnerSalePrice || 0).toLocaleString()}</strong>
                                                                </span>
                                                            </div>
                                                        )}
                                                        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center text-xs bg-white p-2.5 rounded-xl border border-gray-200 gap-1 sm:gap-2">
                                                            <span className="font-bold text-gray-800 flex items-center gap-1.5">
                                                                <IconTag className="w-4 h-4 text-gray-600 shrink-0" />
                                                                <span>1 {baseUnitSymbol} (Loose Piece)</span>
                                                            </span>
                                                            <span className="font-semibold text-gray-700">
                                                                Buy: <strong className="text-gray-900 font-mono">Rs. {Number(editPieceBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(editPieceSalePrice || 0).toLocaleString()}</strong>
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
                                                            Buy: <strong className="text-gray-900 font-mono">Rs. {Number(editPieceBuyPrice || 0).toLocaleString()}</strong> | Sale: <strong className="text-emerald-700 font-mono">Rs. {Number(editPieceSalePrice || 0).toLocaleString()}</strong>
                                                        </span>
                                                    </div>
                                                )}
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
                                onClick={() => setEditItemModalOpen(false)}
                                className="w-full sm:flex-1 py-2.5 sm:py-3 rounded-xl font-bold text-xs border border-gray-300 text-gray-700 hover:bg-gray-50 transition-all cursor-pointer flex items-center justify-center text-center"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="w-full sm:flex-1 py-2.5 sm:py-3 rounded-xl font-bold text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                            >
                                <IconCheck className="w-4 h-4 text-white" />
                                <span>Update Product Item</span>
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 4: + ADD SUPPLIER                                       */}
            {/* ───────────────────────────────────────────────────────────── */}
            {addSupplierModalOpen && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[70] p-2.5 sm:p-4 overflow-y-auto">
                    <form onSubmit={handleSaveSupplier} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 space-y-3.5 sm:space-y-4 shadow-2xl border border-gray-200 max-h-[94vh] flex flex-col">
                        <div className="flex justify-between items-center border-b border-gray-100 pb-3 shrink-0">
                            <h3 className="font-black text-gray-900 text-base flex items-center gap-2">
                                <IconSuppliers className="w-5 h-5 text-[#0B3B7B]" />
                                <span>Register New Supplier</span>
                            </h3>
                            <button type="button" onClick={() => setAddSupplierModalOpen(false)} className="text-gray-400 hover:text-gray-600 p-1 cursor-pointer">
                                <IconClose className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="space-y-3 text-xs overflow-y-auto flex-1 pr-0.5 sm:pr-1">
                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Contact Person / Supplier Name *</label>
                                <input
                                    type="text"
                                    required
                                    value={supName}
                                    onChange={(e) => setSupName(e.target.value)}
                                    placeholder="e.g. Haji Muhammad Tariq"
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Company / Brand Name</label>
                                <input
                                    type="text"
                                    value={supCompanyName}
                                    onChange={(e) => setSupCompanyName(e.target.value)}
                                    placeholder="e.g. Hilal Foods Pvt Ltd"
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Phone Number</label>
                                <input
                                    type="text"
                                    value={supPhone}
                                    onChange={(e) => setSupPhone(e.target.value)}
                                    placeholder="03001234567"
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Address / City</label>
                                <input
                                    type="text"
                                    value={supAddress}
                                    onChange={(e) => setSupAddress(e.target.value)}
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Opening Payable Balance (Rs.)</label>
                                <input
                                    type="number"
                                    value={supOpeningBal}
                                    onChange={(e) => setSupOpeningBal(e.target.value)}
                                    placeholder="0"
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-bold font-mono focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>
                        </div>

                        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:gap-3 pt-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => setAddSupplierModalOpen(false)}
                                className="w-full sm:flex-1 py-2.5 border border-gray-300 rounded-xl font-bold text-xs hover:bg-gray-50 cursor-pointer text-center"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="w-full sm:flex-1 py-2.5 bg-[#0B3B7B] hover:bg-[#072B5C] text-white rounded-xl font-bold text-xs shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5"
                            >
                                <IconCheck className="w-4 h-4 text-white" />
                                <span>Save Supplier</span>
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 5: MANUAL STOCK ADJUSTMENT (DAMAGE / RECONCILIATION)     */}
            {/* ───────────────────────────────────────────────────────────── */}
            {adjustmentModalOpen && selectedVariant && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[70] p-2.5 sm:p-4 overflow-y-auto">
                    <form onSubmit={handleSaveAdjustment} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 space-y-3.5 sm:space-y-4 shadow-2xl border border-gray-200 max-h-[94vh] flex flex-col">
                        <div className="flex justify-between items-start border-b border-gray-100 pb-3 shrink-0">
                            <div>
                                <h3 className="font-black text-gray-900 text-base flex items-center gap-2">
                                    <IconWarning className="w-5 h-5 text-amber-600 shrink-0" />
                                    <span>Damage / Stock Adjustment</span>
                                </h3>
                                <p className="text-xs text-gray-500">
                                    Adjust inventory for <span className="font-bold text-gray-900">{selectedVariant.product_name} ({selectedVariant.variant_name})</span>
                                </p>
                            </div>
                            <button type="button" onClick={() => setAdjustmentModalOpen(false)} className="text-gray-400 hover:text-gray-600 p-1 cursor-pointer shrink-0">
                                <IconClose className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="space-y-3 text-xs overflow-y-auto flex-1 pr-0.5 sm:pr-1">
                            <div className="bg-slate-50 p-2.5 sm:p-3 rounded-xl border border-gray-200 flex justify-between">
                                <span className="font-bold text-gray-600">Current Stock:</span>
                                <span className="font-black text-emerald-800">{selectedVariant.current_stock} {selectedVariant.unit_symbol || selectedVariant.unit_name}</span>
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Adjustment Type</label>
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setAdjustmentType('DAMAGE')}
                                        className={`py-2 rounded-xl text-xs font-bold transition-all border ${adjustmentType === 'DAMAGE'
                                            ? 'bg-rose-50 border-rose-300 text-rose-700 shadow-xs'
                                            : 'bg-white border-gray-200 text-gray-600'
                                            }`}
                                    >
                                        Damage / Waste (-)
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setAdjustmentType('ADD')}
                                        className={`py-2 rounded-xl text-xs font-bold transition-all border ${adjustmentType === 'ADD'
                                            ? 'bg-emerald-50 border-emerald-300 text-emerald-700 shadow-xs'
                                            : 'bg-white border-gray-200 text-gray-600'
                                            }`}
                                    >
                                        Physical Found (+)
                                    </button>
                                </div>
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Quantity ({selectedVariant.unit_symbol || selectedVariant.unit_name}) *</label>
                                <input
                                    type="number"
                                    required
                                    min="1"
                                    value={adjustmentQuantity}
                                    onChange={(e) => setAdjustmentQuantity(e.target.value)}
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-black text-[#0B3B7B] focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Reason / Notes *</label>
                                <input
                                    type="text"
                                    required
                                    value={adjustmentNotes}
                                    onChange={(e) => setAdjustmentNotes(e.target.value)}
                                    placeholder="e.g. Broken in warehouse handling"
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                                />
                            </div>
                        </div>

                        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:gap-3 pt-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => setAdjustmentModalOpen(false)}
                                className="w-full sm:flex-1 py-2.5 rounded-xl font-bold text-xs border border-gray-300 text-gray-700 hover:bg-gray-50 cursor-pointer text-center"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="w-full sm:flex-1 py-2.5 rounded-xl font-bold text-xs bg-[#0B3B7B] hover:bg-[#072B5C] text-white shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5"
                            >
                                <IconCheck className="w-4 h-4 text-white" />
                                <span>Record Adjustment</span>
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 6: DIRECT ADD STOCK (WITHOUT SUPPLIER)                  */}
            {/* ───────────────────────────────────────────────────────────── */}
            {addStockModalOpen && addStockItem && (() => {
                const selectedPack = addStockItem.packagings?.find(
                    p => String(p.packaging_type_id) === String(addStockPackagingId)
                ) || addStockItem.packagings?.[0];
                const factor = (selectedPack && selectedPack.conversion_factor > 0) ? selectedPack.conversion_factor : 1;
                const qtyVal = parseFloat(addStockQuantity) || 0;
                const addedPieces = qtyVal * factor;
                const currentStockVal = parseFloat(addStockItem.current_stock) || 0;
                const newStockVal = currentStockVal + addedPieces;
                const baseUnitName = addStockItem.unit_symbol || addStockItem.unit_name || 'Units';
                const packName = selectedPack?.packaging_name || baseUnitName;

                return (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[80] p-2 sm:p-4 overflow-y-auto">
                        <form
                            onSubmit={handleSaveAddStock}
                            className="bg-white rounded-2xl sm:rounded-3xl max-w-lg w-full p-4 sm:p-6 space-y-4 shadow-2xl border border-gray-200 max-h-[96vh] flex flex-col animate-in fade-in zoom-in-95 duration-150"
                        >
                            {/* Modal Header */}
                            <div className="flex justify-between items-start border-b border-gray-100 pb-3 shrink-0 gap-2">
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        <div className="w-8 h-8 rounded-lg bg-[#0B3B7B] text-white flex items-center justify-center shrink-0 shadow-2xs">
                                            <IconPlus className="w-4.5 h-4.5 text-white" />
                                        </div>
                                        <div>
                                            <h3 className="font-black text-gray-900 text-base sm:text-lg tracking-tight leading-tight flex items-center gap-2">
                                                <span>Add Stock</span>
                                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-[#0B3B7B] uppercase tracking-wider">
                                                    No Supplier Required
                                                </span>
                                            </h3>
                                            <p className="text-[11px] sm:text-xs text-gray-500 font-medium">
                                                Instantly restock inventory without creating a supplier bill
                                            </p>
                                        </div>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setAddStockModalOpen(false)}
                                    className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer shrink-0"
                                    title="Close"
                                >
                                    <IconClose className="w-5 h-5" />
                                </button>
                            </div>

                            {/* Product Info Card */}
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1.5 text-xs">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-extrabold text-gray-900 text-sm truncate">
                                        {addStockItem.product_name}
                                    </span>
                                    <span className="font-mono font-bold text-gray-500 text-[11px] shrink-0">
                                        {addStockItem.sku}
                                    </span>
                                </div>
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="text-gray-600">
                                        Current In-Hand Stock:
                                    </span>
                                    <span className="font-extrabold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                        {formatStockBreakdown(addStockItem).breakdownStr || `${currentStockVal} ${baseUnitName}`}
                                    </span>
                                </div>
                            </div>

                            {/* Form Fields */}
                            <div className="space-y-3.5 overflow-y-auto flex-1 pr-1">
                                {/* Packaging Type Selection */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        Packaging / Unit *
                                    </label>
                                    <select
                                        value={addStockPackagingId}
                                        onChange={(e) => handleAddStockPackagingChange(e.target.value)}
                                        className="w-full px-3 py-2.5 rounded-xl border border-gray-300 focus:border-[#0B3B7B] focus:ring-2 focus:ring-[#0B3B7B]/20 outline-none text-xs sm:text-sm font-semibold bg-white cursor-pointer"
                                    >
                                        {addStockItem.packagings?.map((pkg) => (
                                            <option key={pkg.packaging_type_id} value={pkg.packaging_type_id}>
                                                {pkg.packaging_name} (1 {pkg.packaging_name} = {pkg.conversion_factor} {baseUnitName})
                                                {pkg.purchase_price > 0 ? ` — Cost: Rs. ${Number(pkg.purchase_price).toLocaleString()}` : ''}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                {/* Quantity Input */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        Quantity to Add ({packName}) *
                                    </label>
                                    <div className="relative">
                                        <input
                                            type="number"
                                            required
                                            min="0.01"
                                            step="any"
                                            value={addStockQuantity}
                                            onChange={(e) => setAddStockQuantity(e.target.value)}
                                            placeholder="Enter quantity"
                                            className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 focus:border-[#0B3B7B] focus:ring-2 focus:ring-[#0B3B7B]/20 outline-none text-sm font-bold text-gray-900"
                                        />
                                        <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-500 uppercase">
                                            {packName}
                                        </span>
                                    </div>
                                </div>

                                {/* Dynamic Live Calculation Card */}
                                <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs space-y-1">
                                    <div className="flex items-center justify-between text-blue-950 font-bold">
                                        <span>Stock to be added:</span>
                                        <span className="text-[#0B3B7B] font-extrabold text-sm font-mono">
                                            +{qtyVal} {packName} {factor > 1 ? `(${addedPieces} ${baseUnitName})` : ''}
                                        </span>
                                    </div>
                                    <div className="flex items-center justify-between text-gray-600 text-[11px] pt-1 border-t border-blue-200/50">
                                        <span>New in-hand stock after addition:</span>
                                        <span className="font-bold text-gray-900 font-mono">
                                            {newStockVal} {baseUnitName}
                                        </span>
                                    </div>
                                </div>

                                {/* Optional Purchase / Cost Price */}
                                <div>
                                    <div className="flex items-center justify-between mb-1">
                                        <label className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                                            Unit Cost / Purchase Price (Optional)
                                        </label>
                                        <span className="text-[10px] text-gray-400">Leave blank or 0 to keep existing</span>
                                    </div>
                                    <div className="relative">
                                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-500">
                                            Rs.
                                        </span>
                                        <input
                                            type="number"
                                            min="0"
                                            step="any"
                                            value={addStockPurchasePrice}
                                            onChange={(e) => setAddStockPurchasePrice(e.target.value)}
                                            placeholder={selectedPack?.purchase_price ? String(selectedPack.purchase_price) : "0"}
                                            className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-gray-300 focus:border-[#0B3B7B] focus:ring-2 focus:ring-[#0B3B7B]/20 outline-none text-xs sm:text-sm font-semibold text-gray-900"
                                        />
                                    </div>
                                </div>

                                {/* Notes / Reason */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        Reason / Notes (Optional)
                                    </label>
                                    <input
                                        type="text"
                                        value={addStockNotes}
                                        onChange={(e) => setAddStockNotes(e.target.value)}
                                        placeholder="Direct warehouse restock (No supplier)"
                                        className="w-full px-3.5 py-2 rounded-xl border border-gray-300 focus:border-[#0B3B7B] focus:ring-2 focus:ring-[#0B3B7B]/20 outline-none text-xs font-medium text-gray-900"
                                    />
                                </div>
                            </div>

                            {/* Modal Action Buttons */}
                            <div className="flex flex-col-reverse sm:flex-row gap-2 sm:gap-3 pt-3 border-t border-gray-100 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setAddStockModalOpen(false)}
                                    className="w-full sm:flex-1 py-2.5 rounded-xl font-bold text-xs border border-gray-300 text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer text-center"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={addStockSubmitting || qtyVal <= 0}
                                    className="w-full sm:flex-1 py-2.5 rounded-xl font-bold text-xs bg-[#0B3B7B] hover:bg-[#072B5C] active:scale-[0.99] text-white shadow-md shadow-[#0B3B7B]/20 transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                                >
                                    {addStockSubmitting ? (
                                        <>
                                            <IconSpinner className="w-4 h-4 text-white animate-spin" />
                                            <span>Adding Stock...</span>
                                        </>
                                    ) : (
                                        <>
                                            <IconCheck className="w-4 h-4 text-white" />
                                            <span>+ Add {qtyVal > 0 ? `${qtyVal} ${packName}` : 'Stock'}</span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                );
            })()}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* HARDWARE SCANNER TOAST (INVENTORY PAGE)                       */}
            {/* ───────────────────────────────────────────────────────────── */}
            {inventoryScanToast && (
                <div className="fixed top-4 right-4 z-[9999] px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs font-bold transition-all border animate-in fade-in duration-150 bg-emerald-600 text-white border-emerald-400 shadow-emerald-900/20">
                    <IconBarcode className="w-4 h-4 text-white shrink-0" />
                    <span>{inventoryScanToast.message}</span>
                </div>
            )}

            {/* ───────────────────────────────────────────────────────────── */}
            {/* MODAL 7: THERMAL BARCODE STICKER GENERATOR & PRINT MODAL      */}
            {/* ───────────────────────────────────────────────────────────── */}
            {barcodeModalItem && (() => {
                const effectiveCopies = Math.min(200, Math.max(1, parseInt(barcodeCopies, 10) || 1));
                const packList = barcodeModalItem.packagings || [];
                const price = selectedBarcodePack?.selling_price || barcodeModalItem.selling_price || 0;
                const packName = selectedBarcodePack?.packaging_name || barcodeModalItem.unit_symbol || barcodeModalItem.unit_name || 'Piece';
                const shopName = settings.shop_name || 'HILAL FOODS SOLUTIONS';

                return (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[85] p-2 sm:p-4 overflow-y-auto">
                        <div className="bg-white rounded-2xl sm:rounded-3xl max-w-md w-full p-4 sm:p-5 space-y-4 shadow-2xl border border-gray-200 max-h-[96vh] flex flex-col animate-in fade-in zoom-in-95 duration-150">
                            {/* Modal Header */}
                            <div className="flex justify-between items-start border-b border-gray-100 pb-3 shrink-0 gap-2">
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        <div className="w-8 h-8 rounded-lg bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-2xs">
                                            <IconBarcode className="w-4.5 h-4.5 text-white" />
                                        </div>
                                        <div className="min-w-0">
                                            <h3 className="font-extrabold text-gray-900 text-sm sm:text-base leading-tight truncate">
                                                Barcode Sticker Generator
                                            </h3>
                                            <p className="text-[11px] text-gray-500 truncate mt-0.5">
                                                {barcodeModalItem.product_name}
                                            </p>
                                        </div>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setBarcodeModalItem(null)}
                                    className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer shrink-0"
                                >
                                    <IconClose className="w-4.5 h-4.5" />
                                </button>
                            </div>

                            {/* Status Feedback Banner */}
                            {barcodeFeedback && (
                                <div className={`p-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all ${
                                    barcodeFeedback.type === 'loading'
                                        ? 'bg-blue-50 text-blue-700 border border-blue-200 animate-pulse'
                                        : barcodeFeedback.type === 'success'
                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                            : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}>
                                    {barcodeFeedback.type === 'loading' && <IconSpinner className="w-3.5 h-3.5 animate-spin text-blue-600" />}
                                    {barcodeFeedback.type === 'success' && <IconCheck className="w-3.5 h-3.5 text-emerald-600" />}
                                    {barcodeFeedback.type === 'error' && <IconWarning className="w-3.5 h-3.5 text-rose-600" />}
                                    <span>{barcodeFeedback.message}</span>
                                </div>
                            )}

                            {/* Modal Body */}
                            <div className="space-y-3.5 overflow-y-auto flex-1 pr-0.5">
                                {/* 1. LIVE ULTRA-SHARP CODE 39 BARCODE PREVIEW BOX */}
                                <div className="p-3 bg-slate-50 border-2 border-dashed border-slate-300 rounded-2xl space-y-2 text-center shadow-inner">
                                    <div className="text-[9px] font-extrabold uppercase text-gray-500 tracking-wider">
                                        {shopName}
                                    </div>
                                    <div className="text-xs font-black text-gray-900 leading-tight truncate px-2">
                                        {barcodeModalItem.product_name}
                                    </div>

                                    {/* Canvas Container */}
                                    <div className="flex flex-col items-center justify-center py-1">
                                        <canvas
                                            ref={barcodeCanvasRef}
                                            style={{ imageRendering: 'pixelated', maxWidth: '100%', height: 'auto' }}
                                            className="border border-slate-200 rounded max-w-full bg-white shadow-2xs"
                                        />
                                        <span className="text-[8.5px] text-slate-400 font-mono mt-1">
                                            ★ High Contrast • 100% Optical Scanner Legible
                                        </span>
                                    </div>

                                    <div className="flex items-center justify-between pt-1 text-[11px] font-bold border-t border-slate-200 px-1">
                                        <span className="text-purple-700 uppercase font-black">
                                            {packName}
                                        </span>
                                        <span className="text-emerald-700 font-black font-mono">
                                            Rs. {Number(price || 0).toLocaleString()}
                                        </span>
                                    </div>
                                </div>

                                {/* 2. PACKAGING TIER SELECTION */}
                                {packList.length > 0 && (
                                    <div>
                                        <label className="block text-[11px] font-extrabold text-gray-700 uppercase tracking-wider mb-1">
                                            Select Packaging Tier & Rate:
                                        </label>
                                        <select
                                            value={barcodeSelectedPackId}
                                            onChange={(e) => setBarcodeSelectedPackId(e.target.value)}
                                            className="w-full p-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-gray-800 outline-none focus:bg-white focus:border-purple-500 cursor-pointer shadow-2xs"
                                        >
                                            {packList.map((pk, idx) => (
                                                <option key={pk.id || pk.packaging_type_id || idx} value={pk.packaging_type_id || pk.id}>
                                                    {pk.packaging_name} ({pk.conversion_factor} pcs) — Rs. {Number(pk.selling_price || 0).toLocaleString()} {pk.barcode ? `[BC: ${pk.barcode}]` : ''}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )}

                                {/* 3. STICKER SIZE SELECTION & DOWNLOAD (MATCHING PHARMACY PORTAL) */}
                                <div className="bg-[#EDF6FF]/70 p-3 rounded-2xl border border-[#B7D7F0] space-y-2.5">
                                    <div className="flex items-center justify-between text-xs font-bold text-[#1F3F66]">
                                        <span className="flex items-center gap-1.5">
                                            <IconDownload className="w-3.5 h-3.5 text-purple-600" />
                                            <span>Sticker Size:</span>
                                        </span>
                                        <span className="text-[10px] font-semibold text-slate-700 bg-white px-2 py-0.5 rounded-md border border-slate-200">
                                            {BARCODE_SIZES[barcodeSize]?.desc} • {BARCODE_SIZES[barcodeSize]?.sub}
                                        </span>
                                    </div>

                                    {/* 4 Standard Size Choices */}
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {Object.entries(BARCODE_SIZES).map(([key, item]) => (
                                            <button
                                                key={key}
                                                type="button"
                                                onClick={() => {
                                                    setBarcodeSize(key);
                                                    if (key === 'standard') setBarcodeLayout('single');
                                                    else if (key === 'small') setBarcodeLayout('dual');
                                                }}
                                                className={`py-1.5 px-1 text-center rounded-xl border transition-all cursor-pointer ${
                                                    barcodeSize === key
                                                        ? 'bg-[#1F3F66] text-white border-[#1F3F66] shadow-xs'
                                                        : 'bg-white text-slate-700 border-slate-200 hover:bg-[#EDF6FF] hover:text-[#1F3F66]'
                                                }`}
                                            >
                                                <div className="text-[11px] font-bold leading-tight">{item.label}</div>
                                                <div className={`text-[9px] ${barcodeSize === key ? 'text-slate-200' : 'text-slate-400'}`}>
                                                    {item.desc}
                                                </div>
                                            </button>
                                        ))}
                                    </div>

                                    {/* Download Buttons: Full Pretty Product Sticker & Barcode Only */}
                                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                                        <button
                                            type="button"
                                            onClick={() => handleDownloadProductSticker(barcodeModalItem, barcodeSize)}
                                            className="py-2 px-2.5 bg-purple-700 hover:bg-purple-800 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                                            title={`Download complete product sticker (${BARCODE_SIZES[barcodeSize]?.desc}) ready to stick on product`}
                                        >
                                            <IconDownload className="w-3.5 h-3.5 text-purple-200" />
                                            <span>Product Sticker</span>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => handleDownloadBarcodeOnly(barcodeModalItem, barcodeSize)}
                                            className="py-2 px-2.5 bg-white hover:bg-slate-100 text-slate-700 hover:text-slate-900 border border-slate-300 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                                            title={`Download barcode stripes only (${BARCODE_SIZES[barcodeSize]?.desc})`}
                                        >
                                            <IconDownload className="w-3.5 h-3.5 text-slate-500" />
                                            <span>Barcode Only</span>
                                        </button>
                                    </div>
                                </div>

                                {/* 4. STICKER ROLL LAYOUT (DUAL VS SINGLE) */}
                                <div>
                                    <label className="block text-[11px] font-extrabold text-gray-700 uppercase tracking-wider mb-1">
                                        Sticker Printer Roll Layout:
                                    </label>
                                    <div className="grid grid-cols-2 gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setBarcodeLayout('dual')}
                                            className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                                                barcodeLayout === 'dual'
                                                    ? 'bg-purple-50 border-purple-400 text-purple-950 font-black shadow-xs ring-1 ring-purple-400'
                                                    : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                                            }`}
                                        >
                                            <div className="text-xs font-bold flex items-center gap-1.5">
                                                <span className="w-2 h-2 rounded-full bg-purple-600"></span>
                                                <span>2 in a Row (Dual)</span>
                                            </div>
                                            <div className="text-[9.5px] text-gray-400 mt-0.5">
                                                38×25mm (4BARCODE / 80mm roll)
                                            </div>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => setBarcodeLayout('single')}
                                            className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                                                barcodeLayout === 'single'
                                                    ? 'bg-purple-50 border-purple-400 text-purple-950 font-black shadow-xs ring-1 ring-purple-400'
                                                    : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                                            }`}
                                        >
                                            <div className="text-xs font-bold flex items-center gap-1.5">
                                                <span className="w-2 h-2 rounded-full bg-purple-600"></span>
                                                <span>1 in a Row (Single)</span>
                                            </div>
                                            <div className="text-[9.5px] text-gray-400 mt-0.5">
                                                50×30mm / Continuous roll
                                            </div>
                                        </button>
                                    </div>
                                </div>

                                {/* 5. QUANTITY OF STICKERS STEPPER & PRESETS */}
                                <div className="bg-purple-50/50 p-3 rounded-2xl border border-purple-200/70 space-y-2">
                                    <div className="flex justify-between items-center text-xs font-bold text-gray-800">
                                        <span className="flex items-center gap-1.5">
                                            <IconLayers className="w-3.5 h-3.5 text-purple-600" />
                                            <span>Quantity of Stickers:</span>
                                        </span>
                                        <span className="text-purple-800 bg-white border border-purple-300 px-2.5 py-0.5 rounded-lg font-mono font-black text-xs shadow-2xs">
                                            {effectiveCopies} {effectiveCopies === 1 ? 'sticker' : 'stickers'}
                                        </span>
                                    </div>

                                    {/* Stepper with Minus [-], Number Input, and Plus [+] */}
                                    <div className="flex items-center justify-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setBarcodeCopies(Math.max(1, effectiveCopies - 1))}
                                            className="w-9 h-8 bg-white hover:bg-purple-50 active:scale-95 text-gray-800 rounded-xl border border-gray-300 flex items-center justify-center font-black shadow-2xs transition-all cursor-pointer"
                                            title="Decrease quantity by 1"
                                        >
                                            -
                                        </button>

                                        <input
                                            type="number"
                                            min="1"
                                            max="200"
                                            value={barcodeCopies}
                                            onChange={(e) => {
                                                const val = e.target.value;
                                                if (val === '') {
                                                    setBarcodeCopies('');
                                                } else {
                                                    const num = parseInt(val, 10);
                                                    if (!isNaN(num)) setBarcodeCopies(Math.min(200, Math.max(1, num)));
                                                }
                                            }}
                                            onBlur={() => {
                                                if (!barcodeCopies || parseInt(barcodeCopies, 10) < 1) {
                                                    setBarcodeCopies(1);
                                                }
                                            }}
                                            className="w-20 text-center py-1 text-sm font-black text-gray-900 bg-white border border-gray-300 rounded-xl shadow-2xs outline-none focus:ring-2 focus:ring-purple-500"
                                            title="Type custom quantity (e.g. 10, 20, 50)"
                                        />

                                        <button
                                            type="button"
                                            onClick={() => setBarcodeCopies(Math.min(200, effectiveCopies + 1))}
                                            className="w-9 h-8 bg-white hover:bg-purple-50 active:scale-95 text-gray-800 rounded-xl border border-gray-300 flex items-center justify-center font-black shadow-2xs transition-all cursor-pointer"
                                            title="Increase quantity by 1"
                                        >
                                            +
                                        </button>
                                    </div>

                                    {/* Preset Quick Buttons */}
                                    <div className="flex items-center justify-center gap-1.5 pt-1">
                                        {[1, 5, 10, 20, 50, 100].map((preset) => (
                                            <button
                                                key={`preset-${preset}`}
                                                type="button"
                                                onClick={() => setBarcodeCopies(preset)}
                                                className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold transition-all cursor-pointer ${
                                                    effectiveCopies === preset
                                                        ? 'bg-purple-700 text-white shadow-2xs'
                                                        : 'bg-white border border-purple-200 text-purple-900 hover:bg-purple-100'
                                                }`}
                                            >
                                                {preset}x
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            {/* Modal Action Buttons */}
                            <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-gray-100 shrink-0">
                                <button
                                    type="button"
                                    onClick={handleDownloadStickerPng}
                                    className="py-2.5 px-3 rounded-xl font-bold text-xs border border-gray-300 bg-white hover:bg-gray-100 text-gray-700 transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                                    title="Download sharp PNG sticker image"
                                >
                                    <IconDownload className="w-3.5 h-3.5 text-gray-600" />
                                    <span>Download PNG</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => handlePrintBarcodeStickerSubmit(effectiveCopies)}
                                    disabled={barcodePrinting}
                                    className="flex-1 py-2.5 px-3 rounded-xl font-black text-xs bg-purple-700 hover:bg-purple-800 active:scale-[0.99] text-white shadow-md shadow-purple-900/20 transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                                >
                                    {barcodePrinting ? (
                                        <>
                                            <IconSpinner className="w-4 h-4 text-white animate-spin" />
                                            <span>Printing...</span>
                                        </>
                                    ) : (
                                        <>
                                            <IconPrinter className="w-4 h-4 text-white" />
                                            <span>Print {effectiveCopies} Barcode Sticker{effectiveCopies > 1 ? 's' : ''}</span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Custom Non-Blocking Alert / Confirm Modal */}
            <CustomModalAlert
                isOpen={modalAlert.isOpen}
                onClose={() => setModalAlert(prev => ({ ...prev, isOpen: false }))}
                type={modalAlert.type}
                title={modalAlert.title}
                message={modalAlert.message}
                confirmText={modalAlert.confirmText}
                cancelText={modalAlert.cancelText}
                onConfirm={modalAlert.onConfirm}
            />
        </div>
    );
}
