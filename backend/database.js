const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

let _resolveMigrationsReady;
let _rejectMigrationsReady;
const migrationsReady = new Promise((resolve, reject) => {
    _resolveMigrationsReady = resolve;
    _rejectMigrationsReady = reject;
});

function generateUUID() {
    return crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
        (c ^ crypto.randomBytes(1)[0] & 15 >> c / 4).toString(16)
    );
}

// Store database in appData (consistent across Electron & standalone node)
const userDataPath = process.env.APPDATA || (process.platform === 'darwin' ? process.env.HOME + '/Library/Preferences' : process.env.HOME + '/.local/share');
const appDataDir = path.join(userDataPath, 'HilalWholesalerShop');
if (!fs.existsSync(appDataDir)) {
    fs.mkdirSync(appDataDir, { recursive: true });
}
const dbPath = process.env.TEST_DB_PATH
    ? process.env.TEST_DB_PATH
    : ((fs.existsSync(path.join(appDataDir, 'wholesale.db')) || !fs.existsSync(path.join(__dirname, 'wholesale.db')))
        ? path.join(appDataDir, 'wholesale.db')
        : path.join(__dirname, 'wholesale.db'));

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Error opening wholesale SQLite database:', err.message);
    } else {
        console.log('Connected to Wholesale SQLite database at:', dbPath);
        initializeDatabase();
    }
});

