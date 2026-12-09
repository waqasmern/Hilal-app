const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// Point TEST_DB_PATH & APPDATA to an isolated temp dir so production DB is NEVER touched
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hilal-pr-test-'));
process.env.APPDATA = tmpDir;
process.env.TEST_DB_PATH = path.join(tmpDir, 'test_purchase_returns.sqlite');
const TEST_PORT = 5591;
process.env.PORT = String(TEST_PORT);

const db = require('../database');

function apiRequest(method, urlPath, body = null, token = null) {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : null;
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

        const req = http.request({
            hostname: '127.0.0.1',
            port: TEST_PORT,
            path: urlPath,
            method,
            headers
        }, (res) => {
            let raw = '';
            res.on('data', chunk => { raw += chunk; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(raw); } catch (_) { json = raw; }
                resolve({ status: res.statusCode, body: json });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

const dbGet = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
});
const dbAll = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
});
const dbRun = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
    });
});

async function runTests() {
    console.log('=== Purchase Return Integration Test Suite ===');
    console.log('Isolated APPDATA:', process.env.APPDATA);

    // Require server.js so it attaches routes and listens on TEST_PORT
    require('../server');
    await db.migrationsReady;

    // Wait briefly for server.listen to bind
    for (let i = 0; i < 30; i++) {
        try {
            const ping = await apiRequest('GET', '/api/health');
            if (ping.status === 200) break;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 150));
    }

    // 1. Verify v4 migration applied
    const mig = await dbGet("SELECT * FROM schema_migrations WHERE version = 4");
    assert(mig && mig.name === 'purchase_returns_audit_and_accounting', 'Migration v4 must be applied');
    console.log('PASS 1: Migration v4 verified');

    // Login as seeded admin (admin / admin123)
    const loginRes = await apiRequest('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
    assert.strictEqual(loginRes.status, 200, 'Admin login must succeed');
    const adminToken = loginRes.body.token;

    // Create a cashier user for RBAC void check
    await apiRequest('POST', '/api/users', {
        username: 'cashier_test',
        password: 'password123',
        role: 'cashier',
        full_name: 'Test Cashier'
    }, adminToken);
    const cashierLogin = await apiRequest('POST', '/api/auth/login', { username: 'cashier_test', password: 'password123' });
    const cashierToken = cashierLogin.body.token;

    // Seed supplier, category, product, variant, packaging (Carton x12)
    const supRes = await apiRequest('POST', '/api/suppliers', {
        name: 'Test Mill Supplier',
        company_name: 'Test Foods',
        phone: '03001234567',
        address: 'Timergara',
        opening_balance: 0
    }, adminToken);
    assert.strictEqual(supRes.status, 200, 'Supplier creation must succeed');
    const supplierId = supRes.body.id;

    const baseUnit = await dbGet("SELECT id FROM units LIMIT 1")
        || { id: (await dbRun("INSERT INTO units (name, symbol) VALUES ('Piece', 'pcs')")).lastID };
    const catRes = await dbRun("INSERT INTO categories (uuid, name) VALUES ('cat-pr-test', 'Test Cat')");
    const prodRes = await dbRun("INSERT INTO products (uuid, name, category_id) VALUES ('prod-pr-test', 'Test Pasta', ?)", [catRes.lastID]);
    const varRes = await dbRun("INSERT INTO product_variants (uuid, product_id, sku, variant_name, base_unit_id, current_stock) VALUES ('var-pr-test', ?, 'SKU-PR-1', 'Standard', ?, 0)", [prodRes.lastID, baseUnit.id]);
    const variantId = varRes.lastID;
    await dbRun("INSERT INTO inventory_stock (uuid, variant_id, quantity) VALUES ('inv-pr-test', ?, 0)", [variantId]);

    const ptPiece = await dbGet("SELECT id FROM packaging_types WHERE LOWER(name) LIKE '%piece%' OR LOWER(name) LIKE '%pcs%' LIMIT 1")
        || { id: (await dbRun("INSERT INTO packaging_types (name) VALUES ('Piece')")).lastID };
    const ptCarton = await dbGet("SELECT id FROM packaging_types WHERE LOWER(name) LIKE '%carton%' LIMIT 1")
        || { id: (await dbRun("INSERT INTO packaging_types (name) VALUES ('Carton')")).lastID };

    await dbRun("INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, purchase_price, selling_price) VALUES ('pp-pr-1', ?, ?, 1, 100, 120)", [variantId, ptPiece.id]);
    await dbRun("INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, purchase_price, selling_price) VALUES ('pp-pr-2', ?, ?, 12, 1000, 1200)", [variantId, ptCarton.id]);

    // 2. Create Partially Paid Purchase Bill: 10 Cartons (120 pcs) @ 1000 = 10,000, Paid 4,000, Remaining 6,000
    const purRes = await apiRequest('POST', '/api/purchases', {
        supplier_id: supplierId,
        supplier_invoice_no: 'BILL-PR-001',
        invoice_date: '2026-12-09',
        gross_amount: 10000,
        discount: 0,
        additional_charges: 0,
        net_amount: 10000,
        amount_paid: 4000,
        payment_method: 'cash',
        items: [{ variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 10, purchase_price: 1000, total: 10000 }]
    }, adminToken);
    assert.strictEqual(purRes.status, 200, 'Purchase creation must succeed');
    const purchaseId = purRes.body.purchaseId || purRes.body.id;

    let purDetail = await apiRequest('GET', `/api/purchases/${purchaseId}`, null, adminToken);
    assert.strictEqual(purDetail.status, 200);
    assert.strictEqual(purDetail.body.items[0].remaining_returnable_qty, 10);
    const purchaseItemId = purDetail.body.items[0].id;

    // 3. Post Credit Return: 3 Cartons (36 pcs) @ 1000 = 3,000
    const reqKey1 = 'idemp-credit-001';
    const ret1 = await apiRequest('POST', '/api/purchases/returns', {
        purchase_id: purchaseId,
        supplier_id: supplierId,
        refund_method: 'credit',
        remarks: 'Damaged cartons',
        client_request_id: reqKey1,
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 3, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(ret1.status, 200, `Credit return must succeed: ${JSON.stringify(ret1.body)}`);
    const creditReturnId = ret1.body.returnId;
    assert.strictEqual(ret1.body.applied_purchase_reduction, 3000);

    // Verify stock = 120 - 36 = 84, supplier.balance = 3000, purchase.remaining_balance = 3000, amount_paid = 4000
    let vRow = await dbGet("SELECT current_stock FROM product_variants WHERE id = ?", [variantId]);
    let sRow = await dbGet("SELECT balance FROM suppliers WHERE id = ?", [supplierId]);
    let pRow = await dbGet("SELECT amount_paid, remaining_balance FROM purchases WHERE id = ?", [purchaseId]);
    assert.strictEqual(vRow.current_stock, 84, 'Stock must be 84 after returning 3 cartons');
    assert.strictEqual(sRow.balance, 3000, 'Supplier balance must be 3000');
    assert.strictEqual(pRow.remaining_balance, 3000, 'Purchase remaining_balance must be 3000');
    assert.strictEqual(pRow.amount_paid, 4000, 'Purchase amount_paid must remain 4000 (no double-counting)');
    console.log('PASS 2: Partially paid purchase + credit return accounting verified');

    // 4. Duplicate request idempotency test
    const dupRes = await apiRequest('POST', '/api/purchases/returns', {
        purchase_id: purchaseId,
        supplier_id: supplierId,
        refund_method: 'credit',
        remarks: 'Damaged cartons',
        client_request_id: reqKey1,
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 3, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(dupRes.status, 200);
    assert.strictEqual(dupRes.body.duplicate, true, 'Duplicate client_request_id must return duplicate=true');
    assert.strictEqual(dupRes.body.returnId, creditReturnId);
    vRow = await dbGet("SELECT current_stock FROM product_variants WHERE id = ?", [variantId]);
    assert.strictEqual(vRow.current_stock, 84, 'Duplicate request must NOT deduct stock again');
    console.log('PASS 3: Duplicate request idempotency verified');

    // 5. Over-return rejection test (only 7 cartons left; trying 8 must fail)
    const overRes = await apiRequest('POST', '/api/purchases/returns', {
        purchase_id: purchaseId,
        supplier_id: supplierId,
        refund_method: 'credit',
        client_request_id: 'over-return-001',
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 8, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(overRes.status, 400, 'Returning more than remaining returnable qty must fail with 400');
    console.log('PASS 4: Over-return quantity enforcement verified');

    // 6. Concurrent LAN race test: two simultaneous 5-carton returns when only 7 remain -> exactly 1 succeeds, 1 fails
    const [raceA, raceB] = await Promise.all([
        apiRequest('POST', '/api/purchases/returns', {
            purchase_id: purchaseId,
            supplier_id: supplierId,
            refund_method: 'credit',
            client_request_id: 'race-001',
            items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 5, return_price: 1000 }]
        }, adminToken),
        apiRequest('POST', '/api/purchases/returns', {
            purchase_id: purchaseId,
            supplier_id: supplierId,
            refund_method: 'credit',
            client_request_id: 'race-002',
            items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 5, return_price: 1000 }]
        }, adminToken)
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort();
    assert.deepStrictEqual(raceStatuses, [200, 400], `Concurrent race must allow 1 and reject 1, got ${JSON.stringify(raceStatuses)}`);
    const raceWinnerId = raceA.status === 200 ? raceA.body.returnId : raceB.body.returnId;
    // Supplier balance was 3000, credit return was 5000 -> balance = -2000 (advance), bill remaining_balance clamped at 0!
    sRow = await dbGet("SELECT balance FROM suppliers WHERE id = ?", [supplierId]);
    pRow = await dbGet("SELECT remaining_balance FROM purchases WHERE id = ?", [purchaseId]);
    assert.strictEqual(sRow.balance, -2000, 'Supplier balance must become -2000 advance');
    assert.strictEqual(pRow.remaining_balance, 0, 'Bill remaining_balance must clamp at 0');
    console.log('PASS 5: Concurrent LAN race protection + advance credit verified');

    // 7. Cash Refund Return: remaining 2 cartons @ 1000 = 2,000 (cash)
    const cashRet = await apiRequest('POST', '/api/purchases/returns', {
        purchase_id: purchaseId,
        supplier_id: supplierId,
        refund_method: 'cash',
        remarks: 'Cash refund on remaining 2 cartons',
        client_request_id: 'cash-ret-001',
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 2, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(cashRet.status, 200, `Cash refund return must succeed: ${JSON.stringify(cashRet.body)}`);
    const cashReturnId = cashRet.body.returnId;

    sRow = await dbGet("SELECT balance FROM suppliers WHERE id = ?", [supplierId]);
    assert.strictEqual(sRow.balance, -2000, 'Cash refund must leave supplier payable balance unchanged (-2000)');

    // Verify Supplier Ledger running balance reconciles with supplier.balance AND both entries are traceable!
    let ledgerRes = await apiRequest('GET', `/api/suppliers/${supplierId}/ledger`, null, adminToken);
    assert.strictEqual(ledgerRes.status, 200);
    const lastRunning = ledgerRes.body.ledger[ledgerRes.body.ledger.length - 1].running_balance;
    assert.strictEqual(lastRunning, sRow.balance, `Ledger running_balance (${lastRunning}) must equal supplier.balance (${sRow.balance})`);
    const cashEntries = ledgerRes.body.ledger.filter(r => r.return_id === cashReturnId);
    assert.strictEqual(cashEntries.length, 2, 'Cash refund must have 2 separately traceable ledger entries (return + return_cash_refund)');
    assert.strictEqual(cashEntries[0].type, 'return');
    assert.strictEqual(cashEntries[1].type, 'return_cash_refund');
    console.log('PASS 6: Cash refund paired ledger traceability & running balance reconciliation verified');

    // 8. Verify GET /api/purchases/returns & GET /api/purchases/returns/:id
    const listRes = await apiRequest('GET', '/api/purchases/returns', null, adminToken);
    assert.strictEqual(listRes.status, 200);
    assert(listRes.body.length >= 3, 'Returns list must include all posted returns');
    const dnRes = await apiRequest('GET', `/api/purchases/returns/${creditReturnId}`, null, adminToken);
    assert.strictEqual(dnRes.status, 200);
    assert.strictEqual(dnRes.body.items.length, 1);
    console.log('PASS 7: Return history & Debit Note detail endpoints verified');

    // 9. Admin-only Edit Purchase Return (PUT /api/purchases/returns/:id)
    // Cashier cannot edit (403)
    const cashierEdit = await apiRequest('PUT', `/api/purchases/returns/${creditReturnId}`, {
        refund_method: 'credit',
        remarks: 'Unauthorized edit',
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 2, return_price: 1000 }]
    }, cashierToken);
    assert.strictEqual(cashierEdit.status, 403, 'Non-admin edit must be rejected with 403');

    // Admin edits cashReturnId (currently 2 cartons cash) -> switch to 1 carton credit (1,000)
    // Before edit: supplier.balance = -2000, stock = 0 (120 - 36 - 60 - 24 = 0), bill remaining = 0
    const editRes1 = await apiRequest('PUT', `/api/purchases/returns/${cashReturnId}`, {
        refund_method: 'credit',
        remarks: 'Edited from 2 cash to 1 credit',
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 1, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(editRes1.status, 200, `Admin edit must succeed: ${JSON.stringify(editRes1.body)}`);
    vRow = await dbGet("SELECT current_stock FROM product_variants WHERE id = ?", [variantId]);
    sRow = await dbGet("SELECT balance FROM suppliers WHERE id = ?", [supplierId]);
    ledgerRes = await apiRequest('GET', `/api/suppliers/${supplierId}/ledger`, null, adminToken);
    assert.strictEqual(vRow.current_stock, 12, 'Stock must increase by 12 pcs after reducing return from 2 to 1 carton');
    assert.strictEqual(sRow.balance, -3000, 'Supplier balance must move from -2000 to -3000 after switching to 1000 credit');
    assert.strictEqual(ledgerRes.body.ledger[ledgerRes.body.ledger.length - 1].running_balance, -3000, 'Ledger running balance must reconcile after edit');

    // Switch back to 2 cartons cash so subsequent void test runs identically
    const editRes2 = await apiRequest('PUT', `/api/purchases/returns/${cashReturnId}`, {
        refund_method: 'cash',
        remarks: 'Switched back to 2 cartons cash',
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 2, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(editRes2.status, 200, 'Switching back to cash must succeed');
    sRow = await dbGet("SELECT balance FROM suppliers WHERE id = ?", [supplierId]);
    assert.strictEqual(sRow.balance, -2000, 'Supplier balance must return to -2000');
    console.log('PASS 8: Admin-only edit return (qty + settlement mode switch + reconciliation) verified');

    // 10. Admin-only Void RBAC + Reversal Verification (Credit & Cash)
    const cashierVoid = await apiRequest('POST', `/api/purchases/returns/${creditReturnId}/void`, { reason: 'Not allowed' }, cashierToken);
    assert.strictEqual(cashierVoid.status, 403, 'Non-admin void must be rejected with 403');

    // Void the raceWinner (5 cartons credit) and cashReturn (2 cartons cash) and creditReturn (3 cartons credit)
    for (const rid of [cashReturnId, raceWinnerId, creditReturnId]) {
        const vRes = await apiRequest('POST', `/api/purchases/returns/${rid}/void`, { reason: 'Test reversal' }, adminToken);
        assert.strictEqual(vRes.status, 200, `Admin void for #${rid} must succeed: ${JSON.stringify(vRes.body)}`);
    }

    // Editing a voided return must fail with 400
    const editVoided = await apiRequest('PUT', `/api/purchases/returns/${creditReturnId}`, {
        refund_method: 'credit',
        items: [{ purchase_item_id: purchaseItemId, variant_id: variantId, packaging_type_id: ptCarton.id, quantity: 1, return_price: 1000 }]
    }, adminToken);
    assert.strictEqual(editVoided.status, 400, 'Editing a voided return must be rejected with 400');

    // Double-void must fail with 400
    const dblVoid = await apiRequest('POST', `/api/purchases/returns/${creditReturnId}/void`, { reason: 'Double void' }, adminToken);
    assert.strictEqual(dblVoid.status, 400, 'Double-void must be rejected with 400');

    // After voiding all 3 returns:
    // - All 3 rows still exist in purchase_returns with status = 'void' (never hard-deleted!)
    // - Stock restored back to 120 pcs
    // - Supplier balance restored back to 6,000
    // - Purchase remaining_balance restored back to 6,000
    // - Remaining returnable qty restored back to 10
    // - Ledger running_balance === 6,000 === supplier.balance
    const allRets = await dbAll("SELECT status FROM purchase_returns WHERE purchase_id = ?", [purchaseId]);
    assert.strictEqual(allRets.length, 3, 'Posted returns must never be permanently deleted');
    assert(allRets.every(r => r.status === 'void'), 'All voided returns must have status=void');

    vRow = await dbGet("SELECT current_stock FROM product_variants WHERE id = ?", [variantId]);
    sRow = await dbGet("SELECT balance FROM suppliers WHERE id = ?", [supplierId]);
    pRow = await dbGet("SELECT remaining_balance FROM purchases WHERE id = ?", [purchaseId]);
    purDetail = await apiRequest('GET', `/api/purchases/${purchaseId}`, null, adminToken);
    ledgerRes = await apiRequest('GET', `/api/suppliers/${supplierId}/ledger`, null, adminToken);
    const finalRunning = ledgerRes.body.ledger[ledgerRes.body.ledger.length - 1].running_balance;

    assert.strictEqual(vRow.current_stock, 120, 'Stock must be fully restored to 120');
    assert.strictEqual(sRow.balance, 6000, 'Supplier balance must be fully restored to 6000');
    assert.strictEqual(pRow.remaining_balance, 6000, 'Purchase remaining_balance must be fully restored to 6000');
    assert.strictEqual(purDetail.body.items[0].remaining_returnable_qty, 10, 'Returnable qty must be restored to 10');
    assert.strictEqual(finalRunning, 6000, `Final ledger running_balance (${finalRunning}) must equal 6000`);
    console.log('PASS 9: Admin-only void reversals, audit preservation & full balance/stock restoration verified');

    console.log('\nALL 9 INTEGRATION TESTS PASSED!');
    process.exit(0);
}

runTests().catch(err => {
    console.error('\nTEST FAILED:', err);
    process.exit(1);
});
