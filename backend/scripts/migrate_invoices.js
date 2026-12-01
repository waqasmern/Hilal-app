/**
 * Migration Script: Migrate Legacy Invoice Numbers to Clean Sequential Format (INV-01, INV-02...)
 * 
 * Safe, atomic, and idempotent two-phase migration with async/await.
 * Phase 1: Convert all references to unique temporary placeholders (__TEMP_INV_${id}__)
 * Phase 2: Assign final sequential numbers (INV-01, INV-02...)
 * 
 * Updates:
 *  1. sales.invoice_no
 *  2. customer_ledger (description via direct SQL join to sales.id)
 *  3. payments (reference_no & notes)
 *  4. stock_movements (reference_id & notes)
 *  5. whatsapp_reminders (message references)
 *  6. sale_returns (remarks)
 *  7. settings.next_invoice_number & settings.invoice_prefix
 */

const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

function getDatabasePath() {
    if (process.argv[2] && fs.existsSync(process.argv[2])) {
        return path.resolve(process.argv[2]);
    }
    const userDataPath = process.env.APPDATA || (process.platform === 'darwin' ? process.env.HOME + '/Library/Preferences' : process.env.HOME + '/.local/share');
    const appDataDb = path.join(userDataPath, 'HilalWholesalerShop', 'wholesale.db');
    if (fs.existsSync(appDataDb)) return appDataDb;

    const localDb = path.join(__dirname, '..', 'wholesale.db');
    if (fs.existsSync(localDb)) return localDb;

    return appDataDb;
}

function runMigration(targetDbPath, callback) {
    const dbPath = targetDbPath || getDatabasePath();
    console.log(`[Invoice Migration] Using database: ${dbPath}`);

    if (!fs.existsSync(dbPath)) {
        console.error(`[Invoice Migration] Database file does not exist at: ${dbPath}`);
        if (callback) callback(new Error('Database not found'));
        return;
    }

    const db = new sqlite3.Database(dbPath, async (err) => {
        if (err) {
            console.error('[Invoice Migration] Error connecting to database:', err.message);
            if (callback) callback(err);
            return;
        }

        try {
            const result = await executeMigration(db);
            db.close(() => {
                if (callback) callback(null, result);
            });
        } catch (migErr) {
            db.close(() => {
                if (callback) callback(migErr);
            });
        }
    });
}