function initializeDatabase() {
    db.serialize(() => {
        // High-performance SQLite configuration for wholesale POS and concurrency
        db.run(`PRAGMA journal_mode = WAL`);
        db.run(`PRAGMA synchronous = NORMAL`);
        db.run(`PRAGMA busy_timeout = 10000`);
        db.run(`PRAGMA cache_size = -64000`); // 64MB RAM page cache
        db.run(`PRAGMA temp_store = MEMORY`);
        db.run(`PRAGMA foreign_keys = ON`);
        db.run(`PRAGMA wal_autocheckpoint = 1000`);

        // 1. Users Table
        db.run(`CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            username TEXT NOT NULL UNIQUE,
            password TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'cashier',
            full_name TEXT,
            phone TEXT,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 2. Categories Table
        db.run(`CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL UNIQUE,
            is_pinned INTEGER DEFAULT 0,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 3. Brands Table
        db.run(`CREATE TABLE IF NOT EXISTS brands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL UNIQUE,
            description TEXT,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 4. Measurement Units Table
        db.run(`CREATE TABLE IF NOT EXISTS units (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL UNIQUE,
            symbol TEXT,
            description TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 5. Dynamic Packaging Types Table
        db.run(`CREATE TABLE IF NOT EXISTS packaging_types (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL UNIQUE,
            description TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 6. Products Table
        db.run(`CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            category_id INTEGER NOT NULL,
            brand_id INTEGER,
            name TEXT NOT NULL,
            image TEXT,
            description TEXT,
            is_essential INTEGER DEFAULT 0,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (category_id) REFERENCES categories(id),
            FOREIGN KEY (brand_id) REFERENCES brands(id)
        )`);

        // 7. Product Variants / SKUs Table
        db.run(`CREATE TABLE IF NOT EXISTS product_variants (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            product_id INTEGER NOT NULL,
            sku TEXT NOT NULL UNIQUE,
            barcode TEXT,
            variant_name TEXT NOT NULL,
            base_unit_id INTEGER NOT NULL,
            minimum_stock REAL DEFAULT 10,
            reorder_level REAL DEFAULT 15,
            is_loose_allowed INTEGER DEFAULT 0,
            current_stock REAL DEFAULT 0,
            expiry_date TEXT,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (product_id) REFERENCES products(id),
            FOREIGN KEY (base_unit_id) REFERENCES units(id)
        )`);

        // 8. Product Packagings Table (Dynamic Packaging Rules per SKU)
        db.run(`CREATE TABLE IF NOT EXISTS product_packagings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER NOT NULL,
            conversion_factor REAL NOT NULL DEFAULT 1,
            is_default INTEGER DEFAULT 0,
            purchase_price REAL NOT NULL DEFAULT 0,
            selling_price REAL NOT NULL DEFAULT 0,
            barcode TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE,
            FOREIGN KEY (packaging_type_id) REFERENCES packaging_types(id)
        )`);

        // 9. Inventory Stock Table
        db.run(`CREATE TABLE IF NOT EXISTS inventory_stock (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            variant_id INTEGER NOT NULL UNIQUE,
            quantity REAL DEFAULT 0,
            loose_quantity REAL DEFAULT 0,
            updated_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (variant_id) REFERENCES product_variants(id)
        )`);

        // 10. Stock Movements Table
        db.run(`CREATE TABLE IF NOT EXISTS stock_movements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER,
            movement_type TEXT NOT NULL,
            quantity REAL NOT NULL,
            equivalent_qty REAL NOT NULL,
            reference_id TEXT,
            reference_type TEXT,
            notes TEXT,
            user_id INTEGER,
            device_id TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (variant_id) REFERENCES product_variants(id),
            FOREIGN KEY (packaging_type_id) REFERENCES packaging_types(id)
        )`);

        // 11. Customers Table
        db.run(`CREATE TABLE IF NOT EXISTS customers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            business_name TEXT,
            phone TEXT,
            mobile TEXT,
            address TEXT,
            cnic_ntn TEXT,
            credit_limit REAL DEFAULT 0,
            opening_balance REAL DEFAULT 0,
            balance REAL DEFAULT 0,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 12. Customer Specific Pricing Table
        db.run(`CREATE TABLE IF NOT EXISTS customer_prices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            customer_id INTEGER NOT NULL,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER NOT NULL,
            special_price REAL NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
            FOREIGN KEY (variant_id) REFERENCES product_variants(id),
            FOREIGN KEY (packaging_type_id) REFERENCES packaging_types(id)
        )`);

        // 13. Customer Ledger Table
        db.run(`CREATE TABLE IF NOT EXISTS customer_ledger (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            customer_id INTEGER NOT NULL,
            sale_id INTEGER,
            payment_id INTEGER,
            amount REAL NOT NULL,
            type TEXT NOT NULL,
            description TEXT,
            payment_method TEXT DEFAULT 'cash',
            payment_date TEXT DEFAULT (date('now', 'localtime')),
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (customer_id) REFERENCES customers(id)
        )`);

        // 14. Suppliers Table
        db.run(`CREATE TABLE IF NOT EXISTS suppliers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            company_name TEXT,
            phone TEXT,
            address TEXT,
            opening_balance REAL DEFAULT 0,
            balance REAL DEFAULT 0,
            is_deleted INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 15. Supplier Ledger Table
        db.run(`CREATE TABLE IF NOT EXISTS supplier_ledger (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            supplier_id INTEGER NOT NULL,
            purchase_id INTEGER,
            payment_id INTEGER,
            amount REAL NOT NULL,
            type TEXT NOT NULL,
            description TEXT,
            payment_date TEXT DEFAULT (date('now', 'localtime')),
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
        )`);

        // 16. Sales Table
        db.run(`CREATE TABLE IF NOT EXISTS sales (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            invoice_no TEXT NOT NULL UNIQUE,
            customer_id INTEGER,
            supplier_id INTEGER,
            user_id INTEGER,
            device_id TEXT,
            gross_amount REAL NOT NULL DEFAULT 0,
            discount REAL DEFAULT 0,
            special_discount REAL DEFAULT 0,
            additional_charges REAL DEFAULT 0,
            net_amount REAL NOT NULL DEFAULT 0,
            amount_paid REAL DEFAULT 0,
            initial_amount_paid REAL DEFAULT 0,
            remaining_balance REAL DEFAULT 0,
            status TEXT DEFAULT 'completed',
            payment_status TEXT DEFAULT 'unpaid',
            payment_method TEXT DEFAULT 'cash',
            remarks TEXT,
            is_synced INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (customer_id) REFERENCES customers(id),
            FOREIGN KEY (user_id) REFERENCES users(id)
        )`);

        // 17. Sale Items Table
        db.run(`CREATE TABLE IF NOT EXISTS sale_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            sale_id INTEGER NOT NULL,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER NOT NULL,
            unit_name TEXT,
            quantity REAL NOT NULL,
            price REAL NOT NULL,
            discount REAL DEFAULT 0,
            total REAL NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
            FOREIGN KEY (variant_id) REFERENCES product_variants(id),
            FOREIGN KEY (packaging_type_id) REFERENCES packaging_types(id)
        )`);

        // 18. Sale Returns Table
        db.run(`CREATE TABLE IF NOT EXISTS sale_returns (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            sale_id INTEGER,
            customer_id INTEGER,
            user_id INTEGER,
            total_refund REAL NOT NULL,
            return_type TEXT DEFAULT 'saleable',
            refund_method TEXT DEFAULT 'credit',
            status TEXT DEFAULT 'completed',
            remarks TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (sale_id) REFERENCES sales(id),
            FOREIGN KEY (customer_id) REFERENCES customers(id)
        )`);

        // 19. Sale Return Items Table
        db.run(`CREATE TABLE IF NOT EXISTS sale_return_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            sale_return_id INTEGER NOT NULL,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER NOT NULL,
            quantity REAL NOT NULL,
            refund_price REAL NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (sale_return_id) REFERENCES sale_returns(id) ON DELETE CASCADE
        )`);

        // 20. Purchases Table
        db.run(`CREATE TABLE IF NOT EXISTS purchases (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            supplier_invoice_no TEXT,
            supplier_id INTEGER NOT NULL,
            user_id INTEGER,
            device_id TEXT,
            gross_amount REAL NOT NULL DEFAULT 0,
            discount REAL DEFAULT 0,
            additional_charges REAL DEFAULT 0,
            net_amount REAL NOT NULL DEFAULT 0,
            amount_paid REAL DEFAULT 0,
            remaining_balance REAL DEFAULT 0,
            status TEXT DEFAULT 'completed',
            payment_method TEXT DEFAULT 'cash',
            invoice_date TEXT DEFAULT (date('now', 'localtime')),
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
        )`);

        // 21. Purchase Items Table
        db.run(`CREATE TABLE IF NOT EXISTS purchase_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            purchase_id INTEGER NOT NULL,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER NOT NULL,
            quantity REAL NOT NULL,
            purchase_price REAL NOT NULL,
            total REAL NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
        )`);

        // 22. Purchase Returns Table
        db.run(`CREATE TABLE IF NOT EXISTS purchase_returns (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            purchase_id INTEGER,
            supplier_id INTEGER NOT NULL,
            user_id INTEGER,
            total_amount REAL NOT NULL,
            refund_method TEXT DEFAULT 'credit',
            remarks TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
        )`);

        // 23. Purchase Return Items Table
        db.run(`CREATE TABLE IF NOT EXISTS purchase_return_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            purchase_return_id INTEGER NOT NULL,
            variant_id INTEGER NOT NULL,
            packaging_type_id INTEGER NOT NULL,
            quantity REAL NOT NULL,
            return_price REAL NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (purchase_return_id) REFERENCES purchase_returns(id) ON DELETE CASCADE
        )`);

        // 24. Universal Payments Table
        db.run(`CREATE TABLE IF NOT EXISTS payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            party_type TEXT NOT NULL,
            party_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            payment_method TEXT NOT NULL DEFAULT 'cash',
            reference_no TEXT,
            user_id INTEGER,
            device_id TEXT,
            payment_date TEXT DEFAULT (date('now', 'localtime')),
            notes TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 25. Expenses Table
        db.run(`CREATE TABLE IF NOT EXISTS expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            category TEXT NOT NULL DEFAULT 'Other',
            amount REAL NOT NULL,
            description TEXT NOT NULL,
            payment_method TEXT DEFAULT 'cash',
            expense_date TEXT DEFAULT (date('now', 'localtime')),
            user_id INTEGER,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 26. Cash Register Shifts Table
        db.run(`CREATE TABLE IF NOT EXISTS cash_registers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            user_id INTEGER NOT NULL,
            device_id TEXT,
            opening_cash REAL DEFAULT 0,
            cash_sales REAL DEFAULT 0,
            customer_payments REAL DEFAULT 0,
            cash_refunds REAL DEFAULT 0,
            expenses REAL DEFAULT 0,
            cash_withdrawals REAL DEFAULT 0,
            closing_cash REAL DEFAULT 0,
            expected_cash REAL DEFAULT 0,
            actual_cash REAL DEFAULT 0,
            difference REAL DEFAULT 0,
            status TEXT DEFAULT 'open',
            opened_at DATETIME DEFAULT (datetime('now', 'localtime')),
            closed_at DATETIME,
            FOREIGN KEY (user_id) REFERENCES users(id)
        )`);

        // 27. Devices Table
        db.run(`CREATE TABLE IF NOT EXISTS devices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL UNIQUE,
            device_name TEXT,
            is_registered INTEGER DEFAULT 1,
            last_sync_at DATETIME
        )`);

        // 28. Outbox Transaction Sync Queue Table
        db.run(`CREATE TABLE IF NOT EXISTS sync_queue (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            operation_type TEXT NOT NULL,
            entity_name TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            payload TEXT NOT NULL,
            status TEXT DEFAULT 'PENDING',
            error_message TEXT,
            retry_count INTEGER DEFAULT 0,
            device_id TEXT,
            cloud_acknowledged_at DATETIME,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // Migration: Ensure cloud_acknowledged_at column exists in sync_queue
        db.run("ALTER TABLE sync_queue ADD COLUMN cloud_acknowledged_at DATETIME", () => { });

        // 29. Audit Logs Table
        db.run(`CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT NOT NULL UNIQUE,
            user_id INTEGER,
            username TEXT,
            action TEXT NOT NULL,
            entity_name TEXT,
            entity_id TEXT,
            details TEXT,
            device_id TEXT,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 30. Settings Table
        db.run(`CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )`);

        // 31. WhatsApp Reminders Log Table
        db.run(`CREATE TABLE IF NOT EXISTS whatsapp_reminders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_id INTEGER,
            phone TEXT,
            amount REAL,
            message TEXT,
            has_pdf INTEGER DEFAULT 0,
            status TEXT DEFAULT 'sent',
            sent_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (customer_id) REFERENCES customers(id)
        )`);

        // Indexes for high-speed POS scanning, inventory valuation, ledgers & reporting
        db.run(`CREATE INDEX IF NOT EXISTS idx_variant_sku ON product_variants(sku)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_variant_barcode ON product_variants(barcode)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_variant_prod_id ON product_variants(product_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_packagings_barcode ON product_packagings(barcode)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_packagings_variant ON product_packagings(variant_id)`);
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS uq_packagings_var_type ON product_packagings(variant_id, packaging_type_id)`);

        // Lean sales & sale_items indexes (no duplicates of UNIQUE autoindexes; partial indexes for sparse columns)
        db.run(`CREATE INDEX IF NOT EXISTS idx_sales_supp ON sales(supplier_id) WHERE supplier_id IS NOT NULL`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status) WHERE status != 'completed'`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_sales_cust_rem ON sales(customer_id, remaining_balance)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_sale_items_variant ON sale_items(variant_id)`);

        db.run(`CREATE INDEX IF NOT EXISTS idx_purchases_supp ON purchases(supplier_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_purchases_created ON purchases(created_at)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_purchases_supp_rem ON purchases(supplier_id, remaining_balance)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_purchase_items_pur ON purchase_items(purchase_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_purchase_items_var ON purchase_items(variant_id)`);

        db.run(`CREATE INDEX IF NOT EXISTS idx_cust_ledger ON customer_ledger(customer_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_cust_ledger_date ON customer_ledger(payment_date)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_cust_ledger_sale ON customer_ledger(sale_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_supp_ledger ON supplier_ledger(supplier_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_supp_ledger_date ON supplier_ledger(payment_date)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_supp_ledger_pur ON supplier_ledger(purchase_id)`);

        db.run(`CREATE INDEX IF NOT EXISTS idx_payments_party ON payments(party_type, party_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_payments_method ON payments(payment_method)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_stock_movements_var ON stock_movements(variant_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_cust_prices_cust_var ON customer_prices(customer_id, variant_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_sync_status ON sync_queue(status)`);

        // Migration columns if existing db
        db.run("ALTER TABLE sales ADD COLUMN supplier_id INTEGER", () => { });
        db.run("ALTER TABLE sales ADD COLUMN initial_amount_paid REAL DEFAULT 0", () => { });
        db.run("ALTER TABLE categories ADD COLUMN parent_id INTEGER REFERENCES categories(id)", () => { });
        db.run(`CREATE INDEX IF NOT EXISTS idx_cat_parent ON categories(parent_id)`);
        db.run("ALTER TABLE products ADD COLUMN is_essential INTEGER DEFAULT 0", () => { });
        db.run("ALTER TABLE products ADD COLUMN image TEXT", () => { });
        db.run("ALTER TABLE product_variants ADD COLUMN expiry_date TEXT", () => { });
        db.run(`CREATE INDEX IF NOT EXISTS idx_products_essential ON products(is_essential)`);
        db.run("ALTER TABLE sale_returns ADD COLUMN refund_method TEXT DEFAULT 'credit'", () => { });
        db.run("ALTER TABLE sale_returns ADD COLUMN status TEXT DEFAULT 'completed'", () => { });
        db.run("ALTER TABLE customer_ledger ADD COLUMN return_id INTEGER", () => { });
        db.run("ALTER TABLE sales ADD COLUMN order_status TEXT DEFAULT 'COMPLETED'", () => { });
        db.run("ALTER TABLE sales ADD COLUMN online_order_id TEXT", () => { });
        db.run("ALTER TABLE stock_movements ADD COLUMN is_synced INTEGER DEFAULT 0", () => { });
        db.run("ALTER TABLE customer_ledger ADD COLUMN is_synced INTEGER DEFAULT 0", () => { });
        db.run("ALTER TABLE stock_movements ADD COLUMN quantity_delta REAL", () => {
            db.run(`
                UPDATE stock_movements 
                SET quantity_delta = CASE 
                    WHEN movement_type IN ('PURCHASE', 'OPENING_STOCK', 'RESTOCK', 'RETURN', 'PURCHASE_RETURN_VOID') THEN ABS(COALESCE(equivalent_qty, quantity, 0))
                    WHEN movement_type = 'SALE_RETURN' AND (LOWER(COALESCE(notes, '')) LIKE '%damage%' OR LOWER(COALESCE(notes, '')) LIKE '%scrap%' OR LOWER(COALESCE(notes, '')) LIKE '%quarantin%') THEN 0
                    WHEN movement_type = 'SALE_RETURN' THEN ABS(COALESCE(equivalent_qty, quantity, 0))
                    WHEN movement_type IN ('SALE', 'DAMAGE', 'PURCHASE_RETURN', 'LOSS') THEN -ABS(COALESCE(equivalent_qty, quantity, 0))
                    WHEN movement_type = 'ADJUSTMENT' AND (LOWER(COALESCE(notes, '')) LIKE '%decrease%' OR LOWER(COALESCE(notes, '')) LIKE '%loss%' OR LOWER(COALESCE(notes, '')) LIKE '%damage%' OR LOWER(COALESCE(notes, '')) LIKE '%reduction%') THEN -ABS(COALESCE(equivalent_qty, quantity, 0))
                    WHEN movement_type = 'ADJUSTMENT' THEN ABS(COALESCE(equivalent_qty, quantity, 0))
                    ELSE -ABS(COALESCE(equivalent_qty, quantity, 0))
                END
                WHERE quantity_delta IS NULL
            `, () => { });
        });
        db.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_uuid ON stock_movements(uuid)", () => { });
        db.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_ledger_uuid ON customer_ledger(uuid)", () => { });
        db.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_uuid ON payments(uuid)", () => { });
        db.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_returns_uuid ON sale_returns(uuid)", () => { });
        db.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_purchases_uuid ON purchases(uuid)", () => { });
        db.run("CREATE INDEX IF NOT EXISTS idx_sales_order_status ON sales(order_status) WHERE order_status != 'COMPLETED'", () => { });
        db.run("UPDATE customers SET phone = mobile WHERE (phone IS NULL OR phone = '') AND mobile IS NOT NULL AND mobile != ''", () => { });
        db.run("UPDATE customers SET mobile = phone WHERE (mobile IS NULL OR mobile = '') AND phone IS NOT NULL AND phone != ''", () => { });

        console.log('Wholesale database schema created successfully.');

        // Seed Default Users & Initial Data
        seedInitialData();
    });
}

