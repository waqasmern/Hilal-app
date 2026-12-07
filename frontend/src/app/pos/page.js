'use client';
import React, { useState, useEffect, useMemo, useRef, useDeferredValue } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
    setCustomer, addItem, updateItemQty, updateItemPrice,
    updateItemDiscount, removeItem, setDiscountsAndCharges, clearCart,
    loadSaleForEdit, setSettings
} from '../../store';
import {
    IconSearch, IconPOS, IconProducts, IconPrinter, IconWarning,
    IconClose, IconCustomers, IconSuppliers, IconDownload, IconReceipt, IconSpinner, IconCreditCard,
    IconWhatsApp, IconBank, IconPlus, IconBox, IconPackage, IconTag, IconBolt, IconLayers,
    IconArrowRight, IconBarcode
} from '../components/Icons';
import CustomModalAlert from '../components/CustomModalAlert';
import ThermalReceipt from '../components/ThermalReceipt';
import WholesaleA4InvoiceModal from '../components/WholesaleA4InvoiceModal';
import WalkinCreditModal from '../components/WalkinCreditModal';
import { triggerPrintHtml, generateThermalReceiptHtml, generateWholesaleInvoiceA4Html, truncateItemName, formatPackShort, downloadAndOpenPdf, generateA4PdfBase64, generateA4PdfWithThumbnail, formatSaleBillWhatsAppMessage } from '../../lib/printHelper';
import { playBarcodeBeep, generateCode39Svg } from '../../lib/barcodeGenerator';
import { apiUrl, resolveMediaUrl } from '../../lib/api';

function parseDate(dateInput) {
    if (!dateInput) return null;
    if (dateInput instanceof Date) return dateInput;
    let s = String(dateInput).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?/.test(s)) {
        s = s.replace(' ', 'T');
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? new Date(dateInput) : d;
}

function numberToWords(num) {
    if (!num || isNaN(num) || num <= 0) return 'Zero Rupees Only';
    num = Math.floor(Math.abs(num));
    const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    function inWords(n) {
        if (n < 20) return a[n];
        if (n < 100) return b[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + a[n % 10] : '');
        if (n < 100) return b[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + a[n % 10] : '');
        if (n < 1000) return a[Math.floor(n / 100)] + ' Hundred' + (n % 100 !== 0 ? ' and ' + inWords(n % 100) : '');
        if (n < 100000) return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 !== 0 ? ' ' + inWords(n % 1000) : '');
        if (n < 10000000) return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 !== 0 ? ' ' + inWords(n % 100000) : '');
        return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 !== 0 ? ' ' + inWords(n % 10000000) : '');
    }
    return inWords(num) + ' Rupees Only';
}

function formatPosStockPure(product, packList) {
    if (!product) return '0 in stock';
    const totalPcs = parseFloat(product.current_stock) || 0;
    const unitName = product.unit_symbol || product.unit_name || 'pcs';
    const bulkPacks = (packList || product.packagings || [])
        .filter(p => (parseFloat(p.conversion_factor) || 1) > 1)
        .sort((a, b) => (parseFloat(b.conversion_factor) || 0) - (parseFloat(a.conversion_factor) || 0));

    if (bulkPacks.length === 0) {
        return `${Number(totalPcs).toLocaleString()} ${unitName}`;
    }

    let remaining = totalPcs;
    let parts = [];

    bulkPacks.forEach(pack => {
        const factor = parseFloat(pack.conversion_factor);
        if (factor > 1) {
            const count = Math.floor(remaining / factor);
            if (count > 0) {
                const name = pack.packaging_name || 'Bulk';
                parts.push(`${count} ${name}${count > 1 ? 's' : ''}`);
                remaining = remaining % factor;
            }
        }
    });

    if (remaining > 0 || parts.length === 0) {
        parts.push(`${remaining} ${unitName}`);
    }

    return `${parts.join(' + ')} (Total: ${Number(totalPcs).toLocaleString()} ${unitName})`;
}

function enrichProducts(rawProducts) {
    if (!Array.isArray(rawProducts)) return [];
    return rawProducts.map(p => {
        const packList = (p.packagings && p.packagings.length > 0)
            ? [...p.packagings].sort((a, b) => (parseFloat(a.conversion_factor) || 1) - (parseFloat(b.conversion_factor) || 1))
            : [{ packaging_type_id: 1, packaging_name: p.unit_symbol || p.unit_name || 'Unit', conversion_factor: 1, selling_price: 0 }];

        const defaultPack = packList.find(pk => pk.is_default) || packList[0];
        const maxFactor = packList.reduce((max, pk) => Math.max(max, parseFloat(pk.conversion_factor) || 1), 1);
        const isLowStock = (parseFloat(p.current_stock) || 0) <= (parseFloat(p.minimum_stock) || 0);
        const formattedStock = formatPosStockPure(p, packList);

        const barcodeTokens = [
            p.variant_barcode || '',
            ...packList.map(pk => pk.barcode || '')
        ].filter(Boolean).join(' ');

        const searchTokens = `${p.product_name || ''} ${p.sku || ''} ${p.variant_name || ''} ${p.category_name || ''} ${barcodeTokens}`.toLowerCase();

        return {
            ...p,
            _sortedPackagings: packList,
            _defaultPack: defaultPack,
            _maxFactor: maxFactor,
            _isLowStock: isLowStock,
            _formattedStock: formattedStock,
            _searchTokens: searchTokens
        };
    });
}

