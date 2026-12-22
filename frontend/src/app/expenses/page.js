'use client';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useSelector } from 'react-redux';
import {
    IconPlus,
    IconClose,
    IconSearch,
    IconCalendar,
    IconRefresh,
    IconSpinner,
    IconEdit,
    IconTrash,
    IconDotsVertical,
    IconChevronLeft,
    IconChevronRight
} from '../components/Icons';
import CustomModalAlert from '../components/CustomModalAlert';
import { apiUrl } from '../../lib/api';

function toYMD(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getDateRangeForPreset(preset, customStart, customEnd) {
    const now = new Date();
    const todayStr = toYMD(now);

    if (preset === 'today') {
        return { startDate: todayStr, endDate: todayStr, label: `Today (${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })})` };
    }
    if (preset === 'yesterday') {
        const y = new Date(now);
        y.setDate(y.getDate() - 1);
        const yStr = toYMD(y);
        return { startDate: yStr, endDate: yStr, label: `Yesterday (${y.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })})` };
    }
    if (preset === 'weekly') {
        const w = new Date(now);
        w.setDate(w.getDate() - 6);
        return { startDate: toYMD(w), endDate: todayStr, label: `Last 7 Days (${toYMD(w)} → ${todayStr})` };
    }
    if (preset === 'monthly') {
        const mStart = new Date(now.getFullYear(), now.getMonth(), 1);
        return { startDate: toYMD(mStart), endDate: todayStr, label: `${now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}` };
    }
    if (preset === 'custom') {
        return {
            startDate: customStart || todayStr,
            endDate: customEnd || todayStr,
            label: `${customStart || todayStr} → ${customEnd || todayStr}`
        };
    }
    return { startDate: '', endDate: '', label: 'All Time' };
}

const CATEGORIES_LIST = [
    'Shop Rent',
    'Electricity',
    'Staff Salary',
    'Salary',
    'Transport & Freight',
    'Transport',
    'Loading/Unloading',
    'Fuel',
    'Shop Maintenance',
    'Maintenance',
    'Tea & Refreshment',
    'Internet & Phone',
    'Packaging Supplies',
    'Rent',
    'Other'
];

const METHOD_LABELS = {
    cash: 'Cash',
    bank_transfer: 'Bank Transfer',
    easypaisa: 'Easypaisa',
    jazzcash: 'JazzCash',
    cheque: 'Cheque'
};

export default function ExpensesPage() {
    const { user } = useSelector((state) => state.auth || {});
    const isAdmin = user?.role === 'admin';

    // Date Selector State
    const [datePreset, setDatePreset] = useState('today'); // 'today' | 'yesterday' | 'weekly' | 'monthly' | 'custom' | 'all'
    const [customStartDate, setCustomStartDate] = useState(() => toYMD(new Date()));
    const [customEndDate, setCustomEndDate] = useState(() => toYMD(new Date()));

    // Filter & Pagination State
    const [searchQuery, setSearchQuery] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('all');
    const [methodFilter, setMethodFilter] = useState('all');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);

    // Data State
    const [expenses, setExpenses] = useState([]);
    const [totalCount, setTotalCount] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [summary, setSummary] = useState({
        total_count: 0,
        total_amount: 0,
        cash_amount: 0,
        digital_amount: 0,
        top_category: 'None',
        top_category_amount: 0
    });
    const [loading, setLoading] = useState(true);

    // Add / Edit Modal State
    const [modalOpen, setModalOpen] = useState(false);
    const [editingExpenseId, setEditingExpenseId] = useState(null);
    const [category, setCategory] = useState('Shop Rent');
    const [amount, setAmount] = useState('');
    const [description, setDescription] = useState('');
    const [paymentMethod, setPaymentMethod] = useState('cash');
    const [expenseDate, setExpenseDate] = useState(() => toYMD(new Date()));
    const [submitting, setSubmitting] = useState(false);

    // Delete Confirmation State (Admin)
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deleting, setDeleting] = useState(false);

    // Non-blocking Custom Alert
    const [modalAlert, setModalAlert] = useState({
        isOpen: false,
        title: '',
        message: '',
        type: 'info',
        onConfirm: null,
        showCancel: false
    });

    const showAlert = (message, type = 'info', title = '') => {
        setModalAlert({
            isOpen: true,
            title: title || (type === 'error' ? 'Error' : type === 'success' ? 'Success' : 'Notice'),
            message,
            type,
            onConfirm: null,
            showCancel: false
        });
    };

    // Debounce search input
    useEffect(() => {
        const t = setTimeout(() => {
            setDebouncedSearch(searchQuery.trim());
            setPage(1);
        }, 250);
        return () => clearTimeout(t);
    }, [searchQuery]);

    const activeRange = useMemo(
        () => getDateRangeForPreset(datePreset, customStartDate, customEndDate),
        [datePreset, customStartDate, customEndDate]
    );

    const fetchExpenses = useCallback(async () => {
        setLoading(true);
        try {
            const qs = new URLSearchParams({
                paginate: 'true',
                page: String(page),
                limit: String(pageSize)
            });
            if (activeRange.startDate) qs.set('startDate', activeRange.startDate);
            if (activeRange.endDate) qs.set('endDate', activeRange.endDate);
            if (categoryFilter !== 'all') qs.set('category', categoryFilter);
            if (methodFilter !== 'all') qs.set('payment_method', methodFilter);
            if (debouncedSearch) qs.set('search', debouncedSearch);

            const res = await fetch(apiUrl(`/api/expenses?${qs.toString()}`));
            if (res.ok) {
                const data = await res.json();
                setExpenses(data.items || []);
                setTotalCount(Number(data.total || 0));
                setTotalPages(Number(data.totalPages || 1));
                if (data.summary) setSummary(data.summary);
            }
        } catch (err) {
            console.error('Failed to fetch expenses:', err);
        } finally {
            setLoading(false);
        }
    }, [page, pageSize, activeRange.startDate, activeRange.endDate, categoryFilter, methodFilter, debouncedSearch]);

    useEffect(() => {
        fetchExpenses();
    }, [fetchExpenses]);

    const handleSelectPreset = (preset) => {
        setDatePreset(preset);
        setPage(1);
    };

    const handleOpenAddModal = () => {
        setEditingExpenseId(null);
        setCategory('Shop Rent');
        setAmount('');
        setDescription('');
        setPaymentMethod('cash');
        setExpenseDate(toYMD(new Date()));
        setModalOpen(true);
    };

    const handleOpenEditModal = (exp) => {
        if (!isAdmin) return;
        setEditingExpenseId(exp.id);
        setCategory(exp.category || 'Other');
        setAmount(String(exp.amount || ''));
        setDescription(exp.description || '');
        setPaymentMethod((exp.payment_method || 'cash').toLowerCase());
        setExpenseDate(exp.expense_date || (exp.created_at ? String(exp.created_at).slice(0, 10) : toYMD(new Date())));
        setModalOpen(true);
    };

    const handleSaveExpense = async (e) => {
        e.preventDefault();
        const amtNum = parseFloat(amount);
        if (!(amtNum > 0) || !description.trim()) {
            return showAlert('Please enter a valid positive amount and description.', 'warning', 'Missing Details');
        }

        setSubmitting(true);
        try {
            const isEditing = Boolean(editingExpenseId);
            const url = isEditing ? apiUrl(`/api/expenses/${editingExpenseId}`) : apiUrl('/api/expenses');
            const res = await fetch(url, {
                method: isEditing ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    category,
                    amount: amtNum,
                    description: description.trim(),
                    payment_method: paymentMethod,
                    expense_date: expenseDate
                })
            });

            const data = await res.json();
            if (res.ok) {
                setModalOpen(false);
                setEditingExpenseId(null);
                setAmount('');
                setDescription('');
                await fetchExpenses();
                showAlert(
                    isEditing ? 'Expense voucher updated successfully.' : 'Shop expense recorded successfully.',
                    'success',
                    isEditing ? 'Expense Updated' : 'Expense Recorded'
                );
            } else {
                showAlert(data.error || 'Failed to save expense', 'error');
            }
        } catch (err) {
            showAlert('Connection error: ' + err.message, 'error');
        } finally {
            setSubmitting(false);
        }
    };

    const handleConfirmDelete = async () => {
        if (!deleteTarget || !isAdmin || deleting) return;
        setDeleting(true);
        try {
            const res = await fetch(apiUrl(`/api/expenses/${deleteTarget.id}`), { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to delete expense');
            setDeleteTarget(null);
            await fetchExpenses();
            showAlert('Expense voucher deleted.', 'success', 'Expense Deleted');
        } catch (err) {
            showAlert(err.message || 'Failed to delete expense', 'error');
        } finally {
            setDeleting(false);
        }
    };

    return (
        <div className="space-y-5">
            {/* Header Bar */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
                <div>
                    <h1 className="text-xl font-extrabold text-gray-900">Operational Shop Expenses</h1>
                    <p className="text-xs text-gray-500 mt-0.5">
                        Track Rent, Electricity, Salaries, Fuel, Transport &amp; Maintenance for accurate P&amp;L reporting
                    </p>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                    <button
                        type="button"
                        onClick={fetchExpenses}
                        title="Refresh Expenses"
                        className="p-2.5 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-700 cursor-pointer transition-colors"
                    >
                        <IconRefresh className="w-4 h-4" />
                    </button>
                    <button
                        type="button"
                        onClick={handleOpenAddModal}
                        className="flex-1 sm:flex-none px-4 py-2.5 bg-[#16A34A] hover:bg-[#15803D] text-white rounded-xl font-bold text-xs shadow-md flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                        <IconPlus className="w-4 h-4" />
                        <span>Record Shop Expense</span>
                    </button>
                </div>
            </div>

            {/* Date Range Selector Bar */}
            <div className="bg-white p-3.5 rounded-2xl border border-gray-200 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-600 mr-1">
                            <IconCalendar className="w-4 h-4 text-[#0B3B7B]" />
                            <span>Period:</span>
                        </span>
                        {[
                            { id: 'today', label: 'Today' },
                            { id: 'yesterday', label: 'Yesterday' },
                            { id: 'weekly', label: 'Weekly' },
                            { id: 'monthly', label: 'Monthly' },
                            { id: 'custom', label: 'Custom' },
                            { id: 'all', label: 'All Time' }
                        ].map((p) => (
                            <button
                                key={p.id}
                                type="button"
                                onClick={() => handleSelectPreset(p.id)}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                                    datePreset === p.id
                                        ? 'bg-[#0B3B7B] text-white shadow-xs'
                                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                                }`}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>

                    <span className="px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-[#0B3B7B] text-[11px] font-bold">
                        {activeRange.label}
                    </span>
                </div>

                {/* Custom Date Range Pickers */}
                {datePreset === 'custom' && (
                    <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-gray-100 text-xs">
                        <div className="flex items-center gap-2">
                            <label className="font-bold text-gray-600">From:</label>
                            <input
                                type="date"
                                value={customStartDate}
                                onChange={(e) => { setCustomStartDate(e.target.value); setPage(1); }}
                                className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl font-semibold text-gray-800 focus:outline-none focus:border-[#0B3B7B]"
                            />
                        </div>
                        <div className="flex items-center gap-2">
                            <label className="font-bold text-gray-600">To:</label>
                            <input
                                type="date"
                                value={customEndDate}
                                onChange={(e) => { setCustomEndDate(e.target.value); setPage(1); }}
                                className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl font-semibold text-gray-800 focus:outline-none focus:border-[#0B3B7B]"
                            />
                        </div>
                    </div>
                )}
            </div>

            {/* 4 Dynamic KPI Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <div className="p-4 rounded-2xl bg-rose-50/60 border border-rose-200 shadow-xs space-y-1">
                    <div className="text-[11px] font-bold text-rose-700 uppercase tracking-wider">Total Expenses</div>
                    <div className="text-xl sm:text-2xl font-black text-rose-700 font-mono">
                        Rs. {Math.round(summary.total_amount || 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-rose-600/80 font-medium">
                        {(summary.total_count || 0).toLocaleString()} voucher(s)
                    </div>
                </div>

                <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-xs space-y-1">
                    <div className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Cash Paid</div>
                    <div className="text-xl sm:text-2xl font-black text-gray-900 font-mono">
                        Rs. {Math.round(summary.cash_amount || 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-gray-400 font-medium">Shop counter cash drawer</div>
                </div>

                <div className="p-4 rounded-2xl bg-blue-50/50 border border-blue-200 shadow-xs space-y-1">
                    <div className="text-[11px] font-bold text-[#0B3B7B] uppercase tracking-wider">Bank / Digital</div>
                    <div className="text-xl sm:text-2xl font-black text-[#0B3B7B] font-mono">
                        Rs. {Math.round(summary.digital_amount || 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-blue-700/70 font-medium">Bank, Easypaisa, JazzCash</div>
                </div>

                <div className="p-4 rounded-2xl bg-amber-50/60 border border-amber-200 shadow-xs space-y-1">
                    <div className="text-[11px] font-bold text-amber-800 uppercase tracking-wider">Top Category</div>
                    <div className="text-lg sm:text-xl font-black text-amber-900 truncate">
                        {summary.top_category || 'None'}
                    </div>
                    <div className="text-[11px] text-amber-700 font-mono font-bold">
                        Rs. {Math.round(summary.top_category_amount || 0).toLocaleString()}
                    </div>
                </div>
            </div>

            {/* Search & Filters Bar */}
            <div className="bg-white p-3.5 rounded-2xl border border-gray-200 shadow-xs flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="relative flex-1 min-w-[220px]">
                    <IconSearch className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                        type="text"
                        placeholder="Search by description or category..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#0B3B7B]/20 focus:border-[#0B3B7B]"
                    />
                </div>

                <select
                    value={categoryFilter}
                    onChange={(e) => { setCategoryFilter(e.target.value); setPage(1); }}
                    className="py-2 px-3 bg-gray-50 border border-gray-200 rounded-xl font-semibold text-gray-800 focus:outline-none"
                >
                    <option value="all">All Categories</option>
                    {CATEGORIES_LIST.map((c) => (
                        <option key={c} value={c}>{c}</option>
                    ))}
                </select>

                <select
                    value={methodFilter}
                    onChange={(e) => { setMethodFilter(e.target.value); setPage(1); }}
                    className="py-2 px-3 bg-gray-50 border border-gray-200 rounded-xl font-semibold text-gray-800 focus:outline-none"
                >
                    <option value="all">All Methods</option>
                    <option value="cash">Cash</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="easypaisa">Easypaisa</option>
                    <option value="jazzcash">JazzCash</option>
                    <option value="cheque">Cheque</option>
                </select>

                <select
                    value={pageSize}
                    onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                    className="py-2 px-3 bg-gray-50 border border-gray-200 rounded-xl font-semibold text-gray-800 focus:outline-none"
                >
                    <option value={25}>25 / page</option>
                    <option value={50}>50 / page</option>
                    <option value={100}>100 / page</option>
                </select>
            </div>

            {/* Expenses Table */}
            <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
                {loading ? (
                    <div className="py-16 text-center text-gray-400 text-xs flex items-center justify-center gap-2">
                        <IconSpinner className="w-5 h-5 text-[#0B3B7B]" />
                        <span>Loading expenses...</span>
                    </div>
                ) : expenses.length === 0 ? (
                    <div className="text-center py-16 space-y-2">
                        <div className="text-sm font-bold text-gray-700">No Expenses Found for {activeRange.label}</div>
                        <p className="text-xs text-gray-400">Try switching the period selector or record a new shop expense.</p>
                        {datePreset !== 'all' && (
                            <button
                                type="button"
                                onClick={() => handleSelectPreset('all')}
                                className="mt-2 px-3.5 py-2 border border-gray-300 hover:bg-gray-50 rounded-xl text-xs font-bold text-gray-700 cursor-pointer"
                            >
                                View All Time Expenses
                            </button>
                        )}
                    </div>
                ) : (
                    <>
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs border-collapse">
                                <thead>
                                    <tr className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase text-[10px] tracking-wider">
                                        <th className="p-3">Date</th>
                                        <th className="p-3">Category</th>
                                        <th className="p-3">Description</th>
                                        <th className="p-3 text-center">Method</th>
                                        <th className="p-3 text-right">Amount (Rs)</th>
                                        {isAdmin && <th className="p-3 text-center w-12"></th>}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                    {expenses.map((exp) => {
                                        const methodKey = String(exp.payment_method || 'cash').toLowerCase();
                                        return (
                                            <tr key={exp.id} className="hover:bg-slate-50/70">
                                                <td className="p-3 text-gray-600 font-mono text-[11px] whitespace-nowrap">
                                                    {exp.expense_date || (exp.created_at ? String(exp.created_at).slice(0, 10) : '-')}
                                                </td>
                                                <td className="p-3">
                                                    <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[#0B3B7B] border border-blue-200/70 font-bold text-[11px]">
                                                        {exp.category}
                                                    </span>
                                                </td>
                                                <td className="p-3 font-semibold text-gray-800">{exp.description}</td>
                                                <td className="p-3 text-center">
                                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                                        methodKey === 'cash'
                                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                                                    }`}>
                                                        {METHOD_LABELS[methodKey] || methodKey}
                                                    </span>
                                                </td>
                                                <td className="p-3 text-right font-extrabold text-rose-600 font-mono whitespace-nowrap">
                                                    Rs. {Math.round(Number(exp.amount || 0)).toLocaleString()}
                                                </td>
                                                {isAdmin && (
                                                    <td className="p-3 text-center">
                                                        <div className="relative group/expmenu inline-block text-left">
                                                            <button
                                                                type="button"
                                                                title="Admin Options"
                                                                className="w-7 h-7 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 flex items-center justify-center cursor-pointer"
                                                            >
                                                                <IconDotsVertical className="w-3.5 h-3.5" />
                                                            </button>
                                                            <div className="hidden group-hover/expmenu:block group-focus-within/expmenu:block absolute right-0 top-full pt-1 z-50">
                                                                <div className="bg-white border border-gray-200 rounded-xl shadow-lg py-1 min-w-[135px]">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleOpenEditModal(exp)}
                                                                        className="w-full px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-blue-50 hover:text-[#0B3B7B] flex items-center gap-2 cursor-pointer"
                                                                    >
                                                                        <IconEdit className="w-3.5 h-3.5 text-[#0B3B7B]" />
                                                                        <span>Edit Expense</span>
                                                                    </button>
                                                                    <div className="my-0.5 border-t border-gray-100" />
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setDeleteTarget(exp)}
                                                                        className="w-full px-3 py-1.5 text-xs font-bold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                                                                    >
                                                                        <IconTrash className="w-3.5 h-3.5 text-rose-600" />
                                                                        <span>Delete</span>
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </td>
                                                )}
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        {/* Pagination Footer */}
                        <div className="px-4 py-3 border-t border-gray-100 bg-gray-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="text-gray-500 font-medium">
                                Showing <strong className="text-gray-800">{((page - 1) * pageSize) + 1}</strong>–
                                <strong className="text-gray-800">{Math.min(page * pageSize, totalCount)}</strong> of{' '}
                                <strong className="text-gray-800">{totalCount.toLocaleString()}</strong> expenses
                            </div>
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={page <= 1}
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    className="px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-gray-700 font-bold hover:bg-gray-100 disabled:opacity-40 cursor-pointer flex items-center gap-1"
                                >
                                    <IconChevronLeft className="w-3.5 h-3.5" />
                                    <span>Prev</span>
                                </button>
                                <span className="px-3 py-1.5 rounded-lg bg-white border border-gray-200 font-bold text-gray-800">
                                    Page {page} / {totalPages}
                                </span>
                                <button
                                    type="button"
                                    disabled={page >= totalPages}
                                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                    className="px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-gray-700 font-bold hover:bg-gray-100 disabled:opacity-40 cursor-pointer flex items-center gap-1"
                                >
                                    <span>Next</span>
                                    <IconChevronRight className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    </>
                )}
            </div>

            {/* ADD / EDIT EXPENSE MODAL */}
            {modalOpen && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
                    <form onSubmit={handleSaveExpense} className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-gray-200">
                        <div className="flex justify-between items-center border-b border-gray-100 pb-3">
                            <h3 className="font-black text-gray-900 text-base">
                                {editingExpenseId ? 'Edit Operational Expense (Admin)' : 'Record Operational Expense'}
                            </h3>
                            <button type="button" onClick={() => setModalOpen(false)} className="text-gray-400 hover:text-gray-600 p-1 cursor-pointer">
                                <IconClose className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="space-y-3 text-xs">
                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Expense Category</label>
                                <select
                                    value={category}
                                    onChange={(e) => setCategory(e.target.value)}
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-bold bg-white focus:outline-none focus:border-[#0B3B7B]"
                                >
                                    {CATEGORIES_LIST.map((c) => <option key={c} value={c}>{c}</option>)}
                                </select>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block font-bold text-gray-700 mb-1">Amount (Rs.) *</label>
                                    <input
                                        type="number"
                                        min="1"
                                        step="any"
                                        required
                                        value={amount}
                                        onChange={(e) => setAmount(e.target.value)}
                                        placeholder="0"
                                        className="w-full p-2.5 border border-gray-200 rounded-xl font-extrabold font-mono text-sm text-rose-600 focus:outline-none focus:border-[#0B3B7B]"
                                    />
                                </div>
                                <div>
                                    <label className="block font-bold text-gray-700 mb-1">Expense Date *</label>
                                    <input
                                        type="date"
                                        required
                                        value={expenseDate}
                                        onChange={(e) => setExpenseDate(e.target.value)}
                                        className="w-full p-2.5 border border-gray-200 rounded-xl font-semibold text-gray-800 focus:outline-none focus:border-[#0B3B7B]"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Payment Method</label>
                                <select
                                    value={paymentMethod}
                                    onChange={(e) => setPaymentMethod(e.target.value)}
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-semibold bg-white focus:outline-none focus:border-[#0B3B7B]"
                                >
                                    <option value="cash">Cash in Hand</option>
                                    <option value="bank_transfer">Bank Transfer</option>
                                    <option value="easypaisa">Easypaisa</option>
                                    <option value="jazzcash">JazzCash</option>
                                    <option value="cheque">Cheque</option>
                                </select>
                            </div>

                            <div>
                                <label className="block font-bold text-gray-700 mb-1">Description / Particulars *</label>
                                <input
                                    type="text"
                                    required
                                    placeholder="Explain expense details..."
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                    className="w-full p-2.5 border border-gray-200 rounded-xl font-medium focus:outline-none focus:border-[#0B3B7B]"
                                />
                            </div>
                        </div>

                        <div className="flex gap-3 pt-2 border-t border-gray-100">
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => setModalOpen(false)}
                                className="flex-1 py-2.5 border border-gray-300 text-gray-700 hover:bg-gray-100 rounded-xl font-bold text-xs transition-colors cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={submitting}
                                className="flex-1 py-2.5 bg-[#16A34A] hover:bg-[#15803D] text-white rounded-xl font-bold text-xs shadow-md transition-colors cursor-pointer disabled:opacity-50"
                            >
                                {submitting ? 'Saving...' : (editingExpenseId ? 'Update Expense' : 'Save Expense')}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* ADMIN DELETE EXPENSE CONFIRMATION */}
            {isAdmin && deleteTarget && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[110] p-4">
                    <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-rose-200 space-y-4">
                        <div className="flex items-start gap-3">
                            <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                                <IconTrash className="w-5 h-5" />
                            </div>
                            <div>
                                <h3 className="font-black text-gray-900 text-base">Delete Expense?</h3>
                                <p className="text-xs text-gray-600 mt-1">
                                    Delete <strong>{deleteTarget.category}</strong> — <strong>Rs. {Math.round(Number(deleteTarget.amount || 0)).toLocaleString()}</strong> ({deleteTarget.description})?
                                </p>
                            </div>
                        </div>
                        <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                            <button
                                type="button"
                                disabled={deleting}
                                onClick={() => setDeleteTarget(null)}
                                className="px-4 py-2 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50 cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={deleting}
                                onClick={handleConfirmDelete}
                                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                            >
                                {deleting ? 'Deleting...' : 'Yes, Delete'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <CustomModalAlert
                {...modalAlert}
                onClose={() => setModalAlert((prev) => ({ ...prev, isOpen: false }))}
            />
        </div>
    );
}