function seedInitialData() {
    // 1. Seed Users
    db.get("SELECT COUNT(*) as count FROM users", (err, row) => {
        if (row && row.count === 0) {
            const stmt = db.prepare("INSERT INTO users (uuid, username, password, role, full_name, phone) VALUES (?, ?, ?, ?, ?, ?)");
            stmt.run(generateUUID(), 'admin', 'admin123', 'admin', 'System Admin', '03000000000');
            stmt.run(generateUUID(), 'cashier', 'cashier123', 'cashier', 'Main Cashier', '03001112223');
            stmt.finalize();
            console.log('Seeded default Admin and Cashier users.');
        }
    });

    // 2. Seed Measurement Units
    db.get("SELECT COUNT(*) as count FROM units", (err, row) => {
        if (row && row.count === 0) {
            const units = [
                { name: 'PCS', symbol: 'pcs', desc: 'Pieces / Single item' },
                { name: 'KG', symbol: 'kg', desc: 'Kilograms' },
                { name: 'GRAM', symbol: 'g', desc: 'Grams' },
                { name: 'LITER', symbol: 'L', desc: 'Liters' },
                { name: 'ML', symbol: 'ml', desc: 'Milliliters' },
                { name: 'DOZEN', symbol: 'doz', desc: 'Dozen (12 items)' }
            ];
            const stmt = db.prepare("INSERT INTO units (uuid, name, symbol, description) VALUES (?, ?, ?, ?)");
            units.forEach(u => stmt.run(generateUUID(), u.name, u.symbol, u.desc));
            stmt.finalize();
            console.log('Seeded standard measurement units.');
        }
    });

    // 3. Seed Dynamic Packaging Types
    const standardPackagings = [
        'Piece', 'Carton', 'Bag', 'Box', 'Packet', 'Bottle', 'Gallon', 'Tin', 'Can',
        'Pouch', 'Jar', 'Tray', 'Sack', 'Bucket', 'Drum', 'Roll', 'Dozen'
    ];
    standardPackagings.forEach(p => {
        db.get("SELECT id FROM packaging_types WHERE name = ?", [p], (err, row) => {
            if (!row) {
                db.run("INSERT INTO packaging_types (uuid, name, description) VALUES (?, ?, ?)", [generateUUID(), p, `${p} packaging type`]);
            }
        });
    });

    // 4. Seed Initial Categories
    db.get("SELECT COUNT(*) as count FROM categories", (err, row) => {
        if (row && row.count === 0) {
            const categories = [
                'Aata / Flour', 'Sugar', 'Rice', 'Daal / Pulses', 'Cooking Oil', 'Ghee',
                'Tea', 'Spices', 'Biscuits', 'Beverages', 'Sauces', 'Canned Foods',
                'Dry Fruits', 'Bakery', 'Cleaning Products', 'Personal Care', 'Other'
            ];
            const stmt = db.prepare("INSERT INTO categories (uuid, name, is_pinned) VALUES (?, ?, ?)");
            categories.forEach((c, idx) => stmt.run(generateUUID(), c, idx < 6 ? 1 : 0));
            stmt.finalize();
            console.log('Seeded wholesale categories.');
        }
    });

    // 5. Seed Settings
    db.get("SELECT COUNT(*) as count FROM settings", (err, row) => {
        if (row && row.count === 0) {
            const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
            stmt.run('shop_name', 'Hilal Wholesaler Shop');
            stmt.run('shop_address', 'Main Bazaar, Timergara, KP, Pakistan');
            stmt.run('shop_phone', '+92 300 1234567');
            stmt.run('shop_email', 'hilalwholesaler@gmail.com');
            stmt.run('shop_ntn', '1234567-8');
            stmt.run('currency_symbol', 'Rs.');
            stmt.run('bank_accounts', JSON.stringify([
                {
                    bank_name: 'Meezan Bank',
                    account_title: 'Hilal Wholesaler Shop',
                    account_number: '0101-0102030405',
                    iban: 'PK12MEZN0001010102030405',
                    branch: 'Timergara Branch'
                }
            ]));
            stmt.run('device_id', 'DEVICE-CASHIER-01');
            stmt.run('online_sync_enabled', 'false');
            stmt.run('server_url', 'http://localhost:5000');
            stmt.run('wa_bill_template', 'السلام علیکم {customer_name} صاحب،\n\nیہ {shop_name} سے آپ کا بل نمبر *{invoice_no}* ہے۔\n\nکل رقم: Rs. {net_amount}\nوصول شدہ: Rs. {paid_amount}\nبقایا واجب الادا رقم: *Rs. {due_amount}*\n\nشکریہ!\n{shop_name}');
            stmt.run('invoice_prefix', 'INV-');
            stmt.run('next_invoice_number', '1');
            stmt.finalize();
            console.log('Seeded default shop settings.');
        }
    });

    // 6. Seed Sample Wholesaler Customers (if 0)
    db.get("SELECT COUNT(*) as count FROM customers", (err, row) => {
        if (row && row.count === 0) {
            const stmt = db.prepare("INSERT INTO customers (uuid, name, business_name, phone, mobile, address, credit_limit, opening_balance, balance) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
            stmt.run(generateUUID(), 'Hilal Foods Timergara', 'Hilal Traders', '03009876543', '03009876543', 'Main Market, Timergara', 500000, 0, 0);
            stmt.run(generateUUID(), 'Khan Cash & Carry', 'Khan Enterprise', '0945765432', '03123456789', 'Gimer, Dir Lower', 300000, 0, 0);
            stmt.finalize();
            console.log('Seeded initial wholesale customers.');
        }
    });

    // 7. Automatic sample products & suppliers seeding removed so user maintains a completely clean catalog and supplier directory.

    // 8. Enforce Local Machine Timezone (Pakistan Local Time) on Ledgers & Returns
    db.run(`
        CREATE TRIGGER IF NOT EXISTS trg_customer_ledger_fix_utc
        AFTER INSERT ON customer_ledger
        FOR EACH ROW
        WHEN NEW.payment_date = CURRENT_DATE 
          OR NEW.payment_date IS NULL 
          OR NEW.created_at = CURRENT_TIMESTAMP
          OR NEW.created_at IS NULL
        BEGIN
            UPDATE customer_ledger
            SET payment_date = date('now', 'localtime'),
                created_at = datetime('now', 'localtime'),
                payment_method = CASE WHEN NEW.type = 'return' THEN 'credit_note' ELSE NEW.payment_method END
            WHERE id = NEW.id;
        END;
    `);

    db.run(`
        CREATE TRIGGER IF NOT EXISTS trg_sale_returns_fix_utc
        AFTER INSERT ON sale_returns
        FOR EACH ROW
        WHEN NEW.created_at = CURRENT_TIMESTAMP OR NEW.created_at IS NULL
        BEGIN
            UPDATE sale_returns
            SET created_at = datetime('now', 'localtime')
            WHERE id = NEW.id;
        END;
    `);

    db.run(`
        CREATE TRIGGER IF NOT EXISTS trg_supplier_ledger_fix_utc
        AFTER INSERT ON supplier_ledger
        FOR EACH ROW
        WHEN NEW.payment_date = CURRENT_DATE 
          OR NEW.payment_date IS NULL 
          OR NEW.created_at = CURRENT_TIMESTAMP
          OR NEW.created_at IS NULL
        BEGIN
            UPDATE supplier_ledger
            SET payment_date = date('now', 'localtime'),
                created_at = datetime('now', 'localtime')
            WHERE id = NEW.id;
        END;
    `);

    db.run(`
        CREATE TRIGGER IF NOT EXISTS trg_purchase_returns_fix_utc
        AFTER INSERT ON purchase_returns
        FOR EACH ROW
        WHEN NEW.created_at = CURRENT_TIMESTAMP OR NEW.created_at IS NULL
        BEGIN
            UPDATE purchase_returns
            SET created_at = datetime('now', 'localtime')
            WHERE id = NEW.id;
        END;
    `);

    // High-performance indexes for 10,000+ item mini-mart / wholesale catalogs
    const perfIndexes = [
        `CREATE INDEX IF NOT EXISTS idx_products_name ON products(name)`,
        `CREATE INDEX IF NOT EXISTS idx_products_cat_del ON products(category_id, is_deleted)`,
        `CREATE INDEX IF NOT EXISTS idx_products_essential ON products(is_essential, is_deleted)`,
        `CREATE INDEX IF NOT EXISTS idx_variants_prod_del ON product_variants(product_id, is_deleted)`,
        `CREATE INDEX IF NOT EXISTS idx_variants_barcode ON product_variants(barcode)`,
        `CREATE INDEX IF NOT EXISTS idx_variants_sku ON product_variants(sku)`,
        `CREATE INDEX IF NOT EXISTS idx_variants_expiry ON product_variants(expiry_date)`,
        `CREATE INDEX IF NOT EXISTS idx_packagings_variant ON product_packagings(variant_id)`,
        `CREATE INDEX IF NOT EXISTS idx_packagings_barcode ON product_packagings(barcode)`,
        `CREATE INDEX IF NOT EXISTS idx_sales_created_status ON sales(created_at, status)`,
        `CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items(sale_id)`
    ];
    perfIndexes.forEach((sql) => db.run(sql, () => { }));

    // Auto-heal legacy edited invoices in customer_ledger:
    // Sync invoice 'charge' rows to actual sales.net_amount and remove broken 'adjustment' rows
    db.run(`
        UPDATE customer_ledger
        SET amount = (SELECT s.net_amount FROM sales s WHERE s.id = customer_ledger.sale_id)
        WHERE type = 'charge'
          AND sale_id IS NOT NULL
          AND EXISTS (
              SELECT 1 FROM sales s
              WHERE s.id = customer_ledger.sale_id
                AND ABS(COALESCE(s.net_amount, 0) - COALESCE(customer_ledger.amount, 0)) > 0.01
          )
    `, () => { });
    db.run(`
        DELETE FROM customer_ledger
        WHERE type = 'adjustment'
          AND sale_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM sales s WHERE s.id = customer_ledger.sale_id)
    `, () => { });

    // Restore any FIFO/Wasooli payment rows accidentally deleted from payments by older edit-sale logic
    db.run(`
        INSERT INTO payments (id, uuid, party_type, party_id, amount, payment_method, reference_no, user_id, payment_date, notes, created_at)
        SELECT cl.payment_id,
               lower(hex(randomblob(16))),
               'customer',
               cl.customer_id,
               cl.amount,
               COALESCE(cl.payment_method, 'cash'),
               '',
               1,
               COALESCE(cl.payment_date, DATE(cl.created_at)),
               COALESCE(cl.description, 'FIFO Payment received'),
               cl.created_at
        FROM customer_ledger cl
        WHERE cl.type = 'payment'
          AND cl.payment_id IS NOT NULL
          AND cl.amount > 0
          AND (cl.description LIKE '%FIFO%' OR cl.description LIKE '%Wasooli%' OR cl.description LIKE '%recovery%')
          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = cl.payment_id)
    `, () => { });

    // Never keep negative stock values: clamp any existing negative stock back to 0 on startup
    db.run(`UPDATE product_variants SET current_stock = 0 WHERE current_stock < 0`, () => { });
    db.run(`UPDATE inventory_stock SET quantity = 0 WHERE quantity < 0`, () => { });

    // Versioned, verified database migrations (tracks applied versions in schema_migrations)
    runVersionedMigrations(db)
        .then(() => {
            autoMigrateLegacyInvoices(db);
            _resolveMigrationsReady(true);
        })
        .catch((migErr) => {
            console.error('[Migrations] CRITICAL migration failure:', migErr.message);
            _rejectMigrationsReady(migErr);
        });
}

async function runVersionedMigrations(targetDb) {
    const dbRun = (sql, params = []) => new Promise((resolve, reject) => {
        targetDb.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
    const dbAll = (sql, params = []) => new Promise((resolve, reject) => {
        targetDb.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });
    const ensureColumn = async (table, column, definition) => {
        const cols = await dbAll(`PRAGMA table_info(${table})`);
        if (!cols.some(c => c.name === column)) {
            await dbRun(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
    };

    await dbRun(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )
    `);

    const appliedRows = await dbAll(`SELECT version FROM schema_migrations`);
    const appliedSet = new Set(appliedRows.map(r => Number(r.version)));

    const migrations = [
        {
            version: 1,
            name: 'verify_core_columns',
            up: async () => {
                await ensureColumn('products', 'is_essential', 'INTEGER DEFAULT 0');
                await ensureColumn('product_variants', 'expiry_date', 'TEXT');
                await ensureColumn('sales', 'initial_amount_paid', 'REAL');
                await ensureColumn('sales', 'additional_charges', 'REAL DEFAULT 0');
                await ensureColumn('sales', 'special_discount', 'REAL DEFAULT 0');
                await ensureColumn('customer_ledger', 'payment_id', 'INTEGER');
                await ensureColumn('supplier_ledger', 'payment_id', 'INTEGER');
            }
        },
        {
            version: 2,
            name: 'migrate_plaintext_passwords_to_bcrypt',
            up: async () => {
                const users = await dbAll(`SELECT id, password FROM users WHERE password IS NOT NULL AND password != ''`);
                for (const u of users) {
                    const pwd = String(u.password || '');
                    if (!/^\$2[aby]\$\d{2}\$/.test(pwd)) {
                        const hashed = bcrypt.hashSync(pwd, 10);
                        await dbRun(`UPDATE users SET password = ? WHERE id = ?`, [hashed, u.id]);
                    }
                }
            }
        },
        {
            version: 3,
            name: 'clamp_negative_stock_and_sync_edited_ledger',
            up: async () => {
                await dbRun(`UPDATE product_variants SET current_stock = 0 WHERE current_stock < 0`);
                await dbRun(`UPDATE inventory_stock SET quantity = 0 WHERE quantity < 0`);
            }
        },
        {
            version: 4,
            name: 'purchase_returns_audit_and_accounting',
            up: async () => {
                await ensureColumn('purchase_returns', 'status', "TEXT DEFAULT 'posted'");
                await ensureColumn('purchase_returns', 'voided_at', 'DATETIME');
                await ensureColumn('purchase_returns', 'voided_by', 'INTEGER');
                await ensureColumn('purchase_returns', 'void_reason', 'TEXT');
                await ensureColumn('purchase_returns', 'client_request_id', 'TEXT');
                await ensureColumn('purchase_returns', 'applied_purchase_reduction', 'REAL DEFAULT 0');

                await ensureColumn('purchase_return_items', 'purchase_item_id', 'INTEGER');
                await ensureColumn('purchase_return_items', 'equivalent_qty', 'REAL');

                await ensureColumn('supplier_ledger', 'return_id', 'INTEGER');
                await ensureColumn('supplier_ledger', 'refund_method', 'TEXT');

                await dbRun(`
                    CREATE TABLE IF NOT EXISTS purchase_return_allocations (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        purchase_return_id INTEGER NOT NULL,
                        purchase_id INTEGER NOT NULL,
                        amount REAL NOT NULL,
                        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
                        FOREIGN KEY (purchase_return_id) REFERENCES purchase_returns(id) ON DELETE CASCADE,
                        FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
                    )
                `);

                await dbRun(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_returns_client_req ON purchase_returns(client_request_id) WHERE client_request_id IS NOT NULL`);
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_purchase_returns_purchase_id ON purchase_returns(purchase_id)`);
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_purchase_returns_supplier_id ON purchase_returns(supplier_id)`);
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_supplier_ledger_return_id ON supplier_ledger(return_id)`);
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_purchase_return_alloc_ret ON purchase_return_allocations(purchase_return_id)`);
            }
        },
        {
            version: 5,
            name: 'optimize_redundant_and_sparse_indexes',
            up: async () => {
                // Drop exact duplicate & redundant prefix indexes on sales / sale_items
                const redundant = [
                    'uq_sales_uuid',
                    'idx_sales_invoice_no',
                    'idx_sales_inv',
                    'idx_sale_items_sale',
                    'idx_sales_created',
                    'idx_sales_cust',
                    'idx_sales_supp',
                    'idx_sales_status',
                    'idx_sales_order_status'
                ];
                for (const idx of redundant) {
                    await dbRun(`DROP INDEX IF EXISTS ${idx}`);
                }
                // Recreate sparse/low-cardinality indexes as compact partial indexes
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_sales_supp ON sales(supplier_id) WHERE supplier_id IS NOT NULL`);
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status) WHERE status != 'completed'`);
                await dbRun(`CREATE INDEX IF NOT EXISTS idx_sales_order_status ON sales(order_status) WHERE order_status != 'COMPLETED'`);
                await dbRun(`ANALYZE`);
            }
        }
    ];

    for (const mig of migrations) {
        if (appliedSet.has(mig.version)) continue;
        console.log(`[Migrations] Applying v${mig.version}: ${mig.name}...`);
        await mig.up();
        await dbRun(`INSERT INTO schema_migrations (version, name) VALUES (?, ?)`, [mig.version, mig.name]);
        console.log(`[Migrations] Verified v${mig.version}: ${mig.name}`);
    }
}