export default function POSPage() {
    const dispatch = useDispatch();
    const { user } = useSelector(state => state.auth);
    const cart = useSelector(state => state.cart);
    const settings = useSelector(state => state.settings);
    const isAutoScaleDiscount = settings?.auto_scale_item_discount !== 'false';
    const isPreventZeroStockSales = settings?.prevent_zero_stock_sales === 'true';

    const handleToggleAutoScaleDiscount = async () => {
        const nextVal = isAutoScaleDiscount ? 'false' : 'true';
        dispatch(setSettings({ auto_scale_item_discount: nextVal }));
        try {
            await api.put('/settings', { auto_scale_item_discount: nextVal });
        } catch (err) {
            console.warn('Failed to persist auto_scale_item_discount setting:', err);
        }
    };

    const [products, setProducts] = useState([]);
    const [productsPage, setProductsPage] = useState(1);
    const [productsTotal, setProductsTotal] = useState(0);
    const [productsLoading, setProductsLoading] = useState(false);
    const productsAbortRef = useRef(null);
    const POS_PAGE_SIZE = 60;
    const [scanToast, setScanToast] = useState(null);
    const [categories, setCategories] = useState([]);
    const [customers, setCustomers] = useState([]);
    const [customerSpecialPrices, setCustomerSpecialPrices] = useState([]);
    const [searchQuery, setSearchQuery] = useState('');
    const deferredSearch = useDeferredValue(searchQuery);
    const searchInputRef = useRef(null);
    const cartItemsContainerRef = useRef(null);
    const cartEndRef = useRef(null);
    const prevCartItemsLengthRef = useRef(cart.items.length);

    // Auto-scroll cart container to bottom smoothly when adding items
    const scrollToCartBottom = () => {
        setTimeout(() => {
            if (cartEndRef.current) {
                cartEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else if (cartItemsContainerRef.current) {
                cartItemsContainerRef.current.scrollTo({
                    top: cartItemsContainerRef.current.scrollHeight,
                    behavior: 'smooth'
                });
            }
        }, 50);
    };

    useEffect(() => {
        if (cart.items.length > prevCartItemsLengthRef.current) {
            scrollToCartBottom();
        }
        prevCartItemsLengthRef.current = cart.items.length;
    }, [cart.items.length]);
    const [selectedCategory, setSelectedCategory] = useState(null);
    const [selectedSubCategory, setSelectedSubCategory] = useState(null);
    const [mobileTab, setMobileTab] = useState('catalog'); // 'catalog' | 'cart'
    const [showOnlyEssential, setShowOnlyEssential] = useState(false);
    const [essentialIds, setEssentialIds] = useState(() => {
        if (typeof window !== 'undefined') {
            try {
                const saved = localStorage.getItem('pos_essential_ids');
                if (saved) return JSON.parse(saved);
            } catch (e) { }
        }
        return [];
    });

    // Party Selection: 'customer' (Wholesale Customer) | 'walkin' (Cash Customer)
    const [partyType, setPartyType] = useState(cart.customer ? 'customer' : 'walkin');
    const [walkinName, setWalkinName] = useState('Walk-in Customer');
    const [walkinPhone, setWalkinPhone] = useState('');
    const [walkinAddress, setWalkinAddress] = useState('Timergara');

    // Searchable Wholesale Customer Combobox
    const [customerSearchQuery, setCustomerSearchQuery] = useState('');
    const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
    const customerDropdownRef = useRef(null);
    const customerInputRef = useRef(null);

    // Close customer dropdown on click outside
    useEffect(() => {
        const handleClickOutside = (e) => {
            if (customerDropdownRef.current && !customerDropdownRef.current.contains(e.target)) {
                setCustomerDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Filter customers in real-time by Name, Shop / Business Name, Phone, and Address
    const filteredCustomers = useMemo(() => {
        if (!customerSearchQuery.trim()) return customers;
        const q = customerSearchQuery.toLowerCase().trim();
        return customers.filter(c =>
            (c.name && c.name.toLowerCase().includes(q)) ||
            (c.business_name && c.business_name.toLowerCase().includes(q)) ||
            (c.phone && String(c.phone).toLowerCase().includes(q)) ||
            (c.mobile && String(c.mobile).toLowerCase().includes(q)) ||
            (c.address && c.address.toLowerCase().includes(q))
        );
    }, [customers, customerSearchQuery]);

    // Modals
    const [paymentModalOpen, setPaymentModalOpen] = useState(false);
    const [paymentTab, setPaymentTab] = useState('payment'); // 'payment' | 'receipt'
    const [cashReceived, setCashReceived] = useState('');
    const [creditLimitModalOpen, setCreditLimitModalOpen] = useState(false);
    const [adminApprovalCode, setAdminApprovalCode] = useState('');
    const [creditErrorMessage, setCreditErrorMessage] = useState('');
    const [directPaymentToggle, setDirectPaymentToggle] = useState(true);

    // Walk-in Credit Details Modal State
    const [walkinCreditModalOpen, setWalkinCreditModalOpen] = useState(false);
    const [walkinCreditForm, setWalkinCreditForm] = useState({ name: '', phone: '', address: 'Timergara' });
    const [walkinCreditError, setWalkinCreditError] = useState('');

    const [activeInvoice, setActiveInvoice] = useState(null);
    const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
    const [thermalModalOpen, setThermalModalOpen] = useState(false);
    const [downloadingPdf, setDownloadingPdf] = useState(false);
    const [waSending, setWaSending] = useState(false);
    const [loading, setLoading] = useState(false);

    // Custom Non-Blocking Alert Modal State
    const [modalAlert, setModalAlert] = useState({
        isOpen: false,
        type: 'info',
        title: '',
        message: ''
    });

    const showAlert = (title, message, type = 'info') => {
        setModalAlert({ isOpen: true, title, message, type });
    };

    useEffect(() => {
        fetchProducts();
        fetchCategories();
        fetchCustomers();
        fetchGlobalSettings();
    }, []);

    const fetchGlobalSettings = async () => {
        try {
            const res = await fetch(apiUrl('/api/settings'));
            if (res.ok) {
                const data = await res.json();
                dispatch(setSettings(data));
            }
        } catch (err) {
            console.warn('[POS] Failed to fetch settings:', err);
        }
    };

    useEffect(() => {
        if (!cart.editingSaleId && typeof window !== 'undefined') {
            try {
                const saved = localStorage.getItem('hws_editing_sale');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (parsed && parsed.id) {
                        dispatch(loadSaleForEdit(parsed));
                    }
                }
            } catch (e) {
                console.warn('[POS] Failed to restore editing sale:', e);
            }
        }
    }, [cart.editingSaleId, dispatch]);

    useEffect(() => {
        if (cart.editingSaleId) {
            if (cart.customer) {
                setPartyType('customer');
                if (cart.customer.id) {
                    fetchCustomerPrices(cart.customer.id);
                }
            } else {
                setPartyType('walkin');
                if (cart.remarks && cart.remarks.includes('Walk-in:')) {
                    const match = cart.remarks.match(/Walk-in:\s*([^(\n\r]+)(?:\(([^)]+)\))?/);
                    if (match) {
                        setWalkinName(match[1].trim());
                        if (match[2]) setWalkinPhone(match[2].trim());
                    }
                }
            }
        }
    }, [cart.editingSaleId, cart.customer]);

    const fetchProducts = async (opts = {}) => {
        const page = opts.page || 1;
        const append = Boolean(opts.append);
        const searchVal = opts.search !== undefined ? opts.search : searchQuery;
        const catIds = opts.categoryIds !== undefined ? opts.categoryIds : (activeCategoryIds ? Array.from(activeCategoryIds) : null);
        const essentialFlag = opts.essential !== undefined ? opts.essential : showOnlyEssential;

        try {
            if (productsAbortRef.current) {
                productsAbortRef.current.abort();
            }
            const controller = new AbortController();
            productsAbortRef.current = controller;
            setProductsLoading(true);

            const params = new URLSearchParams({
                paginated: 'true',
                page: String(page),
                limit: String(POS_PAGE_SIZE)
            });
            if (searchVal && String(searchVal).trim()) params.set('search', String(searchVal).trim());
            if (catIds && catIds.length > 0) params.set('category_ids', catIds.join(','));
            if (essentialFlag) params.set('essential', 'true');

            const res = await fetch(apiUrl(`/api/products?${params.toString()}`), { signal: controller.signal });
            if (res.ok) {
                const json = await res.json();
                const list = Array.isArray(json) ? json : (json.data || []);
                const total = Array.isArray(json) ? list.length : (json.pagination?.total ?? list.length);
                const enriched = enrichProducts(list);
                setProductsTotal(total);
                setProductsPage(page);
                if (append) {
                    setProducts(prev => {
                        const seen = new Set(prev.map(p => p.variant_id));
                        return [...prev, ...enriched.filter(p => !seen.has(p.variant_id))];
                    });
                } else {
                    setProducts(enriched);
                }
            }
        } catch (err) {
            if (err.name !== 'AbortError') {
                console.error('Failed to fetch products:', err);
            }
        } finally {
            setProductsLoading(false);
        }
    };

    // Debounced server-side product search & category filter (supports 10,000+ items with zero lag)
    const posFilterMountedRef = useRef(false);
    useEffect(() => {
        if (!posFilterMountedRef.current) {
            posFilterMountedRef.current = true;
            return;
        }
        const timer = setTimeout(() => {
            fetchProducts({
                page: 1,
                append: false,
                search: searchQuery,
                categoryIds: activeCategoryIds ? Array.from(activeCategoryIds) : null,
                essential: showOnlyEssential
            });
        }, searchQuery.trim() ? 180 : 0);
        return () => clearTimeout(timer);
    }, [searchQuery, selectedCategory, selectedSubCategory, showOnlyEssential]);

    const fetchCategories = async () => {
        try {
            const res = await fetch(apiUrl('/api/categories'));
            if (res.ok) {
                const data = await res.json();
                setCategories(data);
            }
        } catch (err) {
            console.error('Failed to fetch categories:', err);
        }
    };

    const fetchCustomers = async () => {
        try {
            const res = await fetch(apiUrl('/api/customers'));
            if (res.ok) {
                const data = await res.json();
                const unique = Array.isArray(data)
                    ? Array.from(new Map(data.map((c, i) => [c.id ?? `c-${i}`, c])).values())
                    : [];
                setCustomers(unique);
            }
        } catch (err) {
            console.error('Failed to fetch customers:', err);
        }
    };


    const fetchCustomerPrices = async (customerId) => {
        if (!customerId) return;
        try {
            const res = await fetch(apiUrl(`/api/customers/${customerId}/prices`));
            if (res.ok) {
                const prices = await res.json();
                setCustomerSpecialPrices(prices);
            }
        } catch (err) {
            console.error('Failed to fetch customer specific prices:', err);
        }
    };

    const handleSelectCustomer = (cust) => {
        dispatch(setCustomer(cust));
        if (cust) {
            fetchCustomerPrices(cust.id);
            setPartyType('customer');
        } else {
            setCustomerSpecialPrices([]);
            setPartyType('walkin');
        }
    };

    // Synchronize essential status from products and localStorage
    useEffect(() => {
        const syncFromStorage = () => {
            if (typeof window !== 'undefined') {
                try {
                    const saved = localStorage.getItem('pos_essential_ids');
                    if (saved) {
                        const parsed = JSON.parse(saved);
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            setEssentialIds(prev => Array.from(new Set([...prev, ...parsed])));
                        }
                    }
                } catch (e) { }
            }
        };

        syncFromStorage();
        window.addEventListener('storage', syncFromStorage);
        window.addEventListener('focus', syncFromStorage);
        return () => {
            window.removeEventListener('storage', syncFromStorage);
            window.removeEventListener('focus', syncFromStorage);
        };
    }, []);

    useEffect(() => {
        if (products && products.length > 0) {
            const backendEssential = products
                .filter(p => p.is_essential === 1 || p.is_essential === true)
                .map(p => p.variant_id);

            setEssentialIds(prev => {
                const combined = Array.from(new Set([...prev, ...backendEssential]));
                if (typeof window !== 'undefined') {
                    try {
                        localStorage.setItem('pos_essential_ids', JSON.stringify(combined));
                    } catch (e) { }
                }
                return combined;
            });
        }
    }, [products]);

    const essentialSet = useMemo(() => {
        return new Set(essentialIds);
    }, [essentialIds]);

    const isProductEssential = (product) => {
        if (!product) return false;
        return product.is_essential === 1 ||
            product.is_essential === true ||
            essentialSet.has(product.variant_id) ||
            essentialSet.has(product.product_id);
    };

    const essentialProducts = useMemo(() => {
        return products.filter(p => isProductEssential(p));
    }, [products, essentialSet]);

    // O(1) customer price map for instant packaging price lookups
    const customerPriceMap = useMemo(() => {
        const map = new Map();
        if (partyType === 'customer' && customerSpecialPrices && customerSpecialPrices.length > 0) {
            for (let i = 0; i < customerSpecialPrices.length; i++) {
                const sp = customerSpecialPrices[i];
                map.set(`${sp.variant_id}_${sp.packaging_type_id}`, Number(sp.special_price));
            }
        }
        return map;
    }, [partyType, customerSpecialPrices]);

    // O(1) active category filter Set
    const activeCategoryIds = useMemo(() => {
        if (selectedSubCategory) {
            return new Set([selectedSubCategory]);
        }
        if (selectedCategory) {
            const ids = new Set([selectedCategory]);
            for (let i = 0; i < categories.length; i++) {
                if (categories[i].parent_id === selectedCategory) {
                    ids.add(categories[i].id);
                }
            }
            return ids;
        }
        return null;
    }, [selectedCategory, selectedSubCategory, categories]);

    // Lightning-fast multi-token memoized product filter powered by useDeferredValue
    const filteredProducts = useMemo(() => {
        const query = (deferredSearch || '').trim().toLowerCase();
        const tokens = query ? query.split(/\s+/).filter(Boolean) : null;

        return products.filter(p => {
            if (showOnlyEssential && !isProductEssential(p)) {
                return false;
            }

            if (activeCategoryIds && !activeCategoryIds.has(p.category_id)) {
                return false;
            }

            if (!tokens) return true;

            const target = p._searchTokens || '';
            for (let i = 0; i < tokens.length; i++) {
                if (!target.includes(tokens[i])) {
                    return false;
                }
            }
            return true;
        });
    }, [products, deferredSearch, showOnlyEssential, essentialSet, activeCategoryIds]);

    const handleAddToCart = (product, targetPackaging = null) => {
        const packList = product._sortedPackagings || product.packagings || [];
        const defaultPack = product._defaultPack || packList.find(pk => pk.is_default) || packList[0] || {
            id: 1, packaging_type_id: 1, packaging_name: product.unit_symbol || product.unit_name || 'Unit',
            conversion_factor: 1, selling_price: 0
        };

        const chosenPack = targetPackaging || defaultPack;
        const packTypeId = chosenPack.packaging_type_id || chosenPack.id;

        // Zero-stock / Insufficient-stock blocking check when prevent_zero_stock_sales setting is active
        if (isPreventZeroStockSales) {
            const currentStock = parseFloat(product.current_stock) || 0;
            if (currentStock <= 0) {
                showAlert('Zero Stock Alert', `Cannot add "${product.product_name}". This product has 0 stock in warehouse, and zero-stock sales are blocked in Settings.`, 'warning');
                return;
            }
            const factor = parseFloat(chosenPack.conversion_factor) || 1;
            const existingQtyInCart = (cart.items || [])
                .filter(it => it.variant_id === product.variant_id)
                .reduce((sum, it) => sum + ((parseFloat(it.quantity) || 0) * (parseFloat(it.conversion_factor) || 1)), 0);

            if (existingQtyInCart + factor > currentStock) {
                showAlert('Stock Exceeded', `Cannot add more "${product.product_name}". Only ${currentStock} ${product.unit_symbol || product.unit_name || 'units'} available in stock (Cart already has ${existingQtyInCart}).`, 'warning');
                return;
            }
        }

        const specialPrice = (partyType === 'customer')
            ? customerPriceMap.get(`${product.variant_id}_${packTypeId}`)
            : undefined;
        const finalPrice = (specialPrice !== undefined) ? specialPrice : (chosenPack.selling_price || 0);
        const packCost = parseFloat(chosenPack.purchase_price) || ((parseFloat(product.cost_price) || 0) * (parseFloat(chosenPack.conversion_factor) || 1));

        dispatch(addItem({
            variant_id: product.variant_id,
            packaging_type_id: packTypeId,
            product_name: product.product_name,
            variant_name: product.variant_name,
            packaging_name: chosenPack.packaging_name || product.unit_name || 'Unit',
            unit_name: product.unit_name,
            conversion_factor: chosenPack.conversion_factor || 1,
            price: finalPrice,
            cost_price: packCost,
            discount_type: 'direct',
            discount_value: 0,
            packagings: packList,
            autoScale: isAutoScaleDiscount
        }));
        scrollToCartBottom();
    };

    // High-performance O(1) barcode lookup map for barcode scanner guns & enter-key search
    const barcodeMap = useMemo(() => {
        const map = new Map();
        for (let i = 0; i < products.length; i++) {
            const prod = products[i];
            if (prod.variant_barcode) {
                map.set(String(prod.variant_barcode).toLowerCase().trim(), { product: prod, pack: prod._defaultPack || null });
            }
            if (prod.sku) {
                map.set(String(prod.sku).toLowerCase().trim(), { product: prod, pack: prod._defaultPack || null });
            }
            const packs = prod._sortedPackagings || prod.packagings || [];
            for (let j = 0; j < packs.length; j++) {
                const pk = packs[j];
                if (pk.barcode) {
                    map.set(String(pk.barcode).toLowerCase().trim(), { product: prod, pack: pk });
                }
            }
        }
        return map;
    }, [products]);

    // Server-side barcode fallback for 10,000+ item catalogs when scanned item isn't in current 60-item page
    const lookupBarcodeFromServer = async (rawCode) => {
        try {
            const res = await fetch(apiUrl(`/api/products/barcode/${encodeURIComponent(rawCode.trim())}`));
            if (!res.ok) return null;
            const data = await res.json();
            if (!data || !data.variant_id) return null;
            const [enriched] = enrichProducts([data]);
            const matchedPack = data.matched_packaging
                ? (enriched.packagings || []).find(pk => pk.id === data.matched_packaging.id) || data.matched_packaging
                : enriched._defaultPack;
            return { product: enriched, pack: matchedPack || null };
        } catch {
            return null;
        }
    };

    // Process a scanned or typed barcode instantly (local O(1) map first, then direct SQLite indexed lookup)
    const processScannedBarcode = async (rawCode) => {
        if (!rawCode) return;
        const code = rawCode.toLowerCase().trim();
        let matched = barcodeMap.get(code);
        if (!matched) {
            matched = await lookupBarcodeFromServer(rawCode);
        }
        if (matched) {
            handleAddToCart(matched.product, matched.pack || undefined);
            playBarcodeBeep(true);
            setScanToast({
                type: 'success',
                message: `✓ Scanned: ${matched.product.product_name} (${matched.pack?.packaging_name || 'Unit'})`
            });
            setTimeout(() => setScanToast(null), 3000);
            setSearchQuery('');
        } else {
            playBarcodeBeep(false);
            setScanToast({
                type: 'error',
                message: `⚠️ Barcode "${rawCode}" not found in catalog!`
            });
            setTimeout(() => setScanToast(null), 4000);
        }
    };

    // Quick scanner and Enter key handler for barcode & instant search
    const handleSearchKeyDown = async (e) => {
        if (e.key === 'Enter') {
            const raw = searchQuery.trim();
            if (!raw) return;
            const query = raw.toLowerCase();

            // 1. Direct O(1) Barcode/SKU Map match (Carton, Packet, Piece barcode, or Variant SKU)
            let matched = barcodeMap.get(query);
            if (!matched) {
                matched = await lookupBarcodeFromServer(raw);
            }
            if (matched) {
                handleAddToCart(matched.product, matched.pack || undefined);
                playBarcodeBeep(true);
                setScanToast({
                    type: 'success',
                    message: `✓ Scanned: ${matched.product.product_name} (${matched.pack?.packaging_name || 'Unit'})`
                });
                setTimeout(() => setScanToast(null), 3000);
                setSearchQuery('');
                return;
            }

            // 2. If filtered items exist, instantly add the top matched product
            if (filteredProducts.length > 0) {
                handleAddToCart(filteredProducts[0], filteredProducts[0]._defaultPack || undefined);
                setSearchQuery('');
                return;
            }
        } else if (e.key === 'Escape') {
            setSearchQuery('');
            searchInputRef.current?.blur();
        }
    };

    // Global Hardware Barcode Scanner Listener & Keyboard Shortcuts
    // Automatically intercepts hardware scanner gun keystrokes from ANYWHERE on the screen
    useEffect(() => {
        let buffer = '';
        let lastKeyTime = Date.now();

        const handleGlobalKeyDown = (e) => {
            const activeElem = document.activeElement;
            const isTyping = activeElem && (
                activeElem.tagName === 'INPUT' ||
                activeElem.tagName === 'TEXTAREA' ||
                activeElem.isContentEditable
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
                    processScannedBarcode(scanned);
                    return;
                }
                buffer = '';
            } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
                // If user is NOT typing in the search input, buffer hardware scanner speed keystrokes
                if (activeElem !== searchInputRef.current) {
                    if (timeDiff > 70 && isTyping) {
                        buffer = e.key;
                    } else if (timeDiff > 130 && !isTyping) {
                        buffer = e.key;
                    } else {
                        buffer += e.key;
                    }
                }
            }

            if (e.key === 'F2') {
                e.preventDefault();
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
            } else if (e.key === '/' && !isTyping) {
                e.preventDefault();
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
            }
        };

        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, [barcodeMap, products, isPreventZeroStockSales]);

    // Helper to format stock for wholesale view
    const formatPosStock = (product) => {
        if (!product) return '0 in stock';
        return product._formattedStock || formatPosStockPure(product, product.packagings);
    };

    const handlePackagingChange = (itemIndex, packId) => {
        const item = cart.items[itemIndex];
        const prod = products.find(p => p.variant_id === item.variant_id);
        const packList = (item.packagings && item.packagings.length > 0)
            ? item.packagings
            : (prod?._sortedPackagings || prod?.packagings || []);
        const selectedPack = packList.find(p => (p.packaging_type_id || p.id) === parseInt(packId));
        if (selectedPack) {
            const packTypeId = selectedPack.packaging_type_id || selectedPack.id;

            if (isPreventZeroStockSales && prod) {
                const currentStock = parseFloat(prod.current_stock) || 0;
                const newFactor = parseFloat(selectedPack.conversion_factor) || 1;
                const currentQty = parseFloat(item.quantity) || 1;
                const otherCartUnits = (cart.items || [])
                    .filter((_, idx) => idx !== itemIndex && _.variant_id === item.variant_id)
                    .reduce((sum, it) => sum + ((parseFloat(it.quantity) || 0) * (parseFloat(it.conversion_factor) || 1)), 0);

                if ((currentQty * newFactor) + otherCartUnits > currentStock) {
                    showAlert('Insufficient Stock', `Cannot switch to "${selectedPack.packaging_name}". Required: ${(currentQty * newFactor) + otherCartUnits} units, but only ${currentStock} in stock.`, 'warning');
                    return;
                }
            }
            const specialPrice = (partyType === 'customer')
                ? customerPriceMap.get(`${item.variant_id}_${packTypeId}`)
                : undefined;
            const finalPrice = (specialPrice !== undefined) ? specialPrice : selectedPack.selling_price;
            const packCost = parseFloat(selectedPack.purchase_price) || ((parseFloat(prod?.cost_price) || 0) * (parseFloat(selectedPack.conversion_factor) || 1));

            dispatch(removeItem(itemIndex));
            dispatch(addItem({
                ...item,
                packaging_type_id: packTypeId,
                packaging_name: selectedPack.packaging_name,
                conversion_factor: selectedPack.conversion_factor,
                price: finalPrice,
                cost_price: packCost,
                packagings: packList,
                autoScale: isAutoScaleDiscount
            }));
        }
    };

    // Financial Calculations
    const grossAmount = cart.items.reduce((sum, item) => sum + ((parseFloat(item.quantity) || 0) * (parseFloat(item.price) || 0)), 0);
    const totalItemDiscount = cart.items.reduce((sum, item) => sum + (parseFloat(item.discount) || 0), 0);
    const netAmount = Math.max(0, grossAmount - totalItemDiscount - (parseFloat(cart.special_discount) || 0) + (parseFloat(cart.additional_charges) || 0));
    const remainingBalance = Math.max(0, netAmount - (parseFloat(cart.amount_paid) || 0));

    const selectedCustomer = cart.customer;
    const currentDue = partyType === 'customer' ? (selectedCustomer ? parseFloat(selectedCustomer.balance || 0) : 0) : 0;
    // In Edit Mode, currentDue already includes this invoice's old remaining balance — subtract it so New Running Balance never double-counts
    const isSameEditingCustomer = Boolean(
        cart.editingSaleId &&
        selectedCustomer &&
        (!cart.originalCustomerId || Number(cart.originalCustomerId) === Number(selectedCustomer.id))
    );
    const effectivePrevBalance = isSameEditingCustomer
        ? (currentDue - (parseFloat(cart.originalRemainingBalance) || 0))
        : currentDue;
    const projectedNewBalance = effectivePrevBalance + remainingBalance;
    const isCreditExceeded = false;

    const handleOpenPaymentModal = () => {
        if (cart.editingSaleId) {
            // Preserving existing collected cash when editing sale
            const prevPaid = Math.max(0, parseFloat(cart.originalAmountPaid !== undefined ? cart.originalAmountPaid : (cart.amount_paid || 0)));
            const effectivePaid = Math.min(netAmount, prevPaid);
            setCashReceived(effectivePaid.toString());
            dispatch(setDiscountsAndCharges({ amount_paid: effectivePaid }));
            setDirectPaymentToggle(effectivePaid >= netAmount && netAmount > 0);
        } else {
            // Pending payment default for new sale (Rs. 0 by default)
            setDirectPaymentToggle(false);
            dispatch(setDiscountsAndCharges({ amount_paid: 0 }));
            setCashReceived('0');
        }
        setPaymentTab('payment');
        setPaymentModalOpen(true);
    };

    const minLockedPaid = cart.editingSaleId
        ? Math.min(netAmount, Math.max(0, parseFloat(cart.originalLaterRecoveries) || 0))
        : 0;

    const handleCashReceivedChange = (val) => {
        const num = parseFloat(val);
        if (minLockedPaid > 0 && (isNaN(num) || num < minLockedPaid)) {
            setCashReceived(minLockedPaid.toString());
            dispatch(setDiscountsAndCharges({ amount_paid: minLockedPaid }));
            setDirectPaymentToggle(minLockedPaid >= netAmount && netAmount > 0);
            return;
        }
        setCashReceived(val);
        if (isNaN(num) || num <= 0) {
            dispatch(setDiscountsAndCharges({ amount_paid: 0 }));
            setDirectPaymentToggle(false);
        } else if (num >= netAmount) {
            dispatch(setDiscountsAndCharges({ amount_paid: netAmount }));
            setDirectPaymentToggle(true);
        } else {
            dispatch(setDiscountsAndCharges({ amount_paid: num }));
            setDirectPaymentToggle(false);
        }
    };

    const handleDirectPaymentToggle = (isDirect) => {
        setDirectPaymentToggle(isDirect);
        if (isDirect) {
            dispatch(setDiscountsAndCharges({ amount_paid: netAmount }));
            setCashReceived(netAmount.toString());
        } else {
            const floorPaid = minLockedPaid > 0 ? minLockedPaid : 0;
            dispatch(setDiscountsAndCharges({ amount_paid: floorPaid }));
            setCashReceived(floorPaid.toString());
        }
    };

    const handleCheckout = async (isAdminApproved = false, overrideWalkinData = null) => {
        const validItems = (cart.items || []).filter(it => (parseFloat(it.quantity) || 0) > 0);
        if (validItems.length === 0) return alert('Cart is empty or contains no items with quantity greater than 0!');

        // Check prevent_zero_stock_sales setting before proceeding
        if (isPreventZeroStockSales) {
            const variantUsage = new Map();
            for (const it of validItems) {
                const factor = parseFloat(it.conversion_factor) || 1;
                const qty = parseFloat(it.quantity) || 0;
                variantUsage.set(it.variant_id, (variantUsage.get(it.variant_id) || 0) + (qty * factor));
            }

            for (const it of validItems) {
                const prod = products.find(p => p.variant_id === it.variant_id);
                const currentStock = prod ? (parseFloat(prod.current_stock) || 0) : 0;
                if (currentStock <= 0) {
                    showAlert('Zero Stock Alert', `Cannot complete sale. Product "${it.product_name || 'Item'}" has 0 stock in warehouse. Zero-stock sales are blocked in Settings.`, 'warning');
                    return;
                }
                const totalReq = variantUsage.get(it.variant_id) || 0;
                if (totalReq > currentStock) {
                    showAlert('Insufficient Stock', `Cannot complete sale. "${it.product_name || 'Item'}" requires ${totalReq} units, but only ${currentStock} available in warehouse.`, 'warning');
                    return;
                }
            }
        }

        // Check if Walk-in customer has pending/partial due and requires real Name & Phone
        if (partyType === 'walkin' && remainingBalance > 0) {
            const currentName = (overrideWalkinData?.name !== undefined ? overrideWalkinData.name : walkinName || '').trim();
            const currentPhone = (overrideWalkinData?.phone !== undefined ? overrideWalkinData.phone : walkinPhone || '').trim();
            const isGenericName = !currentName || currentName.toLowerCase() === 'walk-in customer' || currentName.toLowerCase() === 'walk-in' || currentName.toLowerCase() === 'walkin';

            if (isGenericName || !currentPhone) {
                setWalkinCreditForm({
                    name: isGenericName ? '' : currentName,
                    phone: currentPhone,
                    address: overrideWalkinData?.address !== undefined ? overrideWalkinData.address : (walkinAddress || 'Timergara')
                });
                setWalkinCreditError('');
                setPaymentModalOpen(false);
                setWalkinCreditModalOpen(true);
                return;
            }
        }

        if (isCreditExceeded && !isAdminApproved && user?.role !== 'admin') {
            setCreditErrorMessage(`Credit limit exceeded! Customer available credit is Rs. ${availableCredit.toLocaleString()}, but new invoice due is Rs. ${remainingBalance.toLocaleString()}`);
            setCreditLimitModalOpen(true);
            return;
        }

        const finalWalkinName = overrideWalkinData?.name !== undefined ? overrideWalkinData.name : walkinName;
        const finalWalkinPhone = overrideWalkinData?.phone !== undefined ? overrideWalkinData.phone : walkinPhone;
        const finalWalkinAddress = overrideWalkinData?.address !== undefined ? overrideWalkinData.address : walkinAddress;

        setLoading(true);
        try {
            const token = localStorage.getItem('token');
            const isEditing = !!cart.editingSaleId;
            const targetUrl = isEditing
                ? apiUrl(`/api/sales/${encodeURIComponent(String(cart.editingSaleId).trim())}`)
                : apiUrl('/api/sales');
            const method = isEditing ? 'PUT' : 'POST';

            const headers = { 'Content-Type': 'application/json' };
            if (token && token !== 'null' && token !== 'undefined') {
                headers['Authorization'] = `Bearer ${token}`;
            }

            const res = await fetch(targetUrl, {
                method,
                headers,
                body: JSON.stringify({
                    party_type: partyType,
                    customer_id: partyType === 'customer' && selectedCustomer ? selectedCustomer.id : null,
                    walkin_name: partyType === 'walkin' ? finalWalkinName : null,
                    walkin_phone: partyType === 'walkin' ? finalWalkinPhone : null,
                    walkin_address: partyType === 'walkin' ? finalWalkinAddress : null,
                    items: validItems.map(it => ({
                        ...it,
                        quantity: parseFloat(it.quantity) || 0,
                        price: parseFloat(it.price) || 0,
                        discount: parseFloat(it.discount) || 0,
                        total: parseFloat(it.total) || 0
                    })),
                    gross_amount: grossAmount,
                    discount: totalItemDiscount,
                    special_discount: cart.special_discount || 0,
                    additional_charges: cart.additional_charges || 0,
                    net_amount: netAmount,
                    amount_paid: cart.amount_paid !== undefined ? cart.amount_paid : netAmount,
                    amount_paid: Math.min(netAmount, Math.max(0, cart.amount_paid !== undefined ? parseFloat(cart.amount_paid) : netAmount)),
                    payment_method: cart.payment_method || 'cash',
                    remarks: cart.remarks || '',
                    admin_override: isAdminApproved || isEditing
                })
            });

            let data = {};
            const resText = await res.text();
            if (resText && resText.trim()) {
                try {
                    data = JSON.parse(resText);
                } catch (e) {
                    data = { error: resText.slice(0, 300) };
                }
            }

            if (!res.ok) {
                if (data.error === 'CREDIT_LIMIT_EXCEEDED') {
                    setCreditErrorMessage(data.message);
                    setCreditLimitModalOpen(true);
                    setLoading(false);
                    return;
                }
                throw new Error(data.error || data.message || `Server error (${res.status})`);
            }

            const targetSaleId = isEditing ? cart.editingSaleId : (data.saleId || data.id);
            const snapshotItems = (cart.items || []).map(it => ({
                ...it,
                product_name: it.product_name,
                variant_name: it.variant_name || 'Standard',
                packaging_name: it.packaging_name || it.unit_name || 'Unit',
                conversion_factor: it.conversion_factor || 1,
                quantity: it.quantity,
                price: it.price,
                discount: it.discount || 0,
                total: it.total
            }));

            // Immediately construct complete invoice so preview and printing have 100% of the items
            const immediateInvoice = {
                id: targetSaleId,
                invoice_no: data.invoiceNo || cart.editingInvoiceNo || ('INV-' + targetSaleId),
                created_at: new Date().toISOString(),
                customer_id: data.customer_id || (partyType === 'customer' && selectedCustomer ? selectedCustomer.id : null),
                customer_name: partyType === 'customer' && selectedCustomer ? selectedCustomer.name : (finalWalkinName || 'Walk-in Customer'),
                customer_phone: partyType === 'customer' && selectedCustomer ? (selectedCustomer.mobile || selectedCustomer.phone || '') : (finalWalkinPhone || ''),
                customer_mobile: partyType === 'customer' && selectedCustomer ? (selectedCustomer.mobile || selectedCustomer.phone || '') : (finalWalkinPhone || ''),
                customer_address: partyType === 'customer' && selectedCustomer ? (selectedCustomer.address || '') : (finalWalkinAddress || ''),
                business_name: partyType === 'customer' && selectedCustomer ? (selectedCustomer.business_name || '') : '',
                created_by_name: user?.full_name || user?.username || 'Cashier',
                items: snapshotItems,
                gross_amount: grossAmount,
                discount: totalItemDiscount,
                special_discount: cart.special_discount || 0,
                additional_charges: cart.additional_charges || 0,
                net_amount: netAmount,
                amount_paid: cart.amount_paid !== undefined ? cart.amount_paid : netAmount,
                remaining_balance: data.remainingBalance !== undefined ? data.remainingBalance : remainingBalance,
                payment_method: cart.payment_method || 'cash',
                remarks: cart.remarks || ''
            };

            setActiveInvoice(immediateInvoice);
            setThermalModalOpen(true);
            setInvoiceModalOpen(false);

            if (targetSaleId) {
                try {
                    const saleRes = await fetch(apiUrl(`/api/sales/${encodeURIComponent(String(targetSaleId).trim())}`));
                    if (saleRes.ok) {
                        const saleText = await saleRes.text();
                        if (saleText && saleText.trim()) {
                            const saleData = JSON.parse(saleText);
                            if (saleData && saleData.id) {
                                const mergedItems = (saleData.items && saleData.items.length >= snapshotItems.length)
                                    ? saleData.items
                                    : snapshotItems;
                                setActiveInvoice({
                                    ...immediateInvoice,
                                    ...saleData,
                                    items: mergedItems
                                });
                            }
                        }
                    }
                } catch (e) {
                    console.warn('[POS] Background sale fetch notice:', e);
                }
            }

            // Auto-print bill / receipt if enabled in Settings
            if (settings?.auto_print_sale === 'true') {
                const autoFormat = (settings?.auto_print_format || settings?.default_print_format || 'a4') === 'thermal' ? 'thermal' : 'a4';
                setTimeout(() => {
                    handlePrintInvoice(autoFormat);
                }, 150);
            }

            dispatch(clearCart());
            setPartyType('walkin');
            setWalkinName('Walk-in Customer');
            setWalkinPhone('');
            setCustomerSpecialPrices([]);
            setPaymentModalOpen(false);
            setCreditLimitModalOpen(false);
            setWalkinCreditModalOpen(false);
            fetchProducts();
            fetchCustomers();
            if (isEditing) {
                showAlert('Sale Updated', `Sale Invoice ${cart.editingInvoiceNo || ''} has been updated successfully!`, 'success');
            }
        } catch (err) {
            showAlert('Checkout Notice', err.message, 'error');
        } finally {
            setLoading(false);
        }
    };

    const handlePrintInvoice = async (format = 'a4') => {
        const isA4 = format === 'a4';
        const a4Printer = (settings?.selected_a4_printer || '').trim();
        const thermalPrinter = (settings?.selected_printer || '').trim();

        const targetPrinter = isA4
            ? (a4Printer && a4Printer !== 'same_as_thermal' ? a4Printer : '')
            : thermalPrinter;
        const isSilent = settings?.silent_print === 'true' && targetPrinter !== 'os_dialog';

        // Build target sale object
        let targetSale = activeInvoice;
        let targetPrevBal = prevBalance;
        let targetNewBal = newBalance;

        if (format === 'cart-receipt' || (!targetSale && cart.items.length > 0)) {
            targetSale = {
                invoice_no: cart.editingInvoiceNo || 'DRAFT-BILL',
                created_at: new Date().toISOString(),
                customer_name: (partyType === 'customer' && selectedCustomer) ? selectedCustomer.name : (walkinName || 'Walk-in Customer'),
                customer_phone: (partyType === 'customer' && selectedCustomer) ? (selectedCustomer.mobile || selectedCustomer.phone || '') : (walkinPhone || ''),
                customer_mobile: (partyType === 'customer' && selectedCustomer) ? (selectedCustomer.mobile || selectedCustomer.phone || '') : (walkinPhone || ''),
                customer_address: (partyType === 'customer' && selectedCustomer) ? (selectedCustomer.address || '') : '',
                business_name: (partyType === 'customer' && selectedCustomer) ? (selectedCustomer.business_name || '') : '',
                created_by_name: user?.full_name || user?.username || 'Cashier',
                items: cart.items,
                gross_amount: grossAmount,
                discount: totalItemDiscount,
                special_discount: cart.special_discount || 0,
                additional_charges: cart.additional_charges || 0,
                net_amount: netAmount,
                amount_paid: cart.amount_paid !== undefined ? cart.amount_paid : netAmount,
                remaining_balance: remainingBalance
            };
            targetPrevBal = effectivePrevBalance;
            targetNewBal = projectedNewBalance;
        }

        if (!targetSale) return;

        let htmlContent = '';
        if (isA4) {
            htmlContent = generateWholesaleInvoiceA4Html(
                targetSale,
                settings,
                targetPrevBal,
                targetNewBal
            );
        } else {
            htmlContent = generateThermalReceiptHtml(
                targetSale,
                settings,
                user?.full_name || user?.username || 'Cashier',
                targetPrevBal,
                targetNewBal
            );
        }

        await triggerPrintHtml(htmlContent, {
            silent: isSilent,
            printerName: targetPrinter !== 'os_dialog' ? targetPrinter : '',
            format: isA4 ? 'a4' : 'thermal'
        });
    };

    const handleDownloadA4PDF = async () => {
        const element = document.getElementById('printable-invoice-a4') || document.getElementById('printable-cart-receipt');
        if (!element) {
            showAlert('Export Error', 'A4 Invoice template not found for PDF export.', 'error');
            return;
        }

        setDownloadingPdf(true);
        try {
            const rawInv = activeInvoice?.invoice_no || cart.editingInvoiceNo || 'INVOICE';
            const cleanInv = String(rawInv).replace(/[^a-zA-Z0-9_-]/g, '_');
            await downloadAndOpenPdf(element, `${cleanInv}_A4.pdf`);
            showAlert('A4 Bill Ready', 'A4 invoice opened in Chrome. You can view, print, or download it directly from Chrome.', 'success');
        } catch (err) {
            console.error('PDF export error:', err);
            showAlert('PDF Export Failed', err.message || 'Could not generate PDF', 'error');
        } finally {
            setDownloadingPdf(false);
        }
    };

    const handleSendSaleBillWhatsApp = async (sale, pdfBase64 = null, thumbnailBase64 = null) => {
        if (!sale || !sale.id) return;
        const phone = (sale.customer_phone && String(sale.customer_phone).trim()) ||
            (sale.customer_mobile && String(sale.customer_mobile).trim()) ||
            (sale.phone && String(sale.phone).trim()) ||
            (selectedCustomer?.phone && String(selectedCustomer.phone).trim()) ||
            (selectedCustomer?.mobile && String(selectedCustomer.mobile).trim());
        if (!phone) {
            showAlert('Missing Phone', 'Customer phone number is required to send invoice via WhatsApp.', 'error');
            return;
        }
        setWaSending(true);
        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token && token !== 'null' && token !== 'undefined') headers['Authorization'] = `Bearer ${token}`;

            const customMsg = formatSaleBillWhatsAppMessage(settings?.wa_bill_template, {
                ...sale,
                customer_name: sale.customer_name || selectedCustomer?.name || 'محترم گاہک',
                current_customer_balance: sale.current_customer_balance ?? selectedCustomer?.balance
            }, settings);

            let finalPdfBase64 = pdfBase64;
            let finalThumbnailBase64 = thumbnailBase64;
            if (!finalPdfBase64 && typeof document !== 'undefined') {
                const a4El = document.getElementById('printable-invoice-a4');
                if (a4El) {
                    try {
                        const res = await generateA4PdfWithThumbnail(a4El);
                        finalPdfBase64 = res.pdfBase64;
                        finalThumbnailBase64 = res.thumbnailBase64;
                    } catch (_) { }
                }
            }

            const res = await fetch(apiUrl('/api/whatsapp/send-bill'), {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    sale_id: sale.id,
                    phone: phone,
                    message: customMsg,
                    custom_sale: sale,
                    pdf_base64: finalPdfBase64,
                    thumbnail_base64: finalThumbnailBase64
                })
            });
            const data = await res.json();
            if (res.ok) {
                showAlert('WhatsApp Bill Sent', `Invoice #${sale.invoice_no || sale.id} PDF sent successfully to ${sale.customer_name || 'Customer'} via WhatsApp!`, 'success');
            } else {
                showAlert('WhatsApp Error', data.error || 'Failed to send WhatsApp bill PDF', 'error');
            }
        } catch (err) {
            showAlert('Error', err.message, 'error');
        } finally {
            setWaSending(false);
        }
    };

    // Dynamic Packaging Summary for Wholesale Bill (Handles any bulk units like Bags, Cartons, Boxes, and loose KG/Pcs)
    const getPackagingSummary = (items) => {
        if (!items || items.length === 0) return 'Total Packages: 0';
        const bulkCounts = {};
        const looseCounts = {};
        items.forEach(it => {
            const factor = parseFloat(it.conversion_factor) || 1;
            const qty = parseFloat(it.quantity) || 0;
            const uSymbol = it.base_unit || it.unit_symbol || it.unit_name || 'pcs';
            const pName = it.packaging_name || (factor > 1 ? 'Bulk' : uSymbol);

            if (factor > 1) {
                bulkCounts[pName] = (bulkCounts[pName] || 0) + qty;
            } else {
                looseCounts[uSymbol] = (looseCounts[uSymbol] || 0) + qty;
            }
        });

        const parts = [];
        Object.entries(bulkCounts).forEach(([name, count]) => {
            parts.push(`${count} ${name}${count > 1 ? (name.endsWith('s') ? '' : 's') : ''}`);
        });
        Object.entries(looseCounts).forEach(([unit, count]) => {
            parts.push(`${count} ${unit}`);
        });

        return parts.length > 0 ? `Total Packages: ${parts.join(' + ')}` : 'Total Items: 0';
    };

    const defaultBankAccounts = [
        {
            bank_name: 'Meezan Bank',
            account_title: settings?.shop_name || 'Hilal Wholesaler Shop',
            account_number: '0101-0102030405',
            iban: 'PK12MEZN0001010102030405',
            branch: 'Timergara Branch'
        }
    ];

    const bankAccounts = (() => {
        if (!settings?.bank_accounts) return defaultBankAccounts;
        if (Array.isArray(settings.bank_accounts)) {
            return settings.bank_accounts.length > 0 ? settings.bank_accounts : defaultBankAccounts;
        }
        try {
            const parsed = JSON.parse(settings.bank_accounts);
            return (Array.isArray(parsed) && parsed.length > 0) ? parsed : defaultBankAccounts;
        } catch {
            return defaultBankAccounts;
        }
    })();

    const getSalePaymentStatus = (sale) => {
        if (!sale) return 'PENDING';
        const net = Number(sale.net_amount) || 0;
        const paid = Number(sale.amount_paid) || 0;
        const remaining = sale.remaining_balance !== undefined && sale.remaining_balance !== null
            ? Number(sale.remaining_balance)
            : Math.max(0, net - paid);

        if (remaining <= 0 && (paid >= net || net === 0)) return 'PAID';
        if (paid > 0 && remaining > 0) return 'PARTIAL';
        if (paid <= 0) return 'PENDING';

        const ps = (sale.payment_status || '').toLowerCase();
        if (ps === 'paid') return 'PAID';
        if (ps === 'partial') return 'PARTIAL';
        if (ps === 'unpaid' || ps === 'pending') return 'PENDING';
        return remaining <= 0 ? 'PAID' : 'PENDING';
    };

    const prevBalance = activeInvoice ? (
        activeInvoice.current_customer_balance !== undefined
            ? (activeInvoice.current_customer_balance - activeInvoice.remaining_balance)
            : 0
    ) : 0;

    const newBalance = activeInvoice ? (
        activeInvoice.current_customer_balance !== undefined
            ? activeInvoice.current_customer_balance
            : activeInvoice.remaining_balance
    ) : 0;

    return (
        <div className="flex flex-col gap-2 w-full lg:h-[calc(100vh-5.5rem)] min-h-0 lg:overflow-hidden relative pb-14 lg:pb-0">
            {/* FAST HARDWARE SCANNER TOAST NOTIFICATION */}
            {scanToast && (
                <div className={`fixed top-4 right-4 z-[9999] px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs font-bold transition-all border animate-in fade-in duration-150 ${scanToast.type === 'success'
                    ? 'bg-emerald-600 text-white border-emerald-400 shadow-emerald-900/20'
                    : 'bg-rose-600 text-white border-rose-400 shadow-rose-900/20'
                    }`}>
                    <IconBarcode className="w-4 h-4 text-white shrink-0" />
                    <span>{scanToast.message}</span>
                </div>
            )}
            {/* MOBILE VIEW TOGGLE TABS (Visible only on < lg screens) */}
            <div className="flex lg:hidden items-center bg-gray-100 p-1 rounded-2xl gap-1 shrink-0 border border-gray-200 shadow-2xs">
                <button
                    type="button"
                    onClick={() => setMobileTab('catalog')}
                    className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${mobileTab === 'catalog'
                        ? 'bg-black text-white shadow-xs font-black'
                        : 'text-gray-700 hover:text-gray-900 hover:bg-white/60'
                        }`}
                >
                    <IconSearch className="w-3.5 h-3.5" />
                    <span>Catalog</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-md ${mobileTab === 'catalog' ? 'bg-white/20 text-white font-bold' : 'bg-gray-200 text-gray-700 font-semibold'}`}>
                        {filteredProducts.length}
                    </span>
                </button>
                <button
                    type="button"
                    onClick={() => setMobileTab('cart')}
                    className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${mobileTab === 'cart'
                        ? 'bg-black text-white shadow-xs font-black'
                        : 'text-gray-700 hover:text-gray-900 hover:bg-white/60'
                        }`}
                >
                    <IconPOS className="w-3.5 h-3.5" />
                    <span>Sale Cart</span>
                    {cart.items.length > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-emerald-600 text-white">
                            {cart.items.length}
                        </span>
                    )}
                    <span className="font-mono text-xs font-black ml-1 text-emerald-700">
                        Rs. {netAmount.toLocaleString()}
                    </span>
                </button>
            </div>

            <div className="flex flex-col lg:flex-row gap-3 w-full flex-1 min-h-0 min-w-0 lg:overflow-hidden">
                {/* LEFT COLUMN: Product Catalog & Search */}
                <div className={`flex-1 flex flex-col min-h-0 min-w-0 bg-white rounded-2xl border-2 border-gray-200 shadow-sm overflow-hidden h-[calc(100vh-10rem)] lg:h-full ${mobileTab === 'catalog' ? 'flex' : 'hidden lg:flex'
                    }`}>
                    <div className="shrink-0 p-2 sm:p-2.5 border-b border-gray-200 space-y-2.5 bg-white">
                        {/* 1. TOP ROW: Essential Items Quick Sale Bar */}
                        {essentialProducts.length > 0 && (
                            <div className="bg-amber-50/70 border border-amber-200/90 rounded-xl p-1.5 flex items-center gap-2">
                                <div className="flex items-center gap-1.5 shrink-0 font-bold text-[9.5px] text-amber-900 pr-2 border-r border-amber-200">
                                    <span className="w-4 h-4 rounded-full bg-amber-500 text-white flex items-center justify-center text-[9px] font-black shadow-2xs">★</span>
                                    <span>Essentials</span>
                                    <span className="bg-amber-200/70 text-amber-950 px-1.5 py-0.2 rounded-full text-[8.5px] font-black border border-amber-300">
                                        {essentialProducts.length}
                                    </span>
                                </div>
                                <div
                                    className="flex items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth select-none flex-1 py-0.5"
                                    style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                                    onWheel={(e) => {
                                        if (e.deltaY !== 0) {
                                            e.currentTarget.scrollLeft += e.deltaY;
                                        }
                                    }}
                                >
                                    {essentialProducts.map((p) => {
                                        const packList = p._sortedPackagings || p.packagings || [];
                                        const defaultPack = p._defaultPack || packList[0] || null;
                                        const specialPrice = (partyType === 'customer' && defaultPack)
                                            ? customerPriceMap.get(`${p.variant_id}_${defaultPack.packaging_type_id || defaultPack.id}`)
                                            : undefined;
                                        const price = (specialPrice !== undefined) ? specialPrice : (defaultPack ? defaultPack.selling_price : 0);
                                        const packName = defaultPack ? (defaultPack.packaging_name || p.unit_symbol || 'Unit') : (p.unit_symbol || 'Unit');

                                        return (
                                            <button
                                                key={`ess-${p.variant_id}`}
                                                type="button"
                                                onClick={() => handleAddToCart(p, defaultPack)}
                                                className="bg-white hover:bg-amber-50 border border-amber-200 hover:border-amber-400 rounded-lg px-2 py-1 flex items-center gap-1.5 cursor-pointer shadow-2xs hover:shadow-xs transition-all shrink-0 active:scale-95 group"
                                                title={`Click to add 1 ${packName} of ${p.product_name} (Rs. ${Number(price || 0).toLocaleString()}) to cart`}
                                            >
                                                <span className="text-[10px] font-semibold text-gray-800 group-hover:text-amber-950 transition-colors truncate max-w-[100px] leading-tight">
                                                    {p.product_name}
                                                </span>
                                                <span className="text-[9px] font-bold text-emerald-700 font-mono bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 leading-none">
                                                    Rs.{Number(price || 0).toLocaleString()}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* 2. Fast Search Input */}
                        <div className="flex gap-2">
                            <div className="relative flex-1">
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    placeholder="Search by Name, SKU or Scan Barcode... (F2 to focus, Enter to add)"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    onKeyDown={handleSearchKeyDown}
                                    className="w-full pl-8 pr-28 py-1.5 rounded-xl border border-gray-300 focus:border-[#0B3B7B] focus:ring-1 focus:ring-[#0B3B7B]/30 outline-none text-xs font-medium bg-white transition-all shadow-2xs"
                                    autoFocus
                                />
                                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">
                                    <IconSearch className="w-3.5 h-3.5" />
                                </span>
                                <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 pointer-events-auto">
                                    {searchQuery ? (
                                        <>
                                            {filteredProducts.length > 0 && (
                                                <span className="hidden sm:inline-flex items-center text-[8.5px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1 py-0.2 rounded leading-none">
                                                    ↵ Enter
                                                </span>
                                            )}
                                            <span className="text-[9px] font-bold text-gray-600 bg-gray-100 border border-gray-200 px-1.5 py-0.5 rounded leading-none">
                                                {filteredProducts.length}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSearchQuery('');
                                                    searchInputRef.current?.focus();
                                                }}
                                                className="text-gray-400 hover:text-rose-600 p-0.5 rounded-full hover:bg-gray-100 cursor-pointer transition-colors"
                                                title="Clear search (Esc)"
                                            >
                                                <IconClose className="w-3.5 h-3.5" />
                                            </button>
                                        </>
                                    ) : (
                                        <span className="text-[9px] font-bold text-white bg-[#2563EB] px-1.5 py-0.5 rounded leading-none select-none shadow-2xs" title="Press F2 to focus">
                                            F2
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* 3. Main Categories Row - Ultra-clean segmented pill tabs */}
                        <div
                            className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar scroll-smooth select-none"
                            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                            onWheel={(e) => {
                                if (e.deltaY !== 0) {
                                    e.currentTarget.scrollLeft += e.deltaY;
                                }
                            }}
                        >
                            {/* All Categories Card */}
                            <button
                                type="button"
                                onClick={() => {
                                    setShowOnlyEssential(false);
                                    setSelectedCategory(null);
                                    setSelectedSubCategory(null);
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 shrink-0 ${!selectedCategory && !showOnlyEssential
                                    ? 'bg-[#0B3B7B] text-white font-bold shadow-xs border border-[#0B3B7B]'
                                    : 'bg-white hover:bg-gray-50 border border-gray-200 text-gray-700 hover:text-gray-900 font-medium shadow-2xs'
                                    }`}
                            >
                                <IconLayers className={`w-3.5 h-3.5 ${!selectedCategory && !showOnlyEssential ? 'text-white' : 'text-gray-500'}`} />
                                <span>All Categories</span>
                                <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-bold font-mono ${!selectedCategory && !showOnlyEssential ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-600 border border-gray-200'}`}>
                                    {categories.filter(c => !c.parent_id).length}
                                </span>
                            </button>

                            {/* Essential Filter Card */}
                            <button
                                type="button"
                                onClick={() => {
                                    setShowOnlyEssential(prev => !prev);
                                    if (!showOnlyEssential) {
                                        setSelectedCategory(null);
                                        setSelectedSubCategory(null);
                                    }
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 shrink-0 ${showOnlyEssential
                                    ? 'bg-amber-500 text-white font-bold shadow-xs border border-amber-600'
                                    : 'bg-amber-50/70 hover:bg-amber-100/60 border border-amber-200 text-amber-900 font-medium shadow-2xs'
                                    }`}
                                title="Filter only essential products in grid"
                            >
                                <span className={showOnlyEssential ? 'text-white font-bold' : 'text-amber-600 font-bold'}>★</span>
                                <span>Essentials</span>
                                <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-bold font-mono ${showOnlyEssential ? 'bg-white/25 text-white' : 'bg-amber-200/70 text-amber-900 border border-amber-300'}`}>
                                    {essentialProducts.length}
                                </span>
                            </button>

                            {/* Individual Category Cards */}
                            {categories.filter(c => !c.parent_id).map((cat) => {
                                const isSelected = selectedCategory === cat.id;
                                const subCount = categories.filter(c => c.parent_id === cat.id).length;
                                return (
                                    <button
                                        key={cat.id}
                                        type="button"
                                        onClick={() => {
                                            setShowOnlyEssential(false);
                                            setSelectedCategory(cat.id);
                                            setSelectedSubCategory(null);
                                        }}
                                        className={`px-3 py-1.5 rounded-xl text-xs whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 shrink-0 ${isSelected
                                            ? 'bg-[#0B3B7B] text-white font-bold shadow-xs border border-[#0B3B7B]'
                                            : 'bg-white hover:bg-gray-50 border border-gray-200 text-gray-700 hover:text-gray-900 font-medium shadow-2xs'
                                            }`}
                                    >
                                        <span>{cat.name}</span>
                                        {subCount > 0 && (
                                            <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-bold font-mono ${isSelected ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-600 border border-gray-200'}`}>
                                                {subCount}
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>

                        {/* Secondary Row: Sub-Category Pill Tabs */}
                        {(() => {
                            const activeSubCategories = selectedCategory ? categories.filter(c => c.parent_id === selectedCategory) : [];
                            if (activeSubCategories.length === 0) return null;
                            const parentCat = categories.find(c => c.id === selectedCategory);
                            return (
                                <div
                                    className="flex items-center gap-1.5 overflow-x-auto pt-2 pb-0.5 no-scrollbar scroll-smooth select-none border-t border-gray-100 bg-slate-50/70 -mx-2 sm:-mx-2.5 px-2.5 sm:px-3 rounded-b-xl"
                                    style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                                    onWheel={(e) => {
                                        if (e.deltaY !== 0) {
                                            e.currentTarget.scrollLeft += e.deltaY;
                                        }
                                    }}
                                >
                                    <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider shrink-0 flex items-center gap-1">
                                        <IconArrowRight className="w-2.5 h-2.5 text-[#0B3B7B] inline" />
                                        <span>Sub:</span>
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setSelectedSubCategory(null)}
                                        className={`px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap transition-all cursor-pointer ${!selectedSubCategory
                                            ? 'bg-[#0B3B7B] text-white font-bold shadow-2xs'
                                            : 'bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 font-medium'
                                            }`}
                                    >
                                        All in {parentCat?.name || 'Category'}
                                    </button>
                                    {activeSubCategories.map((sub) => {
                                        const isSubSelected = selectedSubCategory === sub.id;
                                        return (
                                            <button
                                                type="button"
                                                key={sub.id}
                                                onClick={() => setSelectedSubCategory(sub.id)}
                                                className={`px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap transition-all cursor-pointer ${isSubSelected
                                                    ? 'bg-[#0B3B7B] text-white font-bold shadow-2xs'
                                                    : 'bg-white hover:bg-blue-50 border border-gray-200 text-gray-700 hover:text-blue-900 font-medium'
                                                    }`}
                                            >
                                                {sub.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            );
                        })()}
                    </div>

                    <div className="flex-1 min-h-0 p-2 sm:p-2.5 overflow-y-auto custom-scrollbar">
                        <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4 2xl:grid-cols-4 gap-2 content-start">
                            {filteredProducts.length === 0 ? (
                                <div className="col-span-full py-12 px-4 flex flex-col items-center justify-center text-center bg-white rounded-xl border border-dashed border-gray-200">
                                    <div className="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 mb-2">
                                        <IconSearch className="w-5 h-5" />
                                    </div>
                                    <h4 className="text-xs font-bold text-gray-800">No matching products found</h4>
                                    <p className="text-[11px] text-gray-500 mt-0.5 max-w-sm">
                                        No item matches <span className="font-semibold text-gray-700">"{searchQuery}"</span>. Try typing a different keyword, scanning a barcode, or clearing the search.
                                    </p>
                                    {searchQuery && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setSearchQuery('');
                                                searchInputRef.current?.focus();
                                            }}
                                            className="mt-2.5 px-3 py-1 text-[11px] font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors cursor-pointer"
                                        >
                                            Clear Search (Esc)
                                        </button>
                                    )}
                                </div>
                            ) : (
                                filteredProducts.map((product) => {
                                    const packagingsList = product._sortedPackagings || (
                                        (product.packagings && product.packagings.length > 0)
                                            ? product.packagings
                                            : [{ packaging_type_id: 1, packaging_name: product.unit_symbol || product.unit_name || 'Unit', conversion_factor: 1, selling_price: 0 }]
                                    );

                                    const defaultPack = product._defaultPack || packagingsList[0];
                                    const isLowStock = product._isLowStock !== undefined ? product._isLowStock : (product.current_stock <= product.minimum_stock);
                                    const formattedStock = product._formattedStock || formatPosStock(product);
                                    const maxFactor = product._maxFactor || 1;

                                    return (
                                        <div
                                            key={product.variant_id}
                                            onClick={() => handleAddToCart(product, defaultPack)}
                                            className="bg-white border border-gray-200 hover:border-blue-500 rounded-xl flex flex-col justify-between cursor-pointer hover:shadow-md transition-all group relative overflow-hidden"
                                        >
                                            {/* Product Image Header (Full-Width for items WITH image, or Ultra-Compact for items WITHOUT image) */}
                                            {product.image ? (
                                                <div className="relative w-full h-20 sm:h-22 bg-gray-50 overflow-hidden border-b border-gray-100 flex items-center justify-center shrink-0">
                                                    {/* Low Badge on top-left of image */}
                                                    {isLowStock && (
                                                        <span className="absolute top-1 left-1 z-10 px-1 py-0.5 rounded text-[7px] font-black uppercase tracking-wider bg-rose-600 text-white shadow-2xs">
                                                            Low Stock
                                                        </span>
                                                    )}

                                                    {/* Category Badge on top-right of image */}
                                                    {product.category_name && (
                                                        <span
                                                            title={product.category_name}
                                                            className="absolute top-1 right-1 z-10 px-1 py-0.5 rounded text-[7px] font-semibold uppercase tracking-wider bg-white/95 text-gray-600 border border-gray-200/80 shadow-2xs truncate max-w-[55%]"
                                                        >
                                                            {product.category_name}
                                                        </span>
                                                    )}

                                                    {/* Stock Badge on bottom-left of image */}
                                                    <span
                                                        title={formattedStock}
                                                        className={`absolute bottom-1 left-1 z-10 text-[7.5px] font-bold px-1 py-0.5 rounded leading-tight truncate max-w-[90%] shadow-2xs ${product.current_stock <= 0
                                                            ? 'text-rose-700 bg-white/95 border border-rose-200'
                                                            : isLowStock
                                                                ? 'text-amber-800 bg-white/95 border border-amber-200'
                                                                : 'text-emerald-800 bg-white/95 border border-emerald-200'
                                                            }`}
                                                    >
                                                        {formattedStock}
                                                    </span>

                                                    {/* Product Image */}
                                                    <img
                                                        src={resolveMediaUrl(product.image)}
                                                        alt={product.product_name}
                                                        className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-300 select-none"
                                                        style={{ imageRendering: '-webkit-optimize-contrast' }}
                                                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                                                    />
                                                </div>
                                            ) : (
                                                /* No Image: Ultra-compact header to maximize screen space */
                                                <div className="px-2 pt-1 pb-1 flex items-center justify-between gap-1 border-b border-gray-100 bg-gray-50/60 shrink-0">
                                                    <div className="flex items-center gap-1 min-w-0">
                                                        <span
                                                            title={formattedStock}
                                                            className={`text-[7.5px] font-bold px-1 py-0.5 rounded leading-tight truncate ${product.current_stock <= 0
                                                                ? 'text-rose-700 bg-rose-50 border border-rose-200'
                                                                : isLowStock
                                                                    ? 'text-amber-800 bg-amber-50 border border-amber-200'
                                                                    : 'text-emerald-800 bg-emerald-50 border border-emerald-200'
                                                                }`}
                                                        >
                                                            {formattedStock}
                                                        </span>
                                                        {isLowStock && (
                                                            <span className="px-1 py-0.5 rounded text-[6.5px] font-black uppercase tracking-wider bg-rose-600 text-white shrink-0">
                                                                Low
                                                            </span>
                                                        )}
                                                    </div>
                                                    {product.category_name && (
                                                        <span
                                                            title={product.category_name}
                                                            className="text-[7px] font-semibold uppercase tracking-wider bg-white text-gray-500 border border-gray-200 px-1 py-0.5 rounded truncate max-w-[80px] shrink-0"
                                                        >
                                                            {product.category_name}
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            {/* Card Body: Title, Variant & Packaging Tiers */}
                                            <div className="p-1.5 flex flex-col justify-between flex-1">
                                                <div>
                                                    {/* Product Title */}
                                                    <h3
                                                        className="font-bold text-gray-900 text-[10px] group-hover:text-blue-700 transition-colors truncate leading-tight"
                                                        title={product.product_name}
                                                    >
                                                        {product.product_name}
                                                    </h3>
                                                    {/* Variant */}
                                                    <div className="text-[8px] text-gray-400 font-medium truncate mt-0.5">
                                                        Variant: <span className="font-semibold text-gray-700">{product.variant_name}</span>
                                                    </div>
                                                </div>

                                                {/* Packaging Options & Direct Add-to-Cart Action */}
                                                <div className="mt-1 pt-1 border-t border-gray-100">
                                                    <div className={`grid ${packagingsList.length === 1 ? 'grid-cols-1' : packagingsList.length === 2 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'} gap-1`}>
                                                        {packagingsList.map((pack) => {
                                                            const packTypeId = pack.packaging_type_id || pack.id;
                                                            const specialPrice = (partyType === 'customer')
                                                                ? customerPriceMap.get(`${product.variant_id}_${packTypeId}`)
                                                                : undefined;
                                                            const packPrice = (specialPrice !== undefined) ? specialPrice : pack.selling_price;
                                                            const factor = parseFloat(pack.conversion_factor) || 1;
                                                            const isHighestBulk = factor > 1 && factor === maxFactor;
                                                            const isMiddleTier = factor > 1 && factor < maxFactor;

                                                            const isZeroStockDisabled = isPreventZeroStockSales && (parseFloat(product.current_stock) || 0) <= 0;

                                                            return (
                                                                <button
                                                                    key={pack.id || pack.packaging_type_id}
                                                                    type="button"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        handleAddToCart(product, pack);
                                                                    }}
                                                                    className={`p-1 rounded-md border text-left transition-all flex flex-col justify-between active:scale-[0.98] group/btn ${isZeroStockDisabled
                                                                        ? 'opacity-65 bg-gray-100 border-gray-200 cursor-not-allowed hover:border-rose-300'
                                                                        : isHighestBulk
                                                                            ? 'bg-blue-50/80 border-blue-200 hover:bg-blue-100/80 hover:border-blue-400 cursor-pointer hover:shadow-2xs'
                                                                            : isMiddleTier
                                                                                ? 'bg-sky-50/60 border-sky-200 hover:bg-sky-100/60 hover:border-sky-300 cursor-pointer hover:shadow-2xs'
                                                                                : 'bg-gray-50 border-gray-200 hover:bg-blue-50 hover:border-blue-300 cursor-pointer hover:shadow-2xs'
                                                                        }`}
                                                                    title={isZeroStockDisabled ? `Out of stock (Zero-stock sales blocked in Settings)` : `Click to add 1 ${pack.packaging_name} (Rs. ${Number(packPrice || 0).toLocaleString()}) to cart`}
                                                                >
                                                                    {/* 1. TOP: Packaging Name */}
                                                                    <div className="flex items-center gap-0.5 w-full leading-tight">
                                                                        {isHighestBulk ? (
                                                                            <IconBox className="w-2.5 h-2.5 text-[#1E40AF] shrink-0" />
                                                                        ) : isMiddleTier ? (
                                                                            <IconPackage className="w-2.5 h-2.5 text-[#1E40AF] shrink-0" />
                                                                        ) : (
                                                                            <IconTag className="w-2.5 h-2.5 text-blue-600 shrink-0" />
                                                                        )}
                                                                        <span className="text-[9px] font-bold text-gray-900 truncate tracking-tight">{pack.packaging_name}</span>
                                                                    </div>

                                                                    {/* 2. PRICE: Dedicated Row */}
                                                                    <div className="mt-0.5 mb-0.5 w-full">
                                                                        <span className="text-[9.5px] font-black text-emerald-700 font-mono tracking-tight block">
                                                                            Rs.{Number(packPrice || 0).toLocaleString()}
                                                                        </span>
                                                                    </div>

                                                                    {/* 3. UNITS: Dedicated Line - completely visible, never truncated */}
                                                                    <div className="text-[7.5px] font-semibold text-gray-500 my-0.5 w-full whitespace-nowrap">
                                                                        {factor > 1 ? `${factor} ${product.unit_symbol || product.unit_name || 'pcs'}` : `1 ${product.unit_symbol || product.unit_name || 'pcs'}`}
                                                                    </div>

                                                                    {/* 4. ADD BUTTON: Full Width Clean Button */}
                                                                    <div className="w-full mt-0.5">
                                                                        <span className="w-full text-center font-bold text-white bg-[#10B981] group-hover/btn:bg-[#059669] py-0.5 rounded text-[7.5px] flex items-center justify-center gap-0.5 shadow-2xs transition-colors">
                                                                            <IconPlus className="w-2 h-2 inline" strokeWidth={3} /> Add
                                                                        </span>
                                                                    </div>
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                        {products.length < productsTotal && (
                            <div className="mt-3 mb-2 flex flex-col items-center gap-1">
                                <button
                                    type="button"
                                    disabled={productsLoading}
                                    onClick={() => fetchProducts({ page: productsPage + 1, append: true })}
                                    className="px-4 py-1.5 rounded-xl bg-white hover:bg-blue-50 text-[#0B3B7B] border border-blue-200 font-bold text-xs shadow-2xs transition-all cursor-pointer disabled:opacity-50"
                                >
                                    {productsLoading
                                        ? 'Loading more products...'
                                        : `Load More Products (${products.length.toLocaleString()} of ${productsTotal.toLocaleString()})`}
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                {/* RIGHT COLUMN: Wholesale Cart */}
                <div
                    className={`w-full lg:w-[370px] xl:w-[410px] max-w-full bg-white rounded-2xl border-2 border-gray-300 shadow-md flex flex-col min-h-0 h-[calc(100vh-10rem)] lg:h-full overflow-hidden shrink-0 ${mobileTab === 'cart' ? 'flex' : 'hidden lg:flex'
                        }`}
                >
                    {/* Admin Edit Mode Alert Banner */}
                    {cart.editingSaleId && (
                        <div className="bg-amber-500 text-white px-3.5 py-2 flex items-center justify-between text-xs font-bold shadow-inner shrink-0">
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-white animate-pulse"></span>
                                <span>Editing: <span className="font-mono bg-amber-600/70 px-1.5 py-0.5 rounded">{cart.editingInvoiceNo}</span> (Admin Mode)</span>
                            </div>
                            <button
                                type="button"
                                onClick={() => dispatch(clearCart())}
                                className="text-[10px] bg-black/40 hover:bg-black/60 text-white font-bold px-2 py-0.5 rounded transition-all cursor-pointer"
                            >
                                Cancel
                            </button>
                        </div>
                    )}

                    {/* Header: Wholesale Sale Cart Banner (Solid Navy) */}
                    <div className="shrink-0 px-3 py-2 bg-[#0B3B7B] text-white flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                            <div className="w-4 h-4 rounded-md bg-white/20 flex items-center justify-center text-white shadow-xs">
                                <IconPOS className="w-3 h-3 text-white" />
                            </div>
                            <div>
                                <h2 className="font-bold text-white text-[11px] leading-tight">Wholesale Sale Cart</h2>
                            </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={handleToggleAutoScaleDiscount}
                                className={`text-[9px] font-bold px-2 py-0.5 rounded-md transition-all cursor-pointer border ${isAutoScaleDiscount
                                    ? 'bg-emerald-500/25 text-emerald-100 border-emerald-300/40 hover:bg-emerald-500/40'
                                    : 'bg-white/10 text-gray-200 border-white/20 hover:bg-white/20'
                                    }`}
                                title="Auto-Scale Item Rs Discount with Quantity (ON/OFF)"
                            >
                                Disc × Qty: {isAutoScaleDiscount ? 'ON' : 'OFF'}
                            </button>
                            {/* Mobile Back to Catalog Button */}
                            <button
                                type="button"
                                onClick={() => setMobileTab('catalog')}
                                className="lg:hidden text-[9px] font-bold text-gray-800 bg-white hover:bg-gray-100 px-2 py-0.5 rounded-md flex items-center gap-1 cursor-pointer shadow-2xs"
                            >
                                <span>← Add Items</span>
                            </button>
                            {cart.items.length > 0 && (
                                <button
                                    onClick={() => {
                                        dispatch(clearCart());
                                        setPartyType('walkin');
                                        setWalkinName('Walk-in Customer');
                                        setWalkinPhone('');
                                        setCustomerSpecialPrices([]);
                                    }}
                                    className="text-[9px] font-semibold text-rose-100 hover:text-white bg-rose-500/40 hover:bg-rose-500/60 px-2 py-0.5 rounded-md transition-colors cursor-pointer"
                                >
                                    Clear Cart ({cart.items.length})
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Party Selection Section (Customer / Walk-in) */}
                    <div className="shrink-0 p-2 sm:p-2.5 border-b border-gray-200 bg-white space-y-1.5">
                        {/* Party Switcher Tabs: Wholesale Customer vs Walk-in Cash */}
                        <div className="grid grid-cols-2 gap-1.5 text-[11px] font-semibold">
                            <button
                                type="button"
                                onClick={() => {
                                    setPartyType('customer');
                                    if (!selectedCustomer) {
                                        setCustomerDropdownOpen(true);
                                        setTimeout(() => customerInputRef.current?.focus(), 50);
                                    }
                                }}
                                className={`py-1.5 px-2 rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer text-[11px] font-bold ${partyType === 'customer'
                                    ? 'bg-[#0B3B7B] text-white shadow-xs'
                                    : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
                                    }`}
                            >
                                <IconCustomers className="w-3 h-3" />
                                <span>Wholesale Customer</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setPartyType('walkin');
                                    handleSelectCustomer(null);
                                    setCustomerDropdownOpen(false);
                                }}
                                className={`py-1.5 px-2 rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer text-[11px] font-bold ${partyType === 'walkin'
                                    ? 'bg-[#0B3B7B] text-white shadow-xs'
                                    : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
                                    }`}
                            >
                                <IconPOS className="w-3 h-3" />
                                <span>Walk-in Customer</span>
                            </button>
                        </div>

                        {/* Customer Selection View (Searchable Combobox / Picker) */}
                        {partyType === 'customer' && (
                            <div className="space-y-1.5 relative" ref={customerDropdownRef}>
                                {/* 1. When a Customer IS Selected */}
                                {selectedCustomer ? (
                                    <div className="bg-white rounded-xl border border-blue-200 p-2 shadow-2xs space-y-1.5 transition-all">
                                        <div className="flex items-center justify-between gap-1.5">
                                            <div className="min-w-0 flex items-center gap-1.5">
                                                <div className="w-6 h-6 rounded-lg bg-blue-50 border border-blue-200 text-[#0B3B7B] flex items-center justify-center shrink-0">
                                                    <IconCustomers className="w-3.5 h-3.5" />
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="font-extrabold text-xs text-gray-900 truncate leading-tight">
                                                        {selectedCustomer.name}
                                                    </div>
                                                    {selectedCustomer.business_name && (
                                                        <div className="text-[10px] font-semibold text-blue-700 truncate leading-none">
                                                            {selectedCustomer.business_name}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-1 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setCustomerDropdownOpen(!customerDropdownOpen);
                                                        setCustomerSearchQuery('');
                                                        setTimeout(() => customerInputRef.current?.focus(), 50);
                                                    }}
                                                    className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-[#0B3B7B] border border-blue-200 rounded-lg text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1"
                                                    title="Search or switch customer"
                                                >
                                                    <IconSearch className="w-2.5 h-2.5" />
                                                    <span>Change</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        handleSelectCustomer(null);
                                                        setCustomerSearchQuery('');
                                                        setCustomerDropdownOpen(false);
                                                    }}
                                                    className="p-1 hover:bg-rose-50 text-gray-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                                                    title="Remove customer"
                                                >
                                                    <IconClose className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        </div>

                                        {/* Balance & Phone Info Strip */}
                                        <div className="flex items-center justify-between text-[10.5px] bg-slate-50/80 px-2 py-1 rounded-lg border border-slate-200/60 font-mono">
                                            <div>
                                                <span className="text-gray-500 font-sans text-[9px] uppercase font-bold tracking-wider mr-1">
                                                    {currentDue < 0 ? 'Advance' : 'Due Balance'}:
                                                </span>
                                                <span className={`font-black ${currentDue < 0
                                                    ? 'text-emerald-700'
                                                    : (currentDue > 0 ? 'text-rose-600' : 'text-gray-800')
                                                    }`}>
                                                    {currentDue < 0
                                                        ? `Rs. ${Math.abs(currentDue).toLocaleString()} (Adv)`
                                                        : `Rs. ${currentDue.toLocaleString()}`}
                                                </span>
                                            </div>
                                            {selectedCustomer.phone && (
                                                <div className="text-gray-600 font-semibold text-[10px]">
                                                    📞 {selectedCustomer.phone}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ) : (
                                    /* 2. When NO Customer is Selected: Search Trigger Button */
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCustomerDropdownOpen(!customerDropdownOpen);
                                            setTimeout(() => customerInputRef.current?.focus(), 50);
                                        }}
                                        className="w-full flex items-center justify-between px-3 py-2 bg-white border border-gray-300 hover:border-[#0B3B7B] rounded-xl text-left shadow-xs transition-all group cursor-pointer"
                                    >
                                        <div className="flex items-center gap-2 text-gray-500 group-hover:text-gray-700">
                                            <IconSearch className="w-3.5 h-3.5 text-gray-400 group-hover:text-[#0B3B7B]" />
                                            <span className="text-xs font-semibold text-gray-600">Search or select wholesale customer...</span>
                                        </div>
                                        <span className="text-[10px] font-bold text-[#0B3B7B] bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                                            {customers.length} Available
                                        </span>
                                    </button>
                                )}

                                {/* Dropdown Menu */}
                                {customerDropdownOpen && (
                                    <div className="absolute left-0 right-0 top-full mt-1 bg-white rounded-xl shadow-xl border border-gray-200 z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-100">
                                        {/* Search Input Bar */}
                                        <div className="p-2 bg-slate-50 border-b border-gray-200 flex items-center gap-1.5">
                                            <IconSearch className="w-3.5 h-3.5 text-gray-400 shrink-0 ml-1" />
                                            <input
                                                ref={customerInputRef}
                                                type="text"
                                                value={customerSearchQuery}
                                                onChange={(e) => setCustomerSearchQuery(e.target.value)}
                                                placeholder="Type customer name, shop, phone..."
                                                className="w-full bg-white border border-gray-200 focus:border-[#0B3B7B] focus:ring-1 focus:ring-[#0B3B7B] rounded-lg px-2.5 py-1 text-xs text-gray-900 placeholder:text-gray-400 outline-none font-medium"
                                                autoFocus
                                            />
                                            {customerSearchQuery && (
                                                <button
                                                    type="button"
                                                    onClick={() => setCustomerSearchQuery('')}
                                                    className="text-gray-400 hover:text-gray-600 p-1 shrink-0"
                                                >
                                                    <IconClose className="w-3 h-3" />
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => setCustomerDropdownOpen(false)}
                                                className="px-2 py-0.5 text-[10px] font-bold text-gray-500 hover:text-gray-800 rounded hover:bg-gray-200/60"
                                            >
                                                Done
                                            </button>
                                        </div>

                                        {/* Customer List Scroll Container */}
                                        <div className="max-h-56 overflow-y-auto divide-y divide-gray-100 custom-scrollbar">
                                            {filteredCustomers.length > 0 ? (
                                                filteredCustomers.map((c, idx) => {
                                                    const bal = parseFloat(c.balance || 0);
                                                    const isSelected = selectedCustomer?.id === c.id;
                                                    return (
                                                        <div
                                                            key={`cust-opt-${c.id ?? idx}`}
                                                            onClick={() => {
                                                                handleSelectCustomer(c);
                                                                setCustomerDropdownOpen(false);
                                                                setCustomerSearchQuery('');
                                                            }}
                                                            className={`px-3 py-2 flex items-center justify-between cursor-pointer transition-colors ${isSelected
                                                                ? 'bg-blue-50/80 font-bold'
                                                                : 'hover:bg-slate-50'
                                                                }`}
                                                        >
                                                            <div className="min-w-0 pr-2">
                                                                <div className="flex items-center gap-1.5">
                                                                    <span className="font-bold text-xs text-gray-900 truncate">
                                                                        {c.business_name}
                                                                    </span>
                                                                    {c.business_name && (
                                                                        <span className="text-[10px] font-medium text-gray-500 truncate">
                                                                            • {c.name}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="flex items-center gap-2 text-[10px] text-gray-400 mt-0.5">
                                                                    {c.phone && <span> {c.phone}</span>}
                                                                    {c.address && <span className="truncate max-w-[140px]"> {c.address}</span>}
                                                                </div>
                                                            </div>

                                                            <div className="text-right shrink-0">
                                                                <div className={`text-[10.5px] font-mono font-bold ${bal > 0
                                                                    ? 'text-rose-600'
                                                                    : (bal < 0 ? 'text-emerald-600' : 'text-gray-500')
                                                                    }`}>
                                                                    {bal > 0 ? `Due Rs. ${bal.toLocaleString()}` : (bal < 0 ? `Adv Rs. ${Math.abs(bal).toLocaleString()}` : 'Rs. 0')}
                                                                </div>
                                                                {isSelected && (
                                                                    <span className="text-[9px] text-[#0B3B7B] font-bold">Selected ✓</span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })
                                            ) : (
                                                <div className="p-4 text-center text-xs text-gray-400">
                                                    No customer matching &quot;{customerSearchQuery}&quot;
                                                </div>
                                            )}
                                        </div>

                                        {/* Dropdown Footer */}
                                        <div className="px-3 py-1.5 bg-gray-50 border-t border-gray-100 flex items-center justify-between text-[10px] text-gray-500">
                                            <span>Showing {filteredCustomers.length} of {customers.length}</span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    handleSelectCustomer(null);
                                                    setPartyType('walkin');
                                                    setCustomerDropdownOpen(false);
                                                }}
                                                className="text-[#0B3B7B] font-bold hover:underline cursor-pointer"
                                            >
                                                Switch to Walk-in
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {!selectedCustomer && !customerDropdownOpen && (
                                    <div className="text-[9.5px] text-blue-900 bg-blue-50 px-2 py-1 rounded-md border border-blue-200 font-medium flex items-center justify-between">
                                        <span>Please choose a customer from the picker above.</span>
                                        <button
                                            type="button"
                                            onClick={() => setPartyType('walkin')}
                                            className="underline font-bold text-[#0B3B7B] hover:text-blue-900 cursor-pointer ml-1"
                                        >
                                            Use Walk-in
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Walk-in Customer View */}
                        {partyType === 'walkin' && (
                            <div className="space-y-1">
                                <div className="grid grid-cols-2 gap-1.5">
                                    <input
                                        type="text"
                                        placeholder="Walk-in Customer"
                                        value={walkinName}
                                        onChange={(e) => setWalkinName(e.target.value)}
                                        className="w-full min-w-0 px-2 py-1 rounded-lg border border-gray-200 text-[11px] font-semibold bg-white focus:outline-none focus:border-[#0B3B7B]"
                                    />
                                    <input
                                        type="text"
                                        placeholder="Mobile # (optional)"
                                        value={walkinPhone}
                                        onChange={(e) => setWalkinPhone(e.target.value)}
                                        className="w-full min-w-0 px-2 py-1 rounded-lg border border-gray-200 text-[11px] font-semibold bg-white focus:outline-none focus:border-[#0B3B7B]"
                                    />
                                </div>
                                {remainingBalance > 0 ? (
                                    <div className="text-[9.5px] text-amber-900 bg-amber-50 px-2 py-1 rounded-lg border border-amber-200 font-semibold flex items-center justify-between">
                                        <span className="flex items-center gap-1 font-bold">
                                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                                            Credit Due: Rs. {remainingBalance.toLocaleString()}
                                        </span>
                                        <span className="text-amber-700 font-medium text-[9px]">Auto-creates ledger</span>
                                    </div>
                                ) : (
                                    <div className="text-[9.5px] text-emerald-800 bg-[#DCFCE7] px-2 py-0.5 rounded-lg border border-[#BBF7D0] font-semibold flex items-center justify-between">
                                        <span>Direct Cash Sale</span>
                                        <span>No ledger required</span>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Cart Items List - Ultra Compact & Fully Responsive Item Cards */}
                    <div ref={cartItemsContainerRef} className="flex-1 p-1.5 sm:p-2 overflow-y-auto overflow-x-hidden space-y-1.5 min-h-0 bg-gray-50/40 custom-scrollbar scroll-smooth w-full">
                        {cart.items.length === 0 ? (
                            <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center p-4 space-y-2">
                                <div className="w-12 h-12 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center text-[#1E40AF] shadow-xs">
                                    <IconPOS className="w-6 h-6 text-[#1E40AF]" />
                                </div>
                                <div>
                                    <div className="font-bold text-gray-800 text-xs sm:text-sm">Sale Cart is Empty</div>
                                    <p className="text-[11px] text-gray-500 mt-1 max-w-[200px] mx-auto">Click any product from the catalog on the left to add items to bill.</p>
                                </div>
                            </div>
                        ) : (
                            cart.items.map((item, idx) => {
                                const discType = item.discount_type || 'direct';
                                const discValue = item.discount_value !== undefined ? item.discount_value : (item.discount || 0);

                                return (
                                    <div key={idx} className="bg-white rounded-lg p-1.5 px-2 border border-gray-200 hover:border-blue-300 shadow-2xs space-y-1 transition-all w-full overflow-hidden">
                                        {/* Line 1: Item Header & Line Total */}
                                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                                            <div className="min-w-0 flex-1 flex items-baseline gap-1">
                                                <span className="font-bold text-gray-900 text-[11px] truncate leading-tight" title={item.product_name}>
                                                    {item.product_name}
                                                </span>
                                                {item.variant_name && item.variant_name !== 'Standard' && (
                                                    <span className="text-[9px] text-gray-500 truncate shrink-0">
                                                        ({item.variant_name})
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                                <span className="font-black text-[11px] text-emerald-700 font-mono whitespace-nowrap">
                                                    Rs. {item.total.toLocaleString()}
                                                </span>
                                                <button
                                                    onClick={() => dispatch(removeItem(idx))}
                                                    className="text-gray-400 hover:text-rose-600 p-0.5 rounded hover:bg-rose-50 cursor-pointer transition-colors"
                                                    title="Remove item"
                                                >
                                                    <IconClose className="w-3 h-3" />
                                                </button>
                                            </div>
                                        </div>

                                        {/* Line 2: Compact Inline Controls (Packaging, Qty, Rate, Discount) */}
                                        <div className="flex flex-wrap items-center justify-between gap-1 min-w-0 pt-1 border-t border-gray-100 text-[10px]">
                                            {/* Packaging Selector */}
                                            <div className="shrink-0">
                                                {(() => {
                                                    const prod = products.find(p => p.variant_id === item.variant_id);
                                                    const packList = (item.packagings && item.packagings.length > 0)
                                                        ? item.packagings
                                                        : (prod?.packagings || []);
                                                    const factor = parseFloat(item.conversion_factor) || 1;
                                                    const maxFactor = packList.length > 0 ? Math.max(...packList.map(p => parseFloat(p.conversion_factor) || 1)) : 1;
                                                    const isHighest = factor > 1 && factor === maxFactor;
                                                    const isMiddle = factor > 1 && factor < maxFactor;

                                                    const tierIcon = isHighest ? (
                                                        <IconBox className="w-3 h-3 text-[#1E40AF] shrink-0" />
                                                    ) : isMiddle ? (
                                                        <IconPackage className="w-3 h-3 text-[#1E40AF] shrink-0" />
                                                    ) : (
                                                        <IconTag className="w-3 h-3 text-blue-600 shrink-0" />
                                                    );

                                                    return (
                                                        <div className="flex items-center gap-0.5">
                                                            {tierIcon}
                                                            {packList.length > 1 ? (
                                                                <select
                                                                    value={item.packaging_type_id}
                                                                    onChange={(e) => handlePackagingChange(idx, e.target.value)}
                                                                    className="text-[9px] bg-gray-50 border border-gray-300 rounded px-1 py-0 h-5 font-bold text-[#0B3B7B] focus:outline-none focus:border-[#0B3B7B] cursor-pointer max-w-[85px] truncate"
                                                                >
                                                                    {packList.map((pk, pIdx) => (
                                                                        <option key={`pos-pk-${idx}-${pk.packaging_type_id || pk.id || pIdx}-${pIdx}`} value={pk.packaging_type_id || pk.id}>
                                                                            {pk.packaging_name} ({pk.conversion_factor})
                                                                        </option>
                                                                    ))}
                                                                </select>
                                                            ) : (
                                                                <span className="text-[9px] font-bold text-gray-700 bg-gray-100 px-1.5 py-0 h-5 rounded flex items-center truncate max-w-[80px]">
                                                                    {item.packaging_name || 'Unit'}
                                                                </span>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                            </div>

                                            {/* Qty Stepper */}
                                            <div className="flex items-center border border-gray-300 rounded bg-white overflow-hidden shrink-0 shadow-2xs h-5">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const currentQty = parseFloat(item.quantity) || 0;
                                                        const newQty = Math.round((currentQty - 1) * 1000) / 1000;
                                                        if (newQty <= 0) {
                                                            dispatch(removeItem(idx));
                                                        } else {
                                                            dispatch(updateItemQty({ index: idx, quantity: newQty, autoScale: isAutoScaleDiscount }));
                                                        }
                                                    }}
                                                    className="w-4 h-full flex items-center justify-center text-[10px] font-black hover:bg-rose-50 hover:text-rose-600 text-gray-700 cursor-pointer transition-colors"
                                                    title={parseFloat(item.quantity) <= 1 ? "Remove item from cart" : "Decrease quantity (-1)"}
                                                >
                                                    -
                                                </button>
                                                <input
                                                    type="number"
                                                    step="any"
                                                    min="0"
                                                    value={item.quantity ?? ''}
                                                    onChange={(e) => dispatch(updateItemQty({ index: idx, quantity: e.target.value, autoScale: isAutoScaleDiscount }))}
                                                    onBlur={(e) => {
                                                        const val = parseFloat(e.target.value);
                                                        if (isNaN(val) || val <= 0) {
                                                            dispatch(removeItem(idx));
                                                        } else {
                                                            if (isPreventZeroStockSales) {
                                                                const prod = products.find(p => p.variant_id === item.variant_id);
                                                                const currentStock = prod ? (parseFloat(prod.current_stock) || 0) : 0;
                                                                const factor = parseFloat(item.conversion_factor) || 1;
                                                                const otherUnits = (cart.items || [])
                                                                    .filter((_, i) => i !== idx && _.variant_id === item.variant_id)
                                                                    .reduce((sum, it) => sum + ((parseFloat(it.quantity) || 0) * (parseFloat(it.conversion_factor) || 1)), 0);
                                                                if ((val * factor) + otherUnits > currentStock) {
                                                                    showAlert('Stock Exceeded', `Requested quantity exceeds available stock (${currentStock} units). Quantity adjusted.`, 'warning');
                                                                    const maxAllowedQty = Math.max(0, Math.floor(((currentStock - otherUnits) / factor) * 1000) / 1000);
                                                                    if (maxAllowedQty <= 0) {
                                                                        dispatch(removeItem(idx));
                                                                    } else {
                                                                        dispatch(updateItemQty({ index: idx, quantity: maxAllowedQty, autoScale: isAutoScaleDiscount }));
                                                                    }
                                                                    return;
                                                                }
                                                            }
                                                            dispatch(updateItemQty({ index: idx, quantity: val, autoScale: isAutoScaleDiscount }));
                                                        }
                                                    }}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') {
                                                            e.target.blur();
                                                        }
                                                    }}
                                                    className="w-8 text-center text-[10px] font-black font-mono focus:outline-none focus:bg-blue-50/50 h-full p-0"
                                                    title="Enter quantity (e.g. 1, 0.5, 2)"
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const currentQty = parseFloat(item.quantity) || 0;
                                                        const newQty = Math.round((currentQty + 1) * 1000) / 1000;
                                                        if (isPreventZeroStockSales) {
                                                            const prod = products.find(p => p.variant_id === item.variant_id);
                                                            const currentStock = prod ? (parseFloat(prod.current_stock) || 0) : 0;
                                                            const factor = parseFloat(item.conversion_factor) || 1;
                                                            const otherUnits = (cart.items || [])
                                                                .filter((_, i) => i !== idx && _.variant_id === item.variant_id)
                                                                .reduce((sum, it) => sum + ((parseFloat(it.quantity) || 0) * (parseFloat(it.conversion_factor) || 1)), 0);
                                                            if ((newQty * factor) + otherUnits > currentStock) {
                                                                showAlert('Stock Exceeded', `Cannot increase quantity. Product "${item.product_name}" only has ${currentStock} units in stock.`, 'warning');
                                                                return;
                                                            }
                                                        }
                                                        dispatch(updateItemQty({ index: idx, quantity: newQty, autoScale: isAutoScaleDiscount }));
                                                    }}
                                                    className="w-4 h-full flex items-center justify-center text-[10px] font-black hover:bg-gray-100 text-gray-700 cursor-pointer transition-colors"
                                                    title="Increase quantity (+1)"
                                                >
                                                    +
                                                </button>
                                            </div>

                                            {/* Rate Input */}
                                            <div className="flex items-center gap-0.5 shrink-0">
                                                <span className="text-[9px] text-gray-400 font-bold">@</span>
                                                <input
                                                    type="number"
                                                    value={item.price}
                                                    onChange={(e) => dispatch(updateItemPrice({ index: idx, price: e.target.value }))}
                                                    className="w-13 text-right text-[10px] font-mono font-bold border-b border-gray-300 focus:outline-none focus:border-[#0B3B7B] bg-transparent h-5 py-0"
                                                    title="Unit Selling Price"
                                                />
                                            </div>

                                            {/* Item Discount Toggle & Input */}
                                            <div className="flex items-center gap-0.5 shrink-0">
                                                <div className="inline-flex rounded border border-gray-300 overflow-hidden text-[9px] font-bold h-5">
                                                    <button
                                                        type="button"
                                                        onClick={() => dispatch(updateItemDiscount({ index: idx, discount_type: 'direct' }))}
                                                        className={`px-1 py-0 leading-none transition-all cursor-pointer ${discType === 'direct' ? 'bg-[#0B3B7B] text-white' : 'bg-gray-50 text-gray-600 hover:bg-gray-100'}`}
                                                    >
                                                        Rs
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => dispatch(updateItemDiscount({ index: idx, discount_type: 'percent' }))}
                                                        className={`px-1 py-0 leading-none transition-all cursor-pointer ${discType === 'percent' ? 'bg-[#0B3B7B] text-white' : 'bg-gray-50 text-gray-600 hover:bg-gray-100'}`}
                                                    >
                                                        %
                                                    </button>
                                                </div>
                                                <input
                                                    type="number"
                                                    placeholder="0"
                                                    value={discValue || ''}
                                                    onChange={(e) => dispatch(updateItemDiscount({ index: idx, discount_value: e.target.value }))}
                                                    className={`w-10 text-right text-[10px] border rounded px-1 py-0 h-5 bg-white font-mono font-bold focus:outline-none ${item.discount_capped
                                                        ? 'border-amber-500 text-amber-800 bg-amber-50 focus:border-amber-600'
                                                        : 'border-gray-200 focus:border-[#0B3B7B]'
                                                        }`}
                                                    title={item.cost_price > 0
                                                        ? `Max discount: Rs. ${Math.max(0, ((parseFloat(item.price) || 0) - item.cost_price) * (parseFloat(item.quantity) || 0)).toFixed(0)} (Cost: Rs. ${item.cost_price})`
                                                        : 'Item Discount'}
                                                />
                                            </div>
                                        </div>
                                        {item.discount_capped && item.cost_price > 0 && (
                                            <div className="text-[9px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 flex items-center justify-between">
                                                <span>Max discount limit reached (Cost: Rs. {item.cost_price})</span>
                                                <span>No Loss</span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                        <div ref={cartEndRef} className="h-0 w-0" />
                    </div>

                    {/* Fixed Bottom: Totals & Checkout Trigger */}
                    <div className="shrink-0 p-2 sm:p-2.5 border-t border-gray-200 bg-white space-y-1.5 shadow-md">
                        <div className="space-y-1 text-[11px] font-semibold">
                            <div className="flex justify-between items-center text-gray-600">
                                <span>Gross Amount:</span>
                                <span className="font-black text-gray-900 font-mono text-xs">Rs. {grossAmount.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between items-center text-gray-600">
                                <span>Total Item Discounts:</span>
                                <span className="font-black text-rose-600 font-mono text-xs">- Rs. {totalItemDiscount.toLocaleString()}</span>
                            </div>
                            {cart.special_discount > 0 && (
                                <div className="flex justify-between items-center text-gray-600">
                                    <span>Bill Discount:</span>
                                    <span className="font-black text-rose-600 font-mono text-xs">- Rs. {Number(cart.special_discount).toLocaleString()}</span>
                                </div>
                            )}
                            {cart.additional_charges > 0 && (
                                <div className="flex justify-between items-center text-gray-600">
                                    <span>Add Charges:</span>
                                    <span className="font-black text-blue-600 font-mono text-xs">+ Rs. {Number(cart.additional_charges).toLocaleString()}</span>
                                </div>
                            )}

                            {/* Net Value Highlight Box */}
                            <div className="bg-[#FEF9C3] border border-[#FDE047] text-[#854D0E] p-1.5 sm:p-2 rounded-lg font-bold flex items-center justify-between shadow-2xs">
                                <span className="text-[11px] sm:text-xs font-black">
                                    Net Value:
                                </span>
                                <span className="font-mono text-sm sm:text-base font-black text-[#854D0E]">
                                    Rs. {netAmount.toLocaleString()}
                                </span>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={handleOpenPaymentModal}
                            disabled={cart.items.length === 0}
                            className="w-full py-2.5 rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white font-black text-xs sm:text-sm shadow-md hover:shadow-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                            <IconPOS className="w-3.5 h-3.5 text-white" />
                            <span>
                                {cart.editingSaleId
                                    ? `Update Sale (Rs. ${netAmount.toLocaleString()})`
                                    : `Proceed to Checkout (Rs. ${netAmount.toLocaleString()})`}
                            </span>
                        </button>
                    </div>
                </div>
            </div>

            {/* MOBILE FLOATING CART BAR (Shown when in catalog with items in cart on < lg) */}
            {mobileTab === 'catalog' && cart.items.length > 0 && (
                <div className="fixed bottom-3 left-3 right-3 lg:hidden z-30 animate-in slide-in-from-bottom duration-200">
                    <div
                        onClick={() => setMobileTab('cart')}
                        className="bg-black text-white p-3 rounded-2xl shadow-2xl flex items-center justify-between border border-gray-800 cursor-pointer active:scale-[0.99] transition-transform"
                    >
                        <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-xl bg-emerald-500 text-white flex items-center justify-center font-black text-xs shadow-xs">
                                {cart.items.length}
                            </div>
                            <div>
                                <div className="text-[11px] font-medium text-gray-300">
                                    {cart.items.length} {cart.items.length === 1 ? 'item' : 'items'} in Cart
                                </div>
                                <div className="text-sm font-black font-mono text-white">
                                    Rs. {netAmount.toLocaleString()}
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 font-extrabold text-xs text-white shadow-xs">
                            <span>View Cart &amp; Pay</span>
                            <IconArrowRight className="w-3.5 h-3.5" />
                        </div>
                    </div>
                </div>
            )}

            {/* PAYMENT MODAL (Tabs for Settlement & Receipt Preview + Cash Received Tender) */}
            {paymentModalOpen && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 overflow-y-auto">
                    <div className={`bg-white rounded-2xl ${paymentTab === 'receipt' ? 'max-w-4xl xl:max-w-5xl' : 'max-w-md'} w-full p-4 space-y-2.5 shadow-2xl border border-gray-200 my-4 transition-all`}>
                        {/* Modal Header */}
                        <div className="flex justify-between items-center border-b border-gray-100 pb-2">
                            <div>
                                {paymentTab === 'receipt' ? (
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <h3 className="font-extrabold text-gray-900 text-sm">Wholesale Bill Preview</h3>
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border shadow-2xs ${remainingBalance <= 0
                                                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                                : (parseFloat(cashReceived) > 0 || (cart.amount_paid !== undefined && cart.amount_paid > 0))
                                                    ? 'bg-amber-100 text-amber-800 border-amber-300'
                                                    : 'bg-rose-100 text-rose-800 border-rose-300'
                                                }`}>
                                                {remainingBalance <= 0 ? 'PAID' : ((parseFloat(cashReceived) > 0 || (cart.amount_paid !== undefined && cart.amount_paid > 0)) ? 'PARTIAL' : 'PENDING')}
                                            </span>
                                        </div>
                                        <div className="text-[10px] text-gray-500 font-medium">
                                            Invoice: <span className="font-bold text-gray-800 font-mono">{cart.editingInvoiceNo || 'PREVIEW'}</span> • Party: <span className="font-bold text-gray-800">{partyType === 'customer' ? (selectedCustomer?.name || 'Wholesale Customer') : partyType === 'supplier' ? (selectedSupplier?.name || 'Supplier') : (walkinName || 'Walk-in Customer')}</span>
                                        </div>
                                    </div>
                                ) : (
                                    <div>
                                        <h3 className="font-bold text-gray-900 text-sm">Wholesale Payment</h3>
                                        <div className="text-[10px] text-gray-500 font-medium">
                                            Party: <span className="font-bold text-gray-800">{partyType === 'customer' ? (selectedCustomer?.name || 'Wholesale Customer') : partyType === 'supplier' ? (selectedSupplier?.name || 'Supplier') : (walkinName || 'Walk-in Customer')}</span>
                                        </div>
                                    </div>
                                )}
                            </div>
                            <button
                                onClick={() => setPaymentModalOpen(false)}
                                className="text-gray-400 hover:text-gray-600 p-1 rounded-md hover:bg-gray-100 transition-all cursor-pointer"
                            >
                                <IconClose className="w-3.5 h-3.5" />
                            </button>
                        </div>

                        {/* Top Navigation Tabs: Clean Horizontal */}
                        <div className="flex bg-gray-100 p-0.5 rounded-xl gap-1">
                            <button
                                type="button"
                                onClick={() => setPaymentTab('payment')}
                                style={paymentTab === 'payment' ? { backgroundColor: '#000000', color: '#ffffff' } : {}}
                                className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all flex items-center justify-center cursor-pointer ${paymentTab === 'payment'
                                    ? '!bg-black !text-white shadow-xs'
                                    : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                                    }`}
                            >
                                Payment & Settlement
                            </button>
                            <button
                                type="button"
                                onClick={() => setPaymentTab('receipt')}
                                style={paymentTab === 'receipt' ? { backgroundColor: '#000000', color: '#ffffff' } : {}}
                                className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all flex items-center justify-center cursor-pointer ${paymentTab === 'receipt'
                                    ? '!bg-black !text-white shadow-xs'
                                    : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                                    }`}
                            >
                                Wholesale Bill Preview ({cart.items.length})
                            </button>
                        </div>

                        {/* TAB 1: PAYMENT & SETTLEMENT */}
                        {paymentTab === 'payment' && (
                            <div className="space-y-2.5 text-xs">
                                {/* Financial Summary Card with Item & Bill Discounts */}
                                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 space-y-1.5">
                                    <div className="flex justify-between items-center">
                                        <div>
                                            <div className="text-[10px] text-gray-500 font-medium">Net Invoice Total</div>
                                            <div className="font-bold text-base text-[#0B3B7B] font-mono">Rs. {netAmount.toLocaleString()}</div>
                                        </div>
                                        <div className="text-right">
                                            <div className="text-[10px] text-gray-500 font-medium">{currentDue < 0 ? 'Advance Credit' : 'Current Balance'}</div>
                                            <div className={`font-bold text-xs font-mono ${currentDue < 0
                                                ? 'text-emerald-700'
                                                : (currentDue > 0 ? 'text-rose-600' : 'text-gray-800')
                                                }`}>
                                                {currentDue < 0
                                                    ? `Rs. ${Math.abs(currentDue).toLocaleString()} (Cr)`
                                                    : `Rs. ${currentDue.toLocaleString()}`}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Total Item Discounts (Calculated from Products) */}
                                    <div className="pt-1 border-t border-slate-200 flex items-center justify-between text-[11px]">
                                        <div className="flex items-center gap-1 text-gray-700">
                                            <span className="font-semibold">Total Item Discounts:</span>
                                            <span className="text-[9px] text-gray-400">(per product)</span>
                                        </div>
                                        <div className="font-bold text-rose-600 font-mono">
                                            - Rs. {totalItemDiscount.toLocaleString()}
                                        </div>
                                    </div>

                                    {/* Overall Bill Discount (Flat Discount on Invoice) */}
                                    <div className="pt-1 border-t border-slate-200 flex items-center justify-between gap-2">
                                        <div>
                                            <label className="text-[11px] font-bold text-gray-800 flex items-center gap-1">
                                                Bill Discount (Rs.) <span className="text-[10px] text-[#0B3B7B] font-normal">/ خصوصی رعایت</span>
                                            </label>
                                            <p className="text-[9px] text-gray-500 leading-none">Flat discount on overall invoice</p>
                                        </div>
                                        <div className="flex items-center gap-1">
                                            <span className="text-xs text-rose-600 font-bold font-mono">- Rs.</span>
                                            <input
                                                type="number"
                                                min="0"
                                                value={cart.special_discount || ''}
                                                onChange={(e) => {
                                                    const discVal = Math.max(0, parseFloat(e.target.value) || 0);
                                                    dispatch(setDiscountsAndCharges({ special_discount: discVal }));
                                                    const newNet = Math.max(0, grossAmount - totalItemDiscount - discVal + (cart.additional_charges || 0));
                                                    if (parseFloat(cashReceived) > 0) {
                                                        const capped = Math.min(newNet, parseFloat(cashReceived));
                                                        setCashReceived(capped.toString());
                                                        dispatch(setDiscountsAndCharges({ amount_paid: capped }));
                                                    } else {
                                                        setCashReceived('0');
                                                        dispatch(setDiscountsAndCharges({ amount_paid: 0 }));
                                                    }
                                                }}
                                                placeholder="0"
                                                className="w-24 py-1 px-2 rounded-lg border border-gray-300 bg-white font-mono font-bold text-xs text-right text-rose-600 focus:ring-1 focus:ring-[#0B3B7B] outline-none"
                                            />
                                        </div>
                                    </div>

                                    {/* Additional Charges (Delivery, Labor, Carriage, etc.) */}
                                    <div className="pt-1 border-t border-slate-200 flex items-center justify-between gap-2">
                                        <div>
                                            <label className="text-[11px] font-bold text-gray-800 flex items-center gap-1">
                                                Add Charges (Rs.) <span className="text-[10px] text-[#0B3B7B] font-normal">/ اضافی چارجز</span>
                                            </label>
                                            <p className="text-[9px] text-gray-500 leading-none">Delivery, carriage, freight or labor</p>
                                        </div>
                                        <div className="flex items-center gap-1">
                                            <span className="text-xs text-blue-600 font-bold font-mono">+ Rs.</span>
                                            <input
                                                type="number"
                                                min="0"
                                                value={cart.additional_charges || ''}
                                                onChange={(e) => {
                                                    const chargesVal = Math.max(0, parseFloat(e.target.value) || 0);
                                                    dispatch(setDiscountsAndCharges({ additional_charges: chargesVal }));
                                                    const newNet = Math.max(0, grossAmount - totalItemDiscount - (cart.special_discount || 0) + chargesVal);
                                                    if (parseFloat(cashReceived) > 0) {
                                                        const capped = Math.min(newNet, parseFloat(cashReceived));
                                                        setCashReceived(capped.toString());
                                                        dispatch(setDiscountsAndCharges({ amount_paid: capped }));
                                                    } else {
                                                        setCashReceived('0');
                                                        dispatch(setDiscountsAndCharges({ amount_paid: 0 }));
                                                    }
                                                }}
                                                placeholder="0"
                                                className="w-24 py-1 px-2 rounded-lg border border-gray-300 bg-white font-mono font-bold text-xs text-right text-blue-600 focus:ring-1 focus:ring-[#0B3B7B] outline-none"
                                            />
                                        </div>
                                    </div>
                                </div>

                                {/* Payment Method Tabs (Horizontal, Pure Clean Text) */}
                                <div>
                                    <label className="block text-[10px] font-bold text-gray-600 mb-1">Payment Method</label>
                                    <div
                                        className="flex flex-row items-center gap-1 p-0.5 bg-gray-100 rounded-lg overflow-x-auto no-scrollbar scroll-smooth"
                                        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                                    >
                                        {[
                                            { id: 'cash', label: 'Cash' },
                                            { id: 'bank', label: 'Bank Transfer' },
                                            { id: 'easypaisa', label: 'Easypaisa' },
                                            { id: 'jazzcash', label: 'JazzCash' },
                                            { id: 'cheque', label: 'Cheque' }
                                        ].map(pm => {
                                            const isSelected = (cart.payment_method || 'cash') === pm.id;
                                            return (
                                                <button
                                                    key={pm.id}
                                                    type="button"
                                                    onClick={() => dispatch(setDiscountsAndCharges({ payment_method: pm.id }))}
                                                    style={isSelected ? { backgroundColor: '#000000', color: '#ffffff' } : {}}
                                                    className={`flex-1 py-1 px-2 rounded-md text-[10px] font-bold transition-all text-center whitespace-nowrap cursor-pointer ${isSelected
                                                        ? '!bg-black !text-white shadow-xs'
                                                        : 'bg-transparent text-gray-600 hover:text-gray-900 hover:bg-white/70'
                                                        }`}
                                                >
                                                    {pm.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>

                                {/* CASH / AMOUNT RECEIVED NOW INPUT (WITH QUICK CHIPS & CHANGE CALCULATION) */}
                                <div className="p-2.5 bg-gray-50 border border-gray-200 rounded-xl space-y-1.5">
                                    <div className="flex justify-between items-center">
                                        <label className="text-[11px] font-bold text-gray-900">
                                            {cart.payment_method === 'cash' ? (
                                                <>Cash Received Now (Rs.) <span className="text-gray-400 font-normal">/ نوٹ موصول</span></>
                                            ) : (
                                                `Amount Received (${cart.payment_method?.toUpperCase() || 'ONLINE'}) (Rs.)`
                                            )}
                                        </label>
                                        <span className="text-[10px] text-gray-500 font-medium">Customer tendered</span>
                                    </div>
                                    <input
                                        type="number"
                                        value={cashReceived}
                                        onChange={(e) => handleCashReceivedChange(e.target.value)}
                                        className="w-full py-1.5 px-2.5 rounded-lg border border-gray-300 font-bold text-sm text-emerald-800 bg-white focus:ring-1 focus:ring-black outline-none font-mono"
                                        placeholder="0"
                                    />

                                    {/* Quick Payment Status Buttons: Paid vs Partial vs Pending */}
                                    <div className="pt-1">
                                        {cart.editingSaleId && parseFloat(cart.originalAmountPaid || 0) > 0 && netAmount > parseFloat(cart.originalAmountPaid || 0) ? (
                                            <div className="grid grid-cols-3 gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => handleCashReceivedChange(netAmount.toString())}
                                                    className={`py-1.5 px-2 rounded-lg text-[10.5px] font-bold transition-all flex items-center justify-center gap-1 cursor-pointer border ${parseFloat(cashReceived) >= netAmount && netAmount > 0
                                                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 hover:border-emerald-500'
                                                        }`}
                                                >
                                                    <span>✓ Full Paid</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleCashReceivedChange(parseFloat(cart.originalAmountPaid || 0).toString())}
                                                    className={`py-1.5 px-2 rounded-lg text-[10.5px] font-bold transition-all flex items-center justify-center gap-1 cursor-pointer border ${parseFloat(cashReceived) === parseFloat(cart.originalAmountPaid || 0) && parseFloat(cashReceived) < netAmount
                                                        ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                                        : 'bg-white text-amber-900 border-amber-300 hover:bg-amber-50'
                                                        }`}
                                                    title={`Keep previously paid Rs. ${parseFloat(cart.originalAmountPaid || 0).toLocaleString()} and leave remaining Rs. ${(netAmount - parseFloat(cart.originalAmountPaid || 0)).toLocaleString()} as pending due`}
                                                >
                                                    <span>⏳ Partial (Rs. {parseFloat(cart.originalAmountPaid || 0).toLocaleString()})</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={minLockedPaid > 0}
                                                    onClick={() => handleCashReceivedChange(minLockedPaid > 0 ? minLockedPaid.toString() : '0')}
                                                    title={minLockedPaid > 0
                                                        ? `Rs. ${minLockedPaid.toLocaleString()} already collected via Wasooli voucher. Delete voucher in Payments page to reverse it.`
                                                        : 'Set bill to 0 Paid (All Due)'}
                                                    className={`py-1.5 px-2 rounded-lg text-[10.5px] font-bold transition-all flex items-center justify-center gap-1 border ${minLockedPaid > 0
                                                        ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                                        : (parseFloat(cashReceived) === 0 || cashReceived === '0' || !cashReceived
                                                            ? 'bg-rose-600 text-white border-rose-600 shadow-xs cursor-pointer'
                                                            : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 hover:border-rose-500 cursor-pointer')
                                                        }`}
                                                >
                                                    <span>❌ 0 Paid (All Due)</span>
                                                </button>
                                            </div>
                                        ) : (
                                            <div className="grid grid-cols-2 gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => handleCashReceivedChange(netAmount.toString())}
                                                    className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${parseFloat(cashReceived) >= netAmount && netAmount > 0
                                                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 hover:border-emerald-500'
                                                        }`}
                                                >
                                                    <span>✓ Paid (Rs. {netAmount.toLocaleString()})</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleCashReceivedChange('0')}
                                                    className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${parseFloat(cashReceived) === 0 || cashReceived === '0' || !cashReceived
                                                        ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 hover:border-rose-500'
                                                        }`}
                                                >
                                                    <span>⏳ Pending (Rs. 0)</span>
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    {/* Real-time Change / Return to Customer Card */}
                                    {parseFloat(cashReceived) > (cart.amount_paid !== undefined ? cart.amount_paid : netAmount) && (
                                        <div className="bg-emerald-50 border border-emerald-200 p-2 rounded-lg flex justify-between items-center text-emerald-900 mt-1">
                                            <div>
                                                <span className="font-bold text-[10px] uppercase tracking-wide">Change / Return (واپسی):</span>
                                                <p className="text-[9px] text-emerald-700">Return to customer</p>
                                            </div>
                                            <span className="font-bold text-sm font-mono text-emerald-700">
                                                Rs. {(parseFloat(cashReceived) - (cart.amount_paid !== undefined ? cart.amount_paid : netAmount)).toLocaleString()}
                                            </span>
                                        </div>
                                    )}
                                </div>

                                {/* Running Due & Balances */}
                                <div className="p-2 bg-gray-50 rounded-xl space-y-0.5 text-[11px]">
                                    <div className="flex justify-between font-bold text-gray-700">
                                        <span>Remaining Due Balance:</span>
                                        <span className={remainingBalance > 0 ? "text-rose-600 font-bold font-mono" : "text-emerald-600 font-bold font-mono"}>
                                            Rs. {remainingBalance.toLocaleString()}
                                        </span>
                                    </div>
                                    {partyType === 'customer' && selectedCustomer && (
                                        <div className="flex justify-between text-[10px] text-gray-500 pt-1 border-t border-gray-200">
                                            <span>New Running Balance:</span>
                                            <span className={`font-bold font-mono ${projectedNewBalance < 0
                                                ? 'text-emerald-700'
                                                : (projectedNewBalance > 0 ? 'text-rose-600' : 'text-gray-800')
                                                }`}>
                                                {projectedNewBalance < 0
                                                    ? `Rs. -${Math.abs(projectedNewBalance).toLocaleString()} (Advance)`
                                                    : `Rs. ${projectedNewBalance.toLocaleString()}`}
                                            </span>
                                        </div>
                                    )}
                                    {partyType === 'walkin' && remainingBalance > 0 && (
                                        <div className="flex items-center justify-between text-[10px] text-amber-900 bg-amber-50 px-2 py-1 rounded-lg border border-amber-200 mt-1">
                                            <span className="font-semibold">Auto-records in Customer Ledger:</span>
                                            <span className="font-bold text-amber-950">{walkinName || 'Walk-in'} {walkinPhone ? `(${walkinPhone})` : ''}</span>
                                        </div>
                                    )}
                                </div>

                                {/* Payment Action Buttons (Solid Black & Green) */}
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                    <button
                                        type="button"
                                        onClick={() => setPaymentModalOpen(false)}
                                        className="py-1.5 px-3 rounded-lg border border-gray-300 text-gray-700 font-bold text-[11px] hover:bg-gray-100 transition-all cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setPaymentTab('receipt')}
                                        className="py-1.5 px-2.5 rounded-lg border border-gray-300 text-gray-800 font-bold text-[11px] hover:bg-gray-100 transition-all cursor-pointer flex items-center gap-1"
                                    >
                                        <IconReceipt className="w-3 h-3" />
                                        <span>Preview Wholesale Bill</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handlePrintInvoice('a4')}
                                        className="py-1.5 px-2.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-900 font-bold text-[11px] transition-all cursor-pointer flex items-center gap-1 shadow-2xs"
                                        title="Print full A4 Wholesale Bill"
                                    >
                                        <IconPrinter className="w-3.5 h-3.5 text-gray-800" />
                                        <span>Print A4 Bill</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleCheckout(false)}
                                        disabled={loading}
                                        className="flex-1 py-2 px-3 rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white font-black text-xs shadow-md hover:shadow-lg active:scale-95 transition-all disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5"
                                    >
                                        <IconPOS className="w-4 h-4 text-white" />
                                        <span>{loading ? 'Processing...' : (cart.editingSaleId ? 'Update & Save Invoice' : 'Complete & Save Invoice')}</span>
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* TAB 2: LIVE WHOLESALE BILL PREVIEW (EXACT CLIENT LAYOUT) */}
                        {paymentTab === 'receipt' && (
                            <div className="space-y-3.5 text-xs">
                                <div
                                    id="printable-cart-receipt"
                                    className="bg-white p-5 border border-gray-300 rounded-xl space-y-3.5 text-gray-900 text-xs font-sans max-h-[72vh] overflow-y-auto"
                                >
                                    {/* Bill Header: Left Side (Shop Info) | Right Side (Invoice & Customer Details) */}
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-3 border-b border-gray-300">
                                        {/* LEFT SIDE: Shop Logo, Shop Name, Address, Phone, Gmail */}
                                        <div className="space-y-1.5 text-xs">
                                            <div className="flex items-center gap-2.5">
                                                {settings?.shop_logo ? (
                                                    <img
                                                        src={settings.shop_logo}
                                                        alt={settings.shop_name || 'Shop Logo'}
                                                        className="h-11 w-11 object-contain rounded-lg border border-gray-200 bg-white p-0.5 shadow-2xs shrink-0"
                                                    />
                                                ) : (
                                                    <div className="w-10 h-10 rounded-xl gold-gradient text-white flex items-center justify-center font-black text-lg shadow-2xs shrink-0">
                                                        {(settings?.shop_name || 'H').charAt(0).toUpperCase()}
                                                    </div>
                                                )}
                                                <div>
                                                    <h2 className="text-sm sm:text-base font-black text-gray-900 tracking-tight leading-tight uppercase">
                                                        {settings?.shop_name || 'Hilal Wholesaler Shop'}
                                                    </h2>
                                                    <div className="text-[10px] font-bold text-[#0B3B7B] uppercase tracking-wider">
                                                        {settings?.shop_tagline || settings?.shop_subtitle || 'Wholesale & Retail Distribution'}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="text-gray-700 text-[11px] leading-tight space-y-0.5 pl-0.5">
                                                <div>
                                                    <span className="font-semibold text-gray-800">Address: </span>
                                                    <span>{settings?.shop_address || 'Main Market, Timergara, Lower Dir, KP'}</span>
                                                </div>
                                                <div>
                                                    <span className="font-semibold text-gray-800">Phone: </span>
                                                    <span className="font-mono">{settings?.shop_phone || '0945-825555 / 0306-0888300'}</span>
                                                </div>
                                                <div>
                                                    <span className="font-semibold text-gray-800">Email: </span>
                                                    <span className="font-mono text-gray-600">{settings?.shop_email || 'hilalwholesaler@gmail.com'}</span>
                                                </div>
                                            </div>
                                        </div>

                                        {/* RIGHT SIDE: Invoice & Customer Details */}
                                        <div className="space-y-2 text-xs text-left md:text-right flex flex-col justify-between">
                                            {/* Invoice Meta Box */}
                                            <div className="bg-gray-50/90 border border-gray-200 rounded-xl p-2.5 shadow-2xs flex items-center justify-between gap-2.5">
                                                {/* LEFT SIDE: Scannable Invoice Barcode */}
                                                <div className="bg-white border border-gray-200 rounded-lg px-2 py-1 flex items-center justify-center shrink-0 max-w-[150px] overflow-hidden">
                                                    <div
                                                        className="flex items-center justify-center w-full"
                                                        dangerouslySetInnerHTML={{
                                                            __html: generateCode39Svg(String(cart.editingInvoiceNo || 'PREVIEW'), {
                                                                height: 30,
                                                                narrowWidth: 0.9,
                                                                wideWidth: 2.2,
                                                                charGap: 0.9,
                                                                quietZone: 5,
                                                                showText: true,
                                                                fontSize: 8.5,
                                                                fillColor: '#111827',
                                                                bgColor: '#ffffff'
                                                            })
                                                        }}
                                                    />
                                                </div>

                                                {/* RIGHT SIDE: Invoice #, Date, Status */}
                                                <div className="space-y-1.5 flex-1 min-w-0">
                                                    <div className="flex justify-between md:justify-end md:gap-3 items-center">
                                                        <span className="font-bold text-gray-500 text-[11px] uppercase tracking-wider whitespace-nowrap">Invoice # :</span>
                                                        <span className="font-black font-mono text-sm text-[#0B3B7B] whitespace-nowrap">{cart.editingInvoiceNo || 'PREVIEW'}</span>
                                                    </div>
                                                    <div className="flex justify-between md:justify-end md:gap-3 items-center">
                                                        <span className="font-semibold text-gray-600 text-[11px] whitespace-nowrap">Invoice Date:</span>
                                                        <span className="font-bold text-gray-900 whitespace-nowrap">{new Date().toLocaleDateString()}</span>
                                                    </div>
                                                    <div className="flex justify-between md:justify-end md:gap-3 items-center">
                                                        <span className="font-semibold text-gray-600 text-[11px] whitespace-nowrap">Payment Status:</span>
                                                        <span className={`px-2.5 py-0.5 rounded-md text-[10.5px] font-black uppercase tracking-wider border shadow-2xs whitespace-nowrap ${remainingBalance <= 0
                                                            ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                                            : (parseFloat(cashReceived) > 0 || (cart.amount_paid !== undefined && cart.amount_paid > 0))
                                                                ? 'bg-amber-100 text-amber-800 border-amber-300'
                                                                : 'bg-rose-100 text-rose-800 border-rose-300'
                                                            }`}>
                                                            {remainingBalance <= 0 ? 'PAID' : ((parseFloat(cashReceived) > 0 || (cart.amount_paid !== undefined && cart.amount_paid > 0)) ? 'PARTIAL' : 'PENDING')}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Customer Details Box */}
                                            <div className="space-y-1 pt-1 border-t border-gray-200">
                                                <div className="font-bold text-[11px] text-gray-900 uppercase tracking-wider text-left md:text-right border-b border-gray-100 pb-0.5">
                                                    Billed To ({partyType === 'customer' ? (selectedCustomer?.name || 'Walk-in Customer') : partyType === 'supplier' ? (selectedSupplier?.name || 'Supplier') : (walkinName || 'Walk-in Customer')} {partyType === 'customer' && selectedCustomer?.business_name && `(${selectedCustomer.business_name})`})
                                                </div>
                                                <div>
                                                    <span className="font-semibold text-gray-700">Mobile / Phone: </span>
                                                    <span className="font-mono">{partyType === 'customer' ? (selectedCustomer?.mobile || selectedCustomer?.phone || '—') : partyType === 'supplier' ? (selectedSupplier?.phone || '—') : (walkinPhone || '—')}</span>
                                                </div>
                                                <div>
                                                    <span className="font-semibold text-gray-700">Address: </span>
                                                    <span>{partyType === 'customer' ? (selectedCustomer?.address || '—') : partyType === 'supplier' ? (selectedSupplier?.address || '—') : '—'}</span>
                                                </div>
                                                {cart.remarks && (
                                                    <div>
                                                        <span className="font-semibold text-gray-700">Remarks: </span>
                                                        <span className="italic text-gray-600">{cart.remarks}</span>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Line Items Table with Unified Quantity Column */}
                                    <table className="w-full text-left text-xs border-collapse border-t border-b border-gray-300 my-2">
                                        <thead>
                                            <tr className="border-b border-gray-300 font-bold text-green-500 bg-gray-50/70">
                                                <th className="py-2 px-2 text-center w-8">#</th>
                                                <th className="py-2 px-2">Product Description</th>
                                                <th className="py-2 px-2 text-right">Price</th>
                                                <th className="py-2 px-2 text-center">Quantity</th>
                                                <th className="py-2 px-2 text-right">Gross Amount</th>
                                                <th className="py-2 px-2 text-center">Disc.%</th>
                                                <th className="py-2 px-2 text-right">Disc.</th>
                                                <th className="py-2 px-2 text-right">Net Amount</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-200">
                                            {cart.items.map((item, idx) => {
                                                const factor = parseFloat(item.conversion_factor) || 1;
                                                const isBulk = factor > 1;
                                                const uSymbol = item.base_unit || item.unit_symbol || item.unit_name || 'pcs';
                                                const packName = item.packaging_name || (isBulk ? 'Bulk' : uSymbol);
                                                const qty = parseFloat(item.quantity) || 0;
                                                const qtyDisplay = isBulk ? `${qty} ${packName} (${qty * factor} ${uSymbol})` : `${qty} ${uSymbol}`;
                                                const lineGross = item.price * qty;
                                                const discPct = lineGross > 0 && item.discount > 0 ? ((item.discount / lineGross) * 100).toFixed(0) + '%' : '0%';
                                                const itemNet = Math.max(0, lineGross - (item.discount || 0));

                                                return (
                                                    <tr key={idx} className="hover:bg-gray-50/50">
                                                        <td className="py-1.5 px-2 text-center font-bold text-gray-500 font-mono">{idx + 1}</td>
                                                        <td className="py-1.5 px-2 font-medium">
                                                            <span className="font-bold text-gray-900">{item.product_name}</span>
                                                            {item.variant_name && item.variant_name !== 'Standard' && (
                                                                <span className="text-gray-600 ml-1">({item.variant_name})</span>
                                                            )}
                                                        </td>
                                                        <td className="py-1.5 px-2 text-right font-mono">{Number(item.price).toFixed(0)}</td>
                                                        <td className="py-1.5 px-2 text-center font-bold text-gray-900">{qtyDisplay}</td>
                                                        <td className="py-1.5 px-2 text-right font-mono">{Number(lineGross).toFixed(2)}</td>
                                                        <td className="py-1.5 px-2 text-center">{discPct}</td>
                                                        <td className="py-1.5 px-2 text-right font-mono">{Number(item.discount || 0).toFixed(0)}</td>
                                                        <td className="py-1.5 px-2 text-right font-bold text-gray-900 font-mono">{Number(itemNet).toFixed(2)}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>

                                    {/* Balances & Financial Summary Section */}
                                    <div className="grid grid-cols-2 gap-6 pt-2">
                                        {/* Left Box: Running Balances */}
                                        <div className="space-y-1 text-xs">
                                            <div>
                                                <span className="font-semibold">Current Invoice: </span>
                                                <span>Rs. {Number(netAmount).toFixed(2)}</span>
                                            </div>
                                            <div>
                                                <span className="font-semibold">Paid Amount: </span>
                                                <span className="font-semibold text-emerald-700">Rs. {Number(cart.amount_paid !== undefined ? cart.amount_paid : netAmount).toFixed(2)}</span>
                                            </div>
                                            {remainingBalance > 0 && (
                                                <div>
                                                    <span className="font-semibold">Invoice Due: </span>
                                                    <span className="font-semibold text-rose-700">Rs. {Number(remainingBalance).toFixed(2)}</span>
                                                </div>
                                            )}
                                            <div>
                                                <span className="font-bold text-gray-900">Previous Balance : </span>
                                                <span className="font-bold text-gray-900 font-sans">Rs. {Number(effectivePrevBalance).toFixed(2)}</span>
                                            </div>

                                            <div className="border-b-2 border-gray-900 pb-0.5 inline-block">
                                                <span className="font-bold">New Balance: </span>
                                                <span className="font-bold">Rs. {Number(projectedNewBalance).toFixed(0)}</span>
                                            </div>
                                        </div>

                                        {/* Right Box: Gross, Discounts & Net Value */}
                                        <div className="space-y-1 text-xs text-right">
                                            <div>
                                                <span className="font-semibold">Gross Amount: </span>
                                                <span>Rs. {Number(grossAmount).toFixed(2)}</span>
                                            </div>
                                            <div>
                                                <span className="font-semibold">Less Disc.: </span>
                                                <span>Rs. {Number(totalItemDiscount).toFixed(2)}</span>
                                            </div>
                                            <div>
                                                <span className="font-semibold">Less Special Disc.: </span>
                                                <span>Rs. {Number(cart.special_discount || 0).toFixed(0)}</span>
                                            </div>
                                            <div>
                                                <span className="font-semibold">Add Charges : </span>
                                                <span>Rs. {Number(cart.additional_charges || 0).toFixed(0)}</span>
                                            </div>
                                            <div className="font-bold text-sm text-gray-900 pt-1 border-t border-gray-300">
                                                <span>Net Value: </span>
                                                <span className="text-gray-900 font-extrabold">Rs. {Number(netAmount).toFixed(2)}</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Amount in Words Footer */}
                                    <div className="pt-3 border-t border-gray-300 text-xs font-semibold text-gray-800">
                                        <span>Invoice Amount In Words: </span>
                                        <span className="font-bold">{numberToWords(netAmount)}</span>
                                    </div>

                                    {/* Bank Account Details for Online Payment / Transfer */}
                                    {bankAccounts.length > 0 && (
                                        <div className="pt-2 border-t border-gray-300">
                                            <div className="flex items-center justify-between mb-1.5">
                                                <span className="font-extrabold text-[11px] uppercase tracking-wider text-gray-900 flex items-center gap-1.5">
                                                    <span className="w-2 h-2 rounded-full bg-[#0B3B7B]"></span>
                                                    Bank Details for Online Payment / Transfer
                                                </span>
                                                <span className="text-[10px] text-gray-500 font-medium">WhatsApp proof: {settings?.shop_phone || ''}</span>
                                            </div>
                                            <div className={`grid gap-2 ${bankAccounts.length === 1 ? 'grid-cols-1' : bankAccounts.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                                                {bankAccounts.map((acc, idx) => (
                                                    <div key={idx} className="p-2 border border-gray-300 rounded-lg bg-gray-50/70 text-[10.5px] leading-tight space-y-0.5">
                                                        <div className="font-bold text-gray-900 flex items-center justify-between">
                                                            <span>{acc.bank_name}</span>
                                                            {acc.branch && <span className="text-[9.5px] text-gray-500 font-normal truncate max-w-[120px]">{acc.branch}</span>}
                                                        </div>
                                                        {acc.account_title && (
                                                            <div className="text-gray-700">
                                                                <span className="text-gray-500">Title: </span>
                                                                <span className="font-semibold">{acc.account_title}</span>
                                                            </div>
                                                        )}
                                                        <div className="text-gray-900">
                                                            <span className="text-gray-500">A/C #: </span>
                                                            <span className="font-mono font-bold text-gray-900">{acc.account_number}</span>
                                                        </div>
                                                        {acc.iban && (
                                                            <div className="text-gray-600 text-[9.5px]">
                                                                <span className="text-gray-500">IBAN: </span>
                                                                <span className="font-mono">{acc.iban}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Action Buttons */}
                                <div className="flex flex-wrap gap-2 pt-2 justify-end">
                                    <button
                                        type="button"
                                        onClick={() => setPaymentTab('payment')}
                                        className="py-2 px-4 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition-all cursor-pointer"
                                    >
                                        Back to Payment
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handlePrintInvoice('thermal')}
                                        className="px-3.5 py-2 rounded-xl border border-gray-300 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                                        title="Print 80mm Thermal Receipt Slip"
                                    >
                                        <IconReceipt className="w-3.5 h-3.5 text-gray-700" />
                                        <span>Print 80mm Slip</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handlePrintInvoice('a4')}
                                        style={{ backgroundColor: '#000000', color: '#ffffff', border: '1px solid #000000' }}
                                        className="btn-black !bg-black !text-white px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 hover:opacity-90 active:scale-95 transition-all cursor-pointer shadow-xs"
                                        title="Print full A4 Wholesale Bill"
                                    >
                                        <IconPrinter className="w-3.5 h-3.5 text-white" />
                                        <span>Print A4 Size Bill</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleDownloadA4PDF}
                                        disabled={downloadingPdf}
                                        className="px-3.5 py-2 rounded-xl border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-900 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs disabled:opacity-50"
                                        title="Download A4 Bill and open in browser"
                                    >
                                        {downloadingPdf ? (
                                            <>
                                                <IconSpinner className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                                                <span>Opening in Browser...</span>
                                            </>
                                        ) : (
                                            <>
                                                <IconDownload className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                                                <span>Download A4 Bill</span>
                                            </>
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleCheckout(false)}
                                        disabled={loading}
                                        className="px-5 py-2 rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white font-extrabold text-xs shadow-md hover:shadow-lg active:scale-95 transition-all disabled:opacity-50 cursor-pointer"
                                    >
                                        {loading ? 'Processing...' : (cart.editingSaleId ? 'Update & Save Invoice' : 'Complete & Save Invoice')}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ADMIN CREDIT LIMIT APPROVAL MODAL */}
            {creditLimitModalOpen && (
                <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border-2 border-rose-400">
                        <div className="text-rose-600 font-extrabold text-lg flex items-center gap-2">
                            <IconWarning className="w-5 h-5 text-rose-600" />
                            <span>Credit Limit Exceeded</span>
                        </div>

                        <p className="text-xs text-gray-700 leading-relaxed font-medium bg-rose-50 p-3 rounded-xl border border-rose-200">
                            {creditErrorMessage}
                        </p>

                        <div>
                            <label className="block text-xs font-bold text-gray-700 mb-1">
                                Enter Admin Override Code / Password
                            </label>
                            <input
                                type="password"
                                value={adminApprovalCode}
                                onChange={(e) => setAdminApprovalCode(e.target.value)}
                                className="w-full p-2.5 rounded-xl border border-gray-300 font-bold text-sm"
                                placeholder="Admin password..."
                            />
                        </div>

                        <div className="flex gap-3 pt-2">
                            <button
                                onClick={() => setCreditLimitModalOpen(false)}
                                className="flex-1 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs"
                            >
                                Cancel Sale
                            </button>
                            <button
                                onClick={() => {
                                    if (adminApprovalCode === 'admin123' || user?.role === 'admin') {
                                        handleCheckout(true);
                                    } else {
                                        showAlert('Admin Authorization', 'Invalid Administrator Approval Code.', 'error');
                                    }
                                }}
                                className="flex-1 py-2.5 rounded-xl bg-rose-600 text-white font-extrabold text-xs shadow-md"
                            >
                                Approve Credit Override
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* FAST ISOLATED WALKIN CREDIT DETAILS MODAL */}
            <WalkinCreditModal
                isOpen={walkinCreditModalOpen}
                remainingBalance={remainingBalance}
                initialData={walkinCreditForm}
                onClose={() => {
                    setWalkinCreditModalOpen(false);
                    setPaymentModalOpen(true);
                }}
                onSubmit={({ name, phone, address }) => {
                    setWalkinName(name);
                    setWalkinPhone(phone);
                    setWalkinAddress(address);
                    setWalkinCreditModalOpen(false);
                    handleCheckout(false, { name, phone, address });
                }}
            />

            {/* 1. REUSABLE WHOLESALE A4 BILL MODAL */}
            <WholesaleA4InvoiceModal
                isOpen={invoiceModalOpen}
                onClose={() => setInvoiceModalOpen(false)}
                invoice={activeInvoice}
                settings={settings}
                prevBalance={prevBalance}
                newBalance={newBalance}
                onOpenThermal={() => setThermalModalOpen(true)}
                onPrintA4={() => handlePrintInvoice('a4')}
                onDownloadPdf={handleDownloadA4PDF}
                onSendWhatsApp={handleSendSaleBillWhatsApp}
                waSending={waSending}
                downloadingPdf={downloadingPdf}
                elemId="printable-invoice-a4"
            />

            {/* 2. REUSABLE 80mm THERMAL RECEIPT MODAL */}
            <ThermalReceipt
                isOpen={thermalModalOpen}
                onClose={() => setThermalModalOpen(false)}
                invoice={activeInvoice}
                settings={settings}
                cashierName={activeInvoice?.created_by_name || activeInvoice?.cashier_name || user?.full_name || user?.username || 'Cashier'}
                prevBalance={prevBalance}
                newBalance={newBalance}
                onOpenA4={() => {
                    setThermalModalOpen(false);
                    setInvoiceModalOpen(true);
                }}
                onPrint={() => handlePrintInvoice('thermal')}
                elemId="printable-invoice-thermal"
            />

            {/* 3. ALWAYS-RENDERED OFFSCREEN 80mm THERMAL SLIP (FOR SILENT BACKGROUND AUTO-PRINT) */}
            {activeInvoice && (
                <div
                    id="printable-invoice-thermal-hidden"
                    style={{
                        position: 'fixed',
                        left: '-9999px',
                        top: '-9999px',
                        width: '72mm',
                        opacity: 0,
                        pointerEvents: 'none',
                        zIndex: -1
                    }}
                >
                    <ThermalReceipt
                        invoice={activeInvoice}
                        settings={settings}
                        cashierName={activeInvoice?.created_by_name || activeInvoice?.cashier_name || user?.full_name || user?.username || 'Cashier'}
                        prevBalance={prevBalance}
                        newBalance={newBalance}
                        elemId="printable-invoice-thermal-content"
                    />
                </div>
            )}
            {/* CUSTOM NON-BLOCKING MODAL ALERT */}
            <CustomModalAlert
                isOpen={modalAlert.isOpen}
                type={modalAlert.type}
                title={modalAlert.title}
                message={modalAlert.message}
                onClose={() => setModalAlert(prev => ({ ...prev, isOpen: false }))}
            />
        </div>
    );
}