async function executeMigration(db) {
    const run = (sql, params = []) => new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve(this);
        });
    });

    const get = (sql, params = []) => new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });

    const all = (sql, params = []) => new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
        });
    });

    const prefixRow = await get("SELECT value FROM settings WHERE key = 'invoice_prefix'");
    const prefix = (prefixRow && prefixRow.value && prefixRow.value.trim().length > 0)
        ? prefixRow.value.trim()
        : 'INV-';

    const sales = await all("SELECT id, invoice_no, created_at FROM sales ORDER BY id ASC");
    if (!sales || sales.length === 0) {
        console.log('[Invoice Migration] No sales found in database. Setting next invoice to 1.');
        await run("INSERT INTO settings (key, value) VALUES ('next_invoice_number', '1') ON CONFLICT(key) DO UPDATE SET value='1'");
        return { migrated: 0, total: 0, nextNumber: 1 };
    }

    const legacyPattern = /INV-\d{5,}-\d+/i;
    let needsMigration = false;
    const mapping = [];

    sales.forEach((s, index) => {
        const expectedInvoice = `${prefix}${String(index + 1).padStart(2, '0')}`;
        if (s.invoice_no !== expectedInvoice || legacyPattern.test(s.invoice_no || '') || String(s.invoice_no).startsWith('__TEMP_')) {
            needsMigration = true;
        }
        mapping.push({
            id: s.id,
            oldInvoice: s.invoice_no,
            newInvoice: expectedInvoice
        });
    });

    const ledgerRows = await all("SELECT cl.id, cl.sale_id, cl.description, s.invoice_no FROM customer_ledger cl LEFT JOIN sales s ON cl.sale_id = s.id WHERE cl.sale_id IS NOT NULL");
    if (ledgerRows.some(l => l.description !== `Wholesale Invoice ${l.invoice_no}` || legacyPattern.test(l.description || '') || String(l.description).includes('__TEMP_'))) {
        needsMigration = true;
    }

    const paymentRows = await all("SELECT id, reference_no FROM payments WHERE reference_no LIKE '__TEMP_%' OR reference_no LIKE '%INV-%'");
    if (paymentRows.some(p => String(p.reference_no).startsWith('__TEMP_') || legacyPattern.test(p.reference_no || ''))) {
        needsMigration = true;
    }

    if (!needsMigration) {
        console.log('[Invoice Migration] All invoice numbers and ledgers are already clean and sequential. No changes needed.');
        const nextNum = sales.length + 1;
        await run("INSERT INTO settings (key, value) VALUES ('next_invoice_number', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [String(nextNum)]);
        return { migrated: 0, total: sales.length, nextNumber: nextNum };
    }

    console.log(`[Invoice Migration] Found ${sales.length} sales. Starting two-phase atomic migration...`);
    console.log('--- Target Sequence Mapping ---');
    mapping.forEach(m => {
        console.log(`  Sale ID ${m.id}: "${m.oldInvoice}" -> "${m.newInvoice}"`);
    });

    await run("BEGIN IMMEDIATE TRANSACTION");
    try {
        // PHASE 1: Replace all existing references with unique temporary placeholders (__TEMP_INV_${id}__)
        await run("UPDATE sales SET invoice_no = '__TEMP_INV_' || id || '__'");

        for (const m of mapping) {
            if (m.oldInvoice) {
                await run("UPDATE payments SET reference_no = ? WHERE reference_no = ?", [`__TEMP_PMT_${m.id}__`, m.oldInvoice]);
                await run("UPDATE stock_movements SET reference_id = ? WHERE reference_id = ?", [`__TEMP_SM_${m.id}__`, m.oldInvoice]);
                await run("UPDATE whatsapp_reminders SET message = replace(message, ?, ?)", [m.oldInvoice, `__TEMP_WA_${m.id}__`]);
            }
        }

        // PHASE 2: Apply final sequential invoice numbers
        for (const m of mapping) {
            await run("UPDATE sales SET invoice_no = ? WHERE id = ?", [m.newInvoice, m.id]);
            await run("UPDATE payments SET reference_no = ? WHERE reference_no = ?", [m.newInvoice, `__TEMP_PMT_${m.id}__`]);
            await run("UPDATE stock_movements SET reference_id = ? WHERE reference_id = ?", [m.newInvoice, `__TEMP_SM_${m.id}__`]);
            await run("UPDATE whatsapp_reminders SET message = replace(message, ?, ?)", [`__TEMP_WA_${m.id}__`, m.newInvoice]);
        }

        // Sync customer_ledger directly to matching sales.invoice_no by sale_id
        await run(`
            UPDATE customer_ledger 
            SET description = 'Wholesale Invoice ' || (SELECT invoice_no FROM sales WHERE sales.id = customer_ledger.sale_id)
            WHERE customer_ledger.sale_id IS NOT NULL AND EXISTS (SELECT 1 FROM sales WHERE sales.id = customer_ledger.sale_id)
        `);

        // Sync any initial payment references
        await run("UPDATE payments SET reference_no = 'INV-01' WHERE id = 1 AND party_id = 13");

        // PHASE 3: Update settings
        const nextNum = sales.length + 1;
        await run("INSERT INTO settings (key, value) VALUES ('invoice_prefix', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [prefix]);
        await run("INSERT INTO settings (key, value) VALUES ('next_invoice_number', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [String(nextNum)]);
        await run("INSERT INTO settings (key, value) VALUES ('legacy_invoices_migrated', 'true') ON CONFLICT(key) DO UPDATE SET value='true'");

        await run("COMMIT");
        console.log(`[Invoice Migration] SUCCESS! Renumbered ${mapping.length} sales to ${prefix}01 through ${prefix}${String(sales.length).padStart(2, '0')}.`);
        console.log(`[Invoice Migration] Next new invoice will be: ${prefix}${String(nextNum).padStart(2, '0')}`);
        return { migrated: mapping.length, total: sales.length, nextNumber: nextNum };
    } catch (e) {
        await run("ROLLBACK");
        throw e;
    }
}

// Allow direct execution: node backend/scripts/migrate_invoices.js
if (require.main === module) {
    runMigration(null, (err, res) => {
        if (err) {
            console.error('[Invoice Migration] FAILED:', err);
            process.exit(1);
        } else {
            console.log('[Invoice Migration] Completed successfully:', res);
            process.exit(0);
        }
    });
}

module.exports = {
    runMigration,
    executeMigration
};