db.migrationsReady = migrationsReady;

function autoMigrateLegacyInvoices(targetDb) {
    targetDb.get("SELECT value FROM settings WHERE key = 'legacy_invoices_migrated'", [], (err, row) => {
        if (!err && row && row.value === 'true') {
            return; // Already migrated, zero overhead
        }
        try {
            const { executeMigration } = require('./scripts/migrate_invoices');
            executeMigration(targetDb).then((result) => {
                if (result && result.migrated > 0) {
                    console.log(`[Invoice Migration] Successfully auto-migrated ${result.migrated} legacy invoices to clean format.`);
                }
            }).catch((migErr) => {
                console.error('[Invoice Migration] Automatic migration error:', migErr.message);
            });
        } catch (e) {
            console.warn('[Invoice Migration] Auto-migration skipped:', e.message);
        }
    });
}

let isMaintenanceLocked = false;

function cleanAndCompactDatabase(options = {}, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    const cb = typeof callback === 'function' ? callback : () => { };

    // 1. Concurrency Protection: Check if already locked or sync is active
    if (isMaintenanceLocked) {
        console.warn('[Database Maintenance] Maintenance lock active. Request deferred.');
        return cb(null, { skipped: true, reason: 'Maintenance already in progress' });
    }

    try {
        const syncEngine = require('./syncEngine');
        if (syncEngine && typeof syncEngine.isSyncActive === 'function' && syncEngine.isSyncActive()) {
            console.log('[Database Maintenance] Cloud sync is currently active. Maintenance deferred to prevent lock contention.');
            return cb(null, { success: true, skipped: true, reason: 'Cloud sync active' });
        }
    } catch (seErr) { }

    // Acquire database-wide maintenance lock
    isMaintenanceLocked = true;
    const releaseLockAndReturn = (err, result) => {
        isMaintenanceLocked = false;
        cb(err, result);
    };

    const currentDbPath = db.filename || path.join(__dirname, 'wholesale.db');

    // 2. Safe Writable Backup Directory in user-data path
    const backupDir = path.join(path.dirname(currentDbPath), 'Backups');
    try {
        if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    } catch (dirErr) {
        console.error('[Database Maintenance] Failed to access/create backup directory:', dirErr.message);
        return releaseLockAndReturn(new Error(`Backup directory inaccessible: ${dirErr.message}`));
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safetyBackupPath = path.join(backupDir, `wholesale-pre-maintenance-${timestamp}.db`);

    // 3. Pre-Maintenance SQLite Health Check
    db.get("PRAGMA integrity_check", (chkErr, row) => {
        if (chkErr) {
            console.error('[Database Maintenance] Integrity check error:', chkErr.message);
            return releaseLockAndReturn(chkErr);
        }
        const integrityStatus = row ? (row.integrity_check || Object.values(row)[0]) : 'unknown';
        if (integrityStatus !== 'ok') {
            console.error('[Database Maintenance] CRITICAL: PRAGMA integrity_check failed:', integrityStatus);
            return releaseLockAndReturn(new Error(`Database integrity failure: ${integrityStatus}`));
        }

        // 4. Safe Online Backup Handling (WAL Checkpoint + VACUUM INTO)
        // Flush WAL pages into database file before backup
        db.run("PRAGMA wal_checkpoint(TRUNCATE)", (ckptErr) => {
            if (ckptErr) {
                console.error('[Database Maintenance] WAL Checkpoint failed. Aborting maintenance:', ckptErr.message);
                return releaseLockAndReturn(new Error(`WAL Checkpoint failed: ${ckptErr.message}`));
            }

            db.run('VACUUM INTO ?', [safetyBackupPath], (vErr) => {
                if (vErr) {
                    console.error('[Database Maintenance] VACUUM INTO backup failed. Aborting maintenance:', vErr.message);
                    return releaseLockAndReturn(new Error(`Backup creation failed: ${vErr.message}`));
                }

                // Verify backup file was created and is non-empty
                try {
                    const stats = fs.statSync(safetyBackupPath);
                    if (!stats || stats.size === 0) {
                        console.error('[Database Maintenance] Verified backup file is missing or 0 bytes. Aborting.');
                        return releaseLockAndReturn(new Error('Verified backup file is empty'));
                    }
                } catch (statErr) {
                    console.error('[Database Maintenance] Backup verification failed. Aborting maintenance:', statErr.message);
                    return releaseLockAndReturn(statErr);
                }

                console.log(`[Database Maintenance] Verified pre-maintenance backup created: ${path.basename(safetyBackupPath)}`);

                // 5. Cloud Verification & Pruning
                // Select candidates: status = 'SYNCED', cloud_acknowledged_at > 3 days ago, no errors
                const candidateSql = `
                    SELECT uuid FROM sync_queue 
                    WHERE status = 'SYNCED' 
                      AND cloud_acknowledged_at IS NOT NULL 
                      AND cloud_acknowledged_at < datetime('now', '-3 days')
                      AND (error_message IS NULL OR error_message = '')
                      AND status NOT IN ('PENDING', 'FAILED', 'SYNCING')
                    LIMIT 200
                `;

                db.all(candidateSql, async (candErr, candidateRows) => {
                    if (candErr) {
                        console.error('[Database Maintenance] Error reading candidate queue rows:', candErr.message);
                        return releaseLockAndReturn(candErr);
                    }

                    const candidates = (candidateRows || []).map(r => r.uuid);
                    let verifiedUuidsToDelete = [];

                    if (candidates.length > 0) {
                        try {
                            const syncEngine = require('./syncEngine');
                            const serverUrl = await syncEngine.getServerUrl();
                            const verifyRes = await fetch(`${serverUrl}/api/sync/verify`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ uuids: candidates }),
                                signal: AbortSignal.timeout(15000)
                            });

                            if (verifyRes.ok) {
                                const verifyData = await verifyRes.json();
                                if (Array.isArray(verifyData.verifiedUuids)) {
                                    verifiedUuidsToDelete = verifyData.verifiedUuids;
                                }

                                // Self-healing: if cloud does NOT have a locally-claimed SYNCED record,
                                // reset it to PENDING so it is immediately pushed up to the cloud!
                                if (Array.isArray(verifyData.missingUuids) && verifyData.missingUuids.length > 0) {
                                    console.warn(`[Database Maintenance] Detected ${verifyData.missingUuids.length} ghost SYNCED records missing from cloud. Reverting to PENDING!`);
                                    const placeholders = verifyData.missingUuids.map(() => '?').join(',');
                                    db.run(
                                        `UPDATE sync_queue 
                                         SET status = 'PENDING', cloud_acknowledged_at = NULL, updated_at = datetime('now', 'localtime') 
                                         WHERE uuid IN (${placeholders})`,
                                        verifyData.missingUuids,
                                        () => { }
                                    );
                                }
                            } else {
                                console.warn('[Database Maintenance] Cloud verification returned HTTP status', verifyRes.status, '- skipping queue deletion.');
                            }
                        } catch (netErr) {
                            console.warn('[Database Maintenance] Cloud verification offline/unreachable:', netErr.message, '- queue records preserved.');
                        }
                    }

                    const proceedWithVacuum = (prunedCount) => {
                        // Check available disk space before VACUUM
                        let dbSize = 0;
                        try { if (fs.existsSync(currentDbPath)) dbSize = fs.statSync(currentDbPath).size; } catch (e) { }

                        const executeVacuum = () => {
                            db.run("PRAGMA optimize", (optErr) => {
                                if (optErr) console.warn('[Database Maintenance] PRAGMA optimize note:', optErr.message);

                                db.run("VACUUM", (vacErr) => {
                                    if (vacErr) {
                                        console.error('[Database Maintenance] VACUUM error:', vacErr.message);
                                        return releaseLockAndReturn(vacErr);
                                    }
                                    console.log('[Database Maintenance] VACUUM completed successfully. Database defragmented.');

                                    // Log audit record
                                    const logUuid = generateUUID();
                                    const auditDetails = `Pruned ${prunedCount} cloud-verified records (>3d). Safety backup: ${path.basename(safetyBackupPath)}. Defragmented via VACUUM.`;
                                    db.run(
                                        `INSERT INTO audit_logs (uuid, user_id, username, action, entity_name, entity_id, details, created_at)
                                         VALUES (?, 1, 'system', 'DATABASE_MAINTENANCE', 'system', 'compact', ?, datetime('now', 'localtime'))`,
                                        [logUuid, auditDetails],
                                        () => { }
                                    );

                                    // Post-vacuum integrity verification
                                    db.get("PRAGMA integrity_check", (postErr, postRow) => {
                                        const postStatus = postRow ? (postRow.integrity_check || Object.values(postRow)[0]) : 'ok';
                                        if (postStatus !== 'ok') {
                                            console.error('[Database Maintenance] Post-vacuum integrity warning:', postStatus);
                                        }
                                        releaseLockAndReturn(null, {
                                            success: true,
                                            prunedCount,
                                            safetyBackup: path.basename(safetyBackupPath),
                                            integrity: postStatus
                                        });
                                    });
                                });
                            });
                        };

                        if (typeof fs.statfs === 'function') {
                            fs.statfs(path.dirname(currentDbPath), (fsErr, stats) => {
                                if (!fsErr && stats) {
                                    const freeBytes = (stats.bavail || stats.bfree || 0) * (stats.bsize || 4096);
                                    const requiredBytes = Math.max(50 * 1024 * 1024, dbSize * 3);
                                    if (freeBytes < requiredBytes) {
                                        console.warn(`[Database Maintenance] Low disk space (${(freeBytes / 1024 / 1024).toFixed(1)} MB available). Skipping VACUUM.`);
                                        return releaseLockAndReturn(null, { success: true, prunedCount, vacuumSkipped: true, reason: 'Low disk space' });
                                    }
                                }
                                executeVacuum();
                            });
                        } else {
                            executeVacuum();
                        }
                    };

                    // Only delete explicitly cloud-verified UUIDs
                    if (verifiedUuidsToDelete.length > 0) {
                        const placeholders = verifiedUuidsToDelete.map(() => '?').join(',');
                        db.run(
                            `DELETE FROM sync_queue WHERE uuid IN (${placeholders})`,
                            verifiedUuidsToDelete,
                            function (delErr) {
                                const deletedCount = this ? (this.changes || 0) : 0;
                                console.log(`[Database Maintenance] Pruned ${deletedCount} cloud-verified SYNCED records.`);
                                proceedWithVacuum(deletedCount);
                            }
                        );
                    } else {
                        proceedWithVacuum(0);
                    }
                });
            });
        });
    });
}

db.cleanAndCompactDatabase = cleanAndCompactDatabase;
db.isMaintenanceRunning = () => isMaintenanceLocked;

module.exports = db;

