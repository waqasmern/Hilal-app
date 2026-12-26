const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const db = require('./database');
const syncEngine = require('./syncEngine');
const whatsappService = require('./services/whatsappService');
const reminderService = require('./services/reminderService');
const schedulerService = require('./services/schedulerService');
const emailService = require('./services/emailService');

const app = express();
const PORT = process.env.PORT || 5000;

const multer = require('multer');

// Configure AppData Directory on File System (keeps database small & fast, stores persistent secrets)
const userDataPath = process.env.APPDATA || (process.platform === 'darwin' ? process.env.HOME + '/Library/Preferences' : process.env.HOME + '/.local/share');
const appSecretDir = path.join(userDataPath, 'HilalWholesalerShop');
if (!fs.existsSync(appSecretDir)) {
    fs.mkdirSync(appSecretDir, { recursive: true });
}

// Strong JWT Secret: prefer process.env.JWT_SECRET, else auto-generate and persist a 64-byte random secret per installation
function resolveJwtSecret() {
    if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 32) {
        return process.env.JWT_SECRET.trim();
    }
    const secretFile = path.join(appSecretDir, '.jwt_secret');
    try {
        if (fs.existsSync(secretFile)) {
            const existing = fs.readFileSync(secretFile, 'utf8').trim();
            if (existing.length >= 32) return existing;
        }
        const generated = crypto.randomBytes(64).toString('hex');
        fs.writeFileSync(secretFile, generated, { mode: 0o600 });
        return generated;
    } catch (e) {
        return crypto.randomBytes(64).toString('hex');
    }
}
const JWT_SECRET = resolveJwtSecret();

function isValidImageMagicBytes(filePath) {
    try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(12);
        const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
        fs.closeSync(fd);
        if (bytesRead < 4) return false;
        const isJpeg = buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
        const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
        const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
        const isWebp = bytesRead >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
        return isJpeg || isPng || isGif || isWebp;
    } catch {
        return false;
    }
}

const baseImagesDir = path.join(appSecretDir, 'images');

const productImagesDir = path.join(baseImagesDir, 'products');
if (!fs.existsSync(productImagesDir)) {
    fs.mkdirSync(productImagesDir, { recursive: true });
}

// Ensure local project images/products also exists
const localImagesDir = path.join(__dirname, 'images', 'products');
if (!fs.existsSync(localImagesDir)) {
    fs.mkdirSync(localImagesDir, { recursive: true });
}

// Serve static image files
app.use('/images', express.static(baseImagesDir));
if (baseImagesDir !== path.join(__dirname, 'images')) {
    app.use('/images', express.static(path.join(__dirname, 'images')));
}

// Multer Storage for Product Images
const productStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, productImagesDir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
        cb(null, 'prod-' + uniqueSuffix + ext);
    }
});

const uploadProductImage = multer({
    storage: productStorage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
    fileFilter: (req, file, cb) => {
        if (!file.mimetype || file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Only image files are allowed!'), false);
        }
    }
});

app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

// Upload API Endpoint (Admin authenticated + binary magic-byte image verification)
app.post('/api/upload', authenticateToken, requireAdmin, (req, res) => {
    uploadProductImage.single('image')(req, res, (err) => {
        if (err) {
            console.error('Image upload error:', err.message);
            return res.status(400).json({ error: err.message || 'Image upload failed' });
        }
        if (!req.file) {
            return res.status(400).json({ error: 'No image file uploaded' });
        }
        if (!isValidImageMagicBytes(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (_) { }
            return res.status(400).json({ error: 'Invalid image file content. Only real JPEG, PNG, GIF, or WebP images are allowed.' });
        }
        const imageUrl = `/images/products/${req.file.filename}`;
        // If AppData and local directory are different, also mirror to local for dev convenience
        try {
            const localCopy = path.join(localImagesDir, req.file.filename);
            if (req.file.path !== localCopy) {
                fs.copyFileSync(req.file.path, localCopy);
            }
        } catch (copyErr) { }

        res.json({ success: true, url: imageUrl, filename: req.file.filename });
    });
});

// Database Maintenance Write Guard: Protect active billing & writes during compaction
app.use((req, res, next) => {
    if (typeof db.isMaintenanceRunning === 'function' && db.isMaintenanceRunning()) {
        const isWrite = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method);
        const isMaintenanceEndpoint = req.path.startsWith('/api/system/compact') || req.path.startsWith('/api/system/backup');
        if (isWrite && !isMaintenanceEndpoint) {
            return res.status(503).json({ error: 'Database maintenance in progress. Please retry in a few seconds.' });
        }
    }
    next();
});

// In-Memory Fast Cache for Master Data (Settings, Packaging Types, Units)
const masterCache = {
    settings: null,
    units: null,
    packagingTypes: null
};

function generateUUID() {
    return crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
        (c ^ crypto.randomBytes(1)[0] & 15 >> c / 4).toString(16)
    );
}

// ─── Local Timezone Helpers (Strictly Pakistan Local Time) ─────────────────────
function getLocalDate() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getLocalNow() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Authoritative server-side lookup of packaging conversion_factor from product_packagings.
 * Never trusts client-supplied item.conversion_factor.
 */
function resolveServerConversionFactors(items = []) {
    return new Promise((resolve, reject) => {
        const variantIds = Array.from(new Set(
            (items || []).map(it => parseInt(it.variant_id, 10)).filter(n => !isNaN(n) && n > 0)
        ));
        if (variantIds.length === 0) return resolve(new Map());
        const placeholders = variantIds.map(() => '?').join(',');
        db.all(
            `SELECT variant_id, packaging_type_id, conversion_factor
             FROM product_packagings
             WHERE variant_id IN (${placeholders})`,
            variantIds,
            (err, rows) => {
                if (err) return reject(err);
                const factorMap = new Map();
                (rows || []).forEach(r => {
                    const key = `${r.variant_id}:${r.packaging_type_id}`;
                    const f = parseFloat(r.conversion_factor);
                    factorMap.set(key, (!isNaN(f) && f > 0) ? f : 1);
                });
                resolve(factorMap);
            }
        );
    });
}

function getAuthoritativeFactor(factorMap, variantId, packagingTypeId) {
    if (!factorMap) return 1;
    const key = `${parseInt(variantId, 10)}:${parseInt(packagingTypeId, 10)}`;
    const found = factorMap.get(key);
    return (found !== undefined && found > 0) ? found : 1;
}

// ─── JWT Authentication Middleware ─────────────────────────────────────────
function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token || token === 'null' || token === 'undefined') {
        return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.status(401).json({ error: 'Invalid or expired token. Please log in again.' });
        req.user = user;
        next();
    });
}

function requireAdmin(req, res, next) {
    if (req.user && req.user.role === 'admin') {
        next();
    } else {
        res.status(403).json({ error: 'Access denied: Admin role required' });
    }
}

function logAudit(userId, username, action, entityName = null, entityId = null, details = null, deviceId = 'DEVICE-CASHIER-01') {
    const uuid = generateUUID();
    db.run(
        `INSERT INTO audit_logs (uuid, user_id, username, action, entity_name, entity_id, details, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid, userId, username, action, entityName, String(entityId || ''), typeof details === 'object' ? JSON.stringify(details) : details, deviceId]
    );
}

// ─── HEALTH CHECK ROUTE ───────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'Hilal Wholesaler API', timestamp: new Date().toISOString() });
});

// ─── AUTHENTICATION ROUTES ──────────────────────────────────────────────────
app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }

    db.get("SELECT * FROM users WHERE username = ? AND is_deleted = 0", [username], (err, user) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!user) {
            return res.status(401).json({ error: 'Invalid username or password' });
        }

        const storedPwd = String(user.password || '');
        const isBcryptHash = /^\$2[aby]\$\d{2}\$/.test(storedPwd);
        let passwordValid = false;
        if (isBcryptHash) {
            passwordValid = bcrypt.compareSync(String(password), storedPwd);
        } else {
            passwordValid = storedPwd === String(password);
            // Automatically migrate legacy plain-text password to bcrypt hash on successful login
            if (passwordValid) {
                const hashed = bcrypt.hashSync(String(password), 10);
                db.run("UPDATE users SET password = ? WHERE id = ?", [hashed, user.id], () => { });
            }
        }

        if (!passwordValid) {
            return res.status(401).json({ error: 'Invalid username or password' });
        }

        const payload = { id: user.id, uuid: user.uuid, username: user.username, role: user.role, full_name: user.full_name };
        const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '60d' });

        logAudit(user.id, user.username, 'USER_LOGIN', 'users', user.id, 'User logged in successfully');
        res.json({ token, user: payload });
    });
});

app.get('/api/auth/me', authenticateToken, (req, res) => {
    res.json({ user: req.user });
});

// ─── MASTER DATA: CATEGORIES, BRANDS, UNITS, PACKAGING TYPES ─────────────────
app.get('/api/categories', (req, res) => {
    const query = `
        SELECT 
            c.*, 
            p.name as parent_name,
            (SELECT COUNT(*) FROM products pr WHERE pr.category_id = c.id AND pr.is_deleted = 0) as product_count,
            (SELECT COUNT(*) FROM categories sub WHERE sub.parent_id = c.id AND sub.is_deleted = 0) as subcategory_count
        FROM categories c
        LEFT JOIN categories p ON c.parent_id = p.id
        WHERE c.is_deleted = 0 
        ORDER BY c.parent_id IS NOT NULL, c.name ASC
    `;
    db.all(query, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/categories', authenticateToken, requireAdmin, (req, res) => {
    const { name, is_pinned, parent_id } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Category name required' });
    const cleanName = name.trim();
    const parentIdVal = parent_id ? parseInt(parent_id) : null;
    const uuid = generateUUID();
    db.run(
        "INSERT INTO categories (uuid, name, is_pinned, parent_id) VALUES (?, ?, ?, ?)",
        [uuid, cleanName, is_pinned ? 1 : 0, parentIdVal],
        function (err) {
            if (err) {
                if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Category already exists' });
                return res.status(500).json({ error: err.message });
            }
            logAudit(req.user.id, req.user.username, 'CREATE_CATEGORY', 'categories', this.lastID, cleanName);
            res.json({ id: this.lastID, uuid, name: cleanName, is_pinned, parent_id: parentIdVal });
        }
    );
});

app.put('/api/categories/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { name, is_pinned, parent_id } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Category name required' });
    const cleanName = name.trim();
    const parentIdVal = parent_id ? parseInt(parent_id) : null;

    if (parentIdVal && parseInt(id) === parentIdVal) {
        return res.status(400).json({ error: 'Category cannot be its own parent' });
    }

    db.run(
        "UPDATE categories SET name = ?, is_pinned = ?, parent_id = ? WHERE id = ?",
        [cleanName, is_pinned ? 1 : 0, parentIdVal, id],
        function (err) {
            if (err) {
                if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Category already exists' });
                return res.status(500).json({ error: err.message });
            }
            logAudit(req.user.id, req.user.username, 'UPDATE_CATEGORY', 'categories', id, cleanName);
            res.json({ id: parseInt(id), name: cleanName, parent_id: parentIdVal });
        }
    );
});

app.delete('/api/categories/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    db.get("SELECT COUNT(*) as count FROM categories WHERE parent_id = ? AND is_deleted = 0", [id], (err, subRow) => {
        if (err) return res.status(500).json({ error: err.message });
        if (subRow && subRow.count > 0) {
            return res.status(400).json({ error: `Cannot delete: ${subRow.count} sub-categories belong to this category` });
        }

        db.get("SELECT COUNT(*) as count FROM products WHERE category_id = ? AND is_deleted = 0", [id], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            if (row && row.count > 0) {
                return res.status(400).json({ error: `Cannot delete: ${row.count} products are currently linked to this category` });
            }
            db.run("UPDATE categories SET is_deleted = 1 WHERE id = ?", [id], function (err) {
                if (err) return res.status(500).json({ error: err.message });
                logAudit(req.user.id, req.user.username, 'DELETE_CATEGORY', 'categories', id, 'Soft-deleted');
                res.json({ success: true });
            });
        });
    });
});

app.get('/api/brands', (req, res) => {
    db.all("SELECT * FROM brands WHERE is_deleted = 0 ORDER BY name ASC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/brands', authenticateToken, requireAdmin, (req, res) => {
    const { name, description } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Brand name required' });
    const uuid = generateUUID();
    db.run("INSERT INTO brands (uuid, name, description) VALUES (?, ?, ?)", [uuid, name.trim(), description], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: this.lastID, uuid, name: name.trim(), description });
    });
});

app.get('/api/units', (req, res) => {
    if (masterCache.units) {
        return res.json(masterCache.units);
    }
    const query = `
        SELECT u.*, 
            (SELECT COUNT(*) FROM product_variants pv WHERE pv.base_unit_id = u.id AND pv.is_deleted = 0) as product_count
        FROM units u
        ORDER BY u.name ASC
    `;
    db.all(query, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        masterCache.units = rows || [];
        res.json(rows);
    });
});

app.post('/api/units', authenticateToken, requireAdmin, (req, res) => {
    const { name, symbol, description } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Measurement unit name is required' });
    const cleanName = name.trim();
    const cleanSymbol = symbol && symbol.trim() ? symbol.trim().toUpperCase() : cleanName.slice(0, 4).toUpperCase();
    const cleanDescription = description ? description.trim() : '';
    const uuid = generateUUID();

    db.run(
        "INSERT INTO units (uuid, name, symbol, description) VALUES (?, ?, ?, ?)",
        [uuid, cleanName, cleanSymbol, cleanDescription],
        function (err) {
            if (err) {
                if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'A measurement unit with this name already exists' });
                return res.status(500).json({ error: err.message });
            }
            masterCache.units = null; // Invalidate cache
            logAudit(req.user.id, req.user.username, 'CREATE_UNIT', 'units', this.lastID, `${cleanName} (${cleanSymbol})`);
            res.json({ id: this.lastID, uuid, name: cleanName, symbol: cleanSymbol, description: cleanDescription, product_count: 0 });
        }
    );
});

app.put('/api/units/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { name, symbol, description } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Measurement unit name is required' });
    const cleanName = name.trim();
    const cleanSymbol = symbol && symbol.trim() ? symbol.trim().toUpperCase() : cleanName.slice(0, 4).toUpperCase();
    const cleanDescription = description ? description.trim() : '';

    db.run(
        "UPDATE units SET name = ?, symbol = ?, description = ? WHERE id = ?",
        [cleanName, cleanSymbol, cleanDescription, id],
        function (err) {
            if (err) {
                if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'A measurement unit with this name already exists' });
                return res.status(500).json({ error: err.message });
            }
            masterCache.units = null; // Invalidate cache
            logAudit(req.user.id, req.user.username, 'UPDATE_UNIT', 'units', id, `${cleanName} (${cleanSymbol})`);
            res.json({ id: parseInt(id), name: cleanName, symbol: cleanSymbol, description: cleanDescription });
        }
    );
});

app.delete('/api/units/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    db.get("SELECT COUNT(*) as count FROM product_variants WHERE base_unit_id = ? AND is_deleted = 0", [id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row && row.count > 0) {
            return res.status(400).json({ error: `Cannot delete: ${row.count} product(s) / variant(s) are using this unit. Please reassign them first.` });
        }
        db.run("DELETE FROM units WHERE id = ?", [id], function (err) {
            if (err) return res.status(500).json({ error: err.message });
            masterCache.units = null; // Invalidate cache
            logAudit(req.user.id, req.user.username, 'DELETE_UNIT', 'units', id, 'Deleted');
            res.json({ success: true });
        });
    });
});

app.get('/api/packaging-types', (req, res) => {
    if (masterCache.packagingTypes) {
        return res.json(masterCache.packagingTypes);
    }
    db.all("SELECT * FROM packaging_types ORDER BY name ASC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        masterCache.packagingTypes = rows || [];
        res.json(rows);
    });
});

app.post('/api/packaging-types', authenticateToken, requireAdmin, (req, res) => {
    const { name, description } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Packaging type name required' });
    const cleanName = name.trim();
    const uuid = generateUUID();
    db.run("INSERT INTO packaging_types (uuid, name, description) VALUES (?, ?, ?)", [uuid, cleanName, description], function (err) {
        if (err) {
            if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Packaging type already exists' });
            return res.status(500).json({ error: err.message });
        }
        masterCache.packagingTypes = null; // Invalidate cache
        logAudit(req.user.id, req.user.username, 'CREATE_PACKAGING_TYPE', 'packaging_types', this.lastID, cleanName);
        res.json({ id: this.lastID, uuid, name: cleanName, description });
    });
});

app.put('/api/packaging-types/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { name, description } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Packaging type name required' });
    const cleanName = name.trim();
    const cleanDesc = description ? description.trim() : '';
    db.run(
        "UPDATE packaging_types SET name = ?, description = ? WHERE id = ?",
        [cleanName, cleanDesc, id],
        function (err) {
            if (err) {
                if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Packaging type name already exists' });
                return res.status(500).json({ error: err.message });
            }
            masterCache.packagingTypes = null; // Invalidate cache
            logAudit(req.user.id, req.user.username, 'UPDATE_PACKAGING_TYPE', 'packaging_types', id, cleanName);
            res.json({ id: parseInt(id), name: cleanName, description: cleanDesc });
        }
    );
});

app.delete('/api/packaging-types/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    db.get("SELECT COUNT(*) as count FROM product_packagings WHERE packaging_type_id = ?", [id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row && row.count > 0) {
            return res.status(400).json({ error: `Cannot delete: ${row.count} product packagings use this packaging type` });
        }
        db.run("DELETE FROM packaging_types WHERE id = ?", [id], function (err) {
            if (err) return res.status(500).json({ error: err.message });
            masterCache.packagingTypes = null; // Invalidate cache
            logAudit(req.user.id, req.user.username, 'DELETE_PACKAGING_TYPE', 'packaging_types', id, 'Deleted');
            res.json({ success: true });
        });
    });
});

// ─── PRODUCT & SKU ARCHITECTURE ─────────────────────────────────────────────
// Fast in-memory cache for products catalog (drastically reduces query latency to < 5ms)
let cachedProductsList = null;
let cachedProductsTimestamp = 0;
const PRODUCTS_CACHE_TTL_MS = 60 * 1000; // 60s TTL

function invalidateProductsCache() {
    cachedProductsList = null;
    cachedProductsTimestamp = 0;
}

// Category -> Product -> Variant / SKU -> Packaging -> Unit
// Supports both fast server-side paginated/searchable queries (for 10,000+ items) and legacy full-list mode
app.get('/api/products', (req, res) => {
    const isPaginated = (
        req.query.paginated === 'true' ||
        req.query.page !== undefined ||
        req.query.limit !== undefined ||
        req.query.search !== undefined ||
        req.query.category_id !== undefined ||
        req.query.category_ids !== undefined ||
        req.query.essential !== undefined
    );

    if (isPaginated) {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
        const offset = (page - 1) * limit;
        const search = String(req.query.search || '').trim().toLowerCase();
        const essentialOnly = req.query.essential === 'true' || req.query.essential === '1';

        const whereClauses = ['p.is_deleted = 0', 'v.is_deleted = 0'];
        const params = [];

        if (essentialOnly) {
            whereClauses.push('COALESCE(p.is_essential, 0) = 1');
        }

        if (req.query.category_ids) {
            const catIds = String(req.query.category_ids)
                .split(',')
                .map(x => parseInt(x.trim(), 10))
                .filter(n => !isNaN(n) && n > 0);
            if (catIds.length > 0) {
                whereClauses.push(`p.category_id IN (${catIds.map(() => '?').join(',')})`);
                params.push(...catIds);
            }
        } else if (req.query.category_id) {
            const cid = parseInt(req.query.category_id, 10);
            if (!isNaN(cid) && cid > 0) {
                whereClauses.push('p.category_id = ?');
                params.push(cid);
            }
        }

        if (search) {
            const like = `%${search}%`;
            whereClauses.push(`(
                LOWER(p.name) LIKE ? OR
                LOWER(COALESCE(v.sku, '')) LIKE ? OR
                LOWER(COALESCE(v.barcode, '')) LIKE ? OR
                LOWER(COALESCE(v.variant_name, '')) LIKE ? OR
                LOWER(c.name) LIKE ? OR
                EXISTS (
                    SELECT 1 FROM product_packagings pp_s
                    WHERE pp_s.variant_id = v.id AND LOWER(COALESCE(pp_s.barcode, '')) LIKE ?
                )
            )`);
            params.push(like, like, like, like, like, like);
        }

        const whereSql = whereClauses.join(' AND ');

        const countQuery = `
            SELECT COUNT(*) as total
            FROM products p
            JOIN categories c ON p.category_id = c.id
            JOIN product_variants v ON p.id = v.product_id
            WHERE ${whereSql}
        `;

        return db.get(countQuery, params, (cntErr, cntRow) => {
            if (cntErr) return res.status(500).json({ error: cntErr.message });
            const total = cntRow ? Number(cntRow.total) : 0;
            const totalPages = Math.max(1, Math.ceil(total / limit));

            if (total === 0) {
                return res.json({ data: [], pagination: { total: 0, page, limit, totalPages: 1 } });
            }

            const dataQuery = `
                SELECT 
                    p.id as product_id, p.uuid as product_uuid, p.name as product_name, p.image, p.description,
                    COALESCE(p.is_essential, 0) as is_essential,
                    c.id as category_id, c.name as category_name,
                    b.id as brand_id, b.name as brand_name,
                    v.id as variant_id, v.uuid as variant_uuid, v.sku, v.barcode as variant_barcode, 
                    v.variant_name, v.minimum_stock, v.reorder_level, v.is_loose_allowed, v.current_stock, v.expiry_date,
                    v.base_unit_id, u.id as unit_id, u.name as unit_name, u.symbol as unit_symbol
                FROM products p
                JOIN categories c ON p.category_id = c.id
                LEFT JOIN brands b ON p.brand_id = b.id
                JOIN product_variants v ON p.id = v.product_id
                JOIN units u ON v.base_unit_id = u.id
                WHERE ${whereSql}
                ORDER BY COALESCE(p.is_essential, 0) DESC, p.name ASC, v.variant_name ASC
                LIMIT ? OFFSET ?
            `;

            db.all(dataQuery, [...params, limit, offset], (err, rows) => {
                if (err) return res.status(500).json({ error: err.message });
                if (!rows || rows.length === 0) {
                    return res.json({ data: [], pagination: { total, page, limit, totalPages } });
                }

                const variantIds = rows.map(r => r.variant_id);
                const placeholders = variantIds.map(() => '?').join(',');
                db.all(`
                    SELECT pp.*, pt.name as packaging_name 
                    FROM product_packagings pp
                    JOIN packaging_types pt ON pp.packaging_type_id = pt.id
                    WHERE pp.variant_id IN (${placeholders})
                    ORDER BY pp.conversion_factor ASC
                `, variantIds, (pErr, packagings) => {
                    if (pErr) return res.status(500).json({ error: pErr.message });

                    const packagingMap = {};
                    (packagings || []).forEach(pack => {
                        if (!packagingMap[pack.variant_id]) packagingMap[pack.variant_id] = [];
                        if (!packagingMap[pack.variant_id].some(p => p.packaging_type_id === pack.packaging_type_id)) {
                            packagingMap[pack.variant_id].push(pack);
                        }
                    });

                    const productsList = rows.map(row => {
                        const uSymbol = row.unit_symbol || row.unit_name || 'pcs';
                        const vPacks = (packagingMap[row.variant_id] || []).map(p => {
                            let displayPackName = p.packaging_name;
                            if (p.conversion_factor === 1 && (p.packaging_name === 'Piece' || p.packaging_name === 'Unit')) {
                                displayPackName = uSymbol.toUpperCase();
                            }
                            return { ...p, packaging_name: displayPackName };
                        });
                        return { ...row, packagings: vPacks };
                    });

                    return res.json({
                        data: productsList,
                        pagination: { total, page, limit, totalPages }
                    });
                });
            });
        });
    }

    // Legacy non-paginated mode: return cached list if available and fresh
    if (cachedProductsList && (Date.now() - cachedProductsTimestamp < PRODUCTS_CACHE_TTL_MS)) {
        return res.json(cachedProductsList);
    }

    const query = `
        SELECT 
            p.id as product_id, p.uuid as product_uuid, p.name as product_name, p.image, p.description,
            COALESCE(p.is_essential, 0) as is_essential,
            c.id as category_id, c.name as category_name,
            b.id as brand_id, b.name as brand_name,
            v.id as variant_id, v.uuid as variant_uuid, v.sku, v.barcode as variant_barcode, 
            v.variant_name, v.minimum_stock, v.reorder_level, v.is_loose_allowed, v.current_stock, v.expiry_date,
            v.base_unit_id, u.id as unit_id, u.name as unit_name, u.symbol as unit_symbol
        FROM products p
        JOIN categories c ON p.category_id = c.id
        LEFT JOIN brands b ON p.brand_id = b.id
        JOIN product_variants v ON p.id = v.product_id AND v.is_deleted = 0
        JOIN units u ON v.base_unit_id = u.id
        WHERE p.is_deleted = 0
        ORDER BY p.name ASC, v.variant_name ASC
    `;
    db.all(query, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });

        if (rows.length === 0) return res.json([]);

        // Fetch all packaging rules for these variants
        db.all(`
            SELECT pp.*, pt.name as packaging_name 
            FROM product_packagings pp
            JOIN packaging_types pt ON pp.packaging_type_id = pt.id
            ORDER BY pp.conversion_factor ASC
        `, [], (err, packagings) => {
            if (err) return res.status(500).json({ error: err.message });

            const packagingMap = {};
            (packagings || []).forEach(pack => {
                if (!packagingMap[pack.variant_id]) packagingMap[pack.variant_id] = [];
                if (!packagingMap[pack.variant_id].some(p => p.packaging_type_id === pack.packaging_type_id)) {
                    packagingMap[pack.variant_id].push(pack);
                }
            });

            const productsList = rows.map(row => {
                const uSymbol = row.unit_symbol || row.unit_name || 'pcs';
                const vPacks = (packagingMap[row.variant_id] || []).map(p => {
                    let displayPackName = p.packaging_name;
                    if (p.conversion_factor === 1 && (p.packaging_name === 'Piece' || p.packaging_name === 'Unit')) {
                        displayPackName = uSymbol.toUpperCase();
                    }
                    return {
                        ...p,
                        packaging_name: displayPackName
                    };
                });
                return {
                    ...row,
                    packagings: vPacks
                };
            });

            // Store in cache
            cachedProductsList = productsList;
            cachedProductsTimestamp = Date.now();
            res.json(productsList);
        });
    });
});

// Toggle / update is_essential flag for a product (by product_id or variant_id)
app.patch('/api/products/:identifier/essential', (req, res) => {
    const { identifier } = req.params;
    const is_essential = req.body.is_essential ? 1 : 0;

    db.run(
        `UPDATE products 
         SET is_essential = ? 
         WHERE id = ? OR id = (SELECT product_id FROM product_variants WHERE id = ?)`,
        [is_essential, identifier, identifier],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            invalidateProductsCache();
            res.json({ success: true, identifier, is_essential });
        }
    );
});

app.post('/api/products', authenticateToken, requireAdmin, (req, res) => {
    const { category_id, brand_id, name, description, image, variant_name, sku, barcode, base_unit_id, minimum_stock, reorder_level, is_loose_allowed, packagings, is_essential, initial_stock, opening_stock, expiry_date } = req.body;
    const initialQty = parseFloat(initial_stock || opening_stock || req.body.initial_quantity) || 0;
    const finalExpiryDate = (expiry_date && String(expiry_date).trim()) ? String(expiry_date).trim() : null;

    if (!category_id || !name || !base_unit_id) {
        return res.status(400).json({ error: 'Category, Product Name, and Base Unit are required' });
    }

    const finalVariantName = (variant_name && variant_name.trim()) || 'Standard';
    const finalSku = (sku && sku.trim()) || `SKU-${name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'PROD'}-${Date.now().toString().slice(-5)}`;
    const finalBarcode = (barcode && barcode.trim()) || finalSku;

    db.serialize(() => {
        db.run("BEGIN TRANSACTION");
        const productUUID = generateUUID();

        db.run(
            `INSERT INTO products (uuid, category_id, brand_id, name, image, description, is_essential) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [productUUID, category_id, brand_id || null, name, image || null, description || '', is_essential ? 1 : 0],
            function (err) {
                if (err) {
                    db.run("ROLLBACK");
                    return res.status(500).json({ error: err.message });
                }
                const productId = this.lastID;
                const variantUUID = generateUUID();

                db.run(
                    `INSERT INTO product_variants (uuid, product_id, sku, barcode, variant_name, base_unit_id, minimum_stock, reorder_level, is_loose_allowed, current_stock, expiry_date)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [variantUUID, productId, finalSku, finalBarcode, finalVariantName, base_unit_id, minimum_stock || 10, reorder_level || 15, is_loose_allowed ? 1 : 0, initialQty, finalExpiryDate],
                    function (err) {
                        if (err) {
                            db.run("ROLLBACK");
                            return res.status(500).json({ error: err.message });
                        }
                        const variantId = this.lastID;

                        // Create inventory stock record
                        db.run(`INSERT INTO inventory_stock (uuid, variant_id, quantity) VALUES (?, ?, ?)`, [generateUUID(), variantId, initialQty]);

                        if (initialQty > 0) {
                            db.run(
                                `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, notes, user_id, device_id)
                                 VALUES (?, ?, 1, 'OPENING_STOCK', ?, ?, ?, 'Opening stock on product registration', ?, 'DEVICE-CASHIER-01')`,
                                [generateUUID(), variantId, initialQty, initialQty, initialQty, req.user.id]
                            );
                        }

                        // Create product packaging conversions
                        if (Array.isArray(packagings) && packagings.length > 0) {
                            const packStmt = db.prepare(`
                                INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, is_default, purchase_price, selling_price, barcode)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            `);
                            packagings.forEach(p => {
                                const packBarcode = (p.barcode && p.barcode.trim()) || finalBarcode;
                                packStmt.run(generateUUID(), variantId, p.packaging_type_id, p.conversion_factor || 1, p.is_default ? 1 : 0, p.purchase_price || 0, p.selling_price || 0, packBarcode);
                            });
                            packStmt.finalize();
                        } else {
                            // Default 1 piece packaging rule
                            db.run(
                                `INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, is_default, purchase_price, selling_price, barcode)
                                 VALUES (?, ?, 1, 1, 1, 0, 0, ?)`,
                                [generateUUID(), variantId, finalBarcode]
                            );
                        }

                        db.run("COMMIT", (err) => {
                            if (err) return res.status(500).json({ error: err.message });
                            invalidateProductsCache();
                            logAudit(req.user.id, req.user.username, 'CREATE_PRODUCT', 'products', productId, `Created product ${name} - ${finalVariantName}`);
                            syncEngine.enqueueSync('PRODUCT', 'products', productId, req.body);
                            res.json({ success: true, productId, variantId, sku: finalSku, barcode: finalBarcode });
                        });
                    }
                );
            }
        );
    });
});

// ─── UPDATE PRODUCT & SKU / PACKAGINGS ──────────────────────────────────────
app.put('/api/products/:variant_id', authenticateToken, requireAdmin, (req, res) => {
    const variantId = parseInt(req.params.variant_id);
    const {
        name, category_id, brand_id, description, image,
        variant_name, sku, barcode, base_unit_id,
        minimum_stock, reorder_level, is_loose_allowed, packagings, is_essential, expiry_date
    } = req.body;

    if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Product Name is required' });
    }

    db.get("SELECT product_id FROM product_variants WHERE id = ? AND is_deleted = 0", [variantId], (err, vRow) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!vRow) return res.status(404).json({ error: 'Product variant not found' });

        const productId = vRow.product_id;

        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            // 1. Update Product
            let updateProductSql = `UPDATE products SET name = ?, category_id = COALESCE(?, category_id), brand_id = ?, description = ?, is_essential = COALESCE(?, is_essential)`;
            let updateProductParams = [name.trim(), category_id || null, brand_id || null, description || '', is_essential !== undefined ? (is_essential ? 1 : 0) : null];
            if (image !== undefined) {
                updateProductSql += `, image = ?`;
                updateProductParams.push(image || null);
            }
            updateProductSql += ` WHERE id = ?`;
            updateProductParams.push(productId);

            db.run(
                updateProductSql,
                updateProductParams,
                function (err) {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }

                    // 2. Update Variant
                    const updateExpiryClause = expiry_date !== undefined ? `, expiry_date = ?` : '';
                    const variantUpdateParams = [
                        variant_name ? variant_name.trim() : null,
                        sku ? sku.trim() : null,
                        barcode ? barcode.trim() : null,
                        base_unit_id ? parseInt(base_unit_id) : null,
                        minimum_stock !== undefined ? parseFloat(minimum_stock) : null,
                        reorder_level !== undefined ? parseFloat(reorder_level) : null,
                        is_loose_allowed !== undefined ? (is_loose_allowed ? 1 : 0) : null
                    ];
                    if (expiry_date !== undefined) {
                        variantUpdateParams.push((expiry_date && String(expiry_date).trim()) ? String(expiry_date).trim() : null);
                    }
                    variantUpdateParams.push(variantId);

                    db.run(
                        `UPDATE product_variants 
                         SET variant_name = COALESCE(?, variant_name),
                             sku = COALESCE(?, sku),
                             barcode = COALESCE(?, barcode),
                             base_unit_id = COALESCE(?, base_unit_id),
                             minimum_stock = COALESCE(?, minimum_stock),
                             reorder_level = COALESCE(?, reorder_level),
                             is_loose_allowed = COALESCE(?, is_loose_allowed)${updateExpiryClause}
                         WHERE id = ?`,
                        variantUpdateParams,
                        function (err) {
                            if (err) {
                                db.run("ROLLBACK");
                                return res.status(500).json({ error: err.message });
                            }

                            // 3. Update Packagings if provided
                            if (Array.isArray(packagings) && packagings.length > 0) {
                                const incomingTypeIds = packagings.map(p => parseInt(p.packaging_type_id)).filter(Boolean);
                                const placeholders = incomingTypeIds.map(() => '?').join(',');

                                db.run(
                                    `DELETE FROM product_packagings WHERE variant_id = ? AND packaging_type_id NOT IN (${placeholders})`,
                                    [variantId, ...incomingTypeIds],
                                    function (delErr) {
                                        if (delErr) {
                                            db.run("ROLLBACK");
                                            return res.status(500).json({ error: delErr.message });
                                        }

                                        const packStmt = db.prepare(`
                                            INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, is_default, purchase_price, selling_price, barcode)
                                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                            ON CONFLICT(variant_id, packaging_type_id) DO UPDATE SET
                                                conversion_factor = excluded.conversion_factor,
                                                is_default = excluded.is_default,
                                                purchase_price = excluded.purchase_price,
                                                selling_price = excluded.selling_price,
                                                barcode = excluded.barcode
                                        `);
                                        packagings.forEach(p => {
                                            packStmt.run(
                                                generateUUID(),
                                                variantId,
                                                p.packaging_type_id,
                                                p.conversion_factor || 1,
                                                p.is_default ? 1 : 0,
                                                p.purchase_price || 0,
                                                p.selling_price || 0,
                                                (p.barcode && p.barcode.trim()) || barcode || sku || ''
                                            );
                                        });
                                        packStmt.finalize();

                                        db.run("COMMIT", (err) => {
                                            if (err) return res.status(500).json({ error: err.message });
                                            invalidateProductsCache();
                                            logAudit(req.user.id, req.user.username, 'UPDATE_PRODUCT', 'products', productId, `Updated product ${name} (Variant ID: ${variantId})`);
                                            syncEngine.enqueueSync('PRODUCT_UPDATE', 'products', productId, req.body);
                                            res.json({ success: true, productId, variantId });
                                        });
                                    }
                                );
                            } else {
                                db.run("COMMIT", (err) => {
                                    if (err) return res.status(500).json({ error: err.message });
                                    invalidateProductsCache();
                                    logAudit(req.user.id, req.user.username, 'UPDATE_PRODUCT', 'products', productId, `Updated product ${name} (Variant ID: ${variantId})`);
                                    syncEngine.enqueueSync('PRODUCT_UPDATE', 'products', productId, req.body);
                                    res.json({ success: true, productId, variantId });
                                });
                            }
                        }
                    );
                }
            );
        });
    });
});

// ─── DELETE (SOFT-DELETE) PRODUCT / VARIANT ──────────────────────────────────
app.delete('/api/products/:variant_id', authenticateToken, requireAdmin, (req, res) => {
    const variantId = parseInt(req.params.variant_id);

    db.get("SELECT product_id, variant_name, current_stock FROM product_variants WHERE id = ? AND is_deleted = 0", [variantId], (err, vRow) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!vRow) return res.status(404).json({ error: 'Product variant not found' });

        const productId = vRow.product_id;

        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            // Soft-delete the variant
            db.run("UPDATE product_variants SET is_deleted = 1 WHERE id = ?", [variantId], function (err) {
                if (err) {
                    db.run("ROLLBACK");
                    return res.status(500).json({ error: err.message });
                }

                // Check if any active variants remain for this product
                db.get("SELECT COUNT(*) as count FROM product_variants WHERE product_id = ? AND is_deleted = 0", [productId], (err, cntRow) => {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }

                    if (cntRow && cntRow.count === 0) {
                        db.run("UPDATE products SET is_deleted = 1 WHERE id = ?", [productId]);
                    }

                    db.run("COMMIT", (err) => {
                        if (err) return res.status(500).json({ error: err.message });
                        logAudit(req.user.id, req.user.username, 'DELETE_PRODUCT', 'product_variants', variantId, `Soft-deleted product variant ${vRow.variant_name} (ID: ${variantId})`);
                        syncEngine.enqueueSync('PRODUCT_DELETE', 'product_variants', variantId, { variant_id: variantId, product_id: productId });
                        res.json({ success: true, message: 'Product item deleted successfully' });
                    });
                });
            });
        });
    });
});

// Barcode scanner quick lookup (returns full product+packagings object for instant POS add even with 10,000+ items)
app.get('/api/products/barcode/:barcode', (req, res) => {
    const rawCode = String(req.params.barcode || '').trim();
    if (!rawCode) return res.status(400).json({ error: 'Barcode required' });
    const lowerCode = rawCode.toLowerCase();

    const query = `
        SELECT 
            p.id as product_id, p.uuid as product_uuid, p.name as product_name, p.image, p.description,
            COALESCE(p.is_essential, 0) as is_essential,
            c.id as category_id, c.name as category_name,
            b.id as brand_id, b.name as brand_name,
            v.id as variant_id, v.uuid as variant_uuid, v.sku, v.barcode as variant_barcode, 
            v.variant_name, v.minimum_stock, v.reorder_level, v.is_loose_allowed, v.current_stock, v.expiry_date,
            v.base_unit_id, u.id as unit_id, u.name as unit_name, u.symbol as unit_symbol,
            (
                SELECT pp_m.id FROM product_packagings pp_m
                WHERE pp_m.variant_id = v.id AND LOWER(TRIM(COALESCE(pp_m.barcode, ''))) = ?
                LIMIT 1
            ) as matched_packaging_id
        FROM product_variants v
        JOIN products p ON v.product_id = p.id
        JOIN categories c ON p.category_id = c.id
        LEFT JOIN brands b ON p.brand_id = b.id
        JOIN units u ON v.base_unit_id = u.id
        WHERE v.is_deleted = 0 AND p.is_deleted = 0
          AND (
              LOWER(TRIM(COALESCE(v.barcode, ''))) = ?
              OR LOWER(TRIM(COALESCE(v.sku, ''))) = ?
              OR EXISTS (
                  SELECT 1 FROM product_packagings pp_x
                  WHERE pp_x.variant_id = v.id AND LOWER(TRIM(COALESCE(pp_x.barcode, ''))) = ?
              )
          )
        LIMIT 1
    `;
    db.get(query, [lowerCode, lowerCode, lowerCode, lowerCode], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: 'Product SKU or barcode not found' });

        db.all(`
            SELECT pp.*, pt.name as packaging_name
            FROM product_packagings pp
            JOIN packaging_types pt ON pp.packaging_type_id = pt.id
            WHERE pp.variant_id = ?
            ORDER BY pp.conversion_factor ASC
        `, [row.variant_id], (pErr, packagings) => {
            if (pErr) return res.status(500).json({ error: pErr.message });
            const uSymbol = row.unit_symbol || row.unit_name || 'pcs';
            const vPacks = (packagings || []).map(p => {
                let displayPackName = p.packaging_name;
                if (p.conversion_factor === 1 && (p.packaging_name === 'Piece' || p.packaging_name === 'Unit')) {
                    displayPackName = uSymbol.toUpperCase();
                }
                return { ...p, packaging_name: displayPackName };
            });
            const matchedPack = row.matched_packaging_id
                ? vPacks.find(pk => pk.id === row.matched_packaging_id) || null
                : null;
            res.json({
                ...row,
                packagings: vPacks,
                matched_packaging: matchedPack
            });
        });
    });
});

// Bulk CSV/Excel Product Import (transactional — imports thousands of mini-mart items in seconds)
app.post('/api/products/bulk-import', authenticateToken, requireAdmin, async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) {
        return res.status(400).json({ error: 'No items provided for import' });
    }
    if (items.length > 20000) {
        return res.status(400).json({ error: 'Maximum 20,000 items per batch. Split larger files into batches.' });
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

    try {
        // Preload lookup maps for Categories, Units, Packaging Types, and existing SKUs/barcodes
        const [cats, units, packTypes, existingVariants] = await Promise.all([
            dbAll(`SELECT id, name FROM categories WHERE is_deleted = 0`),
            dbAll(`SELECT id, name, symbol FROM units`),
            dbAll(`SELECT id, name FROM packaging_types`),
            dbAll(`SELECT id, LOWER(TRIM(COALESCE(sku, ''))) as sku, LOWER(TRIM(COALESCE(barcode, ''))) as barcode FROM product_variants WHERE is_deleted = 0`)
        ]);

        const catMap = new Map();
        cats.forEach(c => catMap.set(String(c.name || '').trim().toLowerCase(), c.id));

        const unitMap = new Map();
        units.forEach(u => {
            if (u.name) unitMap.set(String(u.name).trim().toLowerCase(), u.id);
            if (u.symbol) unitMap.set(String(u.symbol).trim().toLowerCase(), u.id);
        });

        const packTypeMap = new Map();
        packTypes.forEach(pt => packTypeMap.set(String(pt.name || '').trim().toLowerCase(), pt.id));

        const existingSkus = new Set();
        const existingBarcodes = new Set();
        existingVariants.forEach(v => {
            if (v.sku) existingSkus.add(v.sku);
            if (v.barcode) existingBarcodes.add(v.barcode);
        });

        const getOrCreateCategory = async (nameRaw) => {
            const name = String(nameRaw || 'General').trim() || 'General';
            const key = name.toLowerCase();
            if (catMap.has(key)) return catMap.get(key);
            const r = await dbRun(
                `INSERT INTO categories (uuid, name, is_deleted) VALUES (?, ?, 0)`,
                [crypto.randomUUID(), name]
            );
            catMap.set(key, r.lastID);
            return r.lastID;
        };

        const getOrCreateUnit = async (unitRaw) => {
            const name = String(unitRaw || 'Piece').trim() || 'Piece';
            const key = name.toLowerCase();
            if (unitMap.has(key)) return unitMap.get(key);
            const sym = name.length <= 4 ? name.toLowerCase() : name.slice(0, 3).toLowerCase();
            const r = await dbRun(
                `INSERT INTO units (uuid, name, symbol) VALUES (?, ?, ?)`,
                [crypto.randomUUID(), name, sym]
            );
            unitMap.set(key, r.lastID);
            return r.lastID;
        };

        const getOrCreatePackType = async (ptRaw) => {
            const name = String(ptRaw || 'Piece').trim() || 'Piece';
            const key = name.toLowerCase();
            if (packTypeMap.has(key)) return packTypeMap.get(key);
            const r = await dbRun(
                `INSERT INTO packaging_types (uuid, name) VALUES (?, ?)`,
                [crypto.randomUUID(), name]
            );
            packTypeMap.set(key, r.lastID);
            return r.lastID;
        };

        let imported = 0;
        let skipped = 0;
        const errors = [];

        await dbRun('BEGIN TRANSACTION');
        try {
            const defaultPiecePackId = await getOrCreatePackType('Piece');

            for (let i = 0; i < items.length; i++) {
                const it = items[i] || {};
                const name = String(it.name || it.product_name || '').trim();
                if (!name) {
                    skipped++;
                    continue;
                }

                const barcode = String(it.barcode || '').trim();
                let sku = String(it.sku || '').trim();
                if (!sku) {
                    sku = barcode || `SKU-${Date.now().toString(36).toUpperCase()}-${i + 1}`;
                }

                // Avoid duplicate SKU / barcode collisions
                if (existingSkus.has(sku.toLowerCase()) || (barcode && existingBarcodes.has(barcode.toLowerCase()))) {
                    skipped++;
                    continue;
                }

                const categoryId = await getOrCreateCategory(it.category || it.category_name || 'General');
                const baseUnitId = await getOrCreateUnit(it.unit || it.base_unit || 'Piece');

                const purchasePrice = Math.max(0, parseFloat(it.purchase_price) || 0);
                const sellingPrice = Math.max(0, parseFloat(it.selling_price || it.wholesale_price || it.price) || 0);
                const stock = parseFloat(it.stock || it.initial_stock || it.current_stock) || 0;
                const minStock = Math.max(0, parseFloat(it.minimum_stock || it.min_stock) || 5);
                const variantName = String(it.variant_name || 'Standard').trim() || 'Standard';
                const expiryDate = (it.expiry_date && String(it.expiry_date).trim()) ? String(it.expiry_date).trim() : null;

                const prodRes = await dbRun(
                    `INSERT INTO products (uuid, category_id, name, description, is_deleted) VALUES (?, ?, ?, ?, 0)`,
                    [crypto.randomUUID(), categoryId, name, String(it.description || '').trim()]
                );

                const varRes = await dbRun(
                    `INSERT INTO product_variants (uuid, product_id, variant_name, sku, barcode, base_unit_id, minimum_stock, reorder_level, is_loose_allowed, current_stock, expiry_date, is_deleted)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)`,
                    [crypto.randomUUID(), prodRes.lastID, variantName, sku, barcode || null, baseUnitId, minStock, minStock, stock, expiryDate]
                );

                await dbRun(
                    `INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, purchase_price, selling_price, barcode, is_default)
                     VALUES (?, ?, ?, 1, ?, ?, ?, 1)`,
                    [crypto.randomUUID(), varRes.lastID, defaultPiecePackId, purchasePrice, sellingPrice, barcode || null]
                );

                // Optional secondary packaging (e.g. Carton / Box with conversion factor > 1)
                const secFactor = parseFloat(it.secondary_factor || it.carton_qty) || 0;
                if (secFactor > 1) {
                    const secPackId = await getOrCreatePackType(it.secondary_pack_name || 'Carton');
                    const secPurchase = parseFloat(it.secondary_purchase_price) || (purchasePrice * secFactor);
                    const secSelling = parseFloat(it.secondary_selling_price) || (sellingPrice * secFactor);
                    const secBarcode = String(it.secondary_barcode || '').trim() || null;
                    await dbRun(
                        `INSERT INTO product_packagings (uuid, variant_id, packaging_type_id, conversion_factor, purchase_price, selling_price, barcode, is_default)
                         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
                        [crypto.randomUUID(), varRes.lastID, secPackId, secFactor, secPurchase, secSelling, secBarcode]
                    );
                }

                if (stock !== 0) {
                    await dbRun(
                        `INSERT INTO stock_movements (uuid, variant_id, type, quantity, balance_after, notes, user_id)
                         VALUES (?, ?, 'opening', ?, ?, 'Bulk CSV Import', ?)`,
                        [crypto.randomUUID(), varRes.lastID, stock, stock, req.user?.id || null]
                    );
                }

                existingSkus.add(sku.toLowerCase());
                if (barcode) existingBarcodes.add(barcode.toLowerCase());
                imported++;
            }

            await dbRun('COMMIT');
        } catch (txErr) {
            await dbRun('ROLLBACK').catch(() => { });
            throw txErr;
        }

        invalidateProductsCache();
        res.json({
            success: true,
            imported,
            skipped,
            totalReceived: items.length,
            errors
        });
    } catch (e) {
        console.error('[Bulk Import] Error:', e.message);
        res.status(500).json({ error: e.message || 'Bulk import failed' });
    }
});

// ─── INVENTORY & STOCK LEDGER (WITH SERVER-SIDE PAGINATION) ───────────────────
app.get('/api/inventory/stock', (req, res) => {
    const isPaginated = req.query.page !== undefined || req.query.limit !== undefined || req.query.paginate === 'true';
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const { search, category, status } = req.query;

    let whereClauses = ['v.is_deleted = 0', 'p.is_deleted = 0'];
    let params = [];

    if (search && search.trim()) {
        const q = `%${search.trim().toLowerCase()}%`;
        whereClauses.push(`(
            LOWER(p.name) LIKE ? OR 
            LOWER(v.variant_name) LIKE ? OR 
            LOWER(v.sku) LIKE ? OR 
            LOWER(v.barcode) LIKE ? OR 
            LOWER(c.name) LIKE ? OR
            EXISTS (SELECT 1 FROM product_packagings pp WHERE pp.variant_id = v.id AND LOWER(pp.barcode) LIKE ?)
        )`);
        params.push(q, q, q, q, q, q);
    }

    if (category && category !== 'ALL') {
        whereClauses.push('c.name = ?');
        params.push(category);
    }

    if (status === 'IN_STOCK') {
        whereClauses.push('v.current_stock > v.minimum_stock');
    } else if (status === 'LOW_STOCK') {
        whereClauses.push('v.current_stock <= v.minimum_stock AND v.current_stock > 0');
    } else if (status === 'OUT_OF_STOCK') {
        whereClauses.push('v.current_stock <= 0');
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    if (!isPaginated) {
        const query = `
            SELECT 
                v.id as variant_id, v.sku, v.barcode as variant_barcode, v.variant_name, v.current_stock, v.minimum_stock, v.reorder_level, v.is_loose_allowed, v.expiry_date,
                v.base_unit_id,
                p.id as product_id, p.name as product_name, p.image, COALESCE(p.is_essential, 0) as is_essential,
                c.id as category_id, c.name as category_name, u.name as unit_name, u.symbol as unit_symbol,
                s.quantity as base_stock, s.loose_quantity
            FROM product_variants v
            JOIN products p ON v.product_id = p.id
            JOIN categories c ON p.category_id = c.id
            JOIN units u ON v.base_unit_id = u.id
            LEFT JOIN inventory_stock s ON v.id = s.variant_id
            ${whereSql}
            ORDER BY p.name ASC, v.variant_name ASC
        `;
        return db.all(query, params, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            if (rows.length === 0) return res.json([]);

            const variantIds = rows.map(r => r.variant_id);
            const placeholders = variantIds.map(() => '?').join(',');
            db.all(`
                SELECT pp.*, pt.name as packaging_name 
                FROM product_packagings pp
                JOIN packaging_types pt ON pp.packaging_type_id = pt.id
                WHERE pp.variant_id IN (${placeholders})
                ORDER BY pp.conversion_factor ASC
            `, variantIds, (err, packagings) => {
                if (err) return res.status(500).json({ error: err.message });
                const packagingMap = {};
                (packagings || []).forEach(pack => {
                    if (!packagingMap[pack.variant_id]) packagingMap[pack.variant_id] = [];
                    if (!packagingMap[pack.variant_id].some(p => p.packaging_type_id === pack.packaging_type_id)) {
                        packagingMap[pack.variant_id].push(pack);
                    }
                });
                const stockList = rows.map(row => ({
                    ...row,
                    packagings: packagingMap[row.variant_id] || []
                }));
                res.json(stockList);
            });
        });
    }

    // Paginated flow
    const countQuery = `
        SELECT COUNT(*) as total
        FROM product_variants v
        JOIN products p ON v.product_id = p.id
        JOIN categories c ON p.category_id = c.id
        ${whereSql}
    `;

    db.get(countQuery, params, (err, countRow) => {
        if (err) return res.status(500).json({ error: err.message });
        const total = countRow ? countRow.total : 0;
        const totalPages = Math.max(1, Math.ceil(total / limit));

        if (total === 0) {
            return res.json({
                data: [],
                pagination: {
                    total: 0,
                    page,
                    limit,
                    totalPages: 1
                }
            });
        }

        const dataQuery = `
            SELECT 
                v.id as variant_id, v.sku, v.barcode as variant_barcode, v.variant_name, v.current_stock, v.minimum_stock, v.reorder_level, v.is_loose_allowed, v.expiry_date,
                v.base_unit_id,
                p.id as product_id, p.name as product_name, p.image, COALESCE(p.is_essential, 0) as is_essential,
                c.id as category_id, c.name as category_name, u.name as unit_name, u.symbol as unit_symbol,
                s.quantity as base_stock, s.loose_quantity
            FROM product_variants v
            JOIN products p ON v.product_id = p.id
            JOIN categories c ON p.category_id = c.id
            JOIN units u ON v.base_unit_id = u.id
            LEFT JOIN inventory_stock s ON v.id = s.variant_id
            ${whereSql}
            ORDER BY p.name ASC, v.variant_name ASC
            LIMIT ? OFFSET ?
        `;

        db.all(dataQuery, [...params, limit, offset], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            if (rows.length === 0) {
                return res.json({
                    data: [],
                    pagination: {
                        total,
                        page,
                        limit,
                        totalPages
                    }
                });
            }

            const variantIds = rows.map(r => r.variant_id);
            const placeholders = variantIds.map(() => '?').join(',');

            db.all(`
                SELECT pp.*, pt.name as packaging_name 
                FROM product_packagings pp
                JOIN packaging_types pt ON pp.packaging_type_id = pt.id
                WHERE pp.variant_id IN (${placeholders})
                ORDER BY pp.conversion_factor ASC
            `, variantIds, (err, packagings) => {
                if (err) return res.status(500).json({ error: err.message });
                const packagingMap = {};
                (packagings || []).forEach(pack => {
                    if (!packagingMap[pack.variant_id]) packagingMap[pack.variant_id] = [];
                    if (!packagingMap[pack.variant_id].some(p => p.packaging_type_id === pack.packaging_type_id)) {
                        packagingMap[pack.variant_id].push(pack);
                    }
                });
                const stockList = rows.map(row => ({
                    ...row,
                    packagings: packagingMap[row.variant_id] || []
                }));
                res.json({
                    data: stockList,
                    pagination: {
                        total,
                        page,
                        limit,
                        totalPages
                    }
                });
            });
        });
    });
});

app.get('/api/inventory/kpis', (req, res) => {
    const kpiQuery = `
        SELECT 
            COUNT(DISTINCT v.id) as total_items,
            COALESCE(SUM(v.current_stock), 0) as total_quantity,
            COALESCE(SUM(CASE WHEN v.current_stock <= v.minimum_stock AND v.current_stock > 0 THEN 1 ELSE 0 END), 0) as low_stock_count,
            COALESCE(SUM(CASE WHEN v.current_stock <= 0 THEN 1 ELSE 0 END), 0) as out_of_stock_count,
            COALESCE((
                SELECT SUM(
                    v2.current_stock * (
                        COALESCE(pp.purchase_price, pp.selling_price * 0.8, 0) / 
                        CASE WHEN COALESCE(pp.conversion_factor, 1) <= 0 THEN 1 ELSE pp.conversion_factor END
                    )
                )
                FROM product_variants v2
                LEFT JOIN product_packagings pp ON v2.id = pp.variant_id AND pp.is_default = 1
                WHERE v2.is_deleted = 0
            ), 0) as total_valuation
        FROM product_variants v
        JOIN products p ON v.product_id = p.id
        WHERE v.is_deleted = 0 AND p.is_deleted = 0
    `;
    db.get(kpiQuery, [], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(row || { total_items: 0, total_quantity: 0, low_stock_count: 0, out_of_stock_count: 0, total_valuation: 0 });
    });
});

app.get('/api/inventory/movements/:variantId', (req, res) => {
    const { variantId } = req.params;
    const query = `
        SELECT 
            sm.*, pt.name as packaging_name, u.username
        FROM stock_movements sm
        LEFT JOIN packaging_types pt ON sm.packaging_type_id = pt.id
        LEFT JOIN users u ON sm.user_id = u.id
        WHERE sm.variant_id = ?
        ORDER BY sm.created_at DESC
    `;
    db.all(query, [variantId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/inventory/adjustments', authenticateToken, requireAdmin, (req, res) => {
    const { variant_id, packaging_type_id, adjustment_type, quantity, notes } = req.body;
    if (!variant_id || !quantity || !adjustment_type) {
        return res.status(400).json({ error: 'Variant, quantity, and adjustment type required' });
    }

    db.serialize(() => {
        db.run("BEGIN TRANSACTION");

        // Fetch conversion factor
        db.get("SELECT conversion_factor FROM product_packagings WHERE variant_id = ? AND packaging_type_id = ?", [variant_id, packaging_type_id || 1], (err, pack) => {
            const factor = pack ? pack.conversion_factor : 1;
            const equivalentQty = Math.abs(Number(quantity) || 0) * factor;
            const isIncrease = adjustment_type === 'ADD' || adjustment_type === 'increase';
            const delta = isIncrease ? equivalentQty : -equivalentQty;
            const mvType = isIncrease ? 'ADJUSTMENT' : (adjustment_type === 'DAMAGE' ? 'DAMAGE' : 'ADJUSTMENT');

            db.run(`UPDATE product_variants SET current_stock = current_stock + ? WHERE id = ?`, [delta, variant_id]);
            db.run(`UPDATE inventory_stock SET quantity = quantity + ? WHERE variant_id = ?`, [delta, variant_id]);

            const movementUUID = generateUUID();
            db.run(
                `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, notes, user_id, device_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [movementUUID, variant_id, packaging_type_id || null, mvType, Math.abs(Number(quantity) || 0), equivalentQty, delta, notes || 'Manual adjustment', req.user.id, 'DEVICE-CASHIER-01'],
                function (err) {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }
                    db.run("COMMIT", (err) => {
                        if (err) return res.status(500).json({ error: err.message });
                        logAudit(req.user.id, req.user.username, 'STOCK_ADJUSTMENT', 'product_variants', variant_id, `${adjustment_type} ${quantity} (${notes})`);
                        syncEngine.enqueueSync('ADJUSTMENT', 'stock_movements', this.lastID, {
                            uuid: movementUUID,
                            variant_id,
                            packaging_type_id: packaging_type_id || 1,
                            adjustment_type: isIncrease ? 'increase' : 'decrease',
                            quantity: Math.abs(Number(quantity) || 0),
                            equivalent_qty: equivalentQty,
                            quantity_delta: delta,
                            reason: notes || 'Manual adjustment',
                            notes: notes || 'Manual adjustment',
                            created_at: getLocalNow()
                        });
                        res.json({ success: true, movementId: this.lastID });
                    });
                }
            );
        });
    });
});

// -------------------------------------------------------------
// DIRECT ADD STOCK (WITHOUT SUPPLIER)
// -------------------------------------------------------------
app.post('/api/inventory/add-stock', authenticateToken, (req, res) => {
    const { variant_id, packaging_type_id, quantity, purchase_price, notes } = req.body;
    const vId = parseInt(variant_id);
    const pQty = parseFloat(quantity);

    if (!vId || isNaN(pQty) || pQty <= 0) {
        return res.status(400).json({ error: 'Valid product variant and positive quantity required' });
    }

    const pkgId = packaging_type_id ? parseInt(packaging_type_id) : null;
    const unitPrice = parseFloat(purchase_price) || 0;
    const stockNote = notes && notes.trim() ? notes.trim() : 'Direct stock addition (No supplier)';

    db.serialize(() => {
        db.run("BEGIN TRANSACTION");

        // 1. Fetch packaging conversion factor
        const getPackSql = pkgId
            ? "SELECT conversion_factor, purchase_price FROM product_packagings WHERE variant_id = ? AND packaging_type_id = ?"
            : "SELECT conversion_factor, purchase_price FROM product_packagings WHERE variant_id = ? ORDER BY is_default DESC, id ASC LIMIT 1";
        const getPackParams = pkgId ? [vId, pkgId] : [vId];

        db.get(getPackSql, getPackParams, (err, pack) => {
            if (err) {
                db.run("ROLLBACK");
                return res.status(500).json({ error: err.message });
            }

            const factor = (pack && parseFloat(pack.conversion_factor) > 0) ? parseFloat(pack.conversion_factor) : 1;
            const equivalentQty = pQty * factor;

            // 2. Increment stock in product_variants
            db.run("UPDATE product_variants SET current_stock = current_stock + ? WHERE id = ?", [equivalentQty, vId], function (upVarErr) {
                if (upVarErr) {
                    db.run("ROLLBACK");
                    return res.status(500).json({ error: upVarErr.message });
                }

                // 3. Increment stock in inventory_stock
                db.run("UPDATE inventory_stock SET quantity = quantity + ? WHERE variant_id = ?", [equivalentQty, vId], function (upInvErr) {
                    if (upInvErr) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: upInvErr.message });
                    }

                    // 4. Optional: Update purchase price if provided > 0
                    if (unitPrice > 0 && pkgId) {
                        db.run("UPDATE product_packagings SET purchase_price = ? WHERE variant_id = ? AND packaging_type_id = ?", [unitPrice, vId, pkgId]);
                    }

                    // 5. Insert movement audit record
                    const movementUUID = generateUUID();
                    const userId = req.user ? req.user.id : 1;
                    const username = req.user ? req.user.username : 'admin';

                    db.run(
                        `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, notes, user_id, device_id)
                         VALUES (?, ?, ?, 'RESTOCK', ?, ?, ?, ?, ?, 'DEVICE-CASHIER-01')`,
                        [movementUUID, vId, pkgId, pQty, equivalentQty, equivalentQty, stockNote, userId],
                        function (insErr) {
                            if (insErr) {
                                db.run("ROLLBACK");
                                return res.status(500).json({ error: insErr.message });
                            }

                            const movementId = this.lastID;

                            db.run("COMMIT", (commitErr) => {
                                if (commitErr) return res.status(500).json({ error: commitErr.message });

                                logAudit(userId, username, 'ADD_STOCK', 'product_variants', vId, `Direct Stock In: +${pQty} (Equivalent: +${equivalentQty}) - ${stockNote}`);

                                syncEngine.enqueueSync('RESTOCK', 'stock_movements', movementId, {
                                    uuid: movementUUID,
                                    variant_id: vId,
                                    packaging_type_id: pkgId || 1,
                                    movement_type: 'RESTOCK',
                                    quantity: pQty,
                                    equivalent_qty: equivalentQty,
                                    quantity_delta: equivalentQty,
                                    reason: stockNote,
                                    notes: stockNote,
                                    created_at: getLocalNow()
                                });

                                res.json({
                                    success: true,
                                    movementId,
                                    added_quantity: pQty,
                                    equivalent_qty: equivalentQty
                                });
                            });
                        }
                    );
                });
            });
        });
    });
});

app.get('/api/inventory/low-stock', (req, res) => {
    const query = `
        SELECT 
            v.id as variant_id, v.sku, v.variant_name, v.current_stock, v.minimum_stock,
            p.name as product_name, c.name as category_name, u.name as unit_name
        FROM product_variants v
        JOIN products p ON v.product_id = p.id
        JOIN categories c ON p.category_id = c.id
        JOIN units u ON v.base_unit_id = u.id
        WHERE v.current_stock <= v.minimum_stock AND v.is_deleted = 0
    `;
    db.all(query, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// Helper: Resolve or auto-create customer for credit/pending walk-in sale
function resolveOrCreateWalkinCustomer(walkinName, walkinPhone, walkinAddress, callback) {
    const cleanPhone = (walkinPhone || '').trim();
    const rawName = (walkinName || '').trim();
    const isGenericName = !rawName || rawName.toLowerCase() === 'walk-in customer' || rawName.toLowerCase() === 'walk-in' || rawName.toLowerCase() === 'walkin';
    const cleanName = isGenericName ? (cleanPhone ? `Walk-in (${cleanPhone})` : 'Walk-in Customer') : rawName;

    const findByNameOrCreate = () => {
        if (!isGenericName) {
            db.get(
                `SELECT id, name, business_name FROM customers 
                 WHERE LOWER(TRIM(name)) = LOWER(?) AND is_deleted = 0 
                 ORDER BY id DESC LIMIT 1`,
                [cleanName],
                (err, existingCust) => {
                    if (err) return callback(err);
                    if (existingCust) {
                        return callback(null, existingCust.id);
                    }
                    createNew();
                }
            );
        } else {
            createNew();
        }
    };

    const createNew = () => {
        const custUUID = generateUUID();
        const now = getLocalNow();
        const bName = isGenericName ? 'Walk-in Retail' : cleanName;
        const addr = (walkinAddress || 'Timergara').trim();

        db.run(
            `INSERT INTO customers (
                uuid, name, business_name, phone, mobile, address, 
                cnic_ntn, credit_limit, opening_balance, balance, is_deleted, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, '', 0, 0, 0, 0, ?)`,
            [custUUID, cleanName, bName, cleanPhone, cleanPhone, addr, now],
            function (err) {
                if (err) return callback(err);
                callback(null, this.lastID);
            }
        );
    };

    if (cleanPhone) {
        db.get(
            `SELECT id, name, business_name, phone, mobile FROM customers 
             WHERE (phone = ? OR mobile = ?) AND is_deleted = 0 
             ORDER BY id DESC LIMIT 1`,
            [cleanPhone, cleanPhone],
            (err, existingCust) => {
                if (err) return callback(err);
                if (existingCust) {
                    return callback(null, existingCust.id);
                }
                findByNameOrCreate();
            }
        );
    } else {
        findByNameOrCreate();
    }
}

/**
 * Helper to generate simple, sequential, collision-free invoice numbers like INV-01, INV-02.
 * Reads invoice_prefix and next_invoice_number from settings, guards against collisions,
 * and increments next_invoice_number in settings.
 */
function getNextInvoiceNumber(db, callback) {
    db.get("SELECT value FROM settings WHERE key = 'invoice_prefix'", [], (err, prefixRow) => {
        const prefix = (prefixRow && prefixRow.value && prefixRow.value.trim().length > 0)
            ? prefixRow.value.trim()
            : 'INV-';

        db.all("SELECT invoice_no FROM sales", [], (err, salesRows) => {
            let maxSeq = 0;
            const existingInvoices = new Set();

            if (salesRows && salesRows.length > 0) {
                const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const reg = new RegExp(`^${escapedPrefix}(\\d+)$`, 'i');
                const defaultInvReg = /^INV-(\\d+)$/i;

                for (const row of salesRows) {
                    if (!row.invoice_no) continue;
                    existingInvoices.add(row.invoice_no.toUpperCase());
                    const m = row.invoice_no.match(reg) || row.invoice_no.match(defaultInvReg);
                    if (m) {
                        const n = parseInt(m[1], 10);
                        // Ignore legacy 6+ digit random numbers like INV-121209-46 or INV-339733
                        if (!isNaN(n) && n < 100000 && n > maxSeq) {
                            maxSeq = n;
                        }
                    }
                }
            }

            db.get("SELECT value FROM settings WHERE key = 'next_invoice_number'", [], (err, nextRow) => {
                let candidateNum = maxSeq + 1;
                if (nextRow && nextRow.value) {
                    const settingVal = parseInt(nextRow.value, 10);
                    if (!isNaN(settingVal) && settingVal > candidateNum) {
                        candidateNum = settingVal;
                    }
                }

                let candidateInvoice = `${prefix}${String(candidateNum).padStart(2, '0')}`;
                while (existingInvoices.has(candidateInvoice.toUpperCase())) {
                    candidateNum++;
                    candidateInvoice = `${prefix}${String(candidateNum).padStart(2, '0')}`;
                }

                // Increment and persist the next invoice counter in settings
                db.run(
                    "INSERT INTO settings (key, value) VALUES ('next_invoice_number', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    [String(candidateNum + 1)],
                    () => {
                        callback(null, candidateInvoice);
                    }
                );
            });
        });
    });
}

// ─── WHOLESALE POS & SALES ───────────────────────────────────────────────────
app.post('/api/sales', authenticateToken, (req, res) => {
    const {
        customer_id,
        supplier_id,
        party_type, // 'customer' | 'walkin' | 'supplier'
        walkin_name,
        walkin_phone,
        items,
        gross_amount,
        discount,
        special_discount,
        additional_charges,
        net_amount,
        amount_paid,
        payment_method,
        remarks,
        device_id
    } = req.body;

    if (!Array.isArray(items) || items.length === 0 || net_amount === undefined) {
        return res.status(400).json({ error: 'Valid sale items and net amount required' });
    }

    const effectiveAmountPaid = Math.min(net_amount, Math.max(0, amount_paid !== undefined ? parseFloat(amount_paid) : net_amount));
    const remainingBalance = Math.max(0, net_amount - effectiveAmountPaid);
    const paymentStatus = effectiveAmountPaid >= net_amount ? 'paid' : (effectiveAmountPaid > 0 ? 'partial' : 'unpaid');

    let effectiveCustomerId = customer_id || null;

    const onCustomerResolved = (resolvedCustId) => {
        effectiveCustomerId = resolvedCustId;

        db.serialize(() => {
            // Check prevent_zero_stock_sales setting
            db.get("SELECT value FROM settings WHERE key = 'prevent_zero_stock_sales'", [], (settingErr, settingRow) => {
                const preventZeroStock = settingRow && String(settingRow.value).toLowerCase() === 'true';

                if (preventZeroStock) {
                    const variantIds = items.map(it => it.variant_id).filter(Boolean);
                    if (variantIds.length > 0) {
                        const placeholders = variantIds.map(() => '?').join(',');
                        return db.all(`SELECT id, current_stock FROM product_variants WHERE id IN (${placeholders})`, variantIds, async (stkErr, stockRows) => {
                            if (stkErr) return res.status(500).json({ error: stkErr.message });
                            let checkFactorMap;
                            try {
                                checkFactorMap = await resolveServerConversionFactors(items);
                            } catch (fErr) {
                                return res.status(500).json({ error: fErr.message });
                            }
                            const stockMap = new Map();
                            (stockRows || []).forEach(r => stockMap.set(r.id, parseFloat(r.current_stock) || 0));

                            // Aggregate required base qty per variant across all cart lines (handles duplicate variant lines)
                            const requiredByVariant = new Map();
                            for (const it of items) {
                                const factor = getAuthoritativeFactor(checkFactorMap, it.variant_id, it.packaging_type_id);
                                const reqQty = (parseFloat(it.quantity) || 0) * factor;
                                requiredByVariant.set(it.variant_id, (requiredByVariant.get(it.variant_id) || 0) + reqQty);
                            }

                            for (const it of items) {
                                const available = stockMap.has(it.variant_id) ? stockMap.get(it.variant_id) : 0;
                                const required = requiredByVariant.get(it.variant_id) || 0;

                                if (available <= 0) {
                                    return res.status(400).json({
                                        error: 'ZERO_STOCK_BLOCKED',
                                        message: `Cannot sell "${it.product_name || 'Item'}". Item has 0 stock in warehouse. Zero-stock sales are blocked in Settings.`
                                    });
                                }
                                if (required > available) {
                                    return res.status(400).json({
                                        error: 'INSUFFICIENT_STOCK',
                                        message: `Cannot sell "${it.product_name || 'Item'}". Only ${available} units available in warehouse, but ${required} requested. Zero-stock sales are blocked in Settings.`
                                    });
                                }
                            }

                            proceedToCustomerCreditCheck(false, checkFactorMap);
                        });
                    }
                }

                proceedToCustomerCreditCheck(true, null);
            });

            function proceedToCustomerCreditCheck(allowZeroStock = true, preloadedFactorMap = null) {
                // If Customer is credit selling, check credit limit!
                if (effectiveCustomerId && remainingBalance > 0) {
                    db.get("SELECT credit_limit, balance FROM customers WHERE id = ?", [effectiveCustomerId], (err, customer) => {
                        if (err) return res.status(500).json({ error: err.message });
                        if (customer && customer.credit_limit > 0) {
                            const availableCredit = customer.credit_limit - customer.balance;
                            if (remainingBalance > availableCredit && req.user.role !== 'admin' && !req.body.admin_override) {
                                return res.status(400).json({
                                    error: 'CREDIT_LIMIT_EXCEEDED',
                                    message: `Credit limit exceeded! Available credit: Rs. ${availableCredit.toLocaleString()}, required: Rs. ${remainingBalance.toLocaleString()}`,
                                    availableCredit,
                                    requiredCredit: remainingBalance
                                });
                            }
                        }
                        executeSaleProcess(allowZeroStock, preloadedFactorMap);
                    });
                } else {
                    executeSaleProcess(allowZeroStock, preloadedFactorMap);
                }
            }

            async function executeSaleProcess(allowZeroStock = true, preloadedFactorMap = null) {
                const txRun = (sql, params = []) => new Promise((resolve, reject) => {
                    db.run(sql, params, function (err) {
                        if (err) reject(err);
                        else resolve({ lastID: this.lastID, changes: this.changes });
                    });
                });

                let factorMap = preloadedFactorMap;
                try {
                    if (!factorMap) {
                        factorMap = await resolveServerConversionFactors(items);
                    }
                } catch (fErr) {
                    return res.status(500).json({ error: fErr.message });
                }

                getNextInvoiceNumber(db, async (invErr, generatedInvoiceNo) => {
                    if (invErr) return res.status(500).json({ error: invErr.message });

                    const invoiceNo = (req.body.invoice_no && String(req.body.invoice_no).trim().length > 0)
                        ? String(req.body.invoice_no).trim()
                        : (generatedInvoiceNo || 'INV-01');

                    const saleUUID = generateUUID();
                    const finalRemarks = remarks || (party_type === 'walkin' && walkin_name ? `Walk-in: ${walkin_name} ${walkin_phone ? '(' + walkin_phone + ')' : ''}` : '');
                    const saleNow = getLocalNow();
                    const saleDate = getLocalDate();

                    let txStarted = false;
                    try {
                        await txRun("BEGIN TRANSACTION");
                        txStarted = true;

                        const saleRes = await txRun(
                            `INSERT INTO sales (
                                uuid, invoice_no, customer_id, supplier_id, user_id, device_id, gross_amount, discount, 
                                special_discount, additional_charges, net_amount, amount_paid, initial_amount_paid, remaining_balance, 
                                status, payment_status, payment_method, remarks, created_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?)`,
                            [
                                saleUUID, invoiceNo, effectiveCustomerId || null, supplier_id || null, req.user.id, device_id || 'DEVICE-CASHIER-01',
                                gross_amount || 0, discount || 0, special_discount || 0, additional_charges || 0,
                                net_amount, effectiveAmountPaid, effectiveAmountPaid, remainingBalance, paymentStatus, payment_method || 'cash', finalRemarks,
                                saleNow
                            ]
                        );
                        const saleId = saleRes.lastID;

                        for (const item of items) {
                            const itemUUID = generateUUID();
                            const qty = parseFloat(item.quantity) || 0;
                            const factor = getAuthoritativeFactor(factorMap, item.variant_id, item.packaging_type_id);
                            const equivalentQty = qty * factor;

                            await txRun(
                                `INSERT INTO sale_items (uuid, sale_id, variant_id, packaging_type_id, unit_name, quantity, price, discount, total, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                [itemUUID, saleId, item.variant_id, item.packaging_type_id, item.unit_name || '', qty, item.price, item.discount || 0, item.total, saleNow]
                            );

                            // Atomic stock deduction: enforce sufficient stock when zero-stock sales are blocked, otherwise clamp at 0
                            const varStockSql = allowZeroStock
                                ? `UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ? AND is_deleted = 0`
                                : `UPDATE product_variants SET current_stock = COALESCE(current_stock, 0) - ? WHERE id = ? AND is_deleted = 0 AND COALESCE(current_stock, 0) >= ?`;
                            const varStockParams = allowZeroStock
                                ? [equivalentQty, item.variant_id]
                                : [equivalentQty, item.variant_id, equivalentQty];

                            const stockUpRes = await txRun(varStockSql, varStockParams);
                            if (stockUpRes.changes === 0) {
                                const err = new Error(allowZeroStock
                                    ? `Product variant #${item.variant_id} not found during stock deduction.`
                                    : `Insufficient stock for "${item.product_name || 'Item'}" (requested ${equivalentQty} base units).`);
                                err.statusCode = 400;
                                err.errorCode = allowZeroStock ? 'VARIANT_NOT_FOUND' : 'INSUFFICIENT_STOCK';
                                throw err;
                            }

                            await txRun(
                                `UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?`,
                                [equivalentQty, item.variant_id]
                            );

                            await txRun(
                                `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, user_id, device_id, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                [generateUUID(), item.variant_id, item.packaging_type_id, 'SALE', qty, equivalentQty, -equivalentQty, invoiceNo, 'SALE', req.user.id, device_id || 'DEVICE-CASHIER-01', saleNow]
                            );
                        }

                        // Customer / Supplier / Walk-in Ledger & Payment Entries (every write checked!)
                        if (effectiveCustomerId) {
                            await txRun(
                                `INSERT INTO customer_ledger (uuid, customer_id, sale_id, amount, type, description, payment_method, payment_date, created_at)
                                 VALUES (?, ?, ?, ?, 'charge', ?, ?, ?, ?)`,
                                [generateUUID(), effectiveCustomerId, saleId, net_amount, `Invoice ${invoiceNo}`, payment_method || 'cash', saleDate, saleNow]
                            );

                            if (effectiveAmountPaid > 0) {
                                const payRes = await txRun(
                                    `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                                     VALUES (?, 'customer', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                    [generateUUID(), effectiveCustomerId, effectiveAmountPaid, payment_method || 'cash', invoiceNo, req.user.id, device_id || 'DEVICE-CASHIER-01', `Payment for Invoice ${invoiceNo}`, saleDate, saleNow]
                                );

                                await txRun(
                                    `INSERT INTO customer_ledger (uuid, customer_id, sale_id, payment_id, amount, type, description, payment_method, payment_date, created_at)
                                     VALUES (?, ?, ?, ?, ?, 'payment', ?, ?, ?, ?)`,
                                    [generateUUID(), effectiveCustomerId, saleId, payRes.lastID, effectiveAmountPaid, `Payment for Invoice ${invoiceNo}`, payment_method || 'cash', saleDate, saleNow]
                                );
                            }

                            const custUpRes = await txRun(`UPDATE customers SET balance = balance + ? WHERE id = ?`, [remainingBalance, effectiveCustomerId]);
                            if (custUpRes.changes === 0) {
                                throw new Error(`Customer #${effectiveCustomerId} not found while updating balance.`);
                            }
                        } else if (supplier_id) {
                            await txRun(
                                `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
                                 VALUES (?, ?, NULL, ?, 'sale_deduction', ?, ?, ?)`,
                                [generateUUID(), supplier_id, net_amount, `Sale Invoice ${invoiceNo}`, saleDate, saleNow]
                            );

                            if (effectiveAmountPaid > 0) {
                                await txRun(
                                    `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                                     VALUES (?, 'supplier', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                    [generateUUID(), supplier_id, effectiveAmountPaid, payment_method || 'cash', invoiceNo, req.user.id, device_id || 'DEVICE-CASHIER-01', `Payment for Sale Invoice ${invoiceNo}`, saleDate, saleNow]
                                );
                            }

                            await txRun(`UPDATE suppliers SET balance = balance - ? WHERE id = ?`, [remainingBalance, supplier_id]);
                        } else {
                            if (effectiveAmountPaid > 0) {
                                await txRun(
                                    `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                                     VALUES (?, 'customer', 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                    [generateUUID(), effectiveAmountPaid, payment_method || 'cash', invoiceNo, req.user.id, device_id || 'DEVICE-CASHIER-01', finalRemarks || `Walk-in Cash Payment for Invoice ${invoiceNo}`, saleDate, saleNow]
                                );
                            }
                        }

                        if ((payment_method || 'cash') === 'cash' && effectiveAmountPaid > 0) {
                            await txRun(
                                `UPDATE cash_registers SET cash_sales = cash_sales + ? WHERE user_id = ? AND status = 'open'`,
                                [effectiveAmountPaid, req.user.id]
                            );
                        }

                        await txRun("COMMIT");
                        txStarted = false;

                        invalidateProductsCache();
                        logAudit(req.user.id, req.user.username, 'CREATE_SALE', 'sales', saleId, `Created Invoice ${invoiceNo} Total: ${net_amount}`);
                        syncEngine.enqueueSync('SALE', 'sales', saleId, {
                            ...req.body,
                            id: saleId,
                            uuid: saleUUID,
                            invoice_no: invoiceNo,
                            customer_id: effectiveCustomerId,
                            gross_amount: typeof gross_amount !== 'undefined' ? gross_amount : net_amount,
                            discount: discount || 0,
                            special_discount: special_discount || 0,
                            additional_charges: additional_charges || 0,
                            net_amount,
                            amount_paid,
                            remaining_balance: remainingBalance,
                            payment_method: payment_method || 'cash',
                            status: 'completed',
                            created_at: getLocalNow()
                        });
                        res.json({ success: true, saleId, invoiceNo, net_amount, remainingBalance, customer_id: effectiveCustomerId });
                    } catch (txErr) {
                        if (txStarted) {
                            await txRun("ROLLBACK").catch(() => { });
                        }
                        const status = txErr.statusCode || 500;
                        return res.status(status).json({
                            error: txErr.errorCode || txErr.message || 'Sale transaction failed and was rolled back',
                            message: txErr.message
                        });
                    }
                });
            }
        });
    };

    if (!effectiveCustomerId && party_type === 'walkin' && remainingBalance > 0) {
        resolveOrCreateWalkinCustomer(walkin_name, walkin_phone, req.body.walkin_address, (err, newCustId) => {
            if (err) return res.status(500).json({ error: 'Failed to create customer ledger: ' + err.message });
            onCustomerResolved(newCustId);
        });
    } else {
        onCustomerResolved(effectiveCustomerId);
    }
});

// Helper for date filtering in sales queries
function getSalesDateBoundaries(dateFilter, customStart, customEnd) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const todayYMD = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    if (dateFilter === 'today') {
        return {
            start: `${todayYMD} 00:00:00`,
            end: `${todayYMD} 23:59:59`
        };
    }
    if (dateFilter === 'yesterday') {
        const y = new Date(now);
        y.setDate(y.getDate() - 1);
        const yestYMD = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;
        return {
            start: `${yestYMD} 00:00:00`,
            end: `${yestYMD} 23:59:59`
        };
    }
    if (dateFilter === 'this_week') {
        const w = new Date(now);
        w.setDate(w.getDate() - 7);
        const weekAgoYMD = `${w.getFullYear()}-${pad(w.getMonth() + 1)}-${pad(w.getDate())}`;
        return {
            start: `${weekAgoYMD} 00:00:00`,
            end: `${todayYMD} 23:59:59`
        };
    }
    if (dateFilter === 'this_month') {
        const monthStartYMD = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
        return {
            start: `${monthStartYMD} 00:00:00`,
            end: `${todayYMD} 23:59:59`
        };
    }
    if (dateFilter === 'custom') {
        const s = customStart || '2000-01-01';
        const e = customEnd || todayYMD;
        return {
            start: `${s} 00:00:00`,
            end: `${e} 23:59:59`
        };
    }
    return null; // 'all'
}

// ─── SALES QUERY (WITH SERVER-SIDE PAGINATION & SUMMARY METRICS) ─────────────
app.get('/api/sales', (req, res) => {
    const isPaginated = req.query.page !== undefined || req.query.limit !== undefined || req.query.paginate === 'true';
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const { dateFilter = 'today', startDate, endDate, status = 'ALL', search } = req.query;

    const dateBounds = getSalesDateBoundaries(dateFilter, startDate, endDate);

    // Date range WHERE condition (for summary & KPI cards)
    let dateWhereClauses = [];
    let dateParams = [];
    if (dateBounds) {
        dateWhereClauses.push('s.created_at >= ? AND s.created_at <= ?');
        dateParams.push(dateBounds.start, dateBounds.end);
    }
    const dateWhereSql = dateWhereClauses.length > 0 ? `WHERE ${dateWhereClauses.join(' AND ')}` : '';

    // Full WHERE conditions including status and search
    let fullWhereClauses = [...dateWhereClauses];
    let fullParams = [...dateParams];

    if (status === 'PAID') {
        fullWhereClauses.push('(COALESCE(s.remaining_balance, 0) <= 0.01 AND COALESCE(s.net_amount, 0) > 0)');
    } else if (status === 'PARTIAL') {
        fullWhereClauses.push('(COALESCE(s.amount_paid, 0) > 0 AND COALESCE(s.remaining_balance, 0) > 0.01)');
    } else if (status === 'PENDING') {
        fullWhereClauses.push('(COALESCE(s.amount_paid, 0) <= 0 AND COALESCE(s.remaining_balance, s.net_amount, 0) > 0.01)');
    }

    if (search && search.trim()) {
        const q = `%${search.trim().toLowerCase()}%`;
        fullWhereClauses.push(`(
            LOWER(s.invoice_no) LIKE ? OR
            LOWER(COALESCE(c.name, sup.name, '')) LIKE ? OR
            LOWER(COALESCE(c.business_name, sup.company_name, '')) LIKE ? OR
            LOWER(COALESCE(c.phone, sup.phone, '')) LIKE ? OR
            LOWER(COALESCE(u.username, '')) LIKE ?
        )`);
        fullParams.push(q, q, q, q, q);
    }

    const fullWhereSql = fullWhereClauses.length > 0 ? `WHERE ${fullWhereClauses.join(' AND ')}` : '';

    if (!isPaginated) {
        // Legacy: Return rows directly
        const query = `
            SELECT 
                s.*, 
                COALESCE(c.name, sup.name, 'Walk-in Customer') as customer_name,
                COALESCE(c.business_name, sup.company_name, '') as customer_business,
                COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), NULLIF(sup.phone, ''), '') as customer_phone,
                COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), '') as customer_mobile,
                COALESCE(NULLIF(c.address, ''), NULLIF(sup.address, ''), '') as customer_address,
                u.username as cashier_name,
                COALESCE((
                    SELECT ROUND(SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0)), 2)
                    FROM sale_items si
                    LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                    WHERE si.sale_id = s.id
                ), 0) as total_cost,
                ROUND(
                    (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
                        SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                        FROM sale_items si
                        LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                        WHERE si.sale_id = s.id
                    ), 0), 2
                ) as profit,
                CASE 
                    WHEN (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) > 0 THEN
                        ROUND(
                            (
                                ((COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
                                    SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                                    FROM sale_items si
                                    LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                                    WHERE si.sale_id = s.id
                                ), 0)) / (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0))
                            ) * 100, 1
                        )
                    ELSE 0
                END as profit_margin_percent
            FROM sales s
            LEFT JOIN customers c ON s.customer_id = c.id
            LEFT JOIN suppliers sup ON s.supplier_id = sup.id
            LEFT JOIN users u ON s.user_id = u.id
            ${fullWhereSql}
            ORDER BY s.created_at DESC
            LIMIT 500
        `;
        return db.all(query, fullParams, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows);
        });
    }

    // Paginated flow:
    // 1. Calculate summary metrics & status counts across active date range
    const summaryQuery = `
        SELECT 
            COUNT(*) as total_count,
            COALESCE(SUM(COALESCE(s.gross_amount, s.net_amount + COALESCE(s.discount, 0) + COALESCE(s.special_discount, 0))), 0) as totalSale,
            ROUND(COALESCE(SUM(
                (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
                    SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                    FROM sale_items si
                    LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                    WHERE si.sale_id = s.id
                ), 0)
            ), 0), 2) as totalProfit,
            COALESCE(SUM(MIN(s.net_amount, COALESCE(s.initial_amount_paid, s.amount_paid))), 0) as checkoutCollected,
            COALESCE(SUM(MAX(0, s.net_amount - COALESCE(s.initial_amount_paid, s.amount_paid))), 0) as newDuesAdded,
            COALESCE(SUM(COALESCE(s.remaining_balance, s.net_amount - COALESCE(s.amount_paid, 0))), 0) as totalPendingDues,
            COALESCE(SUM(COALESCE(s.discount, 0) + COALESCE(s.special_discount, 0)), 0) as totalDiscount,
            COALESCE(SUM(COALESCE(s.additional_charges, 0)), 0) as totalAdditionalCharges,
            COALESCE(SUM(CASE WHEN COALESCE(s.remaining_balance, 0) <= 0.01 AND COALESCE(s.net_amount, 0) > 0 THEN 1 ELSE 0 END), 0) as paid_count,
            COALESCE(SUM(CASE WHEN COALESCE(s.amount_paid, 0) > 0 AND COALESCE(s.remaining_balance, 0) > 0.01 THEN 1 ELSE 0 END), 0) as partial_count,
            COALESCE(SUM(CASE WHEN COALESCE(s.amount_paid, 0) <= 0 AND COALESCE(s.remaining_balance, s.net_amount, 0) > 0.01 THEN 1 ELSE 0 END), 0) as pending_count
        FROM sales s
        ${dateWhereSql}
    `;

    db.get(summaryQuery, dateParams, (err, summaryRow) => {
        if (err) return res.status(500).json({ error: err.message });

        // Calculate recovered dues from customer payments in the same date range (excluding initial checkout payments and refund payouts)
        let recWhere = "p.party_type = 'customer' AND p.amount > 0 AND (p.notes IS NULL OR (p.notes NOT LIKE '%Refund%' AND p.notes NOT LIKE '%return%')) AND (p.reference_no IS NULL OR (p.reference_no NOT LIKE 'SALE-%' AND p.reference_no NOT LIKE 'RET-%'))";
        let recParams = [];
        if (dateBounds) {
            recWhere += " AND ( (p.payment_date IS NOT NULL AND DATE(p.payment_date) >= DATE(?) AND DATE(p.payment_date) <= DATE(?)) OR (p.payment_date IS NULL AND DATE(p.created_at) >= DATE(?) AND DATE(p.created_at) <= DATE(?)) )";
            recParams.push(dateBounds.start, dateBounds.end, dateBounds.start, dateBounds.end);
        }
        // Exclude only the initial checkout payment already counted in checkoutCollected (so same-day later FIFO/Wasooli recoveries ARE counted)
        recWhere += ` AND NOT (
            s.id IS NOT NULL
            AND COALESCE(s.initial_amount_paid, 0) > 0
            AND (p.notes IS NULL OR (p.notes NOT LIKE '%FIFO%' AND p.notes NOT LIKE '%Wasooli%' AND p.notes NOT LIKE '%recovery%'))
            AND p.id = (SELECT MIN(p2.id) FROM payments p2 WHERE p2.reference_no = s.invoice_no)
            AND DATE(s.created_at) = DATE(COALESCE(p.payment_date, p.created_at))
        )`;

        const qSalesRec = `
            SELECT COALESCE(SUM(p.amount), 0) as totalRecoveredDues 
            FROM payments p 
            LEFT JOIN sales s ON p.reference_no = s.invoice_no
            WHERE ${recWhere}
        `;

        const qRecoveredList = `
            SELECT 
                p.id as payment_id,
                p.uuid as payment_uuid,
                p.amount as recovered_amount,
                p.payment_method,
                p.reference_no,
                COALESCE(p.payment_date, DATE(p.created_at)) as recovery_date,
                p.created_at as payment_created_at,
                p.notes,
                p.party_id as customer_id,
                COALESCE(c.name, 'Customer') as customer_name,
                COALESCE(c.business_name, '') as customer_business,
                COALESCE(c.phone, '') as customer_phone,
                u.username as cashier_name,
                s.id as original_sale_id,
                s.net_amount as original_sale_net,
                s.created_at as original_sale_date
            FROM payments p
            LEFT JOIN sales s ON p.reference_no = s.invoice_no
            LEFT JOIN customers c ON p.party_id = c.id
            LEFT JOIN users u ON p.user_id = u.id
            WHERE ${recWhere}
            ORDER BY p.created_at DESC
        `;

        let refWhere = "refund_method = 'cash'";
        let refParams = [];
        if (dateBounds) {
            refWhere += " AND DATE(created_at) >= DATE(?) AND DATE(created_at) <= DATE(?)";
            refParams.push(dateBounds.start, dateBounds.end);
        }
        const qSalesRefunds = `
            SELECT COALESCE(SUM(total_refund), 0) as totalCashRefunds 
            FROM sale_returns 
            WHERE ${refWhere}
        `;

        db.get(qSalesRec, recParams, (err, payRow) => {
            db.get(qSalesRefunds, refParams, (refErr, refRow) => {
                const recoveredDues = payRow ? (Number(payRow.totalRecoveredDues) || 0) : 0;
                const checkoutCash = summaryRow ? Number(summaryRow.checkoutCollected) : 0;
                const cashRefunds = refRow ? (Number(refRow.totalCashRefunds) || 0) : 0;
                const totalCollectedCash = Math.max(0, checkoutCash + recoveredDues - cashRefunds);

                const summary = {
                    totalSale: summaryRow ? Number(summaryRow.totalSale) : 0,
                    totalProfit: summaryRow ? Math.round(Number(summaryRow.totalProfit) || 0) : 0,
                    checkoutCollected: checkoutCash,
                    totalCollected: totalCollectedCash,
                    totalRecoveredDues: recoveredDues,
                    totalCashRefunds: cashRefunds,
                    newDuesAdded: summaryRow ? Number(summaryRow.newDuesAdded) : 0,
                    totalPendingDues: summaryRow ? Number(summaryRow.totalPendingDues) : 0,
                    totalDiscount: summaryRow ? Number(summaryRow.totalDiscount) : 0,
                    totalAdditionalCharges: summaryRow ? Number(summaryRow.totalAdditionalCharges) : 0,
                    statusCounts: {
                        ALL: summaryRow ? Number(summaryRow.total_count) : 0,
                        PAID: summaryRow ? Number(summaryRow.paid_count) : 0,
                        PARTIAL: summaryRow ? Number(summaryRow.partial_count) : 0,
                        PENDING: summaryRow ? Number(summaryRow.pending_count) : 0
                    }
                };

                // Fetch list of recovered payments in this date window
                db.all(qRecoveredList, recParams, (recErr, recoveredRows) => {
                    const rawRecovered = (recErr || !recoveredRows) ? [] : recoveredRows;
                    const overallMargin = (summaryRow && Number(summaryRow.totalSale) > 0)
                        ? (Number(summaryRow.totalProfit || (summaryRow.totalSale * 0.20)) / Number(summaryRow.totalSale))
                        : 0.20;

                    const recoveredPayments = rawRecovered.map(r => {
                        const amt = Number(r.recovered_amount) || 0;
                        const refStr = (r.reference_no || '') + ' ' + (r.notes || '');
                        const invTokens = refStr.match(/INV-[A-Za-z0-9_-]+/gi) || [];
                        const uniqueInvoices = Array.from(new Set(invTokens));
                        const margin = 0.20; // Standard 20% recovered margin
                        const recProfit = Math.round(amt * margin);
                        const marginPct = Math.round(margin * 1000) / 10;

                        return {
                            ...r,
                            recovered_profit: recProfit,
                            profit: recProfit,
                            profit_margin_percent: marginPct,
                            linked_invoices: uniqueInvoices,
                            original_sale_id: r.original_sale_id || (uniqueInvoices.length > 0 ? uniqueInvoices[0] : null)
                        };
                    });

                    // 2. Count matching filtered rows
                    const countQuery = `
                    SELECT COUNT(*) as filtered_total
                    FROM sales s
                    LEFT JOIN customers c ON s.customer_id = c.id
                    LEFT JOIN suppliers sup ON s.supplier_id = sup.id
                    LEFT JOIN users u ON s.user_id = u.id
                    ${fullWhereSql}
                `;

                    db.get(countQuery, fullParams, (err, countRow) => {
                        if (err) return res.status(500).json({ error: err.message });
                        const total = countRow ? countRow.filtered_total : 0;
                        const totalPages = Math.max(1, Math.ceil(total / limit));

                        if (total === 0) {
                            return res.json({
                                data: [],
                                recoveredPayments,
                                pagination: {
                                    total: 0,
                                    page,
                                    limit,
                                    totalPages: 1
                                },
                                summary
                            });
                        }

                        // 3. Query paginated rows with Point-in-Time status & later settled tracking
                        const dataQuery = `
                        SELECT 
                            s.*, 
                            MIN(s.net_amount, COALESCE(s.initial_amount_paid, s.amount_paid)) as initial_amount_paid,
                            COALESCE(c.name, sup.name, 'Walk-in Customer') as customer_name,
                            COALESCE(c.business_name, sup.company_name, '') as customer_business,
                            COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), NULLIF(sup.phone, ''), '') as customer_phone,
                            COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), '') as customer_mobile,
                            COALESCE(NULLIF(c.address, ''), NULLIF(sup.address, ''), '') as customer_address,
                            u.username as cashier_name,
                            CASE 
                                WHEN COALESCE(s.amount_paid, 0) > COALESCE(s.initial_amount_paid, s.amount_paid) 
                                THEN 1 ELSE 0 
                            END as is_settled_later,
                            (
                                SELECT MAX(p.created_at)
                                FROM payments p
                                WHERE p.party_type = 'customer' AND p.amount > 0
                                  AND (p.notes IS NULL OR (p.notes NOT LIKE '%Refund%' AND p.notes NOT LIKE '%return%'))
                                  AND (
                                      p.reference_no = s.invoice_no
                                      OR (p.reference_no IS NOT NULL AND p.reference_no LIKE '%' || s.invoice_no || '%')
                                      OR (s.customer_id IS NOT NULL AND p.party_id = s.customer_id AND p.created_at >= s.created_at)
                                  )
                                  AND p.created_at >= s.created_at
                            ) as settled_later_at,
                            COALESCE((
                                SELECT ROUND(SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0)), 2)
                                FROM sale_items si
                                LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                                WHERE si.sale_id = s.id
                            ), 0) as total_cost,
                            ROUND(
                                (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
                                    SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                                    FROM sale_items si
                                    LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                                    WHERE si.sale_id = s.id
                                ), 0), 2
                            ) as profit,
                            CASE 
                                WHEN (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) > 0 THEN
                                    ROUND(
                                        (
                                            ((COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
                                                SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                                                FROM sale_items si
                                                LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                                                WHERE si.sale_id = s.id
                                            ), 0)) / (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0))
                                        ) * 100, 1
                                    )
                                ELSE 0
                            END as profit_margin_percent
                        FROM sales s
                        LEFT JOIN customers c ON s.customer_id = c.id
                        LEFT JOIN suppliers sup ON s.supplier_id = sup.id
                        LEFT JOIN users u ON s.user_id = u.id
                        ${fullWhereSql}
                        ORDER BY s.created_at DESC
                        LIMIT ? OFFSET ?
                    `;

                        db.all(dataQuery, [...fullParams, limit, offset], (err, rows) => {
                            if (err) return res.status(500).json({ error: err.message });

                            let retListWhere = "(sr.status IS NULL OR sr.status != 'void')";
                            const retListParams = [];
                            if (dateBounds) {
                                retListWhere += " AND DATE(sr.created_at) >= DATE(?) AND DATE(sr.created_at) <= DATE(?)";
                                retListParams.push(dateBounds.start, dateBounds.end);
                            }
                            const qReturnsList = `
                            SELECT 
                                sr.id as return_id,
                                sr.uuid as return_uuid,
                                sr.sale_id,
                                sr.customer_id,
                                sr.total_refund,
                                sr.return_type,
                                sr.refund_method,
                                sr.status,
                                sr.remarks,
                                sr.created_at,
                                s.invoice_no as original_invoice_no,
                                COALESCE(c.name, 'Walk-in Customer') as customer_name,
                                COALESCE(c.business_name, '') as customer_business,
                                COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), '') as customer_phone,
                                u.username as cashier_name
                            FROM sale_returns sr
                            LEFT JOIN sales s ON sr.sale_id = s.id
                            LEFT JOIN customers c ON sr.customer_id = c.id
                            LEFT JOIN users u ON sr.user_id = u.id
                            WHERE ${retListWhere}
                            ORDER BY sr.created_at DESC, sr.id DESC
                        `;
                            db.all(qReturnsList, retListParams, (retErr, returnRows) => {
                                res.json({
                                    data: rows || [],
                                    recoveredPayments,
                                    returnsList: (!retErr && Array.isArray(returnRows)) ? returnRows : [],
                                    pagination: {
                                        total,
                                        page,
                                        limit,
                                        totalPages
                                    },
                                    summary
                                });
                            });
                        });
                    });
                });
            });
        });
    });
});

// GET list of sales returns with optional date filter (must be defined BEFORE /api/sales/:id)
app.get(['/api/sales/returns', '/api/returns'], (req, res) => {
    const { startDate, endDate, limit = 100 } = req.query;
    let whereClauses = [];
    let params = [];
    if (startDate && endDate) {
        whereClauses.push('DATE(sr.created_at) >= ? AND DATE(sr.created_at) <= ?');
        params.push(startDate, endDate);
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const query = `
        SELECT sr.*, 
               c.name as customer_name, c.business_name as customer_business, c.phone as customer_phone,
               s.invoice_no as original_invoice_no,
               u.username as cashier_name
        FROM sale_returns sr
        LEFT JOIN customers c ON sr.customer_id = c.id
        LEFT JOIN sales s ON sr.sale_id = s.id
        LEFT JOIN users u ON sr.user_id = u.id
        ${whereSql}
        ORDER BY sr.id DESC
        LIMIT ?
    `;
    params.push(parseInt(limit) || 100);
    db.all(query, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

app.get('/api/sales/:id', (req, res) => {
    const rawId = String(req.params.id || '').trim().replace(/^\*+|\*+$/g, '').trim();
    db.get(`
        SELECT 
            s.*, 
            COALESCE(c.name, sup.name, 'Walk-in Customer') as customer_name,
            COALESCE(c.business_name, sup.company_name, '') as business_name,
            COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), NULLIF(sup.phone, ''), '') as customer_phone,
            COALESCE(NULLIF(c.mobile, ''), NULLIF(c.phone, ''), '') as customer_mobile,
            COALESCE(NULLIF(c.address, ''), NULLIF(sup.address, ''), '') as customer_address,
            COALESCE(c.balance, sup.balance, 0) as current_customer_balance,
            u.username as cashier_name
        FROM sales s
        LEFT JOIN customers c ON s.customer_id = c.id
        LEFT JOIN suppliers sup ON s.supplier_id = sup.id
        LEFT JOIN users u ON s.user_id = u.id
        WHERE CAST(s.id AS TEXT) = ? OR s.uuid = ? OR UPPER(s.invoice_no) = UPPER(?)
    `, [rawId, rawId, rawId], (err, sale) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!sale) return res.status(404).json({ error: 'Invoice not found' });

        db.all(`
        SELECT
        si.*,
            v.sku,
            COALESCE(v.variant_name, 'Standard') as variant_name,
            COALESCE(p.name, si.unit_name, 'Product') as product_name,
            COALESCE(u.symbol, u.name, 'pcs') as base_unit,
            COALESCE(u.name, 'Piece') as unit_full_name,
            CASE 
                    WHEN COALESCE(pp.conversion_factor, 1) = 1 AND pt.name = 'Piece' AND LOWER(COALESCE(u.symbol, u.name, '')) != 'pcs' AND LOWER(COALESCE(u.symbol, u.name, '')) != 'piece'
                    THEN COALESCE(u.symbol, u.name, 'Unit')
                    ELSE COALESCE(pt.name, si.unit_name, 'Unit')
        END as packaging_name,
            COALESCE(pp.conversion_factor, 1) as conversion_factor,
            COALESCE((
                SELECT SUM(sri.quantity)
                    FROM sale_return_items sri
                    JOIN sale_returns sr ON sri.sale_return_id = sr.id
                    WHERE sr.sale_id = si.sale_id
                      AND(sr.status IS NULL OR sr.status != 'void')
                      AND sri.variant_id = si.variant_id
                      AND sri.packaging_type_id = si.packaging_type_id
            ), 0) as invoice_returned_qty,
        COALESCE((
            SELECT SUM(si2.quantity)
                    FROM sale_items si2
                    JOIN sales s2 ON si2.sale_id = s2.id
                    WHERE s2.customer_id = ?
            AND ? IS NOT NULL
                      AND(s2.status IS NULL OR s2.status != 'void')
                      AND si2.variant_id = si.variant_id
                      AND si2.packaging_type_id = si.packaging_type_id
        ), si.quantity) as cust_total_bought,
    COALESCE((
        SELECT SUM(sri2.quantity)
                    FROM sale_return_items sri2
                    JOIN sale_returns sr2 ON sri2.sale_return_id = sr2.id
                    WHERE sr2.customer_id = ?
        AND ? IS NOT NULL
                      AND(sr2.status IS NULL OR sr2.status != 'void')
                      AND sri2.variant_id = si.variant_id
                      AND sri2.packaging_type_id = si.packaging_type_id
    ), 0) as cust_total_returned
            FROM sale_items si
            LEFT JOIN product_variants v ON si.variant_id = v.id
            LEFT JOIN products p ON v.product_id = p.id
            LEFT JOIN units u ON v.base_unit_id = u.id
            LEFT JOIN packaging_types pt ON si.packaging_type_id = pt.id
            LEFT JOIN product_packagings pp ON(pp.variant_id = v.id AND pp.packaging_type_id = si.packaging_type_id)
            WHERE si.sale_id = ?
    `, [sale.customer_id || null, sale.customer_id || null, sale.customer_id || null, sale.customer_id || null, sale.id], (err, items) => {
            if (err) return res.status(500).json({ error: err.message });
            const enrichedItems = (items || []).map(it => {
                const invRem = Math.max(0, Number(it.quantity || 0) - Number(it.invoice_returned_qty || 0));
                const custRem = sale.customer_id
                    ? Math.max(0, Number(it.cust_total_bought || 0) - Number(it.cust_total_returned || 0))
                    : invRem;
                const remaining = Math.round(Math.min(invRem, custRem) * 1000) / 1000;
                const alreadyReturned = Math.max(0, Math.round((Number(it.quantity || 0) - remaining) * 1000) / 1000);
                return {
                    ...it,
                    already_returned: alreadyReturned,
                    remaining_returnable: remaining
                };
            });

            // Fetch posted (non-void) returns & returned items linked to this specific sale bill
            db.all(`
                SELECT sr.id, sr.total_refund, sr.return_type, sr.refund_method, sr.remarks, sr.created_at,
                       sri.quantity as ret_qty, sri.refund_price,
                       COALESCE(prod.name, 'Product') as product_name, v.variant_name, pt.name as packaging_name
                FROM sale_returns sr
                LEFT JOIN sale_return_items sri ON sri.sale_return_id = sr.id
                LEFT JOIN product_variants v ON sri.variant_id = v.id
                LEFT JOIN products prod ON v.product_id = prod.id
                LEFT JOIN packaging_types pt ON sri.packaging_type_id = pt.id
                WHERE sr.sale_id = ? AND (sr.status IS NULL OR sr.status != 'void')
                ORDER BY sr.created_at ASC, sr.id ASC, sri.id ASC
            `, [sale.id], (retErr, retRows) => {
                const retMap = new Map();
                for (const r of (retRows || [])) {
                    if (!retMap.has(r.id)) {
                        retMap.set(r.id, {
                            id: r.id,
                            cn_number: `CN-${String(r.id).padStart(5, '0')}`,
                            total_refund: Number(r.total_refund) || 0,
                            return_type: r.return_type || 'saleable',
                            refund_method: r.refund_method || 'credit',
                            remarks: r.remarks || '',
                            created_at: r.created_at,
                            items: []
                        });
                    }
                    if (r.ret_qty) {
                        retMap.get(r.id).items.push({
                            product_name: r.product_name,
                            variant_name: r.variant_name || 'Standard',
                            packaging_name: r.packaging_name || 'Unit',
                            quantity: Number(r.ret_qty) || 0,
                            refund_price: Number(r.refund_price) || 0
                        });
                    }
                }
                const billReturns = Array.from(retMap.values());
                const totalReturnedAmount = Math.round(billReturns.reduce((s, r) => s + r.total_refund, 0) * 100) / 100;
                res.json({
                    ...sale,
                    items: enrichedItems,
                    returns: billReturns,
                    total_returned_amount: totalReturnedAmount
                });
            });
        });
    });
});

app.put('/api/sales/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const {
        customer_id,
        remarks,
        payment_method,
        amount_paid,
        discount,
        special_discount,
        additional_charges,
        items
    } = req.body;

    db.get("SELECT * FROM sales WHERE id = ? OR uuid = ? OR invoice_no = ?", [id, id, id], (err, oldSale) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldSale) return res.status(404).json({ error: 'Sale invoice not found' });

        const actualSaleId = oldSale.id;
        let targetCustomerId = customer_id !== undefined ? customer_id : oldSale.customer_id;
        const partyType = req.body.party_type || (targetCustomerId ? 'customer' : 'walkin');
        const walkinName = req.body.walkin_name;
        const walkinPhone = req.body.walkin_phone;
        const walkinAddress = req.body.walkin_address;

        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            let newGross = oldSale.gross_amount;
            let newDiscount = discount !== undefined ? parseFloat(discount) : oldSale.discount;
            let newSpecialDisc = special_discount !== undefined ? parseFloat(special_discount) : oldSale.special_discount;
            let newCharges = additional_charges !== undefined ? parseFloat(additional_charges) : oldSale.additional_charges;

            if (Array.isArray(items) && items.length > 0) {
                newGross = items.reduce((sum, it) => sum + (parseFloat(it.quantity || 0) * parseFloat(it.price || 0)), 0);
                const itemDiscounts = items.reduce((sum, it) => sum + parseFloat(it.discount || 0), 0);
                if (discount === undefined) newDiscount = itemDiscounts;
            }

            const oldInitPaid = oldSale.initial_amount_paid !== null && oldSale.initial_amount_paid !== undefined
                ? parseFloat(oldSale.initial_amount_paid)
                : parseFloat(oldSale.amount_paid || 0);
            const laterRecoveries = Math.max(0, parseFloat(oldSale.amount_paid || 0) - oldInitPaid);

            const newNet = Math.max(0, newGross - newDiscount - newSpecialDisc + newCharges);
            const requestedPaid = amount_paid !== undefined ? Math.max(0, parseFloat(amount_paid) || 0) : (parseFloat(oldSale.amount_paid) || 0);
            // Never drop amount_paid below already-recorded FIFO/Wasooli recovery vouchers (unless newNet itself is smaller)
            const newPaid = Math.min(newNet, Math.max(laterRecoveries, requestedPaid));
            const newRemaining = Math.max(0, newNet - newPaid);
            const newPaymentStatus = newPaid >= newNet ? 'paid' : (newPaid > 0 ? 'partial' : 'unpaid');
            let newRemarks = remarks !== undefined ? remarks : oldSale.remarks;
            if (partyType === 'walkin' && walkinName) {
                const formattedWalkin = `Walk -in: ${walkinName} ${walkinPhone ? '(' + walkinPhone + ')' : ''} `;
                if (!newRemarks || newRemarks.includes('Walk-in:') || newRemarks === 'Walk-in Customer') {
                    newRemarks = formattedWalkin;
                }
            }
            const newPayMethod = payment_method || oldSale.payment_method;

            const proceedToFinish = () => {
                if (!targetCustomerId && partyType === 'walkin' && newRemaining > 0 && (walkinName || walkinPhone)) {
                    resolveOrCreateWalkinCustomer(walkinName, walkinPhone, walkinAddress, (wErr, newCustId) => {
                        if (!wErr && newCustId) {
                            targetCustomerId = newCustId;
                        }
                        finishSaleUpdate();
                    });
                } else {
                    finishSaleUpdate();
                }
            };

            const finishSaleUpdate = () => {
                // Keep initial_amount_paid and the checkout payment row in sync when an invoice is edited
                const newInitialPaid = Math.max(0, newPaid - laterRecoveries);

                db.run(`
                    UPDATE sales SET
customer_id = ?,
    gross_amount = ?, discount = ?, special_discount = ?, additional_charges = ?,
    net_amount = ?, amount_paid = ?, initial_amount_paid = ?, remaining_balance = ?, payment_status = ?,
    payment_method = ?, remarks = ?
        WHERE id = ?
            `, [targetCustomerId, newGross, newDiscount, newSpecialDisc, newCharges, newNet, newPaid, newInitialPaid, newRemaining, newPaymentStatus, newPayMethod, newRemarks, actualSaleId], (upErr) => {
                    if (upErr) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: upErr.message });
                    }

                    // Sync ONLY the initial checkout payment record in payments table (never touch or delete later FIFO/Wasooli recovery payments)
                    db.get(
                        `SELECT id FROM payments
                         WHERE reference_no = ?
                           AND (notes IS NULL OR (notes NOT LIKE '%FIFO%' AND notes NOT LIKE '%Wasooli%' AND notes NOT LIKE '%recovery%' AND notes NOT LIKE '%Refund%' AND notes NOT LIKE '%return%'))
                         ORDER BY id ASC LIMIT 1`,
                        [oldSale.invoice_no],
                        (pErr, pRow) => {
                            if (!pErr && pRow) {
                                if (newInitialPaid > 0) {
                                    db.run(
                                        "UPDATE payments SET amount = ?, payment_method = ?, party_id = ? WHERE id = ?",
                                        [newInitialPaid, newPayMethod, targetCustomerId || 0, pRow.id]
                                    );
                                } else {
                                    db.run("DELETE FROM payments WHERE id = ?", [pRow.id]);
                                }
                            } else if (!pErr && newInitialPaid > 0) {
                                db.run(
                                    `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, payment_date, notes)
VALUES(?, 'customer', ?, ?, ?, ?, ?, DATE(?), ?)`,
                                    [generateUUID(), targetCustomerId || 0, newInitialPaid, newPayMethod, oldSale.invoice_no, req.user?.id || 1, oldSale.created_at || new Date().toISOString(), newRemarks]
                                );
                            }
                        }
                    );

                    if (oldSale.customer_id && targetCustomerId && oldSale.customer_id === targetCustomerId) {
                        const balanceDelta = newRemaining - (parseFloat(oldSale.remaining_balance) || 0);
                        if (balanceDelta !== 0) {
                            db.run("UPDATE customers SET balance = balance + ? WHERE id = ?", [balanceDelta, targetCustomerId]);
                        }

                        // Remove any legacy 'adjustment' rows for this sale so ledger stays clean and exact
                        db.run("DELETE FROM customer_ledger WHERE sale_id = ? AND type = 'adjustment'", [actualSaleId]);

                        // Update the original invoice 'charge' ledger row to the exact new net amount
                        db.get(
                            "SELECT id FROM customer_ledger WHERE sale_id = ? AND customer_id = ? AND type = 'charge' ORDER BY id ASC LIMIT 1",
                            [actualSaleId, targetCustomerId],
                            (cErr, cRow) => {
                                if (!cErr && cRow) {
                                    db.run(
                                        "UPDATE customer_ledger SET amount = ?, payment_method = ? WHERE id = ?",
                                        [newNet, newPayMethod, cRow.id]
                                    );
                                } else if (!cErr && newNet > 0) {
                                    db.run(
                                        `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, created_at)
                                         VALUES(?, ?, ?, ?, 'charge', ?, ?, COALESCE(?, datetime('now', 'localtime')))`,
                                        [generateUUID(), targetCustomerId, actualSaleId, newNet, `Invoice ${oldSale.invoice_no}`, newPayMethod, oldSale.created_at]
                                    );
                                }
                            }
                        );

                        // Sync the initial checkout 'payment' ledger row for this sale (excluding later FIFO/Wasooli recoveries)
                        db.get(
                            `SELECT id FROM customer_ledger
                             WHERE sale_id = ? AND customer_id = ? AND type = 'payment'
                               AND (description IS NULL OR (description NOT LIKE '%FIFO%' AND description NOT LIKE '%Wasooli%' AND description NOT LIKE '%recovery%'))
                             ORDER BY id ASC LIMIT 1`,
                            [actualSaleId, targetCustomerId],
                            (lpErr, lpRow) => {
                                if (!lpErr && lpRow) {
                                    if (newInitialPaid > 0) {
                                        db.run(
                                            "UPDATE customer_ledger SET amount = ?, payment_method = ? WHERE id = ?",
                                            [newInitialPaid, newPayMethod, lpRow.id]
                                        );
                                    } else {
                                        db.run("DELETE FROM customer_ledger WHERE id = ?", [lpRow.id]);
                                    }
                                } else if (!lpErr && newInitialPaid > 0) {
                                    db.run(
                                        `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, created_at)
                                         VALUES(?, ?, ?, ?, 'payment', ?, ?, COALESCE(?, datetime('now', 'localtime')))`,
                                        [generateUUID(), targetCustomerId, actualSaleId, newInitialPaid, `Payment for Invoice ${oldSale.invoice_no}`, newPayMethod, oldSale.created_at]
                                    );
                                }
                            }
                        );
                    } else {
                        if (oldSale.customer_id) {
                            const oldRem = parseFloat(oldSale.remaining_balance) || 0;
                            if (oldRem !== 0) {
                                db.run("UPDATE customers SET balance = balance - ? WHERE id = ?", [oldRem, oldSale.customer_id]);
                            }
                            db.run("DELETE FROM customer_ledger WHERE sale_id = ? AND customer_id = ? AND type IN ('charge', 'adjustment')", [actualSaleId, oldSale.customer_id]);
                            db.run(
                                `DELETE FROM customer_ledger
                                 WHERE sale_id = ? AND customer_id = ? AND type = 'payment'
                                   AND (description IS NULL OR (description NOT LIKE '%FIFO%' AND description NOT LIKE '%Wasooli%' AND description NOT LIKE '%recovery%'))`,
                                [actualSaleId, oldSale.customer_id]
                            );
                        }
                        if (targetCustomerId) {
                            if (newRemaining !== 0) {
                                db.run("UPDATE customers SET balance = balance + ? WHERE id = ?", [newRemaining, targetCustomerId]);
                            }
                            if (newNet > 0) {
                                db.run(
                                    `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, created_at)
                                     VALUES(?, ?, ?, ?, 'charge', ?, ?, COALESCE(?, datetime('now', 'localtime')))`,
                                    [generateUUID(), targetCustomerId, actualSaleId, newNet, `Invoice ${oldSale.invoice_no}`, newPayMethod, oldSale.created_at]
                                );
                            }
                            if (newInitialPaid > 0) {
                                db.run(
                                    `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, created_at)
                                     VALUES(?, ?, ?, ?, 'payment', ?, ?, COALESCE(?, datetime('now', 'localtime')))`,
                                    [generateUUID(), targetCustomerId, actualSaleId, newInitialPaid, `Payment for Invoice ${oldSale.invoice_no}`, newPayMethod, oldSale.created_at]
                                );
                            }
                        }
                    }

                    db.run("COMMIT", (commitErr) => {
                        if (commitErr) return res.status(500).json({ error: commitErr.message });
                        logAudit(req.user?.id || 1, req.user?.username || 'admin', 'EDIT_SALE', 'sales', actualSaleId, `Admin edited invoice ${oldSale.invoice_no}.Net: ${newNet}, Paid: ${newPaid} `);
                        res.json({ success: true, message: 'Sale updated successfully by Admin', saleId: actualSaleId, invoice_no: oldSale.invoice_no });
                    });
                });
            };

            if (Array.isArray(items) && items.length > 0) {
                const oldItemsQuery = `
                    SELECT si.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
                    FROM sale_items si
                    LEFT JOIN product_packagings pp ON(pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id)
                    WHERE si.sale_id = ?
    `;
                db.all(oldItemsQuery, [actualSaleId], (err, oldItems) => {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }

                    // Restore old stock synchronously in transaction
                    (oldItems || []).forEach(oldIt => {
                        const factor = parseFloat(oldIt.conversion_factor) || 1;
                        const qty = (parseFloat(oldIt.quantity) || 0) * factor;
                        db.run("UPDATE product_variants SET current_stock = current_stock + ? WHERE id = ?", [qty, oldIt.variant_id]);
                        db.run("UPDATE inventory_stock SET quantity = quantity + ? WHERE variant_id = ?", [qty, oldIt.variant_id]);
                    });

                    db.run("DELETE FROM sale_items WHERE sale_id = ?", [actualSaleId], async (delErr) => {
                        if (delErr) {
                            db.run("ROLLBACK");
                            return res.status(500).json({ error: delErr.message });
                        }

                        let factorMap;
                        try {
                            factorMap = await resolveServerConversionFactors(items);
                        } catch (fErr) {
                            db.run("ROLLBACK");
                            return res.status(500).json({ error: fErr.message });
                        }

                        const itemStmt = db.prepare(`
                            INSERT INTO sale_items(uuid, sale_id, variant_id, packaging_type_id, unit_name, quantity, price, discount, total)
VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

                        items.forEach(it => {
                            const factor = getAuthoritativeFactor(factorMap, it.variant_id, it.packaging_type_id);
                            const eqQty = parseFloat(it.quantity || 0) * factor;
                            const itGross = parseFloat(it.quantity || 0) * parseFloat(it.price || 0);
                            const itTotal = itGross - parseFloat(it.discount || 0);

                            itemStmt.run(generateUUID(), actualSaleId, it.variant_id, it.packaging_type_id, it.unit_name || '', it.quantity, it.price, it.discount || 0, itTotal);
                            db.run("UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?", [eqQty, it.variant_id]);
                            db.run("UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?", [eqQty, it.variant_id]);
                        });
                        itemStmt.finalize((finErr) => {
                            if (finErr) {
                                db.run("ROLLBACK");
                                return res.status(500).json({ error: finErr.message });
                            }
                            proceedToFinish();
                        });
                    });
                });
            } else {
                proceedToFinish();
            }
        });
    });
});

// Admin-only: Delete Sale Invoice (reverses stock, customer/supplier balance, ledger, and checkout payment)
app.delete('/api/sales/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const txRun = (sql, params = []) => new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
    const txGet = (sql, params = []) => new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });
    const txAll = (sql, params = []) => new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });

    let txStarted = false;
    try {
        const sale = await txGet("SELECT * FROM sales WHERE id = ? OR uuid = ? OR invoice_no = ? LIMIT 1", [id, id, id]);
        if (!sale) return res.status(404).json({ error: 'Sale invoice not found' });

        const saleItems = await txAll(`
            SELECT si.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
            FROM sale_items si
            LEFT JOIN product_packagings pp ON (pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id)
            WHERE si.sale_id = ?
        `, [sale.id]);

        const netAmt = parseFloat(sale.net_amount) || 0;
        const initPaid = sale.initial_amount_paid !== null && sale.initial_amount_paid !== undefined
            ? (parseFloat(sale.initial_amount_paid) || 0)
            : (parseFloat(sale.amount_paid) || 0);
        const ledgerNetDelta = netAmt - initPaid;

        await txRun("BEGIN TRANSACTION");
        txStarted = true;

        // 1. Restore sold stock using authoritative conversion_factor
        for (const it of saleItems) {
            const factor = parseFloat(it.conversion_factor) || 1;
            const eqQty = (parseFloat(it.quantity) || 0) * factor;
            if (eqQty > 0) {
                await txRun("UPDATE product_variants SET current_stock = COALESCE(current_stock, 0) + ? WHERE id = ?", [eqQty, it.variant_id]);
                await txRun("UPDATE inventory_stock SET quantity = COALESCE(quantity, 0) + ? WHERE variant_id = ?", [eqQty, it.variant_id]);
            }
        }

        // 2. Reverse customer/supplier balance and remove invoice ledger + initial checkout payment rows
        if (sale.customer_id) {
            if (ledgerNetDelta !== 0) {
                await txRun("UPDATE customers SET balance = balance - ? WHERE id = ?", [ledgerNetDelta, sale.customer_id]);
            }
            await txRun("DELETE FROM customer_ledger WHERE sale_id = ? AND type IN ('charge', 'adjustment')", [sale.id]);
            await txRun(
                `DELETE FROM customer_ledger
                 WHERE sale_id = ? AND type = 'payment'
                   AND (description IS NULL OR (description NOT LIKE '%FIFO%' AND description NOT LIKE '%Wasooli%' AND description NOT LIKE '%recovery%'))`,
                [sale.id]
            );
        } else if (sale.supplier_id) {
            if (ledgerNetDelta !== 0) {
                await txRun("UPDATE suppliers SET balance = balance + ? WHERE id = ?", [ledgerNetDelta, sale.supplier_id]);
            }
            await txRun("DELETE FROM supplier_ledger WHERE supplier_id = ? AND description LIKE ?", [sale.supplier_id, `%${sale.invoice_no}%`]);
        }

        // Remove ONLY the initial checkout payment row in payments (keep any separate FIFO/Wasooli vouchers intact)
        if (initPaid > 0 && sale.invoice_no) {
            const checkoutPay = await txGet(
                `SELECT id FROM payments
                 WHERE reference_no = ?
                   AND (notes IS NULL OR (notes NOT LIKE '%FIFO%' AND notes NOT LIKE '%Wasooli%' AND notes NOT LIKE '%recovery%' AND notes NOT LIKE '%Refund%' AND notes NOT LIKE '%return%'))
                 ORDER BY id ASC LIMIT 1`,
                [sale.invoice_no]
            );
            if (checkoutPay) {
                await txRun("DELETE FROM payments WHERE id = ?", [checkoutPay.id]);
            }
        }

        // 3. Delete sale_items, sale stock_movements, and sales row
        await txRun("DELETE FROM stock_movements WHERE reference_id = ? AND reference_type = 'SALE'", [sale.invoice_no]);
        await txRun("DELETE FROM sale_items WHERE sale_id = ?", [sale.id]);
        await txRun("DELETE FROM sales WHERE id = ?", [sale.id]);

        await txRun("COMMIT");
        txStarted = false;

        invalidateProductsCache();
        logAudit(req.user?.id || 1, req.user?.username || 'admin', 'DELETE_SALE', 'sales', sale.id, `Admin deleted invoice ${sale.invoice_no} (Rs. ${netAmt})`);
        res.json({ success: true, message: `Invoice ${sale.invoice_no} deleted and stock/balances reversed successfully.` });
    } catch (err) {
        if (txStarted) await txRun("ROLLBACK").catch(() => { });
        res.status(500).json({ error: err.message || 'Failed to delete sale invoice' });
    }
});

// ─── WHOLESALE CUSTOMERS & RUNNING LEDGERS ──────────────────────────────────
app.get('/api/customers', (req, res) => {
    const isPaginated = req.query.paginate === 'true' || req.query.page !== undefined;

    if (!isPaginated) {
        db.all("SELECT * FROM customers WHERE is_deleted = 0 ORDER BY name ASC", [], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows);
        });
        return;
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const { search, status = 'ALL', sortBy = 'name', sortOrder = 'ASC' } = req.query;

    let whereClauses = ['is_deleted = 0'];
    let params = [];

    if (search && search.trim()) {
        const cleanSearch = search.trim().replace(/^\*+|\*+$/g, '').trim();
        const q = `%${cleanSearch}%`;
        whereClauses.push('(name LIKE ? OR business_name LIKE ? OR phone LIKE ? OR mobile LIKE ? OR address LIKE ? OR cnic_ntn LIKE ? OR EXISTS (SELECT 1 FROM sales s WHERE s.customer_id = customers.id AND UPPER(s.invoice_no) LIKE UPPER(?)))');
        params.push(q, q, q, q, q, q, q);
    }

    if (status === 'DUE') {
        whereClauses.push('balance > 0');
    } else if (status === 'CLEAR') {
        whereClauses.push('balance <= 0');
    } else if (status === 'CREDIT') {
        whereClauses.push('balance < 0');
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')} `;

    // Safe sorting
    const allowedSortFields = ['name', 'balance', 'created_at', 'business_name', 'credit_limit'];
    const safeSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'name';
    const safeSortOrder = sortOrder.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

    // 1. Get filtered count
    const countSql = `SELECT COUNT(*) as total FROM customers ${whereSql} `;

    db.get(countSql, params, (err, countRow) => {
        if (err) return res.status(500).json({ error: err.message });
        const total = countRow ? countRow.total : 0;
        const totalPages = Math.max(1, Math.ceil(total / limit));

        // 2. Fetch paginated records
        const dataSql = `SELECT * FROM customers ${whereSql} ORDER BY ${safeSortBy} ${safeSortOrder} LIMIT ? OFFSET ? `;
        const dataParams = [...params, limit, offset];

        db.all(dataSql, dataParams, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });

            // 3. Overall summary KPIs across all non-deleted customers
            const summarySql = `
                SELECT
COUNT(*) as totalCustomers,
    COALESCE(SUM(CASE WHEN balance > 0 THEN balance ELSE 0 END), 0) as totalReceivables,
    COALESCE(SUM(CASE WHEN balance < 0 THEN ABS(balance) ELSE 0 END), 0) as totalAdvances,
    COUNT(CASE WHEN balance > 0 THEN 1 END) as dueCustomersCount,
    COUNT(CASE WHEN balance <= 0 THEN 1 END) as clearCustomersCount,
    COALESCE(SUM(credit_limit), 0) as totalCreditLimit
                FROM customers 
                WHERE is_deleted = 0
    `;

            db.get(summarySql, [], (err, summaryRow) => {
                if (err) return res.status(500).json({ error: err.message });

                // Also get all-time customer payments
                db.get("SELECT COALESCE(SUM(amount), 0) as totalDuesPaid FROM payments WHERE party_type = 'customer'", [], (err, payRow) => {
                    const totalDuesPaid = payRow ? payRow.totalDuesPaid : 0;

                    res.json({
                        data: rows || [],
                        pagination: {
                            total,
                            page,
                            limit,
                            totalPages
                        },
                        summary: {
                            totalCustomers: summaryRow ? summaryRow.totalCustomers : total,
                            totalReceivables: summaryRow ? summaryRow.totalReceivables : 0,
                            totalAdvances: summaryRow ? summaryRow.totalAdvances : 0,
                            dueCustomersCount: summaryRow ? summaryRow.dueCustomersCount : 0,
                            clearCustomersCount: summaryRow ? summaryRow.clearCustomersCount : 0,
                            totalCreditLimit: summaryRow ? summaryRow.totalCreditLimit : 0,
                            totalDuesPaidAllTime: totalDuesPaid
                        }
                    });
                });
            });
        });
    });
});

// ─── CUSTOMER PAYMENT & BILL HISTORY (SERVER-SIDE PAGINATED) ────────────────
app.get('/api/customers/history', (req, res) => {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const {
        dateFilter = 'today',
        startDate,
        endDate,
        type = 'ALL',
        paymentMethod = 'ALL',
        search = ''
    } = req.query;

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const todayYMD = `${now.getFullYear()} -${pad(now.getMonth() + 1)} -${pad(now.getDate())} `;

    const dateBounds = getSalesDateBoundaries(dateFilter, startDate, endDate);

    const baseCte = `
        WITH customer_activity AS(
        SELECT 
                'bill' AS type,
        'bill-' || s.id AS id,
        s.id AS raw_id,
        s.created_at AS date,
        s.invoice_no AS ref_no,
        s.customer_id AS customer_id,
        COALESCE(c.name, 'Wholesale Client') AS party_name,
        COALESCE(c.business_name, '') AS party_business,
        COALESCE(c.phone, c.mobile, '') AS party_phone,
        COALESCE(s.payment_method, 'credit') AS payment_method,
        CAST(COALESCE(s.net_amount, 0) AS REAL) AS net_amount,
        CAST(COALESCE(s.amount_paid, 0) AS REAL) AS amount_paid,
        CAST(COALESCE(s.remaining_balance, 0) AS REAL) AS remaining_balance,
        COALESCE(s.remarks, '') AS notes,
        s.gross_amount,
        s.discount,
        s.special_discount,
        s.status,
        s.payment_status
            FROM sales s
            LEFT JOIN customers c ON s.customer_id = c.id
            WHERE s.customer_id IS NOT NULL

            UNION ALL

            SELECT 
                'payment' AS type,
        'pay-' || p.id AS id,
        p.id AS raw_id,
        COALESCE(NULLIF(p.payment_date, ''), p.created_at) AS date,
        COALESCE(p.reference_no, 'RCP-' || substr('00000' || p.id, -5)) AS ref_no,
        p.party_id AS customer_id,
        COALESCE(c.name, 'Wholesale Client') AS party_name,
        COALESCE(c.business_name, '') AS party_business,
        COALESCE(c.phone, c.mobile, '') AS party_phone,
        COALESCE(p.payment_method, 'cash') AS payment_method,
        0.0 AS net_amount,
        CAST(COALESCE(p.amount, 0) AS REAL) AS amount_paid,
        0.0 AS remaining_balance,
        COALESCE(p.notes, 'Customer ledger payment received') AS notes,
        0.0 AS gross_amount,
        0.0 AS discount,
        0.0 AS special_discount,
        'completed' AS status,
        'paid' AS payment_status
            FROM payments p
            LEFT JOIN customers c ON p.party_id = c.id
            WHERE p.party_type = 'customer'
    )
    `;

    let whereClauses = [];
    let params = [];

    if (dateBounds) {
        const startYMD = dateBounds.start.slice(0, 10);
        const endYMD = dateBounds.end.slice(0, 10);
        whereClauses.push('substr(date, 1, 10) >= ? AND substr(date, 1, 10) <= ?');
        params.push(startYMD, endYMD);
    }

    if (type && type !== 'ALL') {
        whereClauses.push('type = ?');
        params.push(type.toLowerCase());
    }

    if (paymentMethod && paymentMethod !== 'ALL') {
        whereClauses.push('LOWER(payment_method) = LOWER(?)');
        params.push(paymentMethod);
    }

    if (search && search.trim()) {
        const q = `%${search.trim().toLowerCase()}%`;
        whereClauses.push(`(
        LOWER(party_name) LIKE ? OR
            LOWER(party_business) LIKE ? OR
            LOWER(party_phone) LIKE ? OR
            LOWER(ref_no) LIKE ? OR
            LOWER(notes) LIKE ?
        )`);
        params.push(q, q, q, q, q);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')} ` : '';

    // 1. Get filtered summary metrics
    const summarySql = `
        ${baseCte}
SELECT
COUNT(*) as total_count,
    COALESCE(SUM(CASE WHEN type = 'bill' THEN net_amount ELSE 0 END), 0) as period_total_billed,
    COALESCE(SUM(amount_paid), 0) as period_paid_amount,
    COALESCE(SUM(CASE WHEN type = 'bill' THEN remaining_balance ELSE 0 END), 0) as period_new_pending_dues,
    COALESCE(SUM(CASE WHEN type = 'bill' THEN 1 ELSE 0 END), 0) as period_bills_count,
    COALESCE(SUM(CASE WHEN type = 'payment' THEN 1 ELSE 0 END), 0) as period_payments_count
        FROM customer_activity
        ${whereSql}
`;

    db.get(summarySql, params, (err, summaryRow) => {
        if (err) return res.status(500).json({ error: err.message });

        const total = summaryRow ? summaryRow.total_count : 0;
        const totalPages = Math.max(1, Math.ceil(total / limit));

        // 2. Fetch paginated records
        const dataSql = `
            ${baseCte}
SELECT * FROM customer_activity
            ${whereSql}
            ORDER BY date DESC, raw_id DESC
LIMIT ? OFFSET ?
    `;
        const dataParams = [...params, limit, offset];

        db.all(dataSql, dataParams, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });

            // 3. Get today's daily count (always computed for today so tab badge accurately reflects today's daily activity!)
            const todayCountSql = `
                ${baseCte}
                SELECT COUNT(*) as today_count FROM customer_activity
                WHERE substr(date, 1, 10) = ?
    `;
            db.get(todayCountSql, [todayYMD], (err, todayRow) => {
                const todayCount = todayRow ? todayRow.today_count : 0;

                // 4. Get active debtors count
                db.get("SELECT COUNT(*) as active_debtors FROM customers WHERE is_deleted = 0 AND balance > 0", [], (err, debtorRow) => {
                    const activeDebtorsCount = debtorRow ? debtorRow.active_debtors : 0;

                    const formattedRows = (rows || []).map(r => ({
                        type: r.type,
                        id: r.id,
                        rawId: r.raw_id,
                        date: r.date,
                        ref_no: r.ref_no,
                        customer_id: r.customer_id,
                        party_name: r.party_name,
                        party_business: r.party_business,
                        party_phone: r.party_phone,
                        payment_method: r.payment_method,
                        net_amount: r.net_amount,
                        amount_paid: r.amount_paid,
                        remaining_balance: r.remaining_balance,
                        notes: r.notes || (r.type === 'bill' ? (r.remaining_balance > 0 ? `Unpaid Due: Rs.${Math.round(r.remaining_balance).toLocaleString()} ` : 'Invoice Fully Cleared') : 'Customer ledger payment received'),
                        raw: {
                            ...r,
                            id: r.raw_id,
                            invoice_no: r.ref_no,
                            reference_no: r.ref_no,
                            amount: r.amount_paid,
                            customer_name: r.party_name,
                            customer_business: r.party_business,
                            customer_phone: r.party_phone,
                            payment_date: r.date
                        }
                    }));

                    res.json({
                        data: formattedRows,
                        pagination: {
                            total,
                            page,
                            limit,
                            totalPages
                        },
                        summary: {
                            todayCount,
                            totalFiltered: total,
                            periodTotalBilled: summaryRow ? summaryRow.period_total_billed : 0,
                            periodPaidAmount: summaryRow ? summaryRow.period_paid_amount : 0,
                            periodNewPendingDues: summaryRow ? summaryRow.period_new_pending_dues : 0,
                            billsCount: summaryRow ? summaryRow.period_bills_count : 0,
                            paymentsCount: summaryRow ? summaryRow.period_payments_count : 0,
                            activeDebtorsCount
                        }
                    });
                });
            });
        });
    });
});

app.post('/api/customers', authenticateToken, (req, res) => {
    const { name, business_name, phone, mobile, address, cnic_ntn, credit_limit, opening_balance } = req.body;
    if (!name) return res.status(400).json({ error: 'Customer name required' });

    const finalPhone = (phone || mobile || '').trim();
    const finalMobile = (mobile || phone || '').trim();
    const uuid = generateUUID();
    const opBal = parseFloat(opening_balance || 0);

    db.run(
        `INSERT INTO customers(uuid, name, business_name, phone, mobile, address, cnic_ntn, credit_limit, opening_balance, balance)
VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid, name, business_name || '', finalPhone, finalMobile, address || '', cnic_ntn || '', credit_limit || 0, opBal, opBal],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            const customerId = this.lastID;

            if (opBal !== 0) {
                db.run(
                    `INSERT INTO customer_ledger(uuid, customer_id, amount, type, description)
VALUES(?, ?, ?, 'charge', 'Opening Balance')`,
                    [generateUUID(), customerId, Math.abs(opBal)]
                );
            }
            logAudit(req.user.id, req.user.username, 'CREATE_CUSTOMER', 'customers', customerId, name);
            syncEngine.enqueueSync('CUSTOMER', 'customers', customerId, {
                uuid,
                id: customerId,
                name,
                business_name: business_name || '',
                phone: phone || '',
                mobile: mobile || '',
                address: address || '',
                cnic_ntn: cnic_ntn || '',
                credit_limit: credit_limit || 0,
                opening_balance: opBal,
                balance: opBal,
                created_at: getLocalNow()
            });
            res.json({ id: customerId, uuid, name, balance: opBal });
        }
    );
});

app.get('/api/customers/:id/ledger', (req, res) => {
    const { id } = req.params;
    db.get("SELECT * FROM customers WHERE id = ?", [id], (err, customer) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!customer) return res.status(404).json({ error: 'Customer not found' });

        db.all("SELECT * FROM customer_ledger WHERE customer_id = ? ORDER BY created_at ASC, id ASC", [id], (err, entries) => {
            if (err) return res.status(500).json({ error: err.message });

            // Calculate running balance per ledger row
            let running = 0;
            const ledgerWithRunning = entries.map(entry => {
                const isCashRefund = entry.type === 'return' && (entry.payment_method === 'cash' || (entry.description && entry.description.includes('Cash Refund')));
                if (entry.type === 'charge') running += entry.amount;
                else if (entry.type === 'payment' || (entry.type === 'return' && !isCashRefund)) running -= entry.amount;
                const extractedReturnId = entry.return_id || (entry.type === 'return' ? Number(entry.description?.match(/Sales Return #(\d+)/)?.[1] || null) : null);
                return { ...entry, running_balance: running, return_id: extractedReturnId, is_cash_refund: isCashRefund };
            });

            db.all("SELECT * FROM sales WHERE customer_id = ? ORDER BY created_at DESC", [id], (err, sales) => {
                db.all(`
                    SELECT sr.*, s.invoice_no as original_invoice_no, u.username as cashier_name
                    FROM sale_returns sr
                    LEFT JOIN sales s ON sr.sale_id = s.id
                    LEFT JOIN users u ON sr.user_id = u.id
                    WHERE sr.customer_id = ?
    ORDER BY sr.id DESC
        `, [id], (err, returns) => {
                    res.json({ customer, ledger: ledgerWithRunning, sales: sales || [], returns: returns || [] });
                });
            });
        });
    });
});

// GET aggregated returnable items actually purchased by a customer (bought - already returned)
app.get('/api/customers/:id/returnable-items', (req, res) => {
    const customerId = req.params.id;
    const sql = `
SELECT
si.variant_id,
    si.packaging_type_id,
    p.name as product_name,
    pv.variant_name,
    pv.sku,
    COALESCE(pt.name, si.unit_name, 'PCS') as packaging_name,
    COALESCE(pp.conversion_factor, 1) as conversion_factor,
    SUM(si.quantity) as total_bought,
    COALESCE((
        SELECT SUM(sri.quantity)
                FROM sale_return_items sri
                JOIN sale_returns sr ON sri.sale_return_id = sr.id
                WHERE sr.customer_id = ?
        AND(sr.status IS NULL OR sr.status != 'void')
                  AND sri.variant_id = si.variant_id
                  AND sri.packaging_type_id = si.packaging_type_id
    ), 0) as already_returned,
        (
            SELECT CASE WHEN si2.quantity > 0 THEN ROUND(si2.total / si2.quantity, 2) ELSE si2.price END
                FROM sale_items si2
                JOIN sales s2 ON si2.sale_id = s2.id
                WHERE s2.customer_id = ?
    AND(s2.status IS NULL OR s2.status != 'void')
                  AND si2.variant_id = si.variant_id
                  AND si2.packaging_type_id = si.packaging_type_id
                ORDER BY s2.created_at DESC, si2.id DESC
                LIMIT 1
            ) as latest_unit_price
        FROM sale_items si
        JOIN sales s ON si.sale_id = s.id
        JOIN product_variants pv ON si.variant_id = pv.id
        JOIN products p ON pv.product_id = p.id
        LEFT JOIN packaging_types pt ON si.packaging_type_id = pt.id
        LEFT JOIN product_packagings pp ON(pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id)
        WHERE s.customer_id = ? AND(s.status IS NULL OR s.status != 'void')
        GROUP BY si.variant_id, si.packaging_type_id
HAVING(total_bought - already_returned) > 0.0001
        ORDER BY p.name ASC
    `;
    db.all(sql, [customerId, customerId, customerId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        const enriched = (rows || []).map(r => ({
            ...r,
            max_quantity: Math.max(0, Math.round((Number(r.total_bought || 0) - Number(r.already_returned || 0)) * 1000) / 1000)
        }));
        res.json(enriched);
    });
});

app.get('/api/customers/:id/statement-pdf', (req, res) => {
    const { id } = req.params;
    const { startDate, endDate, includeTotal } = req.query;
    const includeTotalAmount = includeTotal !== 'false' && includeTotal !== '0';
    db.get("SELECT * FROM customers WHERE id = ?", [id], (err, customer) => {
        if (err || !customer) return res.status(404).send('Customer not found');

        db.all("SELECT * FROM customer_ledger WHERE customer_id = ? ORDER BY created_at ASC, id ASC", [id], (err, entries) => {
            db.all("SELECT key, value FROM settings", [], (err, settings) => {
                let shopName = 'Hilal Wholesaler Shop';
                let shopAddress = 'Main Bazaar, Timergara, KP, Pakistan';
                let shopPhone = '+92 300 1234567';
                let shopEmail = '';
                let bankAccounts = [];
                if (settings) {
                    settings.forEach(s => {
                        if (s.key === 'shop_name') shopName = s.value;
                        if (s.key === 'shop_address') shopAddress = s.value;
                        if (s.key === 'shop_phone') shopPhone = s.value;
                        if (s.key === 'shop_email') shopEmail = s.value;
                        if (s.key === 'bank_accounts') {
                            try {
                                const parsed = JSON.parse(s.value);
                                if (Array.isArray(parsed)) bankAccounts = parsed;
                            } catch (e) { }
                        }
                    });
                }

                delete require.cache[require.resolve('./services/reminderService')];
                const freshReminderService = require('./services/reminderService');
                const isDateFiltered = !!(startDate || endDate);
                const filteredObj = freshReminderService.filterLedgerByDateRange(entries || [], startDate, endDate);
                const pdfBuf = freshReminderService.generateCustomerLedgerPdf(
                    shopName,
                    customer,
                    filteredObj.entries,
                    bankAccounts,
                    {
                        shopAddress,
                        shopPhone,
                        shopEmail,
                        startDate: filteredObj.startDate,
                        endDate: filteredObj.endDate,
                        closingBalance: isDateFiltered ? filteredObj.closingBalance : undefined,
                        includeTotalAmount
                    }
                );
                const safeName = (customer.name || 'Customer').replace(/[^a-zA-Z0-9_-]/g, '_');
                const now = new Date();
                const pad = (n) => String(n).padStart(2, '0');
                const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
                res.setHeader('Content-Type', 'application/pdf');
                res.setHeader('Content-Disposition', `attachment; filename="${safeName}_Statement_${timestamp}.pdf"`);
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.setHeader('Pragma', 'no-cache');
                res.setHeader('Expires', '0');
                res.setHeader('Content-Length', pdfBuf.length);
                res.send(pdfBuf);
            });
        });
    });
});

app.put('/api/customers/:id', authenticateToken, (req, res) => {
    const { id } = req.params;
    const { name, business_name, phone, mobile, address, cnic_ntn, credit_limit, opening_balance } = req.body;
    if (!name) return res.status(400).json({ error: 'Customer name is required' });

    const finalPhone = (phone || mobile || '').trim();
    const finalMobile = (mobile || phone || '').trim();

    db.get("SELECT id, name, opening_balance, balance FROM customers WHERE id = ?", [id], (err, oldCustomer) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldCustomer) return res.status(404).json({ error: 'Customer not found' });

        const oldOpening = parseFloat(oldCustomer.opening_balance) || 0;
        const newOpening = opening_balance !== undefined ? (parseFloat(opening_balance) || 0) : oldOpening;
        const delta = newOpening - oldOpening;

        db.run(
            `UPDATE customers SET
name = ?, business_name = ?, phone = ?, mobile = ?,
    address = ?, cnic_ntn = ?, credit_limit = ?,
    opening_balance = ?, balance = balance + ?
        WHERE id = ? `,
            [name, business_name || '', finalPhone, finalMobile, address || '', cnic_ntn || '', parseFloat(credit_limit) || 0, newOpening, delta, id],
            function (upErr) {
                if (upErr) return res.status(500).json({ error: upErr.message });
                if (this.changes === 0) return res.status(404).json({ error: 'Customer not found' });

                // If opening balance changed, sync customer_ledger entry
                if (delta !== 0) {
                    db.get(
                        `SELECT id FROM customer_ledger 
                         WHERE customer_id = ? AND(description = 'Opening Balance' OR(sale_id IS NULL AND type = 'charge' AND description LIKE '%Opening%')) 
                         ORDER BY id ASC LIMIT 1`,
                        [id],
                        (ledgErr, existingLedgerRow) => {
                            if (existingLedgerRow) {
                                if (newOpening !== 0) {
                                    db.run(`UPDATE customer_ledger SET amount = ? WHERE id = ? `, [Math.abs(newOpening), existingLedgerRow.id]);
                                } else {
                                    db.run(`DELETE FROM customer_ledger WHERE id = ? `, [existingLedgerRow.id]);
                                }
                            } else if (newOpening !== 0) {
                                db.run(
                                    `INSERT INTO customer_ledger(uuid, customer_id, amount, type, description)
VALUES(?, ?, ?, 'charge', 'Opening Balance')`,
                                    [generateUUID(), id, Math.abs(newOpening)]
                                );
                            }
                        }
                    );
                }

                logAudit(req.user.id, req.user.username, 'UPDATE_CUSTOMER', 'customers', id, `Updated customer: ${name} (Opening Bal: ${newOpening}, Balance Delta: ${delta})`);
                syncEngine.enqueueSync('CUSTOMER_UPDATE', 'customers', id, {
                    id: parseInt(id),
                    name,
                    business_name: business_name || '',
                    phone: finalPhone,
                    mobile: finalMobile,
                    address: address || '',
                    cnic_ntn: cnic_ntn || '',
                    credit_limit: parseFloat(credit_limit) || 0,
                    opening_balance: newOpening,
                    updated_at: getLocalNow()
                });
                res.json({ success: true, message: 'Customer updated successfully' });
            }
        );
    });
});

app.delete('/api/customers/:id', authenticateToken, (req, res) => {
    const { id } = req.params;
    db.get(`SELECT id, name, balance FROM customers WHERE id = ? AND is_deleted = 0`, [id], (err, customer) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!customer) return res.status(404).json({ error: 'Customer not found' });

        db.run(`UPDATE customers SET is_deleted = 1 WHERE id = ? `, [id], function (err) {
            if (err) return res.status(500).json({ error: err.message });
            logAudit(req.user.id, req.user.username, 'SOFT_DELETE_CUSTOMER', 'customers', id, `Soft deleted customer ${customer.name} (Balance was: Rs.${customer.balance || 0})`);
            res.json({ success: true, message: 'Customer soft-deleted successfully' });
        });
    });
});

// Customer specific prices
app.get('/api/customers/:id/prices', (req, res) => {
    const { id } = req.params;
    const query = `
        SELECT cp.*, v.variant_name, p.name as product_name, pt.name as packaging_name
        FROM customer_prices cp
        JOIN product_variants v ON cp.variant_id = v.id
        JOIN products p ON v.product_id = p.id
        JOIN packaging_types pt ON cp.packaging_type_id = pt.id
        WHERE cp.customer_id = ?
    `;
    db.all(query, [id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/customers/:id/prices', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { variant_id, packaging_type_id, special_price } = req.body;
    if (!variant_id || !packaging_type_id || special_price === undefined) {
        return res.status(400).json({ error: 'Variant, Packaging, and Special Price required' });
    }

    db.run(
        `INSERT INTO customer_prices(uuid, customer_id, variant_id, packaging_type_id, special_price)
VALUES(?, ?, ?, ?, ?)`,
        [generateUUID(), id, variant_id, packaging_type_id, special_price],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ success: true, id: this.lastID });
        }
    );
});

// ─── SUPPLIERS & PURCHASES ───────────────────────────────────────────────────
app.get('/api/suppliers', (req, res) => {
    const isPaginated = req.query.paginate === 'true' || req.query.page !== undefined;

    if (!isPaginated) {
        const query = `
SELECT
s.*,
    COALESCE(p_stats.total_purchases, 0) as total_purchases,
    COALESCE(p_stats.total_purchase_amount, 0) as total_purchase_amount,
    COALESCE(pay_stats.total_paid, 0) as total_paid
            FROM suppliers s
            LEFT JOIN(
        SELECT supplier_id, COUNT(id) as total_purchases, SUM(net_amount) as total_purchase_amount
                FROM purchases
                GROUP BY supplier_id
    ) p_stats ON s.id = p_stats.supplier_id
            LEFT JOIN(
        SELECT party_id as supplier_id, SUM(amount) as total_paid
                FROM payments
                WHERE party_type = 'supplier'
                GROUP BY party_id
    ) pay_stats ON s.id = pay_stats.supplier_id
            WHERE s.is_deleted = 0
            ORDER BY s.name ASC
    `;
        db.all(query, [], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows);
        });
        return;
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const { search, status = 'all', sortBy = 'name', sortOrder = 'ASC' } = req.query;

    let whereClauses = ['s.is_deleted = 0'];
    let params = [];

    if (search && search.trim()) {
        const q = `%${search.trim()}%`;
        whereClauses.push('(s.name LIKE ? OR s.company_name LIKE ? OR s.phone LIKE ? OR s.address LIKE ?)');
        params.push(q, q, q, q);
    }

    const normStatus = (status || '').toLowerCase();
    if (normStatus === 'pending' || normStatus === 'due') {
        whereClauses.push('s.balance > 0.01');
    } else if (normStatus === 'cleared' || normStatus === 'clear') {
        whereClauses.push('ABS(s.balance) <= 0.01');
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')} `;

    // Safe sorting
    const allowedSortFields = ['name', 'company_name', 'balance', 'created_at'];
    const safeSortBy = allowedSortFields.includes(sortBy) ? `s.${sortBy} ` : 's.name';
    const safeSortOrder = sortOrder.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

    // 1. Get filtered count
    const countSql = `SELECT COUNT(*) as total FROM suppliers s ${whereSql} `;

    db.get(countSql, params, (err, countRow) => {
        if (err) return res.status(500).json({ error: err.message });
        const total = countRow ? countRow.total : 0;
        const totalPages = Math.max(1, Math.ceil(total / limit));

        // 2. Fetch paginated records with stats
        const dataSql = `
SELECT
s.*,
    COALESCE(p_stats.total_purchases, 0) as total_purchases,
    COALESCE(p_stats.total_purchase_amount, 0) as total_purchase_amount,
    COALESCE(pay_stats.total_paid, 0) as total_paid
            FROM suppliers s
            LEFT JOIN(
        SELECT supplier_id, COUNT(id) as total_purchases, SUM(net_amount) as total_purchase_amount
                FROM purchases
                GROUP BY supplier_id
    ) p_stats ON s.id = p_stats.supplier_id
            LEFT JOIN(
        SELECT party_id as supplier_id, SUM(amount) as total_paid
                FROM payments
                WHERE party_type = 'supplier'
                GROUP BY party_id
    ) pay_stats ON s.id = pay_stats.supplier_id
            ${whereSql}
            ORDER BY ${safeSortBy} ${safeSortOrder}
LIMIT ? OFFSET ?
    `;
        const dataParams = [...params, limit, offset];

        db.all(dataSql, dataParams, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });

            // 3. Overall summary KPIs across all non-deleted suppliers
            const summarySql = `
                SELECT
COUNT(*) as total_suppliers,
    COALESCE(SUM(CASE WHEN balance > 0.01 THEN balance ELSE 0 END), 0) as total_payables,
    COUNT(CASE WHEN balance > 0.01 THEN 1 END) as pending_suppliers_count,
    COUNT(CASE WHEN ABS(balance) <= 0.01 THEN 1 END) as cleared_suppliers_count,
    (SELECT COALESCE(SUM(net_amount), 0) FROM purchases) as total_stock_added,
        (SELECT COUNT(id) FROM purchases) as total_purchases_count,
            (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE party_type = 'supplier') as total_paid
                FROM suppliers 
                WHERE is_deleted = 0
    `;

            db.get(summarySql, [], (err, summaryRow) => {
                if (err) return res.status(500).json({ error: err.message });

                res.json({
                    data: rows || [],
                    pagination: {
                        total,
                        page,
                        limit,
                        totalPages
                    },
                    summary: summaryRow || {
                        total_suppliers: total,
                        total_payables: 0,
                        pending_suppliers_count: 0,
                        cleared_suppliers_count: 0,
                        total_stock_added: 0,
                        total_purchases_count: 0,
                        total_paid: 0
                    }
                });
            });
        });
    });
});

app.get('/api/suppliers/kpis', (req, res) => {
    const kpiQuery = `
SELECT
    (SELECT COALESCE(SUM(net_amount), 0) FROM purchases) as total_stock_added,
    (SELECT COUNT(id) FROM purchases) as total_purchases_count,
        (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE party_type = 'supplier') as total_paid,
            (SELECT COALESCE(SUM(balance), 0) FROM suppliers WHERE is_deleted = 0) as total_pending,
                (SELECT COUNT(id) FROM suppliers WHERE is_deleted = 0) as supplier_count
    `;
    db.get(kpiQuery, [], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(row || { total_stock_added: 0, total_purchases_count: 0, total_paid: 0, total_pending: 0, supplier_count: 0 });
    });
});

app.post('/api/suppliers', authenticateToken, (req, res) => {
    const { name, company_name, phone, address, opening_balance } = req.body;
    if (!name) return res.status(400).json({ error: 'Supplier name required' });

    const uuid = generateUUID();
    const opBal = parseFloat(opening_balance || 0);

    db.run(
        `INSERT INTO suppliers(uuid, name, company_name, phone, address, opening_balance, balance)
VALUES(?, ?, ?, ?, ?, ?, ?)`,
        [uuid, name, company_name || '', phone || '', address || '', opBal, opBal],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            const supplierId = this.lastID;

            if (opBal !== 0) {
                db.run(
                    `INSERT INTO supplier_ledger(uuid, supplier_id, amount, type, description)
VALUES(?, ?, ?, 'purchase', 'Opening Balance')`,
                    [generateUUID(), supplierId, Math.abs(opBal)]
                );
            }
            logAudit(req.user.id, req.user.username, 'CREATE_SUPPLIER', 'suppliers', supplierId, name);
            syncEngine.enqueueSync('SUPPLIER', 'suppliers', supplierId, {
                uuid,
                id: supplierId,
                name,
                company_name: company_name || '',
                phone: phone || '',
                address: address || '',
                opening_balance: opBal,
                balance: opBal,
                created_at: getLocalNow()
            });
            res.json({ id: supplierId, uuid, name, balance: opBal });
        }
    );
});

app.put('/api/suppliers/:id', authenticateToken, (req, res) => {
    const { id } = req.params;
    const { name, company_name, phone, address, opening_balance } = req.body;
    if (!name) return res.status(400).json({ error: 'Supplier name is required' });

    db.get("SELECT id, name, opening_balance, balance FROM suppliers WHERE id = ?", [id], (err, oldSupplier) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldSupplier) return res.status(404).json({ error: 'Supplier not found' });

        const oldOpening = parseFloat(oldSupplier.opening_balance) || 0;
        const newOpening = opening_balance !== undefined ? (parseFloat(opening_balance) || 0) : oldOpening;
        const delta = newOpening - oldOpening;

        db.run(
            `UPDATE suppliers SET
name = ?, company_name = ?, phone = ?, address = ?,
    opening_balance = ?, balance = balance + ?
        WHERE id = ? `,
            [name, company_name || '', phone || '', address || '', newOpening, delta, id],
            function (upErr) {
                if (upErr) return res.status(500).json({ error: upErr.message });
                if (this.changes === 0) return res.status(404).json({ error: 'Supplier not found' });

                // If opening balance changed, sync supplier_ledger entry
                if (delta !== 0) {
                    db.get(
                        `SELECT id FROM supplier_ledger 
                         WHERE supplier_id = ? AND(description = 'Opening Balance' OR(purchase_id IS NULL AND description LIKE '%Opening%')) 
                         ORDER BY id ASC LIMIT 1`,
                        [id],
                        (ledgErr, existingRow) => {
                            if (existingRow) {
                                if (newOpening !== 0) {
                                    db.run(`UPDATE supplier_ledger SET amount = ? WHERE id = ? `, [Math.abs(newOpening), existingRow.id]);
                                } else {
                                    db.run(`DELETE FROM supplier_ledger WHERE id = ? `, [existingRow.id]);
                                }
                            } else if (newOpening !== 0) {
                                db.run(
                                    `INSERT INTO supplier_ledger(uuid, supplier_id, amount, type, description)
VALUES(?, ?, ?, 'purchase', 'Opening Balance')`,
                                    [generateUUID(), id, Math.abs(newOpening)]
                                );
                            }
                        }
                    );
                }

                logAudit(req.user.id, req.user.username, 'UPDATE_SUPPLIER', 'suppliers', id, `Updated supplier: ${name} (Opening Bal: ${newOpening}, Delta: ${delta})`);
                syncEngine.enqueueSync('SUPPLIER_UPDATE', 'suppliers', id, {
                    id: parseInt(id),
                    name,
                    company_name: company_name || '',
                    phone: phone || '',
                    address: address || '',
                    opening_balance: newOpening,
                    updated_at: getLocalNow()
                });
                res.json({ success: true, message: 'Supplier updated successfully' });
            }
        );
    });
});

app.delete('/api/suppliers/:id', authenticateToken, (req, res) => {
    const { id } = req.params;
    db.get(`SELECT id, name, balance FROM suppliers WHERE id = ? AND is_deleted = 0`, [id], (err, supplier) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

        if (Math.abs(supplier.balance) > 0.01) {
            return res.status(400).json({
                error: `Cannot delete supplier "${supplier.name}" with pending balance of Rs.${supplier.balance.toLocaleString()}. Outstanding balance must be exactly Rs. 0 before deletion to protect ledger history.`
            });
        }

        db.run(`UPDATE suppliers SET is_deleted = 1 WHERE id = ? `, [id], function (err) {
            if (err) return res.status(500).json({ error: err.message });
            logAudit(req.user.id, req.user.username, 'SOFT_DELETE_SUPPLIER', 'suppliers', id, `Soft deleted supplier ${supplier.name} `);
            res.json({ success: true, message: 'Supplier deleted successfully (soft-deleted)' });
        });
    });
});

app.get('/api/suppliers/:id/ledger', (req, res) => {
    const { id } = req.params;
    db.get("SELECT * FROM suppliers WHERE id = ?", [id], (err, supplier) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

        db.all(`
            SELECT sl.*, p.payment_method, p.reference_no, p.notes as payment_notes
            FROM supplier_ledger sl
            LEFT JOIN payments p ON sl.payment_id = p.id
            WHERE sl.supplier_id = ?
            ORDER BY sl.created_at ASC, sl.id ASC
        `, [id], (err, entries) => {
            if (err) return res.status(500).json({ error: err.message });

            // Detect which return_ids have a paired return_cash_refund entry (v4+ traceable cash refunds)
            const pairedCashReturnIds = new Set(
                entries
                    .filter(e => e.type === 'return_cash_refund' && e.return_id)
                    .map(e => Number(e.return_id))
            );

            let running = 0;
            const ledgerWithRunning = entries.map(entry => {
                const isLegacyCashRefund =
                    entry.type === 'return' &&
                    !pairedCashReturnIds.has(Number(entry.return_id)) &&
                    (entry.refund_method === 'cash' || (entry.description && entry.description.includes('Cash Refund Received')));

                if (entry.type === 'purchase' || entry.type === 'return_cash_refund' || entry.type === 'return_void') {
                    running += Number(entry.amount || 0);
                } else if (entry.type === 'payment' || entry.type === 'return_cash_refund_void' || (entry.type === 'return' && !isLegacyCashRefund)) {
                    running -= Number(entry.amount || 0);
                }
                return {
                    ...entry,
                    running_balance: Math.round(running * 100) / 100,
                    is_cash_refund: isLegacyCashRefund || entry.type === 'return_cash_refund' || entry.type === 'return_cash_refund_void'
                };
            });

            db.all(`
                SELECT p.*, COUNT(pi.id) as item_count 
                FROM purchases p
                LEFT JOIN purchase_items pi ON p.id = pi.purchase_id
                WHERE p.supplier_id = ?
                GROUP BY p.id
                ORDER BY p.created_at DESC
            `, [id], (err, purchases) => {
                db.all(`
                    SELECT pr.*, p.supplier_invoice_no as original_invoice_no, u.username as cashier_name,
                           vu.username as voided_by_name, COUNT(pri.id) as item_count
                    FROM purchase_returns pr
                    LEFT JOIN purchases p ON pr.purchase_id = p.id
                    LEFT JOIN users u ON pr.user_id = u.id
                    LEFT JOIN users vu ON pr.voided_by = vu.id
                    LEFT JOIN purchase_return_items pri ON pri.purchase_return_id = pr.id
                    WHERE pr.supplier_id = ?
                    GROUP BY pr.id
                    ORDER BY pr.created_at DESC, pr.id DESC
                `, [id], (retErr, returns) => {
                    res.json({
                        supplier,
                        ledger: ledgerWithRunning,
                        purchases: purchases || [],
                        returns: returns || []
                    });
                });
            });
        });
    });
});

app.get('/api/purchases/:id', (req, res, next) => {
    const { id } = req.params;
    if (id === 'returns') return next();
    db.get(`
        SELECT p.*, s.name as supplier_name, s.company_name, s.phone as supplier_phone, s.address as supplier_address
        FROM purchases p
        JOIN suppliers s ON p.supplier_id = s.id
        WHERE p.id = ? OR p.uuid = ? OR p.supplier_invoice_no = ?
    `, [id, id, id], (err, purchase) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!purchase) return res.status(404).json({ error: 'Purchase bill not found' });

        db.all(`
            SELECT pi.*, v.sku, v.variant_name, v.current_stock, p.name as product_name, pt.name as packaging_name,
                   COALESCE(pp.conversion_factor, 1) as conversion_factor,
                   COALESCE((
                       SELECT SUM(pri.quantity)
                       FROM purchase_return_items pri
                       JOIN purchase_returns pr ON pr.id = pri.purchase_return_id
                       WHERE COALESCE(pr.status, 'posted') != 'void'
                         AND (
                             pri.purchase_item_id = pi.id
                             OR (pri.purchase_item_id IS NULL AND pr.purchase_id = pi.purchase_id AND pri.variant_id = pi.variant_id AND pri.packaging_type_id = pi.packaging_type_id)
                         )
                   ), 0) as returned_quantity
            FROM purchase_items pi
            JOIN product_variants v ON pi.variant_id = v.id
            JOIN products p ON v.product_id = p.id
            JOIN packaging_types pt ON pi.packaging_type_id = pt.id
            LEFT JOIN product_packagings pp ON pp.variant_id = pi.variant_id AND pp.packaging_type_id = pi.packaging_type_id
            WHERE pi.purchase_id = ?
        `, [purchase.id], (err, items) => {
            if (err) return res.status(500).json({ error: err.message });
            const enrichedItems = (items || []).map(it => {
                const origQty = Number(it.quantity) || 0;
                const retQty = Number(it.returned_quantity) || 0;
                return {
                    ...it,
                    returned_quantity: retQty,
                    remaining_returnable_qty: Math.max(0, Math.round((origQty - retQty) * 10000) / 10000)
                };
            });

            // Also fetch posted (non-void) returns & returned items for this purchase bill
            db.all(`
                SELECT pr.id, pr.total_amount, pr.refund_method, pr.applied_purchase_reduction, pr.remarks, pr.created_at,
                       pri.quantity as ret_qty, pri.return_price,
                       prod.name as product_name, v.variant_name, pt.name as packaging_name
                FROM purchase_returns pr
                LEFT JOIN purchase_return_items pri ON pri.purchase_return_id = pr.id
                LEFT JOIN product_variants v ON pri.variant_id = v.id
                LEFT JOIN products prod ON v.product_id = prod.id
                LEFT JOIN packaging_types pt ON pri.packaging_type_id = pt.id
                WHERE pr.purchase_id = ? AND COALESCE(pr.status, 'posted') != 'void'
                ORDER BY pr.created_at ASC, pr.id ASC, pri.id ASC
            `, [purchase.id], (retErr, retRows) => {
                const returnsMap = new Map();
                for (const r of (retRows || [])) {
                    if (!returnsMap.has(r.id)) {
                        returnsMap.set(r.id, {
                            id: r.id,
                            debit_note_no: `DN-${String(r.id).padStart(5, '0')}`,
                            total_amount: Number(r.total_amount) || 0,
                            refund_method: r.refund_method || 'credit',
                            applied_purchase_reduction: Number(r.applied_purchase_reduction) || 0,
                            remarks: r.remarks || '',
                            created_at: r.created_at,
                            items: []
                        });
                    }
                    if (r.product_name) {
                        returnsMap.get(r.id).items.push({
                            product_name: r.product_name,
                            variant_name: r.variant_name,
                            packaging_name: r.packaging_name,
                            quantity: Number(r.ret_qty) || 0,
                            return_price: Number(r.return_price) || 0
                        });
                    }
                }
                const billReturns = Array.from(returnsMap.values());
                const totalReturnedAmount = billReturns.reduce((s, r) => s + r.total_amount, 0);
                const appliedCreditReturns = billReturns
                    .filter(r => r.refund_method !== 'cash')
                    .reduce((s, r) => s + (r.applied_purchase_reduction || r.total_amount), 0);

                res.json({
                    ...purchase,
                    items: enrichedItems,
                    returns: billReturns,
                    total_returned_amount: Math.round(totalReturnedAmount * 100) / 100,
                    applied_credit_returns: Math.round(appliedCreditReturns * 100) / 100
                });
            });
        });
    });
});

app.get('/api/suppliers/:id/details', (req, res) => {
    const { id } = req.params;
    db.get("SELECT * FROM suppliers WHERE id = ?", [id], (err, supplier) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

        db.all(`
            SELECT p.*, COUNT(pi.id) as item_count 
            FROM purchases p
            LEFT JOIN purchase_items pi ON p.id = pi.purchase_id
            WHERE p.supplier_id = ?
    GROUP BY p.id
            ORDER BY p.created_at DESC
    `, [id], (err, purchases) => {
            if (err) return res.status(500).json({ error: err.message });

            db.all(`
SELECT * FROM payments 
                WHERE party_type = 'supplier' AND party_id = ?
    ORDER BY created_at DESC
            `, [id], (err, payments) => {
                if (err) return res.status(500).json({ error: err.message });

                // Also fetch unpaid purchases for FIFO allocation preview
                const unpaid = purchases.filter(p => p.remaining_balance > 0).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

                res.json({
                    supplier,
                    purchases,
                    payments,
                    unpaid_purchases: unpaid
                });
            });
        });
    });
});

app.post('/api/suppliers/:id/pay-fifo', authenticateToken, (req, res) => {
    const supplier_id = parseInt(req.params.id);
    const { amount, payment_method, reference_no, notes, payment_date } = req.body;
    const payAmount = parseFloat(amount);

    if (!payAmount || payAmount <= 0) {
        return res.status(400).json({ error: 'Valid payment amount is required' });
    }

    db.serialize(() => {
        db.run("BEGIN TRANSACTION");

        // 1. Fetch unpaid purchases in FIFO order (oldest first: created_at ASC, id ASC)
        db.all(
            `SELECT * FROM purchases WHERE supplier_id = ? AND remaining_balance > 0 ORDER BY created_at ASC, id ASC`,
            [supplier_id],
            (err, unpaidPurchases) => {
                if (err) {
                    db.run("ROLLBACK");
                    return res.status(500).json({ error: err.message });
                }

                let remainingPayment = payAmount;
                const settledBills = [];

                const updatePurchaseStmt = db.prepare(`
                    UPDATE purchases 
                    SET amount_paid = amount_paid + ?,
    remaining_balance = remaining_balance - ?,
    status = CASE WHEN remaining_balance - ? <= 0 THEN 'completed' ELSE 'partial' END
                    WHERE id = ?
    `);

                for (const bill of unpaidPurchases) {
                    if (remainingPayment <= 0) break;

                    const payTowardsBill = Math.min(bill.remaining_balance, remainingPayment);
                    remainingPayment -= payTowardsBill;

                    updatePurchaseStmt.run(payTowardsBill, payTowardsBill, payTowardsBill, bill.id);
                    settledBills.push({
                        purchase_id: bill.id,
                        invoice_no: bill.supplier_invoice_no,
                        allocated_amount: payTowardsBill,
                        previous_balance: bill.remaining_balance,
                        new_balance: bill.remaining_balance - payTowardsBill
                    });
                }
                updatePurchaseStmt.finalize();

                // 2. Insert Payment record
                const paymentUUID = generateUUID();
                const nowTime = getLocalNow();
                const nowDate = payment_date || getLocalDate();
                db.run(
                    `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, payment_date, notes, created_at)
VALUES(?, 'supplier', ?, ?, ?, ?, ?, 'DEVICE-CASHIER-01', ?, ?, ?)`,
                    [
                        paymentUUID, supplier_id, payAmount, payment_method || 'cash',
                        reference_no || '', req.user.id, nowDate,
                        notes || `FIFO Payment settled across ${settledBills.length} purchase invoice(s)`,
                        nowTime
                    ],
                    function (err) {
                        if (err) {
                            db.run("ROLLBACK");
                            return res.status(500).json({ error: err.message });
                        }
                        const paymentId = this.lastID;

                        // 3. Insert Supplier Ledger record
                        db.run(
                            `INSERT INTO supplier_ledger(uuid, supplier_id, payment_id, amount, type, description, payment_date, created_at)
VALUES(?, ?, ?, ?, 'payment', ?, ?, ?)`,
                            [
                                generateUUID(), supplier_id, paymentId, payAmount,
                                notes || `Manual FIFO Payment(${payment_method || 'cash'})${reference_no ? ' Ref: ' + reference_no : ''} `,
                                nowDate,
                                nowTime
                            ],
                            function (err) {
                                if (err) {
                                    db.run("ROLLBACK");
                                    return res.status(500).json({ error: err.message });
                                }

                                // 4. Update Supplier Balance
                                db.run(`UPDATE suppliers SET balance = balance - ? WHERE id = ? `, [payAmount, supplier_id], function (err) {
                                    if (err) {
                                        db.run("ROLLBACK");
                                        return res.status(500).json({ error: err.message });
                                    }

                                    // 5. If cash, update cash register
                                    if ((payment_method || 'cash') === 'cash') {
                                        db.run(`UPDATE cash_registers SET cash_withdrawals = cash_withdrawals + ? WHERE user_id = ? AND status = 'open'`, [payAmount, req.user.id]);
                                    }

                                    db.run("COMMIT", (err) => {
                                        if (err) return res.status(500).json({ error: err.message });
                                        logAudit(req.user.id, req.user.username, 'FIFO_SUPPLIER_PAYMENT', 'suppliers', supplier_id, `Paid Rs.${payAmount} across ${settledBills.length} bills`);
                                        res.json({
                                            success: true,
                                            paymentId,
                                            amount: payAmount,
                                            settledBills,
                                            unallocatedAmount: remainingPayment
                                        });
                                    });
                                });
                            }
                        );
                    }
                );
            }
        );
    });
});

// Customer FIFO payment allocation across oldest unpaid sales bills
app.post('/api/customers/:id/pay-fifo', authenticateToken, (req, res) => {
    const customer_id = parseInt(req.params.id);
    const { amount, payment_method, reference_no, notes, payment_date } = req.body;
    const payAmount = parseFloat(amount);

    if (!payAmount || payAmount <= 0) {
        return res.status(400).json({ error: 'Valid payment amount is required' });
    }

    db.serialize(() => {
        db.run("BEGIN TRANSACTION");

        // 1. Fetch unpaid sales in FIFO order (oldest first: created_at ASC, id ASC)
        db.all(
            `SELECT * FROM sales WHERE customer_id = ? AND remaining_balance > 0 ORDER BY created_at ASC, id ASC`,
            [customer_id],
            (err, unpaidSales) => {
                if (err) {
                    db.run("ROLLBACK");
                    return res.status(500).json({ error: err.message });
                }

                let remainingPayment = payAmount;
                const settledBills = [];

                const updateSaleStmt = db.prepare(`
                    UPDATE sales 
                    SET amount_paid = amount_paid + ?,
    remaining_balance = remaining_balance - ?,
    payment_status = CASE WHEN remaining_balance - ? <= 0 THEN 'paid' ELSE 'partial' END
                    WHERE id = ?
    `);

                for (const sale of unpaidSales) {
                    if (remainingPayment <= 0) break;

                    const payTowardsBill = Math.min(sale.remaining_balance, remainingPayment);
                    remainingPayment -= payTowardsBill;

                    updateSaleStmt.run(payTowardsBill, payTowardsBill, payTowardsBill, sale.id);
                    settledBills.push({
                        sale_id: sale.id,
                        invoice_no: sale.invoice_no,
                        allocated_amount: payTowardsBill,
                        previous_balance: sale.remaining_balance,
                        new_balance: sale.remaining_balance - payTowardsBill
                    });
                }
                updateSaleStmt.finalize();

                // 2. Insert Payment record
                const paymentUUID = generateUUID();
                const nowTime = getLocalNow();
                const nowDate = payment_date || getLocalDate();
                const finalRef = reference_no || (settledBills.length === 1 ? settledBills[0].invoice_no : (settledBills.length > 1 ? settledBills.map(b => b.invoice_no).join(', ') : ''));
                db.run(
                    `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, payment_date, notes, created_at)
VALUES(?, 'customer', ?, ?, ?, ?, ?, 'DEVICE-CASHIER-01', ?, ?, ?)`,
                    [
                        paymentUUID, customer_id, payAmount, payment_method || 'cash',
                        finalRef, req.user.id, nowDate,
                        notes || `FIFO Payment received across ${settledBills.length} sale invoice(s)`,
                        nowTime
                    ],
                    function (err) {
                        if (err) {
                            db.run("ROLLBACK");
                            return res.status(500).json({ error: err.message });
                        }
                        const paymentId = this.lastID;

                        // 3. Insert Customer Ledger record
                        db.run(
                            `INSERT INTO customer_ledger(uuid, customer_id, payment_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, 'payment', ?, ?, ?, ?)`,
                            [
                                generateUUID(), customer_id, paymentId, payAmount,
                                notes || `Manual FIFO Payment(${payment_method || 'cash'})${reference_no ? ' Ref: ' + reference_no : ''} `,
                                payment_method || 'cash',
                                nowDate,
                                nowTime
                            ],
                            function (err) {
                                if (err) {
                                    db.run("ROLLBACK");
                                    return res.status(500).json({ error: err.message });
                                }

                                // 4. Update Customer Balance
                                db.run(`UPDATE customers SET balance = balance - ? WHERE id = ? `, [payAmount, customer_id], function (err) {
                                    if (err) {
                                        db.run("ROLLBACK");
                                        return res.status(500).json({ error: err.message });
                                    }

                                    // 5. If cash, update cash register
                                    if ((payment_method || 'cash') === 'cash') {
                                        db.run(`UPDATE cash_registers SET customer_payments = customer_payments + ? WHERE user_id = ? AND status = 'open'`, [payAmount, req.user.id]);
                                    }

                                    db.run("COMMIT", (err) => {
                                        if (err) return res.status(500).json({ error: err.message });
                                        logAudit(req.user.id, req.user.username, 'FIFO_CUSTOMER_PAYMENT', 'customers', customer_id, `Received Rs.${payAmount} across ${settledBills.length} bills`);
                                        res.json({
                                            success: true,
                                            paymentId,
                                            amount: payAmount,
                                            settledBills,
                                            unallocatedAmount: remainingPayment
                                        });
                                    });
                                });
                            }
                        );
                    }
                );
            }
        );
    });
});

// Pay a specific individual sales bill
app.post('/api/sales/:id/pay', authenticateToken, (req, res) => {
    const sale_id = parseInt(req.params.id);
    const { amount, payment_method, reference_no, notes, payment_date } = req.body;
    const payAmount = parseFloat(amount);

    if (!payAmount || payAmount <= 0) {
        return res.status(400).json({ error: 'Valid payment amount is required' });
    }

    db.serialize(() => {
        db.get(`SELECT * FROM sales WHERE id = ? `, [sale_id], (err, sale) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!sale) return res.status(404).json({ error: 'Sale bill not found' });

            const currentRemaining = parseFloat(sale.remaining_balance) || 0;
            if (payAmount > currentRemaining + 0.01) {
                return res.status(400).json({
                    error: `Payment amount(Rs.${payAmount.toLocaleString()}) exceeds remaining bill balance(Rs.${currentRemaining.toLocaleString()})`
                });
            }

            db.run("BEGIN TRANSACTION");

            const newRemaining = Math.max(0, currentRemaining - payAmount);
            const newPaid = (parseFloat(sale.amount_paid) || 0) + payAmount;
            const newPaymentStatus = newRemaining <= 0 ? 'paid' : 'partial';

            // 1. Update this specific sale
            db.run(
                `UPDATE sales SET amount_paid = ?, remaining_balance = ?, payment_status = ? WHERE id = ? `,
                [newPaid, newRemaining, newPaymentStatus, sale_id],
                function (err) {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }

                    // 2. Insert Payment record
                    const paymentUUID = generateUUID();
                    const nowTime = getLocalNow();
                    const nowDate = payment_date || getLocalDate();
                    db.run(
                        `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, payment_date, notes, created_at)
VALUES(?, 'customer', ?, ?, ?, ?, ?, 'DEVICE-CASHIER-01', ?, ?, ?)`,
                        [
                            paymentUUID, sale.customer_id, payAmount, payment_method || 'cash',
                            reference_no || sale.invoice_no, req.user.id, nowDate,
                            notes || `Payment for Invoice ${sale.invoice_no}`,
                            nowTime
                        ],
                        function (err) {
                            if (err) {
                                db.run("ROLLBACK");
                                return res.status(500).json({ error: err.message });
                            }
                            const paymentId = this.lastID;

                            // 3. Insert customer_ledger entry linked to sale_id
                            if (sale.customer_id) {
                                db.run(
                                    `INSERT INTO customer_ledger(uuid, customer_id, sale_id, payment_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, ?, 'payment', ?, ?, ?, ?)`,
                                    [
                                        generateUUID(), sale.customer_id, sale.id, paymentId, payAmount,
                                        notes || `Payment for Bill ${sale.invoice_no}(${payment_method || 'cash'})`,
                                        payment_method || 'cash',
                                        nowDate,
                                        nowTime
                                    ],
                                    function (err) {
                                        if (err) {
                                            db.run("ROLLBACK");
                                            return res.status(500).json({ error: err.message });
                                        }

                                        // 4. Update customer balance
                                        db.run(`UPDATE customers SET balance = balance - ? WHERE id = ? `, [payAmount, sale.customer_id], function (err) {
                                            if (err) {
                                                db.run("ROLLBACK");
                                                return res.status(500).json({ error: err.message });
                                            }

                                            // 5. Update cash register if cash
                                            if ((payment_method || 'cash') === 'cash') {
                                                db.run(`UPDATE cash_registers SET customer_payments = customer_payments + ? WHERE user_id = ? AND status = 'open'`, [payAmount, req.user.id]);
                                            }

                                            db.run("COMMIT", (err) => {
                                                if (err) return res.status(500).json({ error: err.message });
                                                logAudit(req.user.id, req.user.username, 'PAY_SALE_BILL', 'sales', sale_id, `Paid Rs.${payAmount} for Invoice ${sale.invoice_no}`);
                                                res.json({
                                                    success: true,
                                                    paymentId,
                                                    sale_id: sale.id,
                                                    invoice_no: sale.invoice_no,
                                                    amount_paid: payAmount,
                                                    remaining_balance: newRemaining,
                                                    payment_status: newPaymentStatus
                                                });
                                            });
                                        });
                                    }
                                );
                            } else {
                                // Walk-in sale payment
                                if ((payment_method || 'cash') === 'cash') {
                                    db.run(`UPDATE cash_registers SET customer_payments = customer_payments + ? WHERE user_id = ? AND status = 'open'`, [payAmount, req.user.id]);
                                }

                                db.run("COMMIT", (err) => {
                                    if (err) return res.status(500).json({ error: err.message });
                                    res.json({
                                        success: true,
                                        paymentId,
                                        sale_id: sale.id,
                                        invoice_no: sale.invoice_no,
                                        amount_paid: payAmount,
                                        remaining_balance: newRemaining,
                                        payment_status: newPaymentStatus
                                    });
                                });
                            }
                        }
                    );
                }
            );
        });
    });
});

app.post('/api/purchases', authenticateToken, async (req, res) => {
    const {
        supplier_id,
        supplier_invoice_no,
        items,
        gross_amount,
        discount,
        additional_charges,
        net_amount,
        amount_paid,
        payment_method,
        invoice_date,
        notes,
        is_direct_bill
    } = req.body;

    const normalizedItems = Array.isArray(items) ? items : [];
    const isDirectBill = Boolean(is_direct_bill) || normalizedItems.length === 0;
    const netAmtNum = parseFloat(net_amount) || 0;
    const grossAmtNum = parseFloat(gross_amount) || netAmtNum;
    const paidAmtNum = parseFloat(amount_paid) || 0;
    const cleanNotes = String(notes || '').trim();

    if (!supplier_id || netAmtNum <= 0) {
        return res.status(400).json({ error: 'Supplier and valid bill amount are required' });
    }
    if (!isDirectBill && normalizedItems.length === 0) {
        return res.status(400).json({ error: 'Supplier, items, and net amount required' });
    }

    let factorMap = new Map();
    if (!isDirectBill && normalizedItems.length > 0) {
        try {
            factorMap = await resolveServerConversionFactors(normalizedItems);
        } catch (fErr) {
            return res.status(500).json({ error: fErr.message });
        }
    }

    const remainingBalance = Math.max(0, netAmtNum - paidAmtNum);

    db.serialize(() => {
        db.run("BEGIN TRANSACTION");
        const purchaseUUID = generateUUID();
        const nowTime = getLocalNow();
        const nowDate = invoice_date || getLocalDate();

        db.run(
            `INSERT INTO purchases(
    uuid, supplier_invoice_no, supplier_id, user_id, device_id, gross_amount, discount,
    additional_charges, net_amount, amount_paid, remaining_balance, status, payment_method, invoice_date, created_at
) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`,
            [
                purchaseUUID, supplier_invoice_no || '', supplier_id, req.user.id, 'DEVICE-CASHIER-01',
                grossAmtNum, discount || 0, additional_charges || 0, netAmtNum, paidAmtNum,
                remainingBalance, payment_method || 'cash', nowDate, nowTime
            ],
            function (err) {
                if (err) {
                    db.run("ROLLBACK");
                    return res.status(500).json({ error: err.message });
                }
                const purchaseId = this.lastID;

                if (!isDirectBill && normalizedItems.length > 0) {
                    const itemStmt = db.prepare(`
                        INSERT INTO purchase_items(uuid, purchase_id, variant_id, packaging_type_id, quantity, purchase_price, total)
VALUES(?, ?, ?, ?, ?, ?, ?)
    `);

                    const movementStmt = db.prepare(`
                        INSERT INTO stock_movements(uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, user_id)
VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `);

                    normalizedItems.forEach(item => {
                        itemStmt.run(generateUUID(), purchaseId, item.variant_id, item.packaging_type_id, item.quantity, item.purchase_price, item.total);

                        // Add Stock using authoritative server-side packaging conversion factor
                        const factor = getAuthoritativeFactor(factorMap, item.variant_id, item.packaging_type_id);
                        const equivalentQty = (parseFloat(item.quantity) || 0) * factor;

                        db.run(`UPDATE product_variants SET current_stock = current_stock + ? WHERE id = ? `, [equivalentQty, item.variant_id]);
                        db.run(`UPDATE inventory_stock SET quantity = quantity + ? WHERE variant_id = ? `, [equivalentQty, item.variant_id]);

                        if (item.purchase_price > 0 && item.packaging_type_id) {
                            db.run(`UPDATE product_packagings SET purchase_price = ? WHERE variant_id = ? AND packaging_type_id = ? `, [item.purchase_price, item.variant_id, item.packaging_type_id]);
                        }

                        movementStmt.run(generateUUID(), item.variant_id, item.packaging_type_id, 'PURCHASE', item.quantity, equivalentQty, equivalentQty, String(purchaseId), 'PURCHASE', req.user.id);
                    });

                    itemStmt.finalize();
                    movementStmt.finalize();
                }

                const ledgerDesc = isDirectBill
                    ? (cleanNotes ? `Direct Purchase Bill ${supplier_invoice_no || purchaseId} — ${cleanNotes}` : `Direct Purchase Bill ${supplier_invoice_no || purchaseId}`)
                    : `Purchase Invoice ${supplier_invoice_no || purchaseId}`;

                // Supplier Ledger Update
                db.run(
                    `INSERT INTO supplier_ledger(uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
VALUES(?, ?, ?, ?, 'purchase', ?, ?, ?)`,
                    [generateUUID(), supplier_id, purchaseId, netAmtNum, ledgerDesc, nowDate, nowTime]
                );

                if (paidAmtNum > 0) {
                    db.run(
                        `INSERT INTO supplier_ledger(uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
VALUES(?, ?, ?, ?, 'payment', ?, ?, ?)`,
                        [generateUUID(), supplier_id, purchaseId, paidAmtNum, `Payment for ${isDirectBill ? 'Direct Purchase Bill' : 'Purchase Invoice'} ${supplier_invoice_no || purchaseId}`, nowDate, nowTime]
                    );

                    db.run(
                        `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, payment_date, notes, created_at)
VALUES(?, 'supplier', ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [generateUUID(), supplier_id, paidAmtNum, payment_method || 'cash', supplier_invoice_no || String(purchaseId), req.user.id, nowDate, cleanNotes || (isDirectBill ? 'Direct Purchase Bill Payment' : 'Supplier Purchase Payment'), nowTime]
                    );
                }

                db.run(`UPDATE suppliers SET balance = balance + ? WHERE id = ? `, [remainingBalance, supplier_id]);

                db.run("COMMIT", (err) => {
                    if (err) return res.status(500).json({ error: err.message });
                    logAudit(req.user.id, req.user.username, isDirectBill ? 'CREATE_DIRECT_PURCHASE' : 'CREATE_PURCHASE', 'purchases', purchaseId, `Net Amount: ${netAmtNum}`);
                    syncEngine.enqueueSync('PURCHASE', 'purchases', purchaseId, {
                        ...req.body,
                        id: purchaseId,
                        uuid: purchaseUUID,
                        supplier_id,
                        supplier_invoice_no,
                        invoice_date: nowDate,
                        gross_amount: grossAmtNum,
                        discount: discount || 0,
                        additional_charges: additional_charges || 0,
                        net_amount: netAmtNum,
                        amount_paid: paidAmtNum,
                        remaining_balance: remainingBalance,
                        is_direct_bill: isDirectBill,
                        items: normalizedItems,
                        payment_method: payment_method || 'cash',
                        created_at: getLocalNow()
                    });
                    res.json({ success: true, purchaseId, net_amount, remainingBalance });
                });
            }
        );
    });
});

// Admin-only: Edit Purchase Bill (reverses old stock, applies new stock with server-side factors, syncs supplier ledger & balance)
app.put('/api/purchases/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const {
        supplier_id,
        supplier_invoice_no,
        invoice_date,
        items,
        discount,
        additional_charges,
        amount_paid,
        payment_method
    } = req.body;

    const txRun = (sql, params = []) => new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
    const txGet = (sql, params = []) => new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });
    const txAll = (sql, params = []) => new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });

    let txStarted = false;
    try {
        const oldPur = await txGet("SELECT * FROM purchases WHERE id = ? OR uuid = ? LIMIT 1", [id, id]);
        if (!oldPur) return res.status(404).json({ error: 'Purchase bill not found' });
        const actualId = oldPur.id;

        const targetSupplierId = supplier_id ? parseInt(supplier_id, 10) : oldPur.supplier_id;
        const newInvNo = supplier_invoice_no !== undefined ? String(supplier_invoice_no).trim() : (oldPur.supplier_invoice_no || '');
        const newInvDate = (invoice_date && String(invoice_date).trim()) ? String(invoice_date).trim() : (oldPur.invoice_date || getLocalDate());
        const newDiscount = discount !== undefined ? (parseFloat(discount) || 0) : (parseFloat(oldPur.discount) || 0);
        const newCharges = additional_charges !== undefined ? (parseFloat(additional_charges) || 0) : (parseFloat(oldPur.additional_charges) || 0);
        const newPayMethod = payment_method || oldPur.payment_method || 'cash';

        let newGross = parseFloat(oldPur.gross_amount) || 0;
        const hasNewItems = Array.isArray(items) && items.length > 0;
        let factorMap = null;
        if (hasNewItems) {
            factorMap = await resolveServerConversionFactors(items);
            newGross = items.reduce((sum, it) => sum + ((parseFloat(it.quantity) || 0) * (parseFloat(it.purchase_price) || 0)), 0);
        } else if (req.body.gross_amount !== undefined || req.body.net_amount !== undefined) {
            newGross = parseFloat(req.body.gross_amount !== undefined ? req.body.gross_amount : req.body.net_amount) || 0;
        }

        const newNet = Math.max(0, newGross - newDiscount + newCharges);
        const newPaid = amount_paid !== undefined ? Math.min(newNet, Math.max(0, parseFloat(amount_paid) || 0)) : Math.min(newNet, parseFloat(oldPur.amount_paid) || 0);
        const newRemaining = Math.max(0, newNet - newPaid);
        const oldRemaining = parseFloat(oldPur.remaining_balance) || 0;
        const nowTime = getLocalNow();

        await txRun("BEGIN TRANSACTION");
        txStarted = true;

        if (hasNewItems) {
            const oldItems = await txAll(`
                SELECT pi.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
                FROM purchase_items pi
                LEFT JOIN product_packagings pp ON (pp.variant_id = pi.variant_id AND pp.packaging_type_id = pi.packaging_type_id)
                WHERE pi.purchase_id = ?
            `, [actualId]);

            for (const oldIt of oldItems) {
                const eqQty = (parseFloat(oldIt.quantity) || 0) * (parseFloat(oldIt.conversion_factor) || 1);
                if (eqQty > 0) {
                    await txRun("UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?", [eqQty, oldIt.variant_id]);
                    await txRun("UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?", [eqQty, oldIt.variant_id]);
                }
            }

            await txRun("DELETE FROM purchase_items WHERE purchase_id = ?", [actualId]);

            for (const it of items) {
                const qty = parseFloat(it.quantity) || 0;
                const price = parseFloat(it.purchase_price) || 0;
                const lineTotal = qty * price;
                const factor = getAuthoritativeFactor(factorMap, it.variant_id, it.packaging_type_id);
                const eqQty = qty * factor;

                await txRun(
                    `INSERT INTO purchase_items (uuid, purchase_id, variant_id, packaging_type_id, quantity, purchase_price, total)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [generateUUID(), actualId, it.variant_id, it.packaging_type_id, qty, price, lineTotal]
                );

                await txRun("UPDATE product_variants SET current_stock = COALESCE(current_stock, 0) + ? WHERE id = ?", [eqQty, it.variant_id]);
                await txRun("UPDATE inventory_stock SET quantity = COALESCE(quantity, 0) + ? WHERE variant_id = ?", [eqQty, it.variant_id]);

                if (price > 0 && it.packaging_type_id) {
                    await txRun("UPDATE product_packagings SET purchase_price = ? WHERE variant_id = ? AND packaging_type_id = ?", [price, it.variant_id, it.packaging_type_id]);
                }
            }
        }

        await txRun(
            `UPDATE purchases
             SET supplier_id = ?, supplier_invoice_no = ?, invoice_date = ?, gross_amount = ?, discount = ?,
                 additional_charges = ?, net_amount = ?, amount_paid = ?, remaining_balance = ?, payment_method = ?
             WHERE id = ?`,
            [targetSupplierId, newInvNo, newInvDate, newGross, newDiscount, newCharges, newNet, newPaid, newRemaining, newPayMethod, actualId]
        );

        // Sync supplier balance & supplier_ledger
        if (oldPur.supplier_id === targetSupplierId) {
            const balDelta = newRemaining - oldRemaining;
            if (balDelta !== 0) {
                await txRun("UPDATE suppliers SET balance = balance + ? WHERE id = ?", [balDelta, targetSupplierId]);
            }
            const purLedgerRow = await txGet("SELECT id FROM supplier_ledger WHERE purchase_id = ? AND type = 'purchase' ORDER BY id ASC LIMIT 1", [actualId]);
            if (purLedgerRow) {
                await txRun("UPDATE supplier_ledger SET amount = ?, description = ? WHERE id = ?", [newNet, `Purchase Invoice ${newInvNo || actualId}`, purLedgerRow.id]);
            } else {
                await txRun(
                    `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
                     VALUES (?, ?, ?, ?, 'purchase', ?, ?, ?)`,
                    [generateUUID(), targetSupplierId, actualId, newNet, `Purchase Invoice ${newInvNo || actualId}`, newInvDate, nowTime]
                );
            }

            const payLedgerRow = await txGet("SELECT id FROM supplier_ledger WHERE purchase_id = ? AND type = 'payment' ORDER BY id ASC LIMIT 1", [actualId]);
            if (payLedgerRow) {
                if (newPaid > 0) {
                    await txRun("UPDATE supplier_ledger SET amount = ?, description = ? WHERE id = ?", [newPaid, `Payment for Purchase Invoice ${newInvNo || actualId}`, payLedgerRow.id]);
                } else {
                    await txRun("DELETE FROM supplier_ledger WHERE id = ?", [payLedgerRow.id]);
                }
            } else if (newPaid > 0) {
                await txRun(
                    `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
                     VALUES (?, ?, ?, ?, 'payment', ?, ?, ?)`,
                    [generateUUID(), targetSupplierId, actualId, newPaid, `Payment for Purchase Invoice ${newInvNo || actualId}`, newInvDate, nowTime]
                );
            }
        } else {
            if (oldPur.supplier_id && oldRemaining !== 0) {
                await txRun("UPDATE suppliers SET balance = balance - ? WHERE id = ?", [oldRemaining, oldPur.supplier_id]);
            }
            await txRun("DELETE FROM supplier_ledger WHERE purchase_id = ?", [actualId]);
            if (targetSupplierId) {
                if (newRemaining !== 0) {
                    await txRun("UPDATE suppliers SET balance = balance + ? WHERE id = ?", [newRemaining, targetSupplierId]);
                }
                await txRun(
                    `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
                     VALUES (?, ?, ?, ?, 'purchase', ?, ?, ?)`,
                    [generateUUID(), targetSupplierId, actualId, newNet, `Purchase Invoice ${newInvNo || actualId}`, newInvDate, nowTime]
                );
                if (newPaid > 0) {
                    await txRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, amount, type, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, 'payment', ?, ?, ?)`,
                        [generateUUID(), targetSupplierId, actualId, newPaid, `Payment for Purchase Invoice ${newInvNo || actualId}`, newInvDate, nowTime]
                    );
                }
            }
        }

        // Sync checkout supplier payment in payments table
        const payRef = oldPur.supplier_invoice_no || `PUR-${actualId}`;
        const existingPay = await txGet("SELECT id FROM payments WHERE party_type = 'supplier' AND (reference_no = ? OR reference_no = ?) ORDER BY id ASC LIMIT 1", [payRef, `PUR-${actualId}`]);
        if (existingPay) {
            if (newPaid > 0) {
                await txRun("UPDATE payments SET amount = ?, payment_method = ?, party_id = ?, reference_no = ? WHERE id = ?", [newPaid, newPayMethod, targetSupplierId, newInvNo || `PUR-${actualId}`, existingPay.id]);
            } else {
                await txRun("DELETE FROM payments WHERE id = ?", [existingPay.id]);
            }
        } else if (newPaid > 0) {
            await txRun(
                `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, payment_date, notes, created_at)
                 VALUES (?, 'supplier', ?, ?, ?, ?, ?, ?, ?, ?)`,
                [generateUUID(), targetSupplierId, newPaid, newPayMethod, newInvNo || `PUR-${actualId}`, req.user?.id || 1, newInvDate, `Payment for Purchase Invoice ${newInvNo || actualId}`, nowTime]
            );
        }

        await txRun("COMMIT");
        txStarted = false;

        invalidateProductsCache();
        logAudit(req.user?.id || 1, req.user?.username || 'admin', 'EDIT_PURCHASE', 'purchases', actualId, `Admin edited purchase ${newInvNo || actualId}. Net: ${newNet}, Paid: ${newPaid}`);
        res.json({ success: true, message: 'Purchase bill updated successfully', purchaseId: actualId });
    } catch (err) {
        if (txStarted) await txRun("ROLLBACK").catch(() => { });
        res.status(500).json({ error: err.message || 'Failed to update purchase bill' });
    }
});

// Admin-only: Delete Purchase Bill (reverses inward stock, supplier balance, supplier ledger, and checkout payment)
app.delete('/api/purchases/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const txRun = (sql, params = []) => new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
    const txGet = (sql, params = []) => new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });
    const txAll = (sql, params = []) => new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });

    let txStarted = false;
    try {
        const pur = await txGet("SELECT * FROM purchases WHERE id = ? OR uuid = ? LIMIT 1", [id, id]);
        if (!pur) return res.status(404).json({ error: 'Purchase bill not found' });

        const purItems = await txAll(`
            SELECT pi.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
            FROM purchase_items pi
            LEFT JOIN product_packagings pp ON (pp.variant_id = pi.variant_id AND pp.packaging_type_id = pi.packaging_type_id)
            WHERE pi.purchase_id = ?
        `, [pur.id]);

        const remBal = parseFloat(pur.remaining_balance) || 0;
        const paidAmt = parseFloat(pur.amount_paid) || 0;

        await txRun("BEGIN TRANSACTION");
        txStarted = true;

        // 1. Reverse inward stock
        for (const it of purItems) {
            const eqQty = (parseFloat(it.quantity) || 0) * (parseFloat(it.conversion_factor) || 1);
            if (eqQty > 0) {
                await txRun("UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?", [eqQty, it.variant_id]);
                await txRun("UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?", [eqQty, it.variant_id]);
            }
        }

        // 2. Reverse supplier balance & remove purchase ledger rows
        if (pur.supplier_id && remBal !== 0) {
            await txRun("UPDATE suppliers SET balance = balance - ? WHERE id = ?", [remBal, pur.supplier_id]);
        }
        await txRun("DELETE FROM supplier_ledger WHERE purchase_id = ?", [pur.id]);

        if (paidAmt > 0) {
            const payRef = pur.supplier_invoice_no || `PUR-${pur.id}`;
            const checkoutPay = await txGet("SELECT id FROM payments WHERE party_type = 'supplier' AND (reference_no = ? OR reference_no = ?) ORDER BY id ASC LIMIT 1", [payRef, `PUR-${pur.id}`]);
            if (checkoutPay) {
                await txRun("DELETE FROM payments WHERE id = ?", [checkoutPay.id]);
            }
        }

        // 3. Delete stock movements, purchase_items, and purchase record
        await txRun("DELETE FROM stock_movements WHERE reference_id = ? AND reference_type = 'PURCHASE'", [String(pur.id)]);
        await txRun("DELETE FROM purchase_items WHERE purchase_id = ?", [pur.id]);
        await txRun("DELETE FROM purchases WHERE id = ?", [pur.id]);

        await txRun("COMMIT");
        txStarted = false;

        invalidateProductsCache();
        logAudit(req.user?.id || 1, req.user?.username || 'admin', 'DELETE_PURCHASE', 'purchases', pur.id, `Admin deleted purchase bill ${pur.supplier_invoice_no || pur.id} (Rs. ${pur.net_amount})`);
        res.json({ success: true, message: `Purchase bill ${pur.supplier_invoice_no || '#' + pur.id} deleted and stock/balances reversed.` });
    } catch (err) {
        if (txStarted) await txRun("ROLLBACK").catch(() => { });
        res.status(500).json({ error: err.message || 'Failed to delete purchase bill' });
    }
});

app.get('/api/purchases', (req, res) => {
    const isPaginated = req.query.paginate === 'true' || req.query.page !== undefined;

    if (!isPaginated) {
        db.all(`
            SELECT p.*, s.name as supplier_name, s.company_name, COUNT(pi.id) as item_count,
                   COALESCE((
                       SELECT SUM(pr.total_amount)
                       FROM purchase_returns pr
                       WHERE pr.purchase_id = p.id AND COALESCE(pr.status, 'posted') != 'void'
                   ), 0) as returned_amount
            FROM purchases p
            LEFT JOIN suppliers s ON p.supplier_id = s.id
            LEFT JOIN purchase_items pi ON p.id = pi.purchase_id
            GROUP BY p.id
            ORDER BY COALESCE(p.invoice_date, p.created_at) DESC, p.id DESC
            LIMIT 500
    `, [], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows);
        });
        return;
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const {
        search,
        supplier_id,
        status = 'all',
        dateDuration = 'all',
        startDate,
        endDate
    } = req.query;

    let whereClauses = [];
    let params = [];

    // Search query filter
    if (search && search.trim()) {
        const q = `%${search.trim()}%`;
        whereClauses.push('(p.supplier_invoice_no LIKE ? OR s.name LIKE ? OR s.company_name LIKE ?)');
        params.push(q, q, q);
    }

    // Supplier filter
    if (supplier_id && supplier_id !== 'all') {
        whereClauses.push('p.supplier_id = ?');
        params.push(parseInt(supplier_id));
    }

    // Payment status filter
    if (status === 'due') {
        whereClauses.push('p.remaining_balance > 0.01');
    } else if (status === 'paid') {
        whereClauses.push('p.remaining_balance <= 0.01');
    }

    // Dynamic date duration filter
    const today = getLocalDate();
    if (dateDuration === 'today') {
        whereClauses.push('(p.invoice_date = ? OR DATE(p.created_at) = ?)');
        params.push(today, today);
    } else if (dateDuration === 'yesterday') {
        const yDate = new Date();
        yDate.setDate(yDate.getDate() - 1);
        const pad = (n) => String(n).padStart(2, '0');
        const yStr = `${yDate.getFullYear()} -${pad(yDate.getMonth() + 1)} -${pad(yDate.getDate())} `;
        whereClauses.push('(p.invoice_date = ? OR DATE(p.created_at) = ?)');
        params.push(yStr, yStr);
    } else if (dateDuration === 'this_week') {
        const now = new Date();
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(now.setDate(diff));
        const pad = (n) => String(n).padStart(2, '0');
        const mStr = `${monday.getFullYear()} -${pad(monday.getMonth() + 1)} -${pad(monday.getDate())} `;
        whereClauses.push('COALESCE(p.invoice_date, DATE(p.created_at)) >= ? AND COALESCE(p.invoice_date, DATE(p.created_at)) <= ?');
        params.push(mStr, today);
    } else if (dateDuration === 'this_month') {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const mStart = `${now.getFullYear()} -${pad(now.getMonth() + 1)}-01`;
        whereClauses.push('COALESCE(p.invoice_date, DATE(p.created_at)) >= ? AND COALESCE(p.invoice_date, DATE(p.created_at)) <= ?');
        params.push(mStart, today);
    } else if (dateDuration === 'custom' && (startDate || endDate)) {
        if (startDate && endDate) {
            whereClauses.push('COALESCE(p.invoice_date, DATE(p.created_at)) >= ? AND COALESCE(p.invoice_date, DATE(p.created_at)) <= ?');
            params.push(startDate, endDate);
        } else if (startDate) {
            whereClauses.push('COALESCE(p.invoice_date, DATE(p.created_at)) >= ?');
            params.push(startDate);
        } else if (endDate) {
            whereClauses.push('COALESCE(p.invoice_date, DATE(p.created_at)) <= ?');
            params.push(endDate);
        }
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')} ` : '';

    // 1. Count matching bills and compute summary KPIs in one query
    const countSql = `
SELECT
COUNT(DISTINCT p.id) as total,
    COALESCE(SUM(p.net_amount), 0) as total_purchases_amount,
    COALESCE(SUM(p.amount_paid), 0) as total_paid_amount,
    COALESCE(SUM(p.remaining_balance), 0) as total_due_amount,
    COUNT(DISTINCT p.supplier_id) as active_suppliers_count
        FROM purchases p
        LEFT JOIN suppliers s ON p.supplier_id = s.id
        ${whereSql}
`;

    db.get(countSql, params, (err, countRow) => {
        if (err) return res.status(500).json({ error: err.message });

        const total = countRow?.total || 0;
        const totalPages = Math.ceil(total / limit) || 1;

        // 2. Fetch paginated slice
        const dataSql = `
            SELECT p.*, s.name as supplier_name, s.company_name, COUNT(pi.id) as item_count
            FROM purchases p
            LEFT JOIN suppliers s ON p.supplier_id = s.id
            LEFT JOIN purchase_items pi ON p.id = pi.purchase_id
            ${whereSql}
            GROUP BY p.id
            ORDER BY COALESCE(p.invoice_date, p.created_at) DESC, p.id DESC
LIMIT ? OFFSET ?
    `;

        db.all(dataSql, [...params, limit, offset], (dataErr, rows) => {
            if (dataErr) return res.status(500).json({ error: dataErr.message });

            res.json({
                data: rows || [],
                pagination: {
                    total,
                    page,
                    limit,
                    totalPages
                },
                summary: {
                    total_purchases_amount: countRow?.total_purchases_amount || 0,
                    total_paid_amount: countRow?.total_paid_amount || 0,
                    total_due_amount: countRow?.total_due_amount || 0,
                    active_suppliers_count: countRow?.active_suppliers_count || 0
                }
            });
        });
    });
});

// ─── UNIVERSAL PAYMENTS & EXPENSES ───────────────────────────────────────────
app.post('/api/payments', authenticateToken, (req, res) => {
    const { party_type, party_id, amount, payment_method, reference_no, notes, payment_date } = req.body;
    const payAmount = parseFloat(amount);
    if (!party_type || !party_id || isNaN(payAmount) || payAmount <= 0) {
        return res.status(400).json({ error: 'Party Type (customer/supplier), Party ID, and valid Amount required' });
    }

    const paymentUUID = generateUUID();
    const nowTime = getLocalNow();
    const nowDate = payment_date || getLocalDate();
    const cleanMethod = payment_method || 'cash';

    const runPaymentTx = (unpaidDocs = []) => {
        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            // FIFO settlement across unpaid/partial invoices (sales for customer, purchases for supplier)
            let remainingToAllocate = payAmount;
            const settledRefs = [];
            if (party_type === 'customer' && unpaidDocs.length > 0) {
                for (const sale of unpaidDocs) {
                    if (remainingToAllocate <= 0.001) break;
                    const saleRem = parseFloat(sale.remaining_balance) || 0;
                    const allocate = Math.min(remainingToAllocate, saleRem);
                    const newPaid = (parseFloat(sale.amount_paid) || 0) + allocate;
                    const newRem = Math.max(0, (parseFloat(sale.net_amount) || 0) - newPaid);
                    const newStatus = newRem <= 0.01 ? 'paid' : 'partial';
                    db.run(
                        `UPDATE sales SET amount_paid = ?, remaining_balance = ?, payment_status = ? WHERE id = ?`,
                        [newPaid, newRem, newStatus, sale.id]
                    );
                    if (sale.invoice_no) settledRefs.push(sale.invoice_no);
                    remainingToAllocate -= allocate;
                }
            } else if (party_type === 'supplier' && unpaidDocs.length > 0) {
                for (const pur of unpaidDocs) {
                    if (remainingToAllocate <= 0.001) break;
                    const purRem = parseFloat(pur.remaining_balance) || 0;
                    const allocate = Math.min(remainingToAllocate, purRem);
                    const newPaid = (parseFloat(pur.amount_paid) || 0) + allocate;
                    const newRem = Math.max(0, (parseFloat(pur.net_amount) || 0) - newPaid);
                    db.run(
                        `UPDATE purchases SET amount_paid = ?, remaining_balance = ? WHERE id = ?`,
                        [newPaid, newRem, pur.id]
                    );
                    if (pur.supplier_invoice_no) settledRefs.push(pur.supplier_invoice_no);
                    remainingToAllocate -= allocate;
                }
            }

            const finalRef = (reference_no && String(reference_no).trim())
                ? String(reference_no).trim()
                : (settledRefs.length > 0 ? settledRefs.join(', ') : '');
            const finalNotes = (notes && String(notes).trim())
                ? String(notes).trim()
                : (party_type === 'customer' && settledRefs.length > 0
                    ? `FIFO Payment received across ${settledRefs.length} sale invoice(s)`
                    : (party_type === 'customer' ? `Payment Received (${cleanMethod})` : `Payment Made (${cleanMethod})`));

            db.run(
                `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, payment_date, notes, created_at)
VALUES(?, ?, ?, ?, ?, ?, ?, 'DEVICE-CASHIER-01', ?, ?, ?)`,
                [paymentUUID, party_type, party_id, payAmount, cleanMethod, finalRef, req.user.id, nowDate, finalNotes, nowTime],
                function (err) {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }
                    const paymentId = this.lastID;

                    if (party_type === 'customer') {
                        db.run(
                            `INSERT INTO customer_ledger(uuid, customer_id, payment_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, 'payment', ?, ?, ?, ?)`,
                            [generateUUID(), party_id, paymentId, payAmount, finalNotes, cleanMethod, nowDate, nowTime]
                        );
                        db.run(`UPDATE customers SET balance = balance - ? WHERE id = ? `, [payAmount, party_id]);

                        if (cleanMethod === 'cash') {
                            db.run(`UPDATE cash_registers SET customer_payments = customer_payments + ? WHERE user_id = ? AND status = 'open'`, [payAmount, req.user.id]);
                        }
                    } else if (party_type === 'supplier') {
                        db.run(
                            `INSERT INTO supplier_ledger(uuid, supplier_id, payment_id, amount, type, description, payment_date, created_at)
VALUES(?, ?, ?, ?, 'payment', ?, ?, ?)`,
                            [generateUUID(), party_id, paymentId, payAmount, finalNotes, nowDate, nowTime]
                        );
                        db.run(`UPDATE suppliers SET balance = balance - ? WHERE id = ? `, [payAmount, party_id]);

                        if (cleanMethod === 'cash') {
                            db.run(`UPDATE cash_registers SET cash_withdrawals = cash_withdrawals + ? WHERE user_id = ? AND status = 'open'`, [payAmount, req.user.id]);
                        }
                    }

                    db.run("COMMIT", (commitErr) => {
                        if (commitErr) return res.status(500).json({ error: commitErr.message });
                        logAudit(req.user.id, req.user.username, 'CREATE_PAYMENT', party_type, party_id, `Amount: ${payAmount} (${cleanMethod})${settledRefs.length > 0 ? ' -> ' + settledRefs.join(', ') : ''}`);
                        syncEngine.enqueueSync('PAYMENT', 'payments', paymentId, req.body);
                        res.json({ success: true, paymentId, settledInvoices: settledRefs });
                    });
                }
            );
        });
    };

    if (party_type === 'customer') {
        db.all(
            `SELECT id, invoice_no, net_amount, amount_paid, remaining_balance FROM sales WHERE customer_id = ? AND remaining_balance > 0 AND status != 'void' ORDER BY created_at ASC, id ASC`,
            [party_id],
            (err, rows) => {
                if (err) return res.status(500).json({ error: err.message });
                runPaymentTx(rows || []);
            }
        );
    } else if (party_type === 'supplier') {
        db.all(
            `SELECT id, supplier_invoice_no, net_amount, amount_paid, remaining_balance FROM purchases WHERE supplier_id = ? AND remaining_balance > 0 ORDER BY created_at ASC, id ASC`,
            [party_id],
            (err, rows) => {
                if (err) return res.status(500).json({ error: err.message });
                runPaymentTx(rows || []);
            }
        );
    } else {
        runPaymentTx([]);
    }
});

app.get('/api/payments', (req, res) => {
    const isPaginated = req.query.page !== undefined || req.query.limit !== undefined || req.query.paginate === 'true';
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const { dateFilter = 'all', startDate, endDate, partyType = 'ALL', paymentMethod = 'ALL', search, partyId } = req.query;

    const dateBounds = getSalesDateBoundaries(dateFilter, startDate, endDate);

    let whereClauses = [];
    let params = [];

    // Date range filter
    if (dateBounds) {
        whereClauses.push("((p.payment_date IS NOT NULL AND p.payment_date >= DATE(?) AND p.payment_date <= DATE(?)) OR (p.payment_date IS NULL AND p.created_at >= ? AND p.created_at <= ?))");
        params.push(dateBounds.start, dateBounds.end, dateBounds.start, dateBounds.end);
    }

    // Party Type (customer / supplier)
    if (partyType && partyType !== 'ALL') {
        whereClauses.push("p.party_type = ?");
        params.push(partyType.toLowerCase());
    }

    // Specific Party ID
    if (partyId && !isNaN(parseInt(partyId))) {
        whereClauses.push("p.party_id = ?");
        params.push(parseInt(partyId));
    }

    // Payment Method filter
    if (paymentMethod && paymentMethod !== 'ALL') {
        whereClauses.push("LOWER(p.payment_method) = ?");
        params.push(paymentMethod.toLowerCase());
    }

    // Search query across reference_no, notes, party name, phone, cashier, and amount
    if (search && search.trim()) {
        const q = `%${search.trim().toLowerCase()}%`;
        whereClauses.push(`(
    LOWER(COALESCE(p.reference_no, '')) LIKE ? OR
            LOWER(COALESCE(p.notes, '')) LIKE ? OR
            LOWER(COALESCE(c.name, sup.name, s.remarks, 'Walk-in Customer')) LIKE ? OR
            LOWER(COALESCE(c.business_name, sup.company_name, 'Direct Cash Sale')) LIKE ? OR
            LOWER(COALESCE(c.phone, sup.phone, '')) LIKE ? OR
            LOWER(COALESCE(u.username, '')) LIKE ? OR
            CAST(p.amount AS TEXT) LIKE ?
        )`);
        params.push(q, q, q, q, q, q, q);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')} ` : '';

    if (!isPaginated) {
        // Backward-compatible unpaginated query for other modules
        const query = `
            SELECT p.*,
    COALESCE(c.name, sup.name, NULLIF(TRIM(REPLACE(s.remarks, 'Walk-in:', '')), ''), 'Walk-in Customer') as party_name,
    COALESCE(c.business_name, sup.company_name, 'Direct Cash Sale') as party_business,
    COALESCE(c.phone, sup.phone, '') as party_phone,
    COALESCE(c.address, sup.address, '') as party_address,
    COALESCE(c.balance, sup.balance, 0) as party_current_balance,
    u.username as cashier_name
            FROM payments p
            LEFT JOIN customers c ON p.party_type = 'customer' AND p.party_id = c.id
            LEFT JOIN suppliers sup ON p.party_type = 'supplier' AND p.party_id = sup.id
            LEFT JOIN sales s ON p.reference_no = s.invoice_no
            LEFT JOIN users u ON p.user_id = u.id
            ${whereSql}
            ORDER BY p.created_at DESC, p.id DESC
            LIMIT 1000
    `;
        return db.all(query, params, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows);
        });
    }

    // Paginated flow:
    // 1. Single aggregate summary query for fast KPI cards and total count
    const summaryQuery = `
SELECT
COUNT(*) as total_count,
    COALESCE(SUM(p.amount), 0) as total_amount,
    COALESCE(SUM(CASE WHEN p.party_type = 'customer' THEN p.amount ELSE 0 END), 0) as customer_amount,
    COALESCE(SUM(CASE WHEN p.party_type = 'supplier' THEN p.amount ELSE 0 END), 0) as supplier_amount,
    COALESCE(SUM(CASE WHEN p.party_type = 'customer' THEN 1 ELSE 0 END), 0) as customer_count,
    COALESCE(SUM(CASE WHEN p.party_type = 'supplier' THEN 1 ELSE 0 END), 0) as supplier_count,
    COALESCE(SUM(CASE WHEN LOWER(p.payment_method) = 'cash' THEN p.amount ELSE 0 END), 0) as cash_amount,
    COALESCE(SUM(CASE WHEN LOWER(p.payment_method) = 'bank' THEN p.amount ELSE 0 END), 0) as bank_amount,
    COALESCE(SUM(CASE WHEN LOWER(p.payment_method) IN('easypaisa', 'jazzcash') THEN p.amount ELSE 0 END), 0) as online_amount,
    COALESCE(SUM(CASE WHEN LOWER(p.payment_method) = 'cheque' THEN p.amount ELSE 0 END), 0) as cheque_amount
        FROM payments p
        LEFT JOIN customers c ON p.party_type = 'customer' AND p.party_id = c.id
        LEFT JOIN suppliers sup ON p.party_type = 'supplier' AND p.party_id = sup.id
        LEFT JOIN sales s ON p.reference_no = s.invoice_no
        LEFT JOIN users u ON p.user_id = u.id
        ${whereSql}
`;

    db.get(summaryQuery, params, (err, summaryRow) => {
        if (err) return res.status(500).json({ error: err.message });

        const total = summaryRow ? (summaryRow.total_count || 0) : 0;
        const totalPages = Math.max(1, Math.ceil(total / limit));

        if (total === 0) {
            return res.json({
                data: [],
                pagination: {
                    total: 0,
                    page,
                    limit,
                    totalPages: 1
                },
                summary: {
                    totalAmount: 0,
                    customerAmount: 0,
                    supplierAmount: 0,
                    netCashFlow: 0,
                    customerCount: 0,
                    supplierCount: 0,
                    cashAmount: 0,
                    bankAmount: 0,
                    onlineAmount: 0,
                    chequeAmount: 0,
                    totalCount: 0
                }
            });
        }

        // 2. Fetch only the current page of rows
        const paginatedQuery = `
            SELECT p.*,
    COALESCE(c.name, sup.name, NULLIF(TRIM(REPLACE(s.remarks, 'Walk-in:', '')), ''), 'Walk-in Customer') as party_name,
    COALESCE(c.business_name, sup.company_name, 'Direct Cash Sale') as party_business,
    COALESCE(c.phone, sup.phone, '') as party_phone,
    COALESCE(c.address, sup.address, '') as party_address,
    COALESCE(c.balance, sup.balance, 0) as party_current_balance,
    u.username as cashier_name
            FROM payments p
            LEFT JOIN customers c ON p.party_type = 'customer' AND p.party_id = c.id
            LEFT JOIN suppliers sup ON p.party_type = 'supplier' AND p.party_id = sup.id
            LEFT JOIN sales s ON p.reference_no = s.invoice_no
            LEFT JOIN users u ON p.user_id = u.id
            ${whereSql}
            ORDER BY p.created_at DESC, p.id DESC
LIMIT ? OFFSET ?
    `;

        db.all(paginatedQuery, [...params, limit, offset], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });

            const customerAmt = Number(summaryRow?.customer_amount || 0);
            const supplierAmt = Number(summaryRow?.supplier_amount || 0);

            res.json({
                data: rows || [],
                pagination: {
                    total,
                    page,
                    limit,
                    totalPages
                },
                summary: {
                    totalAmount: Number(summaryRow?.total_amount || 0),
                    customerAmount: customerAmt,
                    supplierAmount: supplierAmt,
                    netCashFlow: customerAmt - supplierAmt,
                    customerCount: Number(summaryRow?.customer_count || 0),
                    supplierCount: Number(summaryRow?.supplier_count || 0),
                    cashAmount: Number(summaryRow?.cash_amount || 0),
                    bankAmount: Number(summaryRow?.bank_amount || 0),
                    onlineAmount: Number(summaryRow?.online_amount || 0),
                    chequeAmount: Number(summaryRow?.cheque_amount || 0),
                    totalCount: total
                }
            });
        });
    });
});

app.get('/api/payments/:id', (req, res) => {
    const query = `
        SELECT p.*,
    COALESCE(c.name, sup.name, '') as party_name,
    COALESCE(c.business_name, sup.company_name, '') as party_business,
    COALESCE(c.phone, sup.phone, '') as party_phone,
    COALESCE(c.address, sup.address, '') as party_address,
    COALESCE(c.balance, sup.balance, 0) as party_current_balance,
    u.username as cashier_name
        FROM payments p
        LEFT JOIN customers c ON p.party_type = 'customer' AND p.party_id = c.id
        LEFT JOIN suppliers sup ON p.party_type = 'supplier' AND p.party_id = sup.id
        LEFT JOIN users u ON p.user_id = u.id
        WHERE p.id = ? OR p.uuid = ?
    LIMIT 1
    `;
    db.get(query, [req.params.id, req.params.id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: 'Payment voucher not found' });
        res.json(row);
    });
});

// Admin-only: Edit Payment Voucher (syncs customer/supplier balance, ledger, and linked invoice)
app.put('/api/payments/:id', authenticateToken, requireAdmin, (req, res) => {
    const paymentId = req.params.id;
    const { amount, payment_method, payment_date, reference_no, notes } = req.body;
    const newAmount = parseFloat(amount);
    if (isNaN(newAmount) || newAmount <= 0) {
        return res.status(400).json({ error: 'Valid positive payment amount is required' });
    }

    db.get("SELECT * FROM payments WHERE id = ? OR uuid = ?", [paymentId, paymentId], (err, oldPay) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldPay) return res.status(404).json({ error: 'Payment voucher not found' });

        const actualId = oldPay.id;
        const oldAmount = parseFloat(oldPay.amount) || 0;
        const delta = newAmount - oldAmount;
        const newMethod = (payment_method || oldPay.payment_method || 'cash').trim();
        const newDate = (payment_date && String(payment_date).trim()) ? String(payment_date).trim() : (oldPay.payment_date || getLocalDate());
        const newRef = reference_no !== undefined ? String(reference_no).trim() : (oldPay.reference_no || '');
        const newNotes = notes !== undefined ? String(notes).trim() : (oldPay.notes || '');

        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            db.run(
                `UPDATE payments SET amount = ?, payment_method = ?, payment_date = ?, reference_no = ?, notes = ? WHERE id = ?`,
                [newAmount, newMethod, newDate, newRef, newNotes, actualId],
                (upErr) => {
                    if (upErr) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: upErr.message });
                    }

                    const finishCommit = () => {
                        db.run("COMMIT", (cErr) => {
                            if (cErr) return res.status(500).json({ error: cErr.message });
                            logAudit(req.user?.id || 1, req.user?.username || 'admin', 'EDIT_PAYMENT', 'payments', actualId, `Admin edited ${oldPay.party_type} payment #${actualId}: Rs. ${oldAmount} -> Rs. ${newAmount}`);
                            res.json({ success: true, message: 'Payment updated successfully', id: actualId });
                        });
                    };

                    if (oldPay.party_type === 'customer' && oldPay.party_id) {
                        if (delta !== 0) {
                            db.run("UPDATE customers SET balance = balance - ? WHERE id = ?", [delta, oldPay.party_id]);
                        }
                        db.run(
                            `UPDATE customer_ledger SET amount = ?, payment_method = ?, payment_date = ? WHERE payment_id = ?`,
                            [newAmount, newMethod, newDate, actualId]
                        );

                        // If single invoice linked in reference_no, sync its paid/remaining balance
                        const refTokens = String(oldPay.reference_no || newRef || '').match(/INV-[A-Za-z0-9_-]+/gi) || [];
                        if (delta !== 0 && refTokens.length === 1) {
                            db.get("SELECT id, net_amount, amount_paid FROM sales WHERE invoice_no = ? LIMIT 1", [refTokens[0]], (sErr, saleRow) => {
                                if (!sErr && saleRow) {
                                    const net = parseFloat(saleRow.net_amount) || 0;
                                    const updatedPaid = Math.max(0, Math.min(net, (parseFloat(saleRow.amount_paid) || 0) + delta));
                                    const updatedRem = Math.max(0, net - updatedPaid);
                                    const updatedStatus = updatedPaid >= net ? 'paid' : (updatedPaid > 0 ? 'partial' : 'unpaid');
                                    db.run(
                                        "UPDATE sales SET amount_paid = ?, remaining_balance = ?, payment_status = ? WHERE id = ?",
                                        [updatedPaid, updatedRem, updatedStatus, saleRow.id],
                                        () => finishCommit()
                                    );
                                } else {
                                    finishCommit();
                                }
                            });
                        } else {
                            finishCommit();
                        }
                    } else if (oldPay.party_type === 'supplier' && oldPay.party_id) {
                        if (delta !== 0) {
                            db.run("UPDATE suppliers SET balance = balance - ? WHERE id = ?", [delta, oldPay.party_id]);
                        }
                        db.run(
                            `UPDATE supplier_ledger SET amount = ?, payment_method = ?, payment_date = ? WHERE payment_id = ?`,
                            [newAmount, newMethod, newDate, actualId]
                        );
                        finishCommit();
                    } else {
                        finishCommit();
                    }
                }
            );
        });
    });
});

// Admin-only: Delete Payment Voucher (reverses customer/supplier balance, ledger, and linked invoice paid amounts)
app.delete('/api/payments/:id', authenticateToken, requireAdmin, (req, res) => {
    const paymentId = req.params.id;
    db.get("SELECT * FROM payments WHERE id = ? OR uuid = ?", [paymentId, paymentId], (err, pay) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!pay) return res.status(404).json({ error: 'Payment voucher not found' });

        const actualId = pay.id;
        const payAmount = parseFloat(pay.amount) || 0;

        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            const finalizeDelete = () => {
                db.run("DELETE FROM payments WHERE id = ?", [actualId], (delErr) => {
                    if (delErr) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: delErr.message });
                    }
                    db.run("COMMIT", (cErr) => {
                        if (cErr) return res.status(500).json({ error: cErr.message });
                        logAudit(req.user?.id || 1, req.user?.username || 'admin', 'DELETE_PAYMENT', 'payments', actualId, `Admin deleted ${pay.party_type} payment #${actualId} (Rs. ${payAmount})`);
                        res.json({ success: true, message: 'Payment deleted and balances reversed successfully' });
                    });
                });
            };

            if (pay.party_type === 'customer' && pay.party_id) {
                db.run("UPDATE customers SET balance = balance + ? WHERE id = ?", [payAmount, pay.party_id]);
                db.run("DELETE FROM customer_ledger WHERE payment_id = ?", [actualId]);

                // Reverse paid amount on linked sale invoice(s) (exact invoice match first, else LIFO on customer's paid/partial sales)
                const refTokens = String(pay.reference_no || '').match(/INV-[A-Za-z0-9_-]+/gi) || [];
                const saleQuery = refTokens.length > 0
                    ? `SELECT id, net_amount, amount_paid, initial_amount_paid FROM sales WHERE invoice_no IN (${refTokens.map(() => '?').join(',')}) AND amount_paid > 0 ORDER BY id DESC`
                    : `SELECT id, net_amount, amount_paid, initial_amount_paid FROM sales WHERE customer_id = ? AND amount_paid > 0 ORDER BY created_at DESC, id DESC`;
                const saleParams = refTokens.length > 0 ? refTokens : [pay.party_id];

                db.all(saleQuery, saleParams, (sErr, saleRows) => {
                    if (!sErr && Array.isArray(saleRows) && saleRows.length > 0) {
                        let remainingToReverse = payAmount;
                        for (const sRow of saleRows) {
                            if (remainingToReverse <= 0.001) break;
                            const curPaid = parseFloat(sRow.amount_paid) || 0;
                            const net = parseFloat(sRow.net_amount) || 0;
                            const deduct = Math.min(curPaid, remainingToReverse);
                            const newPaid = Math.max(0, curPaid - deduct);
                            const newRem = Math.max(0, net - newPaid);
                            const newStatus = newPaid >= net ? 'paid' : (newPaid > 0 ? 'partial' : 'unpaid');
                            const curInit = sRow.initial_amount_paid !== null && sRow.initial_amount_paid !== undefined ? parseFloat(sRow.initial_amount_paid) : curPaid;
                            const newInit = Math.min(curInit, newPaid);
                            db.run(
                                "UPDATE sales SET amount_paid = ?, initial_amount_paid = ?, remaining_balance = ?, payment_status = ? WHERE id = ?",
                                [newPaid, newInit, newRem, newStatus, sRow.id]
                            );
                            remainingToReverse -= deduct;
                        }
                    }
                    finalizeDelete();
                });
            } else if (pay.party_type === 'customer' && (!pay.party_id || Number(pay.party_id) === 0)) {
                // Walk-in customer payment deletion: MUST create or link a real customer account so the reversed due appears in Customers & Ledger
                const reqBody = req.body || {};
                const linkCustomerId = reqBody.customer_id ? parseInt(reqBody.customer_id, 10) : null;
                const newCust = reqBody.new_customer || null;

                if (!linkCustomerId && (!newCust || !String(newCust.name || '').trim())) {
                    db.run("ROLLBACK");
                    return res.status(400).json({
                        error: 'CUSTOMER_LEDGER_REQUIRED',
                        message: 'Customer details are required to create a ledger account before deleting a walk-in payment.'
                    });
                }

                const attachAndReverseWalkin = (resolvedCustId) => {
                    const refTokens = String(pay.reference_no || '').match(/INV-[A-Za-z0-9_-]+/gi) || [];
                    const nowTime = getLocalNow();
                    const nowDate = pay.payment_date || getLocalDate();

                    const finishWalkinLedger = (linkedSale) => {
                        if (linkedSale) {
                            const curPaid = parseFloat(linkedSale.amount_paid) || 0;
                            const net = parseFloat(linkedSale.net_amount) || 0;
                            const deduct = Math.min(curPaid, payAmount);
                            const newPaid = Math.max(0, curPaid - deduct);
                            const newRem = Math.max(0, net - newPaid);
                            const newStatus = newPaid >= net ? 'paid' : (newPaid > 0 ? 'partial' : 'unpaid');
                            const curInit = linkedSale.initial_amount_paid !== null && linkedSale.initial_amount_paid !== undefined ? parseFloat(linkedSale.initial_amount_paid) : curPaid;
                            const newInit = Math.min(curInit, newPaid);

                            db.run(
                                "UPDATE sales SET customer_id = ?, amount_paid = ?, initial_amount_paid = ?, remaining_balance = ?, payment_status = ? WHERE id = ?",
                                [resolvedCustId, newPaid, newInit, newRem, newStatus, linkedSale.id]
                            );
                            db.run(
                                `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, payment_date, created_at)
                                 VALUES(?, ?, ?, ?, 'charge', ?, ?, ?, ?)`,
                                [generateUUID(), resolvedCustId, linkedSale.id, net, `Invoice ${linkedSale.invoice_no}`, linkedSale.payment_method || pay.payment_method || 'cash', nowDate, linkedSale.created_at || nowTime]
                            );
                            if (newPaid > 0) {
                                db.run(
                                    `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, payment_date, created_at)
                                     VALUES(?, ?, ?, ?, 'payment', ?, ?, ?, ?)`,
                                    [generateUUID(), resolvedCustId, linkedSale.id, newPaid, `Payment for Invoice ${linkedSale.invoice_no}`, pay.payment_method || 'cash', nowDate, linkedSale.created_at || nowTime]
                                );
                            }
                            db.run("UPDATE customers SET balance = balance + ? WHERE id = ?", [newRem, resolvedCustId]);
                        } else {
                            db.run(
                                `INSERT INTO customer_ledger(uuid, customer_id, sale_id, amount, type, description, payment_method, payment_date, created_at)
                                 VALUES(?, ?, NULL, ?, 'charge', ?, ?, ?, ?)`,
                                [generateUUID(), resolvedCustId, payAmount, `Reversed Walk-in Payment #${actualId}`, pay.payment_method || 'cash', nowDate, nowTime]
                            );
                            db.run("UPDATE customers SET balance = balance + ? WHERE id = ?", [payAmount, resolvedCustId]);
                        }
                        finalizeDelete();
                    };

                    if (refTokens.length > 0) {
                        db.get("SELECT * FROM sales WHERE invoice_no = ? LIMIT 1", [refTokens[0]], (sErr, saleRow) => {
                            finishWalkinLedger(!sErr ? saleRow : null);
                        });
                    } else {
                        finishWalkinLedger(null);
                    }
                };

                if (linkCustomerId) {
                    attachAndReverseWalkin(linkCustomerId);
                } else {
                    const cName = String(newCust.name || '').trim();
                    const cBiz = String(newCust.business_name || cName).trim();
                    const cPhone = String(newCust.phone || '').trim();
                    const cAddr = String(newCust.address || 'Timergara').trim();
                    db.run(
                        `INSERT INTO customers (uuid, name, business_name, phone, mobile, address, credit_limit, opening_balance, balance, is_deleted)
                         VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0)`,
                        [generateUUID(), cName, cBiz, cPhone, cPhone, cAddr],
                        function (cErr) {
                            if (cErr) {
                                db.run("ROLLBACK");
                                return res.status(500).json({ error: 'Failed to create customer account: ' + cErr.message });
                            }
                            attachAndReverseWalkin(this.lastID);
                        }
                    );
                }
            } else if (pay.party_type === 'supplier' && pay.party_id) {
                db.run("UPDATE suppliers SET balance = balance + ? WHERE id = ?", [payAmount, pay.party_id]);
                db.run("DELETE FROM supplier_ledger WHERE payment_id = ?", [actualId]);
                finalizeDelete();
            } else {
                finalizeDelete();
            }
        });
    });
});

app.get('/api/expenses', (req, res) => {
    const { startDate, endDate, category, payment_method, search, paginate, page, limit } = req.query;
    const isPaginated = paginate === 'true' || page !== undefined;

    const where = [];
    const params = [];

    if (startDate && endDate) {
        where.push(`COALESCE(expense_date, DATE(created_at)) >= ? AND COALESCE(expense_date, DATE(created_at)) <= ?`);
        params.push(startDate, endDate);
    } else if (startDate) {
        where.push(`COALESCE(expense_date, DATE(created_at)) >= ?`);
        params.push(startDate);
    } else if (endDate) {
        where.push(`COALESCE(expense_date, DATE(created_at)) <= ?`);
        params.push(endDate);
    }

    if (category && category !== 'all') {
        where.push(`category = ?`);
        params.push(category);
    }
    if (payment_method && payment_method !== 'all') {
        where.push(`LOWER(COALESCE(payment_method, 'cash')) = ?`);
        params.push(String(payment_method).toLowerCase());
    }
    if (search && String(search).trim()) {
        const like = `%${String(search).trim()}%`;
        where.push(`(description LIKE ? OR category LIKE ?)`);
        params.push(like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    if (!isPaginated) {
        const lim = Math.min(Math.max(parseInt(limit, 10) || 500, 1), 2000);
        db.all(
            `SELECT * FROM expenses ${whereSql} ORDER BY COALESCE(expense_date, DATE(created_at)) DESC, id DESC LIMIT ?`,
            [...params, lim],
            (err, rows) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json(rows || []);
            }
        );
        return;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const pageLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 25));
    const offset = (pageNum - 1) * pageLimit;

    db.get(
        `SELECT COUNT(*) as total_count,
                COALESCE(SUM(amount), 0) as total_amount,
                COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, 'cash')) = 'cash' THEN amount ELSE 0 END), 0) as cash_amount,
                COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, 'cash')) != 'cash' THEN amount ELSE 0 END), 0) as digital_amount
         FROM expenses ${whereSql}`,
        params,
        (sumErr, summaryRow) => {
            if (sumErr) return res.status(500).json({ error: sumErr.message });

            db.get(
                `SELECT category, COALESCE(SUM(amount), 0) as cat_total
                 FROM expenses ${whereSql}
                 GROUP BY category
                 ORDER BY cat_total DESC
                 LIMIT 1`,
                params,
                (topErr, topCatRow) => {
                    db.all(
                        `SELECT e.*, u.username as recorded_by
                         FROM expenses e
                         LEFT JOIN users u ON e.user_id = u.id
                         ${whereSql.replace(/\b(expense_date|created_at|category|payment_method|description)\b/g, 'e.$1')}
                         ORDER BY COALESCE(e.expense_date, DATE(e.created_at)) DESC, e.id DESC
                         LIMIT ? OFFSET ?`,
                        [...params, pageLimit, offset],
                        (rowsErr, rows) => {
                            if (rowsErr) return res.status(500).json({ error: rowsErr.message });
                            const total = Number(summaryRow?.total_count || 0);
                            res.json({
                                items: rows || [],
                                total,
                                page: pageNum,
                                limit: pageLimit,
                                totalPages: Math.max(1, Math.ceil(total / pageLimit)),
                                summary: {
                                    total_count: total,
                                    total_amount: Math.round((Number(summaryRow?.total_amount) || 0) * 100) / 100,
                                    cash_amount: Math.round((Number(summaryRow?.cash_amount) || 0) * 100) / 100,
                                    digital_amount: Math.round((Number(summaryRow?.digital_amount) || 0) * 100) / 100,
                                    top_category: topCatRow?.category || 'None',
                                    top_category_amount: Math.round((Number(topCatRow?.cat_total) || 0) * 100) / 100
                                }
                            });
                        }
                    );
                }
            );
        }
    );
});

app.post('/api/expenses', authenticateToken, (req, res) => {
    const { category, amount, description, payment_method, expense_date } = req.body;
    const amtNum = parseFloat(amount);
    if (!(amtNum > 0) || !description) return res.status(400).json({ error: 'Valid positive amount and description required' });

    const cleanMethod = String(payment_method || 'cash').toLowerCase();
    const expDate = expense_date || getLocalDate();
    const nowTime = getLocalNow();

    db.run(
        `INSERT INTO expenses(uuid, category, amount, description, payment_method, expense_date, user_id, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        [generateUUID(), category || 'Other', amtNum, String(description).trim(), cleanMethod, expDate, req.user.id, nowTime],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            if (cleanMethod === 'cash') {
                db.run(`UPDATE cash_registers SET expenses = expenses + ? WHERE user_id = ? AND status = 'open'`, [amtNum, req.user.id]);
            }
            logAudit(req.user.id, req.user.username, 'CREATE_EXPENSE', 'expenses', this.lastID, `${category || 'Other'}: Rs. ${amtNum} (${cleanMethod})`);
            res.json({ success: true, id: this.lastID });
        }
    );
});

app.put('/api/expenses/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { category, amount, description, payment_method, expense_date } = req.body;
    const amtNum = parseFloat(amount);
    if (!(amtNum > 0) || !description) return res.status(400).json({ error: 'Valid positive amount and description required' });

    db.get(`SELECT * FROM expenses WHERE id = ?`, [id], (err, oldExp) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldExp) return res.status(404).json({ error: 'Expense not found' });

        const cleanMethod = String(payment_method || oldExp.payment_method || 'cash').toLowerCase();
        const expDate = expense_date || oldExp.expense_date || getLocalDate();

        db.run(
            `UPDATE expenses SET category = ?, amount = ?, description = ?, payment_method = ?, expense_date = ? WHERE id = ?`,
            [category || oldExp.category || 'Other', amtNum, String(description).trim(), cleanMethod, expDate, id],
            function (updErr) {
                if (updErr) return res.status(500).json({ error: updErr.message });
                logAudit(req.user.id, req.user.username, 'EDIT_EXPENSE', 'expenses', id, `Old Rs. ${oldExp.amount} -> New Rs. ${amtNum} (${category || oldExp.category})`);
                res.json({ success: true, id: Number(id) });
            }
        );
    });
});

app.delete('/api/expenses/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    db.get(`SELECT * FROM expenses WHERE id = ?`, [id], (err, oldExp) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldExp) return res.status(404).json({ error: 'Expense not found' });

        db.run(`DELETE FROM expenses WHERE id = ?`, [id], function (delErr) {
            if (delErr) return res.status(500).json({ error: delErr.message });
            logAudit(req.user.id, req.user.username, 'DELETE_EXPENSE', 'expenses', id, `Deleted ${oldExp.category}: Rs. ${oldExp.amount}`);
            res.json({ success: true });
        });
    });
});

// ─── CASH REGISTER SHIFTS ───────────────────────────────────────────────────
app.get('/api/cash-register/current', authenticateToken, (req, res) => {
    db.get("SELECT * FROM cash_registers WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1", [req.user.id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(row || null);
    });
});

app.post('/api/cash-register/open', authenticateToken, (req, res) => {
    const { opening_cash } = req.body;
    db.get("SELECT id FROM cash_registers WHERE user_id = ? AND status = 'open'", [req.user.id], (err, existing) => {
        if (existing) return res.status(400).json({ error: 'Shift already open' });

        db.run(
            `INSERT INTO cash_registers(uuid, user_id, device_id, opening_cash, status) VALUES(?, ?, 'DEVICE-CASHIER-01', ?, 'open')`,
            [generateUUID(), req.user.id, opening_cash || 0],
            function (err) {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ success: true, registerId: this.lastID });
            }
        );
    });
});

app.post('/api/cash-register/close', authenticateToken, (req, res) => {
    const { actual_cash } = req.body;
    db.get("SELECT * FROM cash_registers WHERE user_id = ? AND status = 'open'", [req.user.id], (err, reg) => {
        if (err || !reg) return res.status(404).json({ error: 'No open cash register shift found' });

        const expectedCash = (reg.opening_cash || 0) + (reg.cash_sales || 0) + (reg.customer_payments || 0) - (reg.expenses || 0) - (reg.cash_refunds || 0) - (reg.cash_withdrawals || 0);
        const diff = (actual_cash || 0) - expectedCash;

        db.run(
            `UPDATE cash_registers 
             SET closing_cash = ?, expected_cash = ?, actual_cash = ?, difference = ?, status = 'closed', closed_at = CURRENT_TIMESTAMP 
             WHERE id = ? `,
            [actual_cash || 0, expectedCash, actual_cash || 0, diff, reg.id],
            function (err) {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ success: true, expectedCash, actualCash: actual_cash, difference: diff });
            }
        );
    });
});

// ─── ADMIN DASHBOARD & REPORTS ───────────────────────────────────────────────
app.get('/api/reports/dashboard', authenticateToken, (req, res) => {
    const today = getLocalDate();

    const dashboardQuery = `
        SELECT
    (SELECT IFNULL(SUM(net_amount), 0) FROM sales WHERE DATE(created_at) = ? AND status = 'completed') as todaySales,
    (SELECT IFNULL(SUM(net_amount), 0) FROM purchases WHERE DATE(created_at) = ?) as todayPurchases,
        (SELECT IFNULL(SUM(amount), 0) FROM expenses WHERE DATE(expense_date) = ?) as todayExpenses,
            (SELECT IFNULL(SUM(amount), 0) FROM payments WHERE DATE(payment_date) = ?) as todayPayments,
                (SELECT IFNULL(SUM(balance), 0) FROM customers WHERE is_deleted = 0 AND balance > 0) as totalReceivables,
                    (SELECT IFNULL(SUM(balance), 0) FROM suppliers WHERE is_deleted = 0 AND balance > 0) as totalPayables,
                        (SELECT COUNT(*) FROM product_variants WHERE current_stock <= minimum_stock AND is_deleted = 0) as lowStockCount
    `;

    db.get(dashboardQuery, [today, today, today, today], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        const d = row || {};
        const todaySales = d.todaySales || 0;
        const todayPurchases = d.todayPurchases || 0;
        const todayExpenses = d.todayExpenses || 0;
        const todayPayments = d.todayPayments || 0;
        const totalReceivables = d.totalReceivables || 0;
        const totalPayables = d.totalPayables || 0;
        const lowStockCount = d.lowStockCount || 0;

        res.json({
            todaySales,
            todayPurchases,
            todayExpenses,
            todayPayments,
            totalReceivables,
            totalPayables,
            lowStockCount,
            estProfit: todaySales - (todaySales * 0.85) - todayExpenses // Approx 15% margin - expenses
        });
    });
});

// ─── COMPREHENSIVE FINANCIAL SUMMARY (GROSS REVENUE FORMULA) ────────────────
app.get('/api/reports/financial-summary', (req, res) => {
    const { startDate, endDate } = req.query;

    const hasDates = !!(startDate && endDate);
    const saleDateClause = hasDates ? `AND DATE(s.created_at) >= ? AND DATE(s.created_at) <= ? ` : '';
    const payDateClause = hasDates ? `AND((p.payment_date IS NOT NULL AND DATE(p.payment_date) >= ? AND DATE(p.payment_date) <= ?) OR(p.payment_date IS NULL AND DATE(p.created_at) >= ? AND DATE(p.created_at) <= ?) )` : '';
    const expDateClause = hasDates ? `AND((e.expense_date IS NOT NULL AND DATE(e.expense_date) >= ? AND DATE(e.expense_date) <= ?) OR(e.expense_date IS NULL AND DATE(e.created_at) >= ? AND DATE(e.created_at) <= ?) )` : '';

    // Recovered Dues (Wasooli) are ONLY payments recovered from previous bills (created before startDate) or FIFO/on-account debt recovery.
    // Exclude only the initial checkout payment already counted in initial_amount_paid (so same-day later FIFO/Wasooli recoveries ARE counted)
    const recExcludeClause = `AND NOT(
                            s.id IS NOT NULL
        AND COALESCE(s.initial_amount_paid, 0) > 0
        AND(p.notes IS NULL OR(p.notes NOT LIKE '%FIFO%' AND p.notes NOT LIKE '%Wasooli%' AND p.notes NOT LIKE '%recovery%'))
        AND p.id = (SELECT MIN(p2.id) FROM payments p2 WHERE p2.reference_no = s.invoice_no)
        AND DATE(s.created_at) = DATE(COALESCE(p.payment_date, p.created_at))
    )`;

    const pendingDueExpr = `MAX(0, s.net_amount - COALESCE(s.initial_amount_paid, s.amount_paid))`;

    const saleParams = hasDates ? [startDate, endDate] : [];
    const payParams = hasDates ? [startDate, endDate, startDate, endDate] : [];
    const recParams = hasDates ? [...payParams] : [];
    const expParams = hasDates ? [startDate, endDate, startDate, endDate] : [];

    const qSales = `
SELECT
COUNT(s.id) as sale_count,
    IFNULL(SUM(s.gross_amount), 0) as total_gross_sale,
    IFNULL(SUM(COALESCE(s.discount, 0) + COALESCE(s.special_discount, 0)), 0) as total_discount,
    IFNULL(SUM(COALESCE(s.additional_charges, 0)), 0) as total_additional_charges,
    IFNULL(SUM(s.net_amount), 0) as total_net_sale,
    IFNULL(SUM(COALESCE(s.initial_amount_paid, s.amount_paid)), 0) as sales_cash_paid,
    IFNULL(SUM(s.net_amount - COALESCE(s.initial_amount_paid, s.amount_paid)), 0) as new_dues_added,
    IFNULL(SUM(
        COALESCE((
            SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                    FROM sale_items si
                    LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                    WHERE si.sale_id = s.id
    ), 0)
            ), 0) as total_cogs,
    IFNULL(SUM(
        (COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
            SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                    FROM sale_items si
                    LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                    WHERE si.sale_id = s.id
    ), 0)
            ), 0) as total_profit,
    IFNULL(SUM(
        CASE 
                    WHEN s.net_amount > 0 AND(${pendingDueExpr}) > 0 THEN
        ((COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
            SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                            FROM sale_items si
                            LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                            WHERE si.sale_id = s.id
        ), 0)) * (MIN(s.net_amount, ${pendingDueExpr}) / s.net_amount)
                    ELSE 0
END
            ), 0) as pending_profit
        FROM sales s 
        WHERE s.status = 'completed' ${saleDateClause}
`;

    const qRecoveredDues = `
SELECT
IFNULL(SUM(p.amount), 0) as recovered_dues,
    IFNULL(SUM(
        p.amount * (
            CASE 
                        --1. Exact match on sale invoice
                        WHEN s.id IS NOT NULL AND s.net_amount > 0 THEN
                            MAX(0.0, ((COALESCE(s.net_amount, 0) - COALESCE(s.additional_charges, 0)) - COALESCE((
                SELECT SUM(si.quantity * COALESCE(pp.purchase_price, (SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = si.variant_id AND pp2.is_default = 1 LIMIT 1), 0))
                                FROM sale_items si
                                LEFT JOIN product_packagings pp ON pp.variant_id = si.variant_id AND pp.packaging_type_id = si.packaging_type_id
                                WHERE si.sale_id = s.id
            ), 0)) * 1.0 / s.net_amount)

--2. Customer average margin if no invoice match
                        ELSE COALESCE(
    (
        SELECT(SUM(COALESCE(cs.net_amount, 0) - COALESCE(cs.additional_charges, 0)) - SUM(COALESCE((
            SELECT SUM(csi.quantity * COALESCE(cpp.purchase_price, (SELECT cpp2.purchase_price FROM product_packagings cpp2 WHERE cpp2.variant_id = csi.variant_id AND cpp2.is_default = 1 LIMIT 1), 0))
                                    FROM sale_items csi
                                    LEFT JOIN product_packagings cpp ON cpp.variant_id = csi.variant_id AND cpp.packaging_type_id = csi.packaging_type_id
                                    WHERE csi.sale_id = cs.id
        ), 0))) * 1.0 / NULLIF(SUM(cs.net_amount), 0)
                                FROM sales cs 
                                WHERE cs.customer_id = p.party_id AND cs.status = 'completed' AND cs.net_amount > 0
                            ),
--3. Store - wide historical average margin
    (
        SELECT(SUM(COALESCE(asale.net_amount, 0) - COALESCE(asale.additional_charges, 0)) - SUM(COALESCE((
            SELECT SUM(asi.quantity * COALESCE(app.purchase_price, (SELECT app2.purchase_price FROM product_packagings app2 WHERE app2.variant_id = asi.variant_id AND app2.is_default = 1 LIMIT 1), 0))
                                    FROM sale_items asi
                                    LEFT JOIN product_packagings app ON app.variant_id = asi.variant_id AND app.packaging_type_id = asi.packaging_type_id
                                    WHERE asi.sale_id = asale.id
        ), 0))) * 1.0 / NULLIF(SUM(asale.net_amount), 0)
                                FROM sales asale 
                                WHERE asale.status = 'completed' AND asale.net_amount > 0
                            ),
0.15
                        )
END
                )
            ), 0) as recovered_dues_profit
        FROM payments p
        LEFT JOIN sales s ON p.reference_no = s.invoice_no
        WHERE p.party_type = 'customer' 
          AND p.amount > 0
AND(p.notes IS NULL OR(p.notes NOT LIKE '%Refund%' AND p.notes NOT LIKE '%return%'))
AND(p.reference_no IS NULL OR(p.reference_no NOT LIKE 'SALE-%' AND p.reference_no NOT LIKE 'RET-%'))
          ${payDateClause}
          ${recExcludeClause}
`;

    const qExpenses = `
        SELECT IFNULL(SUM(e.amount), 0) as total_expenses
        FROM expenses e
        WHERE 1 = 1 ${expDateClause}
`;

    const qStockPaid = `
        SELECT IFNULL(SUM(p.amount), 0) as stock_paid
        FROM payments p
        WHERE p.party_type = 'supplier' AND p.amount > 0 ${payDateClause}
`;

    const returnDateClause = hasDates ? `AND DATE(sr.created_at) >= ? AND DATE(sr.created_at) <= ? ` : '';
    const qReturns = `
        SELECT
COUNT(sr.id) as return_count,
    IFNULL(SUM(sr.total_refund), 0) as total_returns,
    IFNULL(SUM(CASE WHEN sr.refund_method = 'cash' THEN sr.total_refund ELSE 0 END), 0) as cash_refunds,
    IFNULL(SUM(CASE WHEN sr.refund_method = 'credit' OR sr.refund_method IS NULL THEN sr.total_refund ELSE 0 END), 0) as credit_returns,
    IFNULL(SUM((
        SELECT SUM(sri.quantity * (sri.refund_price - COALESCE(pp.purchase_price, (
            SELECT pp2.purchase_price FROM product_packagings pp2 WHERE pp2.variant_id = sri.variant_id AND pp2.is_default = 1 LIMIT 1
        ), 0)))
                FROM sale_return_items sri
                LEFT JOIN product_packagings pp ON pp.variant_id = sri.variant_id AND pp.packaging_type_id = sri.packaging_type_id
                WHERE sri.sale_return_id = sr.id
    )), 0) as returned_profit
        FROM sale_returns sr
WHERE(sr.status IS NULL OR sr.status != 'void') ${returnDateClause}
`;
    const retParams = hasDates ? [startDate, endDate] : [];

    db.get(qSales, saleParams, (err, salesRow) => {
        if (err) return res.status(500).json({ error: err.message });

        db.get(qRecoveredDues, recParams, (err, recRow) => {
            if (err) return res.status(500).json({ error: err.message });

            db.get(qExpenses, expParams, (err, expRow) => {
                if (err) return res.status(500).json({ error: err.message });

                db.get(qStockPaid, payParams, (err, supPayRow) => {
                    if (err) return res.status(500).json({ error: err.message });

                    db.get(qReturns, retParams, (err, refRow) => {
                        const totalSale = salesRow ? (Number(salesRow.total_gross_sale) || (Number(salesRow.total_net_sale) + Number(salesRow.total_discount))) : 0;
                        const netSale = salesRow ? Number(salesRow.total_net_sale) : 0;
                        const discount = salesRow ? Number(salesRow.total_discount) : 0;
                        const additionalCharges = salesRow ? Number(salesRow.total_additional_charges) : 0;
                        const grossNewDuesAdded = salesRow ? Number(salesRow.new_dues_added) : 0;
                        const salesCashPaid = salesRow ? Number(salesRow.sales_cash_paid) : 0;
                        const saleCount = salesRow ? Number(salesRow.sale_count) : 0;

                        const recoveredDues = recRow ? Math.max(0, Number(recRow.recovered_dues)) : 0;
                        const expenses = expRow ? Number(expRow.total_expenses) : 0;
                        const stockPaid = supPayRow ? Math.max(0, Number(supPayRow.stock_paid)) : 0;

                        const totalReturns = refRow ? Number(refRow.total_returns) : 0;
                        const cashRefunds = refRow ? Number(refRow.cash_refunds) : 0;
                        const creditReturns = refRow ? Number(refRow.credit_returns) : 0;
                        const returnCount = refRow ? Number(refRow.return_count) : 0;

                        // Keep New Dues Added as the actual credit billed (do not alter 1500 -> 1200)
                        const newDuesAdded = grossNewDuesAdded;

                        // Profit metrics calculation
                        const totalCogs = salesRow ? Math.round(Number(salesRow.total_cogs) || 0) : 0;
                        const totalProfit = salesRow ? Math.round(Number(salesRow.total_profit) || 0) : 0;
                        const pendingProfit = salesRow ? Math.round(Number(salesRow.pending_profit) || 0) : 0;
                        const recoveredDuesProfit = recRow ? Math.round(Number(recRow.recovered_dues_profit) || 0) : 0;
                        const returnedProfit = refRow ? Math.round(Math.max(0, Number(refRow.returned_profit) || 0)) : 0;
                        const grossRealizedProfit = Math.round(totalProfit - pendingProfit + recoveredDuesProfit - returnedProfit);

                        // Realized Cash Revenue = Total Sale + Recovered Dues - New Dues Added - Expenses - Discount - Stock Paid - Cash Refunds
                        // (Khata credit returns do not deduct cash from the drawer)
                        const grossRevenue = totalSale + recoveredDues - newDuesAdded - expenses - discount - stockPaid - cashRefunds;

                        res.json({
                            totalSale,
                            netSale,
                            discount,
                            additionalCharges,
                            grossNewDuesAdded,
                            newDuesAdded,
                            salesCashPaid,
                            saleCount,
                            recoveredDues,
                            expenses,
                            stockPaid,
                            totalReturns,
                            cashRefunds,
                            creditReturns,
                            returnCount,
                            grossRevenue,
                            totalCogs,
                            totalProfit,
                            pendingProfit,
                            recoveredDuesProfit,
                            returnedProfit,
                            grossRealizedProfit
                        });
                    });
                });
            });
        });
    });
});

// ─── ITEM SALES & PROFIT VALUE BREAKDOWN ────────────────────────────────────
app.get('/api/reports/item-sales', (req, res) => {
    const { startDate, endDate } = req.query;

    const hasDates = !!(startDate && endDate);
    const dateClause = hasDates ? `AND DATE(s.created_at) >= ? AND DATE(s.created_at) <= ? ` : '';
    const params = hasDates ? [startDate, endDate] : [];

    const query = `
        SELECT
si.variant_id,
    p.name as product_name,
    v.variant_name,
    v.sku,
    COALESCE(pt.name, 'Unit') as packaging_name,
    COALESCE(pp.conversion_factor, 1) as conversion_factor,
    SUM(si.quantity) as quantity_sold,
    ROUND(AVG(si.price), 2) as avg_sale_price,
    ROUND(SUM(si.total), 2) as total_sales_amount,
    ROUND(SUM(si.discount), 2) as total_discount,
    COALESCE(pp.purchase_price, 0) as purchase_price,
    ROUND(SUM(si.quantity * COALESCE(pp.purchase_price, 0)), 2) as total_cost_amount,
    ROUND(SUM(si.total) - SUM(si.quantity * COALESCE(pp.purchase_price, 0)), 2) as total_profit,
    CASE 
                WHEN SUM(si.total) > 0 
                THEN ROUND(((SUM(si.total) - SUM(si.quantity * COALESCE(pp.purchase_price, 0))) / SUM(si.total)) * 100, 1)
                ELSE 0
END as profit_margin_percent
        FROM sale_items si
        JOIN sales s ON si.sale_id = s.id
        JOIN product_variants v ON si.variant_id = v.id
        JOIN products p ON v.product_id = p.id
        LEFT JOIN packaging_types pt ON si.packaging_type_id = pt.id
        LEFT JOIN product_packagings pp ON pp.variant_id = v.id AND pp.packaging_type_id = si.packaging_type_id
        WHERE s.status = 'completed' ${dateClause}
        GROUP BY si.variant_id, si.packaging_type_id
        ORDER BY total_sales_amount DESC
    `;

    db.all(query, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// ─── SYNC & SYSTEM MANAGEMENT ───────────────────────────────────────────────
app.get('/api/sync/status', async (req, res) => {
    try {
        const stats = await syncEngine.getSyncStats();
        res.json(stats);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/sync/trigger', async (req, res) => {
    try {
        const result = await syncEngine.processTwoWaySync();
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/sync/config', authenticateToken, async (req, res) => {
    try {
        const { auto_sync_enabled, sync_interval_minutes } = req.body;
        if (auto_sync_enabled !== undefined) {
            await syncEngine.setSetting('auto_sync_enabled', String(auto_sync_enabled));
        }
        if (sync_interval_minutes !== undefined) {
            const mins = Math.max(0.5, parseFloat(sync_interval_minutes) || 3);
            await syncEngine.setSetting('sync_interval_minutes', String(mins));
        }
        const state = await syncEngine.restartAutoSyncScheduler();
        res.json({ success: true, ...state });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/system/audit-logs', authenticateToken, requireAdmin, (req, res) => {
    db.all("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.get('/api/settings', (req, res) => {
    if (masterCache.settings) {
        return res.json(masterCache.settings);
    }
    db.all("SELECT * FROM settings", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        const settingsObj = {};
        rows.forEach(r => settingsObj[r.key] = r.value);
        masterCache.settings = settingsObj;
        res.json(settingsObj);
    });
});

app.put('/api/settings', authenticateToken, requireAdmin, (req, res) => {
    const settingsObj = req.body;
    const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    Object.keys(settingsObj).forEach(k => {
        stmt.run(k, String(settingsObj[k]));
    });
    stmt.finalize((err) => {
        if (err) return res.status(500).json({ error: err.message });
        masterCache.settings = null; // Invalidate cache
        logAudit(req.user.id, req.user.username, 'UPDATE_SETTINGS', 'settings', null, settingsObj);
        // Refresh reminder schedule if reminder settings were modified
        if (settingsObj.wa_reminder_enabled !== undefined || settingsObj.wa_reminder_time !== undefined) {
            try { schedulerService.scheduleReminderJob(); } catch (e) { }
        }
        // Refresh auto-sync scheduler if auto-sync settings were modified
        if (settingsObj.auto_sync_enabled !== undefined || settingsObj.sync_interval_minutes !== undefined) {
            try { syncEngine.restartAutoSyncScheduler(); } catch (e) { }
        }
        res.json({ success: true });
    });
});



// ─── WHATSAPP BAILEYS & DUES REMINDERS API ──────────────────────────────────
app.get('/api/whatsapp/status', authenticateToken, (req, res) => {
    try {
        const status = whatsappService.getStatus();
        res.json(status);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/connect', authenticateToken, requireAdmin, async (req, res) => {
    try {
        await whatsappService.initWhatsApp(true);
        res.json({ success: true, message: 'WhatsApp initialization started. QR code regenerating.' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/logout', authenticateToken, requireAdmin, async (req, res) => {
    try {
        await whatsappService.logout();
        res.json({ success: true, message: 'WhatsApp disconnected successfully.' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/send-reminder', authenticateToken, async (req, res) => {
    const { customer_id, phone, message } = req.body;
    if (!customer_id && !phone) return res.status(400).json({ error: 'Customer ID or phone required' });
    try {
        const result = await reminderService.sendCustomerDuesReminder(customer_id, message, phone);
        res.json(result);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/send-pdf', authenticateToken, async (req, res) => {
    const { customer_id, phone, pdf_base64, file_name, message, custom_ledger, thumbnail_base64, start_date, end_date, include_total_amount = true } = req.body;
    if (!customer_id && !phone) return res.status(400).json({ error: 'Customer ID or phone required' });

    try {
        delete require.cache[require.resolve('./services/reminderService')];
        const freshReminderService = require('./services/reminderService');
        const pdfBuffer = pdf_base64 ? Buffer.from(pdf_base64, 'base64') : null;
        const thumbBuffer = thumbnail_base64 ? Buffer.from(thumbnail_base64, 'base64') : null;
        const fileName = file_name || 'Customer_Dues_Statement.pdf';
        const includeTotal = include_total_amount !== false && include_total_amount !== 'false';
        const dateRangeOptions = {
            startDate: start_date || null,
            endDate: end_date || null,
            includeTotalAmount: includeTotal
        };
        const result = await freshReminderService.sendCustomerDuesWithPdf(customer_id, pdfBuffer, fileName, message, phone, custom_ledger, thumbBuffer, dateRangeOptions);
        res.json(result);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/send-bill', authenticateToken, async (req, res) => {
    const { sale_id, phone, message, custom_sale, pdf_base64, thumbnail_base64 } = req.body;
    if (!sale_id) return res.status(400).json({ error: 'Sale ID required' });
    try {
        delete require.cache[require.resolve('./services/reminderService')];
        const freshReminderService = require('./services/reminderService');
        const pdfBuffer = pdf_base64 ? Buffer.from(pdf_base64, 'base64') : null;
        const thumbBuffer = thumbnail_base64 ? Buffer.from(thumbnail_base64, 'base64') : null;
        const result = await freshReminderService.sendSaleBillReminder(sale_id, message, phone, custom_sale, pdfBuffer, thumbBuffer);
        res.json(result);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/send-bulk', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await reminderService.sendBulkDuesReminders(false);
        res.json(result);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/whatsapp/logs', authenticateToken, (req, res) => {
    db.all(`
        SELECT wr.*, c.name as customer_name 
        FROM whatsapp_reminders wr 
        LEFT JOIN customers c ON wr.customer_id = c.id 
        ORDER BY wr.id DESC LIMIT 50
    `, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// ─── USER MANAGEMENT (ADMIN ONLY) ──────────────────────────────────────────
app.get('/api/users', authenticateToken, requireAdmin, (req, res) => {
    db.all("SELECT id, uuid, username, role, full_name, phone, created_at FROM users WHERE is_deleted = 0 ORDER BY id ASC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/users', authenticateToken, requireAdmin, (req, res) => {
    const { username, password, role, full_name, phone } = req.body;
    if (!username || !password || !role) {
        return res.status(400).json({ error: 'Username, password, and role (admin/cashier) required' });
    }

    const uuid = generateUUID();
    const hashedPassword = bcrypt.hashSync(String(password), 10);
    db.run(
        "INSERT INTO users (uuid, username, password, role, full_name, phone) VALUES (?, ?, ?, ?, ?, ?)",
        [uuid, username, hashedPassword, role, full_name || '', phone || ''],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            logAudit(req.user.id, req.user.username, 'CREATE_USER', 'users', this.lastID, `Created ${role} user: ${username} `);
            res.json({ success: true, id: this.lastID, uuid, username, role });
        }
    );
});

app.delete('/api/users/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    if (parseInt(id) === req.user.id) {
        return res.status(400).json({ error: 'Cannot delete current logged in admin user' });
    }

    db.run("UPDATE users SET is_deleted = 1 WHERE id = ?", [id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        logAudit(req.user.id, req.user.username, 'DELETE_USER', 'users', id, `Deactivated user ID ${id} `);
        res.json({ success: true });
    });
});

// ─── SALES RETURNS & PURCHASE RETURNS ───────────────────────────────────────
app.post('/api/sales/returns', authenticateToken, async (req, res) => {
    const { sale_id, customer_id, return_type, refund_method = 'credit', items, total_refund, remarks } = req.body;
    if (!Array.isArray(items) || items.length === 0 || !total_refund) {
        return res.status(400).json({ error: 'Return items and refund amount required' });
    }

    let factorMap;
    try {
        factorMap = await resolveServerConversionFactors(items);
    } catch (fErr) {
        return res.status(500).json({ error: fErr.message });
    }

    const returnNow = getLocalNow();
    const returnDate = getLocalDate();
    const returnUUID = generateUUID();

    const executeReturn = (sale = null) => {
        db.serialize(() => {
            db.run("BEGIN TRANSACTION");

            db.run(
                `INSERT INTO sale_returns(uuid, sale_id, customer_id, user_id, total_refund, return_type, refund_method, status, remarks, created_at)
VALUES(?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
                [returnUUID, sale_id || null, customer_id || null, req.user.id, total_refund, return_type || 'saleable', refund_method || 'credit', remarks || 'Customer sale return', returnNow],
                function (err) {
                    if (err) {
                        db.run("ROLLBACK");
                        return res.status(500).json({ error: err.message });
                    }
                    const returnId = this.lastID;
                    const cnNumber = `CN - ${String(returnId).padStart(5, '0')} `;
                    const invRef = sale ? sale.invoice_no : (sale_id ? `INV - ${sale_id} ` : 'Direct');

                    const itemStmt = db.prepare(`
                        INSERT INTO sale_return_items(uuid, sale_return_id, variant_id, packaging_type_id, quantity, refund_price)
VALUES(?, ?, ?, ?, ?, ?)
    `);

                    const movementStmt = db.prepare(`
                        INSERT INTO stock_movements(uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, notes, user_id, created_at)
VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'SALE_RETURN', ?, ?, ?)
                    `);

                    items.forEach(it => {
                        itemStmt.run(generateUUID(), returnId, it.variant_id, it.packaging_type_id, it.quantity, it.refund_price);

                        const factor = getAuthoritativeFactor(factorMap, it.variant_id, it.packaging_type_id);
                        const equivalentQty = (parseFloat(it.quantity) || 0) * factor;
                        const delta = return_type === 'damaged' ? 0 : equivalentQty;

                        // If saleable stock: increase stock back!
                        if (return_type !== 'damaged') {
                            db.run(`UPDATE product_variants SET current_stock = current_stock + ? WHERE id = ? `, [equivalentQty, it.variant_id]);
                            db.run(`UPDATE inventory_stock SET quantity = quantity + ? WHERE variant_id = ? `, [equivalentQty, it.variant_id]);
                        }

                        movementStmt.run(
                            generateUUID(), it.variant_id, it.packaging_type_id,
                            return_type === 'damaged' ? 'DAMAGE' : 'SALE_RETURN',
                            it.quantity, equivalentQty, delta, String(returnId),
                            return_type === 'damaged' ? 'Damaged customer return (Quarantined Scrap)' : 'Restocked sale return',
                            req.user.id, returnNow
                        );
                    });

                    itemStmt.finalize();
                    movementStmt.finalize();

                    // Settlement & Ledger Handling:
                    if (refund_method === 'cash') {
                        // OPTION A: CASH REFUND (Cash paid out from counter drawer)
                        // Every cash refund explicitly references its Credit Note # and original invoice
                        db.run(
                            `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
VALUES(?, 'customer', ?, ?, 'cash', ?, ?, 'desktop', ?, ?, ?)`,
                            [generateUUID(), customer_id || null, -total_refund, cnNumber, req.user.id, `Cash Refund for Credit Note #${cnNumber} (Bill #${invRef})`, returnDate, returnNow]
                        );

                        // Deduct from active cash register shift
                        db.run(
                            `UPDATE cash_registers SET cash_refunds = cash_refunds + ? WHERE user_id = ? AND status = 'open'`,
                            [total_refund, req.user.id]
                        );

                        if (customer_id) {
                            db.run(
                                `INSERT INTO customer_ledger(uuid, customer_id, sale_id, return_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, ?, 'return', ?, 'cash', ?, ?)`,
                                [generateUUID(), customer_id, sale_id || null, returnId, total_refund, `Sales Return #${cnNumber} (${return_type}) - Cash Refund Paid Out`, returnDate, returnNow]
                            );
                            // Customer balance remains unchanged because cash was handed back!
                        }
                    } else {
                        // OPTION B: STORE CREDIT / ADJUST KHATA (No cash given)
                        if (customer_id) {
                            db.run(
                                `INSERT INTO customer_ledger(uuid, customer_id, sale_id, return_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, ?, 'return', ?, 'credit_note', ?, ?)`,
                                [generateUUID(), customer_id, sale_id || null, returnId, total_refund, `Sales Return #${cnNumber} (${return_type}) - Credited to Khata`, returnDate, returnNow]
                            );
                            // Reduce customer debt balance (or creates advance credit if already paid)
                            db.run(`UPDATE customers SET balance = balance - ? WHERE id = ? `, [total_refund, customer_id]);
                        }
                        // Cash drawer remains untouched!
                    }

                    db.run("COMMIT", (err) => {
                        if (err) return res.status(500).json({ error: err.message });
                        logAudit(req.user.id, req.user.username, 'SALE_RETURN', 'sale_returns', returnId, `Credit Note #${cnNumber}: Rs.${total_refund} (${return_type}, Method: ${refund_method})`);
                        syncEngine.enqueueSync('SALE_RETURN', 'sale_returns', returnId, req.body);
                        res.json({ success: true, returnId, cnNumber });
                    });
                }
            );
        });
    };

    if (sale_id) {
        // Enforce Rule: Every return references original invoice & cannot exceed returnable balance
        db.get(`
            SELECT s.*,
    COALESCE((SELECT SUM(total_refund) FROM sale_returns WHERE sale_id = s.id AND(status IS NULL OR status != 'void')), 0) as prior_refunds
            FROM sales s 
            WHERE s.id = ?
    `, [sale_id], (err, sale) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!sale) return res.status(404).json({ error: `Original sale invoice #${sale_id} not found` });

            const available = (sale.net_amount || 0) - (sale.prior_refunds || 0);
            if (total_refund > available + 0.5) {
                return res.status(400).json({
                    error: `Refund amount(Rs.${Number(total_refund).toLocaleString()}) cannot exceed remaining returnable balance(Rs.${Math.round(available).toLocaleString()}) on invoice #${sale.invoice_no} `
                });
            }
            executeReturn(sale);
        });
    } else if (customer_id) {
        // Enforce Rule: Direct customer return can only return items the customer actually bought, up to (bought - already_returned)
        const boughtSql = `
SELECT
si.variant_id,
    si.packaging_type_id,
    p.name as product_name,
    SUM(si.quantity) as total_bought,
    COALESCE((
        SELECT SUM(sri.quantity)
                    FROM sale_return_items sri
                    JOIN sale_returns sr ON sri.sale_return_id = sr.id
                    WHERE sr.customer_id = ?
        AND(sr.status IS NULL OR sr.status != 'void')
                      AND sri.variant_id = si.variant_id
                      AND sri.packaging_type_id = si.packaging_type_id
    ), 0) as already_returned
            FROM sale_items si
            JOIN sales s ON si.sale_id = s.id
            JOIN product_variants pv ON si.variant_id = pv.id
            JOIN products p ON pv.product_id = p.id
            WHERE s.customer_id = ? AND(s.status IS NULL OR s.status != 'void')
            GROUP BY si.variant_id, si.packaging_type_id
    `;
        db.all(boughtSql, [customer_id, customer_id], (bErr, boughtRows) => {
            if (bErr) return res.status(500).json({ error: bErr.message });
            const boughtMap = new Map();
            (boughtRows || []).forEach(r => {
                boughtMap.set(`${r.variant_id}_${r.packaging_type_id} `, {
                    name: r.product_name,
                    bought: Number(r.total_bought || 0),
                    returned: Number(r.already_returned || 0),
                    remaining: Math.max(0, Number(r.total_bought || 0) - Number(r.already_returned || 0))
                });
            });

            for (const it of items) {
                const key = `${it.variant_id}_${it.packaging_type_id} `;
                const record = boughtMap.get(key);
                if (!record) {
                    return res.status(400).json({ error: 'This customer has not purchased the selected item/packaging.' });
                }
                if (Number(it.quantity) > record.remaining + 0.0001) {
                    return res.status(400).json({
                        error: `Cannot return ${it.quantity} of ${record.name}. Customer bought ${record.bought} and has ${record.remaining} remaining returnable.`
                    });
                }
            }
            executeReturn(null);
        });
    } else {
        executeReturn(null);
    }
});

// PUT edit a sales return / credit note (Admin-only, atomic stock + ledger + payment sync)
app.put('/api/sales/returns/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { items, return_type, refund_method, remarks } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'At least one return item is required' });
    }

    const normalizedItems = items.map(it => ({
        variant_id: Number(it.variant_id),
        packaging_type_id: Number(it.packaging_type_id),
        quantity: Number(it.quantity),
        refund_price: Number(it.refund_price ?? it.unit_price ?? 0)
    }));

    for (const it of normalizedItems) {
        if (!it.variant_id || !it.packaging_type_id || !(it.quantity > 0) || !(it.refund_price >= 0)) {
            return res.status(400).json({ error: 'Valid product, packaging, positive quantity, and non-negative price required' });
        }
    }

    const newTotal = Math.round(normalizedItems.reduce((s, it) => s + (it.quantity * it.refund_price), 0) * 100) / 100;
    if (!(newTotal > 0)) {
        return res.status(400).json({ error: 'Total refund amount must be greater than 0' });
    }

    let factorMap;
    try {
        factorMap = await resolveServerConversionFactors(normalizedItems);
    } catch (fErr) {
        return res.status(500).json({ error: fErr.message });
    }

    try {
        const result = await withPurchaseReturnLock(async () => {
            await prTxRun("BEGIN IMMEDIATE");
            try {
                const oldRet = await prTxGet("SELECT * FROM sale_returns WHERE id = ?", [id]);
                if (!oldRet) {
                    await prTxRun("ROLLBACK");
                    return { status: 404, body: { error: 'Sales return / Credit note not found' } };
                }
                if (oldRet.status === 'void') {
                    await prTxRun("ROLLBACK");
                    return { status: 400, body: { error: 'Cannot edit a voided Credit Note' } };
                }

                const cleanReturnType = return_type === 'damaged' ? 'damaged' : 'saleable';
                const cleanRefundMethod = refund_method === 'cash' ? 'cash' : 'credit';
                const cnNumber = `CN-${String(oldRet.id).padStart(5, '0')}`;
                const cnSpaced = `CN - ${String(oldRet.id).padStart(5, '0')}`;
                const origCreatedAt = oldRet.created_at || getLocalNow();
                const origDate = String(origCreatedAt).slice(0, 10);

                // 1. Reverse Old Stock (if previously restocked as saleable)
                const oldItems = await prTxAll(`
                    SELECT sri.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
                    FROM sale_return_items sri
                    LEFT JOIN product_packagings pp ON pp.variant_id = sri.variant_id AND pp.packaging_type_id = sri.packaging_type_id
                    WHERE sri.sale_return_id = ?
                `, [oldRet.id]);

                if (oldRet.return_type !== 'damaged') {
                    for (const oi of oldItems) {
                        const oldEq = (Number(oi.quantity) || 0) * (Number(oi.conversion_factor) || 1);
                        await prTxRun(`UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?`, [oldEq, oi.variant_id]);
                        await prTxRun(`UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?`, [oldEq, oi.variant_id]);
                    }
                }
                await prTxRun(`DELETE FROM sale_return_items WHERE sale_return_id = ?`, [oldRet.id]);
                await prTxRun(`DELETE FROM stock_movements WHERE reference_type = 'SALE_RETURN' AND reference_id = ? AND movement_type = 'SALE_RETURN'`, [String(oldRet.id)]);

                // 2. Reverse Old Financials
                if (oldRet.refund_method === 'cash') {
                    await prTxRun(
                        `DELETE FROM payments WHERE party_type = 'customer' AND (reference_no LIKE ? OR reference_no LIKE ? OR notes LIKE ? OR notes LIKE ?) AND amount < 0`,
                        [`%${cnNumber}%`, `%${cnSpaced}%`, `%${cnNumber}%`, `%${cnSpaced}%`]
                    );
                } else if (oldRet.customer_id) {
                    await prTxRun(`UPDATE customers SET balance = balance + ? WHERE id = ?`, [oldRet.total_refund, oldRet.customer_id]);
                }
                await prTxRun(
                    `DELETE FROM customer_ledger WHERE return_id = ? OR (type = 'return' AND (description LIKE ? OR description LIKE ?))`,
                    [oldRet.id, `%${cnNumber}%`, `%${cnSpaced}%`]
                );

                // 3. Update Header & Insert New Items + Apply New Stock
                const cleanRemarks = (remarks !== undefined && String(remarks).trim() !== '') ? String(remarks).trim() : (oldRet.remarks || 'Customer sales return');
                await prTxRun(
                    `UPDATE sale_returns SET total_refund = ?, return_type = ?, refund_method = ?, remarks = ? WHERE id = ?`,
                    [newTotal, cleanReturnType, cleanRefundMethod, cleanRemarks, oldRet.id]
                );

                for (const it of normalizedItems) {
                    const factor = getAuthoritativeFactor(factorMap, it.variant_id, it.packaging_type_id);
                    const eqQty = Math.round((it.quantity * factor) * 10000) / 10000;
                    await prTxRun(
                        `INSERT INTO sale_return_items (uuid, sale_return_id, variant_id, packaging_type_id, quantity, refund_price)
                         VALUES (?, ?, ?, ?, ?, ?)`,
                        [generateUUID(), oldRet.id, it.variant_id, it.packaging_type_id, it.quantity, it.refund_price]
                    );
                    if (cleanReturnType !== 'damaged') {
                        await prTxRun(`UPDATE product_variants SET current_stock = COALESCE(current_stock, 0) + ? WHERE id = ?`, [eqQty, it.variant_id]);
                        await prTxRun(`UPDATE inventory_stock SET quantity = COALESCE(quantity, 0) + ? WHERE variant_id = ?`, [eqQty, it.variant_id]);
                    }
                    await prTxRun(
                        `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, notes, user_id, created_at)
                         VALUES (?, ?, ?, 'SALE_RETURN', ?, ?, ?, ?, 'SALE_RETURN', ?, ?, ?)`,
                        [generateUUID(), it.variant_id, it.packaging_type_id, it.quantity, eqQty, cleanReturnType === 'damaged' ? 0 : eqQty, String(oldRet.id), `Sales Return #${cnNumber} (${cleanReturnType}) [Edited]`, req.user.id, origCreatedAt]
                    );
                }

                // 4. Apply New Financials
                if (cleanRefundMethod === 'cash') {
                    await prTxRun(
                        `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                         VALUES (?, 'customer', ?, ?, 'cash', ?, ?, 'desktop', ?, ?, ?)`,
                        [generateUUID(), oldRet.customer_id || 0, -newTotal, cnNumber, req.user.id, `Cash Refund Paid Out for Credit Note #${cnNumber}`, origDate, origCreatedAt]
                    );
                    if (oldRet.customer_id) {
                        await prTxRun(
                            `INSERT INTO customer_ledger (uuid, customer_id, sale_id, return_id, amount, type, description, payment_method, payment_date, created_at)
                             VALUES (?, ?, ?, ?, ?, 'return', ?, 'cash', ?, ?)`,
                            [generateUUID(), oldRet.customer_id, oldRet.sale_id || null, oldRet.id, newTotal, `Sales Return #${cnNumber} (${cleanReturnType}) - Cash Refund Paid Out`, origDate, origCreatedAt]
                        );
                    }
                } else if (oldRet.customer_id) {
                    await prTxRun(`UPDATE customers SET balance = balance - ? WHERE id = ?`, [newTotal, oldRet.customer_id]);
                    await prTxRun(
                        `INSERT INTO customer_ledger (uuid, customer_id, sale_id, return_id, amount, type, description, payment_method, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return', ?, 'credit', ?, ?)`,
                        [generateUUID(), oldRet.customer_id, oldRet.sale_id || null, oldRet.id, newTotal, `Sales Return #${cnNumber} (${cleanReturnType}) - Khata Credit`, origDate, origCreatedAt]
                    );
                }

                await prTxRun("COMMIT");
                invalidateProductsCache();
                logAudit(req.user.id, req.user.username, 'EDIT_SALE_RETURN', 'sale_returns', oldRet.id, `Edited ${cnNumber}: Old Rs. ${oldRet.total_refund} (${oldRet.refund_method}) -> New Rs. ${newTotal} (${cleanRefundMethod})`);
                return { status: 200, body: { success: true, returnId: oldRet.id, cnNumber, total_refund: newTotal } };
            } catch (txErr) {
                try { await prTxRun("ROLLBACK"); } catch (_) {}
                throw txErr;
            }
        });
        return res.status(result.status).json(result.body);
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// DELETE a sales return / credit note (Admin-only, atomically reverses stock, khata balance, payments, and ledger)
app.delete('/api/sales/returns/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    try {
        const result = await withPurchaseReturnLock(async () => {
            await prTxRun("BEGIN IMMEDIATE");
            try {
                const oldRet = await prTxGet("SELECT * FROM sale_returns WHERE id = ?", [id]);
                if (!oldRet) {
                    await prTxRun("ROLLBACK");
                    return { status: 404, body: { error: 'Sales return / Credit note not found' } };
                }

                const cnNumber = `CN-${String(oldRet.id).padStart(5, '0')}`;
                const cnSpaced = `CN - ${String(oldRet.id).padStart(5, '0')}`;
                const wasVoid = oldRet.status === 'void';

                // Only reverse stock & balance if return was NOT already voided
                if (!wasVoid) {
                    const oldItems = await prTxAll(`
                        SELECT sri.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
                        FROM sale_return_items sri
                        LEFT JOIN product_packagings pp ON pp.variant_id = sri.variant_id AND pp.packaging_type_id = sri.packaging_type_id
                        WHERE sri.sale_return_id = ?
                    `, [oldRet.id]);

                    if (oldRet.return_type !== 'damaged') {
                        for (const oi of oldItems) {
                            const oldEq = (Number(oi.quantity) || 0) * (Number(oi.conversion_factor) || 1);
                            await prTxRun(`UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?`, [oldEq, oi.variant_id]);
                            await prTxRun(`UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?`, [oldEq, oi.variant_id]);
                        }
                    }

                    if (oldRet.refund_method !== 'cash' && oldRet.customer_id) {
                        await prTxRun(`UPDATE customers SET balance = balance + ? WHERE id = ?`, [oldRet.total_refund, oldRet.customer_id]);
                    }
                }

                await prTxRun(
                    `DELETE FROM payments WHERE party_type = 'customer' AND (reference_no LIKE ? OR reference_no LIKE ? OR notes LIKE ? OR notes LIKE ?)`,
                    [`%${cnNumber}%`, `%${cnSpaced}%`, `%${cnNumber}%`, `%${cnSpaced}%`]
                );
                await prTxRun(
                    `DELETE FROM customer_ledger WHERE return_id = ? OR (description LIKE ? OR description LIKE ?)`,
                    [oldRet.id, `%${cnNumber}%`, `%${cnSpaced}%`]
                );
                await prTxRun(`DELETE FROM stock_movements WHERE reference_type = 'SALE_RETURN' AND reference_id = ?`, [String(oldRet.id)]);
                await prTxRun(`DELETE FROM sale_return_items WHERE sale_return_id = ?`, [oldRet.id]);
                await prTxRun(`DELETE FROM sale_returns WHERE id = ?`, [oldRet.id]);

                await prTxRun("COMMIT");
                invalidateProductsCache();
                logAudit(req.user.id, req.user.username, 'DELETE_SALE_RETURN', 'sale_returns', oldRet.id, `Deleted ${cnNumber} (Rs. ${oldRet.total_refund})`);
                return { status: 200, body: { success: true, message: `Sales Return ${cnNumber} deleted and reversed.` } };
            } catch (txErr) {
                try { await prTxRun("ROLLBACK"); } catch (_) {}
                throw txErr;
            }
        });
        return res.status(result.status).json(result.body);
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// POST void a sales return with full transactional reversal of cash, khata, and stock
app.post('/api/sales/returns/:id/void', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { reason } = req.body;

    db.get("SELECT * FROM sale_returns WHERE id = ?", [id], (err, ret) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!ret) return res.status(404).json({ error: 'Sales return / Credit note not found' });
        if (ret.status === 'void') return res.status(400).json({ error: 'This credit note has already been voided' });

        const cnNumber = `CN - ${String(ret.id).padStart(5, '0')} `;
        const returnNow = getLocalNow();
        const returnDate = getLocalDate();

        db.all(`
            SELECT sri.*, COALESCE(pp.conversion_factor, 1) as conversion_factor
            FROM sale_return_items sri
            LEFT JOIN product_packagings pp ON pp.variant_id = sri.variant_id AND pp.packaging_type_id = sri.packaging_type_id
            WHERE sri.sale_return_id = ?
        `, [ret.id], (itemsErr, items) => {
            if (itemsErr) return res.status(500).json({ error: itemsErr.message });

            db.serialize(() => {
                db.run("BEGIN TRANSACTION");

                // 1. Mark return as void
                db.run("UPDATE sale_returns SET status = 'void', remarks = remarks || ' [VOIDED: ' || ? || ']' WHERE id = ?", [reason || 'Reversed by admin', ret.id]);

                // 2. Reverse Financial Settlement
                if (ret.refund_method === 'cash') {
                    // Reverse Cash Drawer Payout: Put cash back into business drawer
                    db.run(
                        `INSERT INTO payments(uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
VALUES(?, 'customer', ?, ?, 'cash', ?, ?, 'desktop', ?, ?, ?)`,
                        [generateUUID(), ret.customer_id || null, ret.total_refund, `VOID - ${cnNumber} `, req.user.id, `Void Reversal of Cash Refund for Credit Note #${cnNumber} `, returnDate, returnNow]
                    );

                    db.run(
                        `UPDATE cash_registers SET cash_refunds = cash_refunds - ? WHERE user_id = ? AND status = 'open'`,
                        [ret.total_refund, req.user.id]
                    );

                    if (ret.customer_id) {
                        db.run(
                            `INSERT INTO customer_ledger(uuid, customer_id, sale_id, return_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, ?, 'charge', ?, 'adjustment', ?, ?)`,
                            [generateUUID(), ret.customer_id, ret.sale_id || null, ret.id, ret.total_refund, `Void Reversal of Sales Return #${cnNumber} (${ret.return_type})`, returnDate, returnNow]
                        );
                    }
                } else {
                    // Reverse Khata Store Credit: Add back to customer balance
                    if (ret.customer_id) {
                        db.run(`UPDATE customers SET balance = balance + ? WHERE id = ? `, [ret.total_refund, ret.customer_id]);

                        db.run(
                            `INSERT INTO customer_ledger(uuid, customer_id, sale_id, return_id, amount, type, description, payment_method, payment_date, created_at)
VALUES(?, ?, ?, ?, ?, 'charge', ?, 'adjustment', ?, ?)`,
                            [generateUUID(), ret.customer_id, ret.sale_id || null, ret.id, ret.total_refund, `Void Reversal of Sales Return #${cnNumber} (${ret.return_type})`, returnDate, returnNow]
                        );
                    }
                }

                // 3. Reverse Inventory (if stock was restocked, remove equivalent base quantity back)
                if (ret.return_type !== 'damaged' && items && items.length > 0) {
                    items.forEach(it => {
                        const factor = parseFloat(it.conversion_factor) || 1;
                        const equivalentQty = (parseFloat(it.quantity) || 0) * factor;
                        db.run(`UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ? `, [equivalentQty, it.variant_id]);
                        db.run(`UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ? `, [equivalentQty, it.variant_id]);

                        db.run(
                            `INSERT INTO stock_movements(uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, reference_id, reference_type, notes, user_id, created_at)
VALUES(?, ?, ?, 'RETURN_VOID', ?, ?, ?, 'SALE_RETURN', ?, ?, ?)`,
                            [generateUUID(), it.variant_id, it.packaging_type_id, -it.quantity, -equivalentQty, String(ret.id), `Void reversal of restocked return #${cnNumber} `, req.user.id, returnNow]
                        );
                    });
                }

                db.run("COMMIT", (commitErr) => {
                    if (commitErr) return res.status(500).json({ error: commitErr.message });
                    logAudit(req.user.id, req.user.username, 'VOID_SALE_RETURN', 'sale_returns', ret.id, `Voided Credit Note #${cnNumber} (Rs.${ret.total_refund})`);
                    res.json({ success: true, message: `Credit Note #${cnNumber} successfully voided and reversed` });
                });
            });
        });
    });
});

// GET full Credit Note details for a sales return
app.get('/api/sales/returns/:id', (req, res) => {
    const { id } = req.params;
    const query = `
        SELECT sr.*,
    c.name as customer_name, c.business_name as customer_business, c.phone as customer_phone, c.mobile as customer_mobile, c.address as customer_address, c.balance as current_customer_balance,
    s.invoice_no as original_invoice_no, s.created_at as original_sale_date, s.net_amount as original_sale_net,
    u.username as cashier_name
        FROM sale_returns sr
        LEFT JOIN customers c ON sr.customer_id = c.id
        LEFT JOIN sales s ON sr.sale_id = s.id
        LEFT JOIN users u ON sr.user_id = u.id
        WHERE sr.id = ? OR sr.uuid = ?
    `;

    db.get(query, [id, id], (err, retRow) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!retRow) return res.status(404).json({ error: 'Credit Note / Sales Return not found' });

        const itemsQuery = `
            SELECT sri.*, pv.sku, pv.variant_name, p.name as product_name, pt.name as packaging_name, u.symbol as base_unit
            FROM sale_return_items sri
            LEFT JOIN product_variants pv ON sri.variant_id = pv.id
            LEFT JOIN products p ON pv.product_id = p.id
            LEFT JOIN packaging_types pt ON sri.packaging_type_id = pt.id
            LEFT JOIN units u ON pv.base_unit_id = u.id
            WHERE sri.sale_return_id = ?
    `;

        db.all(itemsQuery, [retRow.id], (err, items) => {
            if (err) return res.status(500).json({ error: err.message });

            db.all("SELECT key, value FROM settings", [], (err, settings) => {
                const shopData = {
                    shop_name: 'Hilal Wholesaler Shop',
                    shop_address: 'Main Market, Timergara, Lower Dir, KP',
                    shop_phone: '0945-825555 / 0306-0888300',
                    shop_email: 'hilalwholesaler@gmail.com'
                };
                if (settings) {
                    settings.forEach(s => { shopData[s.key] = s.value; });
                }

                const cn_number = `CN - ${String(retRow.id).padStart(5, '0')} `;
                res.json({
                    ...retRow,
                    cn_number,
                    items: items || [],
                    shop: shopData
                });
            });
        });
    });
});

// GET Credit Note PDF download
app.get('/api/sales/returns/:id/pdf', (req, res) => {
    const { id } = req.params;
    const query = `
        SELECT sr.*,
    c.name as customer_name, c.business_name as customer_business, c.phone as customer_phone, c.mobile as customer_mobile, c.address as customer_address, c.balance as current_customer_balance,
    s.invoice_no as original_invoice_no, s.created_at as original_sale_date,
    u.username as cashier_name
        FROM sale_returns sr
        LEFT JOIN customers c ON sr.customer_id = c.id
        LEFT JOIN sales s ON sr.sale_id = s.id
        LEFT JOIN users u ON sr.user_id = u.id
        WHERE sr.id = ? OR sr.uuid = ?
    `;

    db.get(query, [id, id], (err, retRow) => {
        if (err || !retRow) return res.status(404).send('Credit Note not found');

        const itemsQuery = `
            SELECT sri.*, pv.sku, pv.variant_name, p.name as product_name, pt.name as packaging_name, u.symbol as base_unit
            FROM sale_return_items sri
            LEFT JOIN product_variants pv ON sri.variant_id = pv.id
            LEFT JOIN products p ON pv.product_id = p.id
            LEFT JOIN packaging_types pt ON sri.packaging_type_id = pt.id
            LEFT JOIN units u ON pv.base_unit_id = u.id
            WHERE sri.sale_return_id = ?
    `;

        db.all(itemsQuery, [retRow.id], (err, items) => {
            if (err) return res.status(500).send('Error loading return items');

            db.all("SELECT key, value FROM settings", [], (err, settings) => {
                const shopData = { shop_name: 'Hilal Wholesaler Shop' };
                if (settings) {
                    settings.forEach(s => { shopData[s.key] = s.value; });
                }

                const customer = {
                    name: retRow.customer_name,
                    business_name: retRow.customer_business,
                    address: retRow.customer_address,
                    phone: retRow.customer_phone,
                    mobile: retRow.customer_mobile,
                    balance: retRow.current_customer_balance
                };

                const originalSale = {
                    invoice_no: retRow.original_invoice_no,
                    created_at: retRow.original_sale_date
                };

                const pdfBuf = reminderService.generateCreditNotePdf(shopData, retRow, items || [], customer, originalSale);
                const cnNumber = `CN - ${String(retRow.id).padStart(5, '0')} `;
                const safeName = (customer.name || 'Customer').replace(/[^a-zA-Z0-9_-]/g, '_');

                res.setHeader('Content-Type', 'application/pdf');
                res.setHeader('Content-Disposition', `attachment; filename = "Credit_Note_${cnNumber}_${safeName}.pdf"`);
                res.setHeader('Content-Length', pdfBuf.length);
                res.send(pdfBuf);
            });
        });
    });
});

// POST send Credit Note PDF directly via WhatsApp
app.post('/api/sales/returns/:id/send-whatsapp', authenticateToken, async (req, res) => {
    const { id } = req.params;
    const { message, phone } = req.body;

    try {
        const result = await reminderService.sendCreditNoteWhatsApp(id, message, phone);
        res.json(result);
    } catch (err) {
        // Fallback WhatsApp link generation if Baileys is offline
        db.get(`
            SELECT sr.*, c.phone, c.mobile, c.name, s.invoice_no 
            FROM sale_returns sr 
            LEFT JOIN customers c ON sr.customer_id = c.id 
            LEFT JOIN sales s ON sr.sale_id = s.id 
            WHERE sr.id = ?
    `, [id], (qErr, row) => {
            const rawPhone = phone || (row ? (row.phone || row.mobile) : '');
            let cleanPhone = String(rawPhone || '').replace(/[^0-9]/g, '');
            if (cleanPhone.startsWith('0')) cleanPhone = '92' + cleanPhone.substring(1);
            else if (!cleanPhone.startsWith('92') && cleanPhone.length === 10) cleanPhone = '92' + cleanPhone;

            const cnNumber = `CN - ${String(id).padStart(5, '0')} `;
            const refundAmt = row ? Number(row.total_refund).toLocaleString() : '0';
            const defaultText = encodeURIComponent(`السلام علیکم ${row?.name || 'محترم گاہک'} صاحب،\nآپ کا کریڈٹ نوٹ #${cnNumber} مبلغ Rs.${refundAmt} (بابت بل #${row?.invoice_no || ''}) جاری کر دیا گیا ہے۔\nشکریہ!\nHilal Wholesaler Shop`);
            const waLink = cleanPhone ? `https://wa.me/${cleanPhone}?text=${defaultText}` : null;

            res.status(400).json({
                error: err.message,
                whatsapp_url: waLink,
                is_disconnected: err.message.includes('not connected')
            });
        });
    }
});

// In-process write serializer to prevent overlapping BEGIN IMMEDIATE transactions under concurrent LAN traffic
let _purchaseReturnWriteQueue = Promise.resolve();
function withPurchaseReturnLock(fn) {
    const run = _purchaseReturnWriteQueue.then(fn, fn);
    _purchaseReturnWriteQueue = run.catch(() => {});
    return run;
}

const prTxRun = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
    });
});
const prTxGet = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
});
const prTxAll = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
});

// List Purchase Returns / Debit Notes
app.get('/api/purchases/returns', (req, res) => {
    const { supplier_id, purchase_id, startDate, endDate, status, limit = 200 } = req.query;
    const where = [];
    const params = [];
    if (supplier_id) { where.push('pr.supplier_id = ?'); params.push(supplier_id); }
    if (purchase_id) { where.push('pr.purchase_id = ?'); params.push(purchase_id); }
    if (status) { where.push("COALESCE(pr.status, 'posted') = ?"); params.push(status); }
    if (startDate && endDate) {
        where.push('DATE(pr.created_at) >= ? AND DATE(pr.created_at) <= ?');
        params.push(startDate, endDate);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const lim = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 1000);
    params.push(lim);

    db.all(`
        SELECT pr.*,
               COALESCE(pr.status, 'posted') as status,
               s.name as supplier_name, s.company_name, s.phone as supplier_phone,
               p.supplier_invoice_no as original_invoice_no, p.invoice_date as original_invoice_date,
               u.username as cashier_name,
               vu.username as voided_by_name,
               COUNT(pri.id) as item_count
        FROM purchase_returns pr
        LEFT JOIN suppliers s ON pr.supplier_id = s.id
        LEFT JOIN purchases p ON pr.purchase_id = p.id
        LEFT JOIN users u ON pr.user_id = u.id
        LEFT JOIN users vu ON pr.voided_by = vu.id
        LEFT JOIN purchase_return_items pri ON pri.purchase_return_id = pr.id
        ${whereSql}
        GROUP BY pr.id
        ORDER BY pr.created_at DESC, pr.id DESC
        LIMIT ?
    `, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json((rows || []).map(r => ({
            ...r,
            debit_note_no: `DN-${String(r.id).padStart(5, '0')}`
        })));
    });
});

// Get Single Purchase Return / Debit Note with Line Items
app.get('/api/purchases/returns/:id', (req, res) => {
    const { id } = req.params;
    db.get(`
        SELECT pr.*,
               COALESCE(pr.status, 'posted') as status,
               s.name as supplier_name, s.company_name, s.phone as supplier_phone, s.address as supplier_address,
               s.balance as current_supplier_balance,
               p.supplier_invoice_no as original_invoice_no, p.invoice_date as original_invoice_date, p.net_amount as original_purchase_net,
               u.username as cashier_name,
               vu.username as voided_by_name
        FROM purchase_returns pr
        LEFT JOIN suppliers s ON pr.supplier_id = s.id
        LEFT JOIN purchases p ON pr.purchase_id = p.id
        LEFT JOIN users u ON pr.user_id = u.id
        LEFT JOIN users vu ON pr.voided_by = vu.id
        WHERE pr.id = ?
    `, [id], (err, ret) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!ret) return res.status(404).json({ error: 'Purchase return / Debit note not found' });

        db.all(`
            SELECT pri.*, v.sku, v.variant_name, prod.name as product_name, pt.name as packaging_name,
                   COALESCE(pp.conversion_factor, 1) as conversion_factor
            FROM purchase_return_items pri
            JOIN product_variants v ON pri.variant_id = v.id
            JOIN products prod ON v.product_id = prod.id
            JOIN packaging_types pt ON pri.packaging_type_id = pt.id
            LEFT JOIN product_packagings pp ON pp.variant_id = pri.variant_id AND pp.packaging_type_id = pri.packaging_type_id
            WHERE pri.purchase_return_id = ?
            ORDER BY pri.id ASC
        `, [ret.id], (itemsErr, items) => {
            if (itemsErr) return res.status(500).json({ error: itemsErr.message });
            res.json({
                ...ret,
                debit_note_no: `DN-${String(ret.id).padStart(5, '0')}`,
                items: items || []
            });
        });
    });
});

// Create Purchase Return (Atomic, Idempotent, Concurrency-Safe)
app.post('/api/purchases/returns', authenticateToken, async (req, res) => {
    const { purchase_id, supplier_id, items, refund_method = 'credit', remarks, client_request_id } = req.body;
    const cleanMethod = refund_method === 'cash' ? 'cash' : 'credit';

    if (!supplier_id || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Supplier and at least one return item are required' });
    }

    const normalizedItems = items.map(it => ({
        purchase_item_id: it.purchase_item_id ? Number(it.purchase_item_id) : null,
        variant_id: Number(it.variant_id),
        packaging_type_id: Number(it.packaging_type_id),
        quantity: Number(it.quantity),
        return_price: Number(it.return_price)
    }));

    for (const it of normalizedItems) {
        if (!it.variant_id || !it.packaging_type_id || !(it.quantity > 0) || !(it.return_price >= 0)) {
            return res.status(400).json({ error: 'Each return item must have valid product, packaging, positive quantity, and non-negative rate' });
        }
    }

    const computedTotal = Math.round(normalizedItems.reduce((sum, it) => sum + (it.quantity * it.return_price), 0) * 100) / 100;
    if (!(computedTotal > 0)) {
        return res.status(400).json({ error: 'Total return value must be greater than 0' });
    }

    let factorMap;
    try {
        factorMap = await resolveServerConversionFactors(normalizedItems);
    } catch (fErr) {
        return res.status(500).json({ error: fErr.message });
    }

    const cleanClientReqId = client_request_id ? String(client_request_id).trim().slice(0, 128) : null;

    try {
        const result = await withPurchaseReturnLock(async () => {
            await prTxRun("BEGIN IMMEDIATE");
            try {
                // 1. Idempotency check (protects against duplicate clicks / LAN retries)
                if (cleanClientReqId) {
                    const existing = await prTxGet(
                        "SELECT id, total_amount, applied_purchase_reduction FROM purchase_returns WHERE client_request_id = ?",
                        [cleanClientReqId]
                    );
                    if (existing) {
                        await prTxRun("COMMIT");
                        return {
                            status: 200,
                            body: {
                                success: true,
                                duplicate: true,
                                returnId: existing.id,
                                debit_note_no: `DN-${String(existing.id).padStart(5, '0')}`,
                                total_amount: existing.total_amount,
                                applied_purchase_reduction: existing.applied_purchase_reduction || 0
                            }
                        };
                    }
                }

                // 2. Validate Supplier
                const supplier = await prTxGet("SELECT * FROM suppliers WHERE id = ?", [supplier_id]);
                if (!supplier) {
                    await prTxRun("ROLLBACK");
                    return { status: 404, body: { error: 'Supplier not found' } };
                }

                // 3. Validate Linked Purchase & Remaining Returnable Quantities (Atomic inside write lock)
                let linkedPurchase = null;
                if (purchase_id) {
                    linkedPurchase = await prTxGet("SELECT * FROM purchases WHERE id = ?", [purchase_id]);
                    if (!linkedPurchase) {
                        await prTxRun("ROLLBACK");
                        return { status: 404, body: { error: 'Linked purchase bill not found' } };
                    }
                    if (Number(linkedPurchase.supplier_id) !== Number(supplier_id)) {
                        await prTxRun("ROLLBACK");
                        return { status: 400, body: { error: 'Selected supplier does not match the linked purchase bill' } };
                    }

                    const origPurchaseItems = await prTxAll(
                        "SELECT id, variant_id, packaging_type_id, quantity FROM purchase_items WHERE purchase_id = ?",
                        [linkedPurchase.id]
                    );
                    const postedReturnItems = await prTxAll(`
                        SELECT pri.purchase_item_id, pri.variant_id, pri.packaging_type_id, pri.quantity
                        FROM purchase_return_items pri
                        JOIN purchase_returns pr ON pr.id = pri.purchase_return_id
                        WHERE pr.purchase_id = ? AND COALESCE(pr.status, 'posted') != 'void'
                    `, [linkedPurchase.id]);

                    // Build remaining returnable qty map per purchase_item_id
                    const remainingByItemId = new Map();
                    for (const pi of origPurchaseItems) {
                        const alreadyReturned = postedReturnItems
                            .filter(ri => ri.purchase_item_id ? Number(ri.purchase_item_id) === Number(pi.id) : (Number(ri.variant_id) === Number(pi.variant_id) && Number(ri.packaging_type_id) === Number(pi.packaging_type_id)))
                            .reduce((s, ri) => s + (Number(ri.quantity) || 0), 0);
                        remainingByItemId.set(Number(pi.id), Math.max(0, (Number(pi.quantity) || 0) - alreadyReturned));
                    }

                    for (const it of normalizedItems) {
                        let matchedPi = null;
                        if (it.purchase_item_id) {
                            matchedPi = origPurchaseItems.find(pi => Number(pi.id) === Number(it.purchase_item_id));
                        } else {
                            matchedPi = origPurchaseItems.find(pi => Number(pi.variant_id) === it.variant_id && Number(pi.packaging_type_id) === it.packaging_type_id);
                            if (matchedPi) it.purchase_item_id = matchedPi.id;
                        }
                        if (!matchedPi) {
                            await prTxRun("ROLLBACK");
                            return { status: 400, body: { error: 'Returned item does not belong to the linked purchase bill' } };
                        }
                        const avail = remainingByItemId.get(Number(matchedPi.id)) || 0;
                        if (it.quantity > avail + 1e-6) {
                            await prTxRun("ROLLBACK");
                            return {
                                status: 400,
                                body: { error: `Return quantity (${it.quantity}) exceeds remaining returnable quantity (${Math.round(avail * 10000) / 10000}) on this purchase bill` }
                            };
                        }
                        remainingByItemId.set(Number(matchedPi.id), Math.max(0, avail - it.quantity));
                    }
                }

                // 4. Insert Purchase Return Header
                const returnNow = getLocalNow();
                const returnDate = getLocalDate();
                const returnUUID = generateUUID();

                const insRet = await prTxRun(
                    `INSERT INTO purchase_returns (uuid, purchase_id, supplier_id, user_id, total_amount, refund_method, remarks, status, client_request_id, applied_purchase_reduction, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'posted', ?, 0, ?)`,
                    [returnUUID, purchase_id || null, supplier_id, req.user.id, computedTotal, cleanMethod, remarks || 'Supplier purchase return', cleanClientReqId, returnNow]
                );
                const returnId = insRet.lastID;
                const dnNumber = `DN-${String(returnId).padStart(5, '0')}`;

                // 5. Insert Return Items + Deduct Stock + Log Stock Movements
                for (const it of normalizedItems) {
                    const factor = getAuthoritativeFactor(factorMap, it.variant_id, it.packaging_type_id);
                    const equivalentQty = Math.round((it.quantity * factor) * 10000) / 10000;

                    await prTxRun(
                        `INSERT INTO purchase_return_items (uuid, purchase_return_id, purchase_item_id, variant_id, packaging_type_id, quantity, equivalent_qty, return_price, created_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [generateUUID(), returnId, it.purchase_item_id || null, it.variant_id, it.packaging_type_id, it.quantity, equivalentQty, it.return_price, returnNow]
                    );

                    await prTxRun(
                        `UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?`,
                        [equivalentQty, it.variant_id]
                    );
                    await prTxRun(
                        `UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?`,
                        [equivalentQty, it.variant_id]
                    );

                    await prTxRun(
                        `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, notes, user_id, created_at)
                         VALUES (?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?)`,
                        [generateUUID(), it.variant_id, it.packaging_type_id, it.quantity, equivalentQty, -equivalentQty, String(returnId), `Debit Note ${dnNumber} to supplier #${supplier_id}`, req.user.id, returnNow]
                    );
                }

                // 6. Accounting Settlement (Credit Khata vs Cash Refund — Separately Traceable)
                let appliedPurchaseReduction = 0;

                if (cleanMethod === 'cash') {
                    // Cash inflow into shop drawer from supplier
                    await prTxRun(
                        `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                         VALUES (?, 'supplier', ?, ?, 'cash', ?, ?, 'desktop', ?, ?, ?)`,
                        [generateUUID(), supplier_id, -computedTotal, dnNumber, req.user.id, `Supplier Cash Refund for Debit Note ${dnNumber}`, returnDate, returnNow]
                    );

                    // Paired Ledger Entries: Return Credit (-R) + Cash Refund Settlement (+R) => Net 0 on Supplier Payable, both traceable!
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return', 'cash', ?, ?, ?)`,
                        [generateUUID(), supplier_id, purchase_id || null, returnId, computedTotal, `Debit Note ${dnNumber} - Goods Returned`, returnDate, returnNow]
                    );
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return_cash_refund', 'cash', ?, ?, ?)`,
                        [generateUUID(), supplier_id, purchase_id || null, returnId, computedTotal, `Cash Refund Received for Debit Note ${dnNumber}`, returnDate, returnNow]
                    );
                } else {
                    // Credit Return: Reduce Supplier Payable Balance (or create advance credit if overpaid)
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return', 'credit', ?, ?, ?)`,
                        [generateUUID(), supplier_id, purchase_id || null, returnId, computedTotal, `Debit Note ${dnNumber} - Payable Reduced`, returnDate, returnNow]
                    );
                    await prTxRun(
                        `UPDATE suppliers SET balance = balance - ? WHERE id = ?`,
                        [computedTotal, supplier_id]
                    );

                    // Reduce linked purchase bill remaining_balance (up to remaining due; never double-counts amount_paid)
                    if (linkedPurchase && Number(linkedPurchase.remaining_balance || 0) > 0) {
                        appliedPurchaseReduction = Math.round(Math.min(Number(linkedPurchase.remaining_balance), computedTotal) * 100) / 100;
                        if (appliedPurchaseReduction > 0) {
                            await prTxRun(
                                `UPDATE purchases SET remaining_balance = MAX(0, remaining_balance - ?) WHERE id = ?`,
                                [appliedPurchaseReduction, linkedPurchase.id]
                            );
                            await prTxRun(
                                `UPDATE purchase_returns SET applied_purchase_reduction = ? WHERE id = ?`,
                                [appliedPurchaseReduction, returnId]
                            );
                            await prTxRun(
                                `INSERT INTO purchase_return_allocations (purchase_return_id, purchase_id, amount, created_at)
                                 VALUES (?, ?, ?, ?)`,
                                [returnId, linkedPurchase.id, appliedPurchaseReduction, returnNow]
                            );
                        }
                    }
                }

                await prTxRun("COMMIT");
                invalidateProductsCache();
                logAudit(req.user.id, req.user.username, 'PURCHASE_RETURN', 'purchase_returns', returnId, `Debit Note ${dnNumber}: Returned Rs. ${computedTotal} (Method: ${cleanMethod})`);
                syncEngine.enqueueSync('PURCHASE_RETURN', 'purchase_returns', returnId, { ...req.body, returnId, debit_note_no: dnNumber, total_amount: computedTotal });

                return {
                    status: 200,
                    body: {
                        success: true,
                        returnId,
                        debit_note_no: dnNumber,
                        total_amount: computedTotal,
                        applied_purchase_reduction: appliedPurchaseReduction
                    }
                };
            } catch (txErr) {
                try { await prTxRun("ROLLBACK"); } catch (_) {}
                throw txErr;
            }
        });

        return res.status(result.status).json(result.body);
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// Admin-Only Edit Purchase Return (Atomic Reversal + Re-Application of Stock, Ledger, Payments & Bill Allocation)
app.put('/api/purchases/returns/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { items, refund_method = 'credit', remarks } = req.body;
    const cleanMethod = refund_method === 'cash' ? 'cash' : 'credit';

    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'At least one return item is required' });
    }

    const normalizedItems = items.map(it => ({
        purchase_item_id: it.purchase_item_id ? Number(it.purchase_item_id) : null,
        variant_id: Number(it.variant_id),
        packaging_type_id: Number(it.packaging_type_id),
        quantity: Number(it.quantity),
        return_price: Number(it.return_price)
    }));

    for (const it of normalizedItems) {
        if (!it.variant_id || !it.packaging_type_id || !(it.quantity > 0) || !(it.return_price >= 0)) {
            return res.status(400).json({ error: 'Each return item must have valid product, packaging, positive quantity, and non-negative rate' });
        }
    }

    const computedTotal = Math.round(normalizedItems.reduce((sum, it) => sum + (it.quantity * it.return_price), 0) * 100) / 100;
    if (!(computedTotal > 0)) {
        return res.status(400).json({ error: 'Total return value must be greater than 0' });
    }

    let factorMap;
    try {
        factorMap = await resolveServerConversionFactors(normalizedItems);
    } catch (fErr) {
        return res.status(500).json({ error: fErr.message });
    }

    try {
        const result = await withPurchaseReturnLock(async () => {
            await prTxRun("BEGIN IMMEDIATE");
            try {
                const oldRet = await prTxGet("SELECT * FROM purchase_returns WHERE id = ?", [id]);
                if (!oldRet) {
                    await prTxRun("ROLLBACK");
                    return { status: 404, body: { error: 'Purchase return / Debit note not found' } };
                }
                if (oldRet.status === 'void') {
                    await prTxRun("ROLLBACK");
                    return { status: 400, body: { error: 'Cannot edit a voided Debit Note' } };
                }

                const dnNumber = `DN-${String(oldRet.id).padStart(5, '0')}`;
                const editNow = getLocalNow();
                const origDate = String(oldRet.created_at || getLocalDate()).slice(0, 10);
                const origCreatedAt = oldRet.created_at || editNow;

                // 1. Validate against Linked Purchase Bill (excluding this return's own old items)
                let linkedPurchase = null;
                if (oldRet.purchase_id) {
                    linkedPurchase = await prTxGet("SELECT * FROM purchases WHERE id = ?", [oldRet.purchase_id]);
                    if (linkedPurchase) {
                        const origPurchaseItems = await prTxAll(
                            "SELECT id, variant_id, packaging_type_id, quantity FROM purchase_items WHERE purchase_id = ?",
                            [linkedPurchase.id]
                        );
                        const otherPostedItems = await prTxAll(`
                            SELECT pri.purchase_item_id, pri.variant_id, pri.packaging_type_id, pri.quantity
                            FROM purchase_return_items pri
                            JOIN purchase_returns pr ON pr.id = pri.purchase_return_id
                            WHERE pr.purchase_id = ? AND pr.id != ? AND COALESCE(pr.status, 'posted') != 'void'
                        `, [linkedPurchase.id, oldRet.id]);

                        const remainingByItemId = new Map();
                        for (const pi of origPurchaseItems) {
                            const alreadyReturned = otherPostedItems
                                .filter(ri => ri.purchase_item_id ? Number(ri.purchase_item_id) === Number(pi.id) : (Number(ri.variant_id) === Number(pi.variant_id) && Number(ri.packaging_type_id) === Number(pi.packaging_type_id)))
                                .reduce((s, ri) => s + (Number(ri.quantity) || 0), 0);
                            remainingByItemId.set(Number(pi.id), Math.max(0, (Number(pi.quantity) || 0) - alreadyReturned));
                        }

                        for (const it of normalizedItems) {
                            let matchedPi = null;
                            if (it.purchase_item_id) {
                                matchedPi = origPurchaseItems.find(pi => Number(pi.id) === Number(it.purchase_item_id));
                            } else {
                                matchedPi = origPurchaseItems.find(pi => Number(pi.variant_id) === it.variant_id && Number(pi.packaging_type_id) === it.packaging_type_id);
                                if (matchedPi) it.purchase_item_id = matchedPi.id;
                            }
                            if (!matchedPi) {
                                await prTxRun("ROLLBACK");
                                return { status: 400, body: { error: 'Returned item does not belong to the linked purchase bill' } };
                            }
                            const avail = remainingByItemId.get(Number(matchedPi.id)) || 0;
                            if (it.quantity > avail + 1e-6) {
                                await prTxRun("ROLLBACK");
                                return {
                                    status: 400,
                                    body: { error: `Return quantity (${it.quantity}) exceeds maximum returnable quantity (${Math.round(avail * 10000) / 10000}) on this purchase bill` }
                                };
                            }
                            remainingByItemId.set(Number(matchedPi.id), Math.max(0, avail - it.quantity));
                        }
                    }
                }

                // 2. Reverse Old Stock
                const oldItems = await prTxAll(`
                    SELECT pri.*, COALESCE(pp.conversion_factor, 1) as current_conversion_factor
                    FROM purchase_return_items pri
                    LEFT JOIN product_packagings pp ON pp.variant_id = pri.variant_id AND pp.packaging_type_id = pri.packaging_type_id
                    WHERE pri.purchase_return_id = ?
                `, [oldRet.id]);

                for (const oi of oldItems) {
                    const oldEq = oi.equivalent_qty !== null && oi.equivalent_qty !== undefined
                        ? Number(oi.equivalent_qty)
                        : (Number(oi.quantity) || 0) * (Number(oi.current_conversion_factor) || 1);
                    await prTxRun(`UPDATE product_variants SET current_stock = COALESCE(current_stock, 0) + ? WHERE id = ?`, [oldEq, oi.variant_id]);
                    await prTxRun(`UPDATE inventory_stock SET quantity = COALESCE(quantity, 0) + ? WHERE variant_id = ?`, [oldEq, oi.variant_id]);
                }
                await prTxRun(`DELETE FROM purchase_return_items WHERE purchase_return_id = ?`, [oldRet.id]);
                await prTxRun(`DELETE FROM stock_movements WHERE reference_type = 'PURCHASE_RETURN' AND reference_id = ? AND movement_type = 'PURCHASE_RETURN'`, [String(oldRet.id)]);

                // 3. Reverse Old Financials
                if (oldRet.refund_method === 'cash') {
                    await prTxRun(
                        `DELETE FROM payments WHERE party_type = 'supplier' AND party_id = ? AND reference_no = ? AND amount < 0`,
                        [oldRet.supplier_id, dnNumber]
                    );
                } else {
                    await prTxRun(`UPDATE suppliers SET balance = balance + ? WHERE id = ?`, [oldRet.total_amount, oldRet.supplier_id]);
                    const oldAllocs = await prTxAll(`SELECT * FROM purchase_return_allocations WHERE purchase_return_id = ?`, [oldRet.id]);
                    for (const alloc of oldAllocs) {
                        await prTxRun(`UPDATE purchases SET remaining_balance = remaining_balance + ? WHERE id = ?`, [alloc.amount, alloc.purchase_id]);
                    }
                    await prTxRun(`DELETE FROM purchase_return_allocations WHERE purchase_return_id = ?`, [oldRet.id]);
                }
                await prTxRun(`DELETE FROM supplier_ledger WHERE return_id = ?`, [oldRet.id]);

                // 4. Update Purchase Return Header
                const cleanRemarks = (remarks !== undefined && String(remarks).trim() !== '') ? String(remarks).trim() : (oldRet.remarks || 'Supplier purchase return');
                await prTxRun(
                    `UPDATE purchase_returns SET total_amount = ?, refund_method = ?, remarks = ?, applied_purchase_reduction = 0 WHERE id = ?`,
                    [computedTotal, cleanMethod, cleanRemarks, oldRet.id]
                );

                // 5. Apply New Items + Stock Deduction
                for (const it of normalizedItems) {
                    const factor = getAuthoritativeFactor(factorMap, it.variant_id, it.packaging_type_id);
                    const equivalentQty = Math.round((it.quantity * factor) * 10000) / 10000;

                    await prTxRun(
                        `INSERT INTO purchase_return_items (uuid, purchase_return_id, purchase_item_id, variant_id, packaging_type_id, quantity, equivalent_qty, return_price, created_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [generateUUID(), oldRet.id, it.purchase_item_id || null, it.variant_id, it.packaging_type_id, it.quantity, equivalentQty, it.return_price, origCreatedAt]
                    );
                    await prTxRun(`UPDATE product_variants SET current_stock = MAX(0, COALESCE(current_stock, 0) - ?) WHERE id = ?`, [equivalentQty, it.variant_id]);
                    await prTxRun(`UPDATE inventory_stock SET quantity = MAX(0, COALESCE(quantity, 0) - ?) WHERE variant_id = ?`, [equivalentQty, it.variant_id]);
                    await prTxRun(
                        `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, notes, user_id, created_at)
                         VALUES (?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?)`,
                        [generateUUID(), it.variant_id, it.packaging_type_id, it.quantity, equivalentQty, -equivalentQty, String(oldRet.id), `Debit Note ${dnNumber} (edited) to supplier #${oldRet.supplier_id}`, req.user.id, origCreatedAt]
                    );
                }

                // 6. Apply New Financial Settlement
                let appliedPurchaseReduction = 0;
                if (cleanMethod === 'cash') {
                    await prTxRun(
                        `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                         VALUES (?, 'supplier', ?, ?, 'cash', ?, ?, 'desktop', ?, ?, ?)`,
                        [generateUUID(), oldRet.supplier_id, -computedTotal, dnNumber, req.user.id, `Supplier Cash Refund for Debit Note ${dnNumber}`, origDate, origCreatedAt]
                    );
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return', 'cash', ?, ?, ?)`,
                        [generateUUID(), oldRet.supplier_id, oldRet.purchase_id || null, oldRet.id, computedTotal, `Debit Note ${dnNumber} - Goods Returned`, origDate, origCreatedAt]
                    );
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return_cash_refund', 'cash', ?, ?, ?)`,
                        [generateUUID(), oldRet.supplier_id, oldRet.purchase_id || null, oldRet.id, computedTotal, `Cash Refund Received for Debit Note ${dnNumber}`, origDate, origCreatedAt]
                    );
                } else {
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return', 'credit', ?, ?, ?)`,
                        [generateUUID(), oldRet.supplier_id, oldRet.purchase_id || null, oldRet.id, computedTotal, `Debit Note ${dnNumber} - Payable Reduced`, origDate, origCreatedAt]
                    );
                    await prTxRun(`UPDATE suppliers SET balance = balance - ? WHERE id = ?`, [computedTotal, oldRet.supplier_id]);

                    if (oldRet.purchase_id) {
                        const freshPur = await prTxGet("SELECT id, remaining_balance FROM purchases WHERE id = ?", [oldRet.purchase_id]);
                        if (freshPur && Number(freshPur.remaining_balance || 0) > 0) {
                            appliedPurchaseReduction = Math.round(Math.min(Number(freshPur.remaining_balance), computedTotal) * 100) / 100;
                            if (appliedPurchaseReduction > 0) {
                                await prTxRun(`UPDATE purchases SET remaining_balance = MAX(0, remaining_balance - ?) WHERE id = ?`, [appliedPurchaseReduction, freshPur.id]);
                                await prTxRun(`UPDATE purchase_returns SET applied_purchase_reduction = ? WHERE id = ?`, [appliedPurchaseReduction, oldRet.id]);
                                await prTxRun(
                                    `INSERT INTO purchase_return_allocations (purchase_return_id, purchase_id, amount, created_at)
                                     VALUES (?, ?, ?, ?)`,
                                    [oldRet.id, freshPur.id, appliedPurchaseReduction, editNow]
                                );
                            }
                        }
                    }
                }

                await prTxRun("COMMIT");
                invalidateProductsCache();
                logAudit(req.user.id, req.user.username, 'EDIT_PURCHASE_RETURN', 'purchase_returns', oldRet.id, `Edited Debit Note ${dnNumber}: Old Rs. ${oldRet.total_amount} (${oldRet.refund_method}) -> New Rs. ${computedTotal} (${cleanMethod})`);

                return {
                    status: 200,
                    body: {
                        success: true,
                        returnId: oldRet.id,
                        debit_note_no: dnNumber,
                        total_amount: computedTotal,
                        applied_purchase_reduction: appliedPurchaseReduction
                    }
                };
            } catch (txErr) {
                try { await prTxRun("ROLLBACK"); } catch (_) {}
                throw txErr;
            }
        });

        return res.status(result.status).json(result.body);
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// Admin-Only Void Purchase Return (Never Hard-Deletes; Posts Reversing Transactions)
app.post('/api/purchases/returns/:id/void', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const reason = String(req.body?.reason || 'Reversed by administrator').trim();

    try {
        const result = await withPurchaseReturnLock(async () => {
            await prTxRun("BEGIN IMMEDIATE");
            try {
                const ret = await prTxGet("SELECT * FROM purchase_returns WHERE id = ?", [id]);
                if (!ret) {
                    await prTxRun("ROLLBACK");
                    return { status: 404, body: { error: 'Purchase return / Debit note not found' } };
                }
                if (ret.status === 'void') {
                    await prTxRun("ROLLBACK");
                    return { status: 400, body: { error: 'This Debit Note has already been voided' } };
                }

                const dnNumber = `DN-${String(ret.id).padStart(5, '0')}`;
                const returnNow = getLocalNow();
                const returnDate = getLocalDate();

                const retItems = await prTxAll(`
                    SELECT pri.*, COALESCE(pp.conversion_factor, 1) as current_conversion_factor
                    FROM purchase_return_items pri
                    LEFT JOIN product_packagings pp ON pp.variant_id = pri.variant_id AND pp.packaging_type_id = pri.packaging_type_id
                    WHERE pri.purchase_return_id = ?
                `, [ret.id]);

                const allocations = await prTxAll(
                    "SELECT * FROM purchase_return_allocations WHERE purchase_return_id = ?",
                    [ret.id]
                );

                // 1. Mark Return as Void (preserve audit trail)
                await prTxRun(
                    `UPDATE purchase_returns
                     SET status = 'void', voided_at = ?, voided_by = ?, void_reason = ?,
                         remarks = COALESCE(remarks, '') || ' [VOIDED: ' || ? || ']'
                     WHERE id = ?`,
                    [returnNow, req.user.id, reason, reason, ret.id]
                );

                // 2. Restore Stock (exact equivalent_qty deducted at posting time)
                for (const it of retItems) {
                    const eqQty = it.equivalent_qty !== null && it.equivalent_qty !== undefined
                        ? Number(it.equivalent_qty)
                        : (Number(it.quantity) || 0) * (Number(it.current_conversion_factor) || 1);

                    await prTxRun(
                        `UPDATE product_variants SET current_stock = COALESCE(current_stock, 0) + ? WHERE id = ?`,
                        [eqQty, it.variant_id]
                    );
                    await prTxRun(
                        `UPDATE inventory_stock SET quantity = COALESCE(quantity, 0) + ? WHERE variant_id = ?`,
                        [eqQty, it.variant_id]
                    );
                    await prTxRun(
                        `INSERT INTO stock_movements (uuid, variant_id, packaging_type_id, movement_type, quantity, equivalent_qty, quantity_delta, reference_id, reference_type, notes, user_id, created_at)
                         VALUES (?, ?, ?, 'PURCHASE_RETURN_VOID', ?, ?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?)`,
                        [generateUUID(), it.variant_id, it.packaging_type_id, it.quantity, eqQty, eqQty, String(ret.id), `Void reversal of Debit Note ${dnNumber}`, req.user.id, returnNow]
                    );
                }

                // 3. Reverse Financial Settlement
                if (ret.refund_method === 'cash') {
                    // Reverse Cash Drawer Inflow (+total_amount offsets original -total_amount)
                    await prTxRun(
                        `INSERT INTO payments (uuid, party_type, party_id, amount, payment_method, reference_no, user_id, device_id, notes, payment_date, created_at)
                         VALUES (?, 'supplier', ?, ?, 'cash', ?, ?, 'desktop', ?, ?, ?)`,
                        [generateUUID(), ret.supplier_id, ret.total_amount, `VOID-${dnNumber}`, req.user.id, `Void Reversal of Cash Refund for Debit Note ${dnNumber}`, returnDate, returnNow]
                    );

                    // Paired reversing ledger entries (net 0 on payable, fully traceable)
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return_void', 'cash', ?, ?, ?)`,
                        [generateUUID(), ret.supplier_id, ret.purchase_id || null, ret.id, ret.total_amount, `Void Reversal of Debit Note ${dnNumber} - Goods Return Cancelled`, returnDate, returnNow]
                    );
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return_cash_refund_void', 'cash', ?, ?, ?)`,
                        [generateUUID(), ret.supplier_id, ret.purchase_id || null, ret.id, ret.total_amount, `Void Reversal of Cash Refund for Debit Note ${dnNumber}`, returnDate, returnNow]
                    );
                } else {
                    // Credit Return Void: Restore Supplier Payable Balance
                    await prTxRun(
                        `UPDATE suppliers SET balance = balance + ? WHERE id = ?`,
                        [ret.total_amount, ret.supplier_id]
                    );
                    await prTxRun(
                        `INSERT INTO supplier_ledger (uuid, supplier_id, purchase_id, return_id, amount, type, refund_method, description, payment_date, created_at)
                         VALUES (?, ?, ?, ?, ?, 'return_void', 'adjustment', ?, ?, ?)`,
                        [generateUUID(), ret.supplier_id, ret.purchase_id || null, ret.id, ret.total_amount, `Void Reversal of Debit Note ${dnNumber}`, returnDate, returnNow]
                    );

                    // Restore exact linked purchase remaining_balance allocations
                    for (const alloc of allocations) {
                        await prTxRun(
                            `UPDATE purchases SET remaining_balance = remaining_balance + ? WHERE id = ?`,
                            [alloc.amount, alloc.purchase_id]
                        );
                    }
                }

                await prTxRun("COMMIT");
                invalidateProductsCache();
                logAudit(req.user.id, req.user.username, 'VOID_PURCHASE_RETURN', 'purchase_returns', ret.id, `Voided Debit Note ${dnNumber} (Rs. ${ret.total_amount}) — ${reason}`);

                return {
                    status: 200,
                    body: {
                        success: true,
                        debit_note_no: dnNumber,
                        message: `Debit Note ${dnNumber} voided and reversed successfully`
                    }
                };
            } catch (txErr) {
                try { await prTxRun("ROLLBACK"); } catch (_) {}
                throw txErr;
            }
        });

        return res.status(result.status).json(result.body);
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// ─── CLOUD SERVER SYNC INGEST & PULL (IDEMPOTENCY & CONFLICT HANDLING) ──────
app.post('/api/sync/ingest', (req, res) => {
    const { uuid, operation_type, entity_name, entity_id, payload, device_id } = req.body;
    if (!uuid || !operation_type) {
        return res.status(400).json({ error: 'UUID and operation_type required for sync transaction' });
    }

    // Check Idempotency: Has this UUID already been processed?
    db.get("SELECT uuid FROM audit_logs WHERE uuid = ? OR details LIKE ?", [uuid, `%${uuid}%`], (err, exists) => {
        if (exists) {
            console.log(`[Sync Ingest] Idempotent hit: ${uuid} already processed.`);
            return res.json({ success: true, idempotent: true, message: 'Transaction already applied' });
        }

        // Apply transaction and detect stock conflict
        logAudit(1, 'SyncEngine', `SYNC_${operation_type}`, entity_name, entity_id, { uuid, payload, device_id }, device_id);

        res.json({ success: true, processedUuid: uuid, conflict: false });
    });
});

app.get('/api/sync/pull', (req, res) => {
    const since = req.query.since || '1970-01-01';
    db.all("SELECT * FROM products WHERE created_at >= ?", [since], (err, products) => {
        db.all("SELECT * FROM categories WHERE created_at >= ?", [since], (err, categories) => {
            db.all("SELECT * FROM packaging_types WHERE created_at >= ?", [since], (err, packagingTypes) => {
                res.json({ products: products || [], categories: categories || [], packagingTypes: packagingTypes || [] });
            });
        });
    });
});

// ─── DATABASE LOCAL BACKUP & RESTORE (ADMIN ONLY) ───────────────────────────
const appDataDir = path.join(userDataPath, 'HilalWholesalerShop');
const defaultBackupDir = fs.existsSync(path.join(__dirname, '..', 'Backups'))
    ? path.join(__dirname, '..', 'Backups')
    : path.join(appDataDir, 'Backups');

try {
    if (!fs.existsSync(defaultBackupDir)) fs.mkdirSync(defaultBackupDir, { recursive: true });
} catch (e) {
    try {
        const fallback = path.join(appDataDir, 'Backups');
        if (!fs.existsSync(fallback)) fs.mkdirSync(fallback, { recursive: true });
    } catch (e2) { }
}

function getLiveDbPath() {
    if (db.filename && fs.existsSync(db.filename)) return db.filename;
    if (db.dbPath && fs.existsSync(db.dbPath)) return db.dbPath;
    const candidates = [
        path.join(appDataDir, 'wholesale.db'),
        path.join(__dirname, 'wholesale.db'),
        path.join(__dirname, '..', 'wholesale.db'),
        path.join(process.cwd(), 'wholesale.db')
    ];
    for (const c of candidates) {
        if (fs.existsSync(c)) return c;
    }
    return path.join(appDataDir, 'wholesale.db');
}

function getEffectiveBackupDir(requestedDir, callback) {
    if (requestedDir && typeof requestedDir === 'string' && requestedDir.trim()) {
        const dest = path.resolve(requestedDir.trim());
        try {
            if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
            return callback(null, dest);
        } catch (e) {
            console.warn('[Backup] Could not create requested directory:', dest, e.message);
        }
    }
    db.get("SELECT value FROM settings WHERE key = 'local_backup_folder'", [], (err, row) => {
        let dest = (row && row.value && row.value.trim()) ? path.resolve(row.value.trim()) : defaultBackupDir;
        try {
            if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
        } catch (e) {
            console.warn('[Backup] Saved backup folder inaccessible, falling back to default:', dest, e.message);
            dest = defaultBackupDir;
            try {
                if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
            } catch (err2) {
                dest = path.join(appDataDir, 'Backups');
                try { if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true }); } catch (err3) { }
            }
        }
        callback(null, dest);
    });
}

// Configure and persist Local Backup destination folder
app.post('/api/backup/folder', authenticateToken, requireAdmin, (req, res) => {
    const { folderPath } = req.body;
    if (!folderPath || typeof folderPath !== 'string' || !folderPath.trim()) {
        return res.status(400).json({ error: 'Valid folder path is required' });
    }
    const cleanPath = path.resolve(folderPath.trim());
    try {
        if (!fs.existsSync(cleanPath)) {
            fs.mkdirSync(cleanPath, { recursive: true });
        }
        const testFile = path.join(cleanPath, `.test_write_${Date.now()}`);
        fs.writeFileSync(testFile, 'test');
        fs.unlinkSync(testFile);
    } catch (e) {
        return res.status(400).json({ error: `Cannot write to selected folder: ${e.message}` });
    }

    db.run("INSERT INTO settings (key, value) VALUES ('local_backup_folder', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [cleanPath], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        logAudit(req.user.id, req.user.username, 'UPDATE_BACKUP_FOLDER', 'settings', null, `Changed backup folder to: ${cleanPath}`);
        res.json({ success: true, folderPath: cleanPath, message: 'Backup destination folder updated successfully!' });
    });
});

app.post('/api/system/backup', authenticateToken, requireAdmin, (req, res) => {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupFileName = `wholesale-backup-${timestamp}.db`;
    const requestedFolder = req.body && req.body.targetFolder;

    getEffectiveBackupDir(requestedFolder, (dirErr, destDir) => {
        if (dirErr || !destDir) {
            return res.status(500).json({ error: 'Failed to access or create backup folder.' });
        }

        const targetPath = path.join(destDir, backupFileName);
        const currentDbPath = getLiveDbPath();

        if (fs.existsSync(currentDbPath)) {
            // Safe atomic live snapshot via VACUUM INTO for zero locking and minimum size
            db.run('VACUUM INTO ?', [targetPath], (vErr) => {
                if (!vErr && fs.existsSync(targetPath)) {
                    const stats = fs.statSync(targetPath);
                    logAudit(req.user.id, req.user.username, 'CREATE_BACKUP', 'system', null, backupFileName);
                    return res.json({
                        success: true,
                        backupFileName,
                        path: targetPath,
                        targetFolder: destDir,
                        size: stats.size,
                        sizeFormatted: (stats.size > 1024 * 1024)
                            ? (stats.size / (1024 * 1024)).toFixed(2) + ' MB'
                            : (stats.size / 1024).toFixed(1) + ' KB'
                    });
                }
                // Fallback to copyFile if VACUUM INTO encounters file-system constraints
                fs.copyFile(currentDbPath, targetPath, (cErr) => {
                    if (cErr) return res.status(500).json({ error: cErr.message });
                    const stats = fs.statSync(targetPath);
                    logAudit(req.user.id, req.user.username, 'CREATE_BACKUP', 'system', null, backupFileName);
                    res.json({
                        success: true,
                        backupFileName,
                        path: targetPath,
                        targetFolder: destDir,
                        size: stats.size,
                        sizeFormatted: (stats.size > 1024 * 1024)
                            ? (stats.size / (1024 * 1024)).toFixed(2) + ' MB'
                            : (stats.size / 1024).toFixed(1) + ' KB'
                    });
                });
            });
        } else {
            res.status(404).json({ error: `Live database file not found at ${currentDbPath}` });
        }
    });
});

app.post('/api/system/compact', authenticateToken, requireAdmin, (req, res) => {
    const currentDbPath = getLiveDbPath();
    let sizeBefore = 0;
    try {
        if (fs.existsSync(currentDbPath)) sizeBefore = fs.statSync(currentDbPath).size;
    } catch (e) { }

    if (typeof db.cleanAndCompactDatabase === 'function') {
        db.cleanAndCompactDatabase((err) => {
            if (err) return res.status(500).json({ error: err.message });
            let sizeAfter = 0;
            try {
                if (fs.existsSync(currentDbPath)) sizeAfter = fs.statSync(currentDbPath).size;
            } catch (e) { }
            const freedBytes = Math.max(0, sizeBefore - sizeAfter);
            logAudit(req.user.id, req.user.username, 'COMPACT_DATABASE', 'system', null, `Freed: ${(freedBytes / 1024).toFixed(1)} KB`);
            res.json({
                success: true,
                sizeBeforeBytes: sizeBefore,
                sizeAfterBytes: sizeAfter,
                sizeBeforeFormatted: (sizeBefore / 1024 / 1024).toFixed(2) + ' MB',
                sizeAfterFormatted: (sizeAfter / 1024 / 1024).toFixed(2) + ' MB',
                freedFormatted: (freedBytes / 1024).toFixed(1) + ' KB'
            });
        });
    } else {
        db.run('VACUUM', (err) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ success: true, message: 'Database vacuumed successfully' });
        });
    }
});

app.get('/api/system/backups', authenticateToken, requireAdmin, (req, res) => {
    getEffectiveBackupDir(req.query.folder, (err, folder) => {
        try {
            if (!fs.existsSync(folder)) return res.json({ files: [], currentFolder: folder, defaultFolder: defaultBackupDir });
            const files = fs.readdirSync(folder).filter(f => f.endsWith('.db')).map(f => {
                const stats = fs.statSync(path.join(folder, f));
                return { fileName: f, size: stats.size, createdAt: stats.birthtime, path: path.join(folder, f) };
            }).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            res.json({ files, currentFolder: folder, defaultFolder: defaultBackupDir });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
});

// Native Windows Folder Browser helper for Admin Backup configuration
app.post('/api/system/browse-folder', authenticateToken, requireAdmin, (req, res) => {
    const { exec } = require('child_process');
    const psCmd = `powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Select Hilal Shop Database Backup Folder'; $f.ShowNewFolderButton = $true; if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }"`;

    exec(psCmd, { windowsHide: false, timeout: 60000 }, (err, stdout) => {
        if (err || !stdout || !stdout.trim()) {
            return res.json({ canceled: true });
        }
        res.json({ canceled: false, folderPath: stdout.trim() });
    });
});

// ─── COMPREHENSIVE BACKUP & NODEMAILER ONLINE BACKUP ENGINE ─────────────────
// 1. Backup Status Overview
app.get('/api/backup/status', authenticateToken, requireAdmin, (req, res) => {
    const currentDbPath = getLiveDbPath();
    let dbSize = 0;
    try {
        if (fs.existsSync(currentDbPath)) dbSize = fs.statSync(currentDbPath).size;
    } catch (e) { }

    getEffectiveBackupDir(null, (dirErr, folder) => {
        let localFiles = [];
        if (fs.existsSync(folder)) {
            try {
                localFiles = fs.readdirSync(folder).filter(f => f.endsWith('.db')).map(f => {
                    const stats = fs.statSync(path.join(folder, f));
                    return { fileName: f, size: stats.size, createdAt: stats.birthtime, path: path.join(folder, f) };
                }).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            } catch (e) { }
        }

        db.get(`
            SELECT 
                (SELECT COUNT(*) FROM sales) as totalSales,
                (SELECT COUNT(*) FROM customers) as totalCustomers,
                (SELECT COUNT(*) FROM products) as totalProducts
        `, [], (err, counts) => {
            db.all("SELECT key, value FROM settings WHERE key LIKE 'backup_%' OR key LIKE 'local_backup_%' OR key = 'shop_name'", [], (sErr, settingsRows) => {
                const map = {};
                (settingsRows || []).forEach(r => { map[r.key] = r.value; });

                res.json({
                    dbPath: currentDbPath,
                    dbSize,
                    dbSizeFormatted: (dbSize / (1024 * 1024)).toFixed(2) + ' MB',
                    totalSales: counts?.totalSales || 0,
                    totalCustomers: counts?.totalCustomers || 0,
                    totalProducts: counts?.totalProducts || 0,
                    localBackupsCount: localFiles.length,
                    lastLocalBackup: localFiles[0] || null,
                    localAutoEnabled: map['local_backup_auto_enabled'] !== 'false',
                    localBackupTime: map['local_backup_time'] || '23:59',
                    localBackupFolder: map['local_backup_folder'] || folder,
                    lastLocalBackupAt: map['local_backup_last_run_at'] || (localFiles[0] ? localFiles[0].createdAt : null),
                    backupDir: folder,
                    defaultBackupDir,
                    lastEmailBackupAt: map['backup_last_email_sent_at'] || null,
                    emailConfigured: !!(map['backup_email_user'] && map['backup_email_pass']),
                    emailAutoEnabled: map['backup_email_auto_enabled'] === 'true',
                    recipientEmail: map['backup_email_recipient'] || map['backup_email_user'] || '',
                    senderEmail: map['backup_email_user'] || '',
                    service: map['backup_email_service'] || 'gmail',
                    shopName: map['shop_name'] || 'Hilal Foods Solutions'
                });
            });
        });
    });
});

// 2. Get Email Settings
app.get('/api/backup/settings', authenticateToken, requireAdmin, (req, res) => {
    db.all("SELECT key, value FROM settings WHERE key LIKE 'backup_email_%' OR key = 'backup_last_email_sent_at'", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        const map = {};
        (rows || []).forEach(r => { map[r.key] = r.value; });
        res.json({
            service: map['backup_email_service'] || 'gmail',
            host: map['backup_email_host'] || 'smtp.gmail.com',
            port: map['backup_email_port'] || '465',
            secure: map['backup_email_secure'] !== 'false',
            user: map['backup_email_user'] || '',
            recipient: map['backup_email_recipient'] || '',
            autoEnabled: map['backup_email_auto_enabled'] === 'true',
            hasPassword: !!map['backup_email_pass'],
            lastEmailBackupAt: map['backup_last_email_sent_at'] || null
        });
    });
});

// 3. Save Email Settings
app.post('/api/backup/settings', authenticateToken, requireAdmin, (req, res) => {
    const { service, host, port, secure, user, pass, recipient, autoEnabled } = req.body;

    const updates = [
        ['backup_email_service', service || 'gmail'],
        ['backup_email_host', host || 'smtp.gmail.com'],
        ['backup_email_port', String(port || '465')],
        ['backup_email_secure', String(secure !== false)],
        ['backup_email_user', (user || '').trim()],
        ['backup_email_recipient', (recipient || '').trim()],
        ['backup_email_auto_enabled', String(autoEnabled === true)]
    ];

    if (pass && pass.trim()) {
        updates.push(['backup_email_pass', pass.trim()]);
    }

    const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    db.serialize(() => {
        updates.forEach(([k, v]) => stmt.run(k, v));
        stmt.finalize((err) => {
            if (err) return res.status(500).json({ error: err.message });
            logAudit(req.user.id, req.user.username, 'UPDATE_BACKUP_SETTINGS', 'settings', null, `Updated email backup settings (service: ${service}, user: ${user})`);
            res.json({ success: true, message: 'Backup email settings saved successfully' });
        });
    });
});

// 3b. Save Backup Schedule Settings (Auto-Backup Time & Toggles)
app.post('/api/backup/schedule', authenticateToken, requireAdmin, (req, res) => {
    const { localAutoEnabled, localBackupTime, emailAutoEnabled } = req.body;

    const updates = [
        ['local_backup_auto_enabled', String(localAutoEnabled !== false)],
        ['local_backup_time', (localBackupTime || '23:59').trim()],
        ['backup_email_auto_enabled', String(emailAutoEnabled === true)]
    ];

    const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    db.serialize(() => {
        updates.forEach(([k, v]) => stmt.run(k, v));
        stmt.finalize((err) => {
            if (err) return res.status(500).json({ error: err.message });
            try {
                schedulerService.scheduleAutoBackupJob();
            } catch (e) {
                console.error('Failed to reschedule auto backup:', e);
            }
            logAudit(req.user.id, req.user.username, 'UPDATE_BACKUP_SCHEDULE', 'settings', null, `Auto backup: ${localAutoEnabled}, time: ${localBackupTime}`);
            res.json({ success: true, message: 'Automated backup schedule saved and active!' });
        });
    });
});

// 4. Test Email Connection
app.post('/api/backup/test-email', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { service, host, port, secure, user, pass, recipient } = req.body;

        let emailUser = user;
        let emailPass = pass;
        let emailHost = host;
        let emailPort = port;
        let emailSecure = secure;
        let emailServiceType = service;
        let emailRecipient = recipient;

        // If password not passed in body, fetch saved password from settings
        if (!emailPass) {
            const savedSettings = await new Promise((resolve) => {
                db.all("SELECT key, value FROM settings WHERE key LIKE 'backup_email_%'", [], (e, rows) => {
                    const m = {};
                    (rows || []).forEach(r => { m[r.key] = r.value; });
                    resolve(m);
                });
            });
            emailPass = savedSettings['backup_email_pass'] || '';
            if (!emailUser) emailUser = savedSettings['backup_email_user'] || '';
            if (!emailRecipient) emailRecipient = savedSettings['backup_email_recipient'] || emailUser;
            if (!emailServiceType) emailServiceType = savedSettings['backup_email_service'] || 'gmail';
            if (!emailHost) emailHost = savedSettings['backup_email_host'] || 'smtp.gmail.com';
            if (!emailPort) emailPort = savedSettings['backup_email_port'] || '465';
        }

        if (!emailUser || !emailPass) {
            return res.status(400).json({ error: 'Sender email and App Password are required to test connection.' });
        }

        const config = {
            service: emailServiceType || 'gmail',
            host: emailHost || 'smtp.gmail.com',
            port: parseInt(emailPort, 10) || 465,
            secure: emailSecure !== false,
            user: emailUser,
            pass: emailPass
        };

        await emailService.sendTestEmail(config, emailRecipient || emailUser);
        logAudit(req.user.id, req.user.username, 'TEST_EMAIL_BACKUP', 'system', null, `Sent test email to ${emailRecipient || emailUser}`);
        res.json({ success: true, message: `Test email sent successfully to ${emailRecipient || emailUser}!` });
    } catch (err) {
        console.error('[Backup Email Test Error]:', err);
        res.status(500).json({ error: err.message || 'Failed to send test email' });
    }
});

// 5. Send Live Database Backup via Email (Nodemailer)
app.post('/api/backup/send-email', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { recipient: reqRecipient, customNotes } = req.body || {};

        // 1. Fetch saved SMTP config and shop summary
        const [savedSettings, counts] = await Promise.all([
            new Promise(resolve => {
                db.all("SELECT key, value FROM settings WHERE key LIKE 'backup_email_%' OR key = 'shop_name'", [], (e, rows) => {
                    const m = {};
                    (rows || []).forEach(r => { m[r.key] = r.value; });
                    resolve(m);
                });
            }),
            new Promise(resolve => {
                db.get(`
                    SELECT 
                        (SELECT COUNT(*) FROM sales) as totalSales,
                        (SELECT COUNT(*) FROM customers) as totalCustomers,
                        (SELECT COUNT(*) FROM products) as totalProducts
                `, [], (e, r) => resolve(r || {}));
            })
        ]);

        const emailUser = savedSettings['backup_email_user'];
        const emailPass = savedSettings['backup_email_pass'];
        const emailRecipient = reqRecipient || savedSettings['backup_email_recipient'] || emailUser;

        if (!emailUser || !emailPass) {
            return res.status(400).json({
                error: 'Email settings not configured. Please enter your Sender Email and App Password in the Email Settings section.'
            });
        }

        if (!emailRecipient) {
            return res.status(400).json({ error: 'Recipient email address is required.' });
        }

        // 2. Create fresh database snapshot in Backups folder
        const now = new Date();
        const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const backupFileName = `wholesale-backup-${timestamp}.db`;
        const targetPath = path.join(defaultBackupDir, backupFileName);
        const currentDbPath = getLiveDbPath();

        await new Promise((resolve, reject) => {
            db.run('VACUUM INTO ?', [targetPath], (vErr) => {
                if (!vErr && fs.existsSync(targetPath)) return resolve();
                fs.copyFile(currentDbPath, targetPath, (cErr) => {
                    if (cErr) return reject(cErr);
                    resolve();
                });
            });
        });

        const fileStats = fs.statSync(targetPath);
        const sizeFormatted = fileStats.size > 1024 * 1024
            ? `${(fileStats.size / (1024 * 1024)).toFixed(2)} MB`
            : `${(fileStats.size / 1024).toFixed(1)} KB`;

        // 3. Send via Nodemailer
        const emailConfig = {
            service: savedSettings['backup_email_service'] || 'gmail',
            host: savedSettings['backup_email_host'] || 'smtp.gmail.com',
            port: parseInt(savedSettings['backup_email_port'], 10) || 465,
            secure: savedSettings['backup_email_secure'] !== 'false',
            user: emailUser,
            pass: emailPass
        };

        await emailService.sendBackupEmail(emailConfig, emailRecipient, targetPath, {
            shop_name: savedSettings['shop_name'] || 'Hilal Foods Solutions',
            totalSales: counts.totalSales,
            totalCustomers: counts.totalCustomers,
            totalProducts: counts.totalProducts,
            customNotes
        });

        // 4. Update last sent timestamp
        const nowIso = new Date().toISOString();
        db.run("INSERT INTO settings (key, value) VALUES ('backup_last_email_sent_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [nowIso]);
        logAudit(req.user.id, req.user.username, 'SEND_EMAIL_BACKUP', 'system', null, `Sent backup ${backupFileName} (${sizeFormatted}) to ${emailRecipient}`);

        res.json({
            success: true,
            message: `Database backup (${sizeFormatted}) successfully sent to ${emailRecipient}!`,
            fileName: backupFileName,
            filePath: targetPath,
            size: fileStats.size,
            sizeFormatted,
            recipient: emailRecipient,
            sentAt: nowIso
        });
    } catch (err) {
        console.error('[Send Backup Email Error]:', err);
        res.status(500).json({ error: err.message || 'Failed to send backup email' });
    }
});

// 5.5 Direct Download Live Database Backup File (Standard browser download like Restaurant Management System)
app.get('/api/backup', (req, res) => {
    const currentDbPath = getLiveDbPath();
    if (fs.existsSync(currentDbPath)) {
        const dateStr = new Date().toISOString().slice(0, 10);
        res.download(currentDbPath, `Hilal_Wholesaler_Backup_${dateStr}.db`, (err) => {
            if (err) {
                console.error('[Backup Download Error]:', err);
                if (!res.headersSent) res.status(500).json({ error: 'Failed to download database backup.' });
            }
        });
    } else {
        res.status(404).json({ error: 'Live database file not found.' });
    }
});

// 6. Direct Browser Download of Backup File
app.get('/api/backup/download/:fileName', (req, res) => {
    const rawFileName = req.params.fileName;
    const safeFileName = path.basename(rawFileName);

    getEffectiveBackupDir(req.query.folder, (dirErr, effectiveFolder) => {
        const candidatePaths = [
            path.join(effectiveFolder, safeFileName),
            path.join(defaultBackupDir, safeFileName),
            path.join(appDataDir, 'Backups', safeFileName),
            path.join(__dirname, '..', 'Backups', safeFileName)
        ];

        let filePath = candidatePaths.find(p => fs.existsSync(p));
        if (!filePath) {
            return res.status(404).json({ error: 'Requested backup file not found.' });
        }

        res.download(filePath, safeFileName, (err) => {
            if (err) {
                console.error('[Backup Download Error]:', err);
                if (!res.headersSent) res.status(500).json({ error: err.message });
            }
        });
    });
});

// 7. Delete Local Backup File
app.delete('/api/backup/:fileName', authenticateToken, requireAdmin, (req, res) => {
    const safeFileName = path.basename(req.params.fileName);

    getEffectiveBackupDir(req.query.folder, (dirErr, effectiveFolder) => {
        const candidatePaths = [
            path.join(effectiveFolder, safeFileName),
            path.join(defaultBackupDir, safeFileName),
            path.join(appDataDir, 'Backups', safeFileName),
            path.join(__dirname, '..', 'Backups', safeFileName)
        ];

        let filePath = candidatePaths.find(p => fs.existsSync(p));
        if (!filePath) {
            return res.status(404).json({ error: 'Backup file not found.' });
        }

        try {
            fs.unlinkSync(filePath);
            logAudit(req.user.id, req.user.username, 'DELETE_BACKUP', 'system', null, safeFileName);
            res.json({ success: true, message: `Backup file ${safeFileName} deleted successfully.` });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
});

// ─── LAN NETWORK INFO & CENTRALIZED GLOBAL SERVER PRINTER APIs ──────────────
app.get('/api/network-info', (req, res) => {
    try {
        const osMod = require('os');
        const ifaces = osMod.networkInterfaces() || {};
        const ips = [];
        Object.keys(ifaces).forEach((name) => {
            (ifaces[name] || []).forEach((info) => {
                if (info.family === 'IPv4' && !info.internal) {
                    ips.push({ interface: name, address: info.address });
                }
            });
        });
        // Prefer standard 192.168.x.x / 10.x.x.x LAN interfaces first
        const preferred = ips.find(i => /^192\.168\./.test(i.address))
            || ips.find(i => /^10\./.test(i.address))
            || ips[0]
            || { interface: 'localhost', address: '127.0.0.1' };

        res.json({
            hostname: osMod.hostname(),
            port: PORT,
            primaryIp: preferred.address,
            lanUrl: `http://${preferred.address}:${PORT}`,
            ips,
            hasServerPrinterBridge: typeof global.hilalServerPrintHandler === 'function'
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/print/server-printers', async (req, res) => {
    try {
        if (typeof global.hilalGetServerPrinters === 'function') {
            const printers = await global.hilalGetServerPrinters();
            return res.json({ available: true, printers: printers || [] });
        }
        return res.json({ available: false, printers: [] });
    } catch (err) {
        res.status(500).json({ error: err.message, printers: [] });
    }
});

app.post('/api/print/jobs', (req, res) => {
    const { html, printer_name, format = 'thermal', silent = true } = req.body || {};
    if (!html || !String(html).trim()) {
        return res.status(400).json({ error: 'HTML print payload is required.' });
    }
    if (typeof global.hilalServerPrintHandler !== 'function') {
        return res.status(503).json({ error: 'Global Server Printer is only available when the Main Server Desktop App is running.' });
    }

    const dispatchWithPrinter = (targetPrinter) => {
        // Acknowledge immediately (<20ms) so remote LAN device UI never freezes
        res.json({
            success: true,
            status: 'dispatched',
            printer: targetPrinter || 'System Default'
        });

        setImmediate(async () => {
            try {
                await global.hilalServerPrintHandler({
                    html,
                    printer_name: targetPrinter || null,
                    format,
                    silent: silent !== false
                });
            } catch (err) {
                console.error('[LAN Global Server Printer Error]:', err.message);
            }
        });
    };

    if (printer_name && String(printer_name).trim()) {
        return dispatchWithPrinter(String(printer_name).trim());
    }

    // Resolve configured Global Server Printer from settings table
    db.all("SELECT key, value FROM settings WHERE key IN ('global_server_printer', 'global_server_a4_printer', 'selected_printer', 'selected_a4_printer')", [], (err, rows) => {
        const map = {};
        (rows || []).forEach(r => { map[r.key] = (r.value || '').trim(); });
        let resolvedPrinter = '';
        if (format === 'a4') {
            resolvedPrinter = map.global_server_a4_printer || map.selected_a4_printer || '';
        } else {
            resolvedPrinter = map.global_server_printer || map.selected_printer || '';
        }
        if (resolvedPrinter === 'os_dialog' || resolvedPrinter === 'same_as_thermal') resolvedPrinter = '';
        dispatchWithPrinter(resolvedPrinter);
    });
});

// ─── SERVE FRONTEND STATIC BUILD FOR LAN MULTI-DEVICE BROWSER ACCESS ────────
const frontendOutDir = path.join(__dirname, '..', 'frontend', 'out');
const mountLanStaticRoutes = (expressApp) => {
    if (!fs.existsSync(frontendOutDir)) return;
    expressApp.use(express.static(frontendOutDir));
    const spaRoutes = [
        '/', '/login', '/pos', '/sales', '/inventory', '/products',
        '/customers', '/suppliers', '/purchases', '/payments',
        '/expenses', '/reports', '/backup', '/users', '/settings'
    ];
    spaRoutes.forEach((routePath) => {
        expressApp.get(routePath, (req, res) => {
            const subPath = routePath === '/' ? 'index.html' : path.join(routePath.replace(/^\//, ''), 'index.html');
            const candidate = path.join(frontendOutDir, subPath);
            if (fs.existsSync(candidate)) {
                return res.sendFile(candidate);
            }
            return res.sendFile(path.join(frontendOutDir, 'index.html'));
        });
    });
};

mountLanStaticRoutes(app);

// Bind to 0.0.0.0 only AFTER versioned database migrations have been verified
Promise.resolve(db.migrationsReady).then(() => {
    app.listen(PORT, '0.0.0.0', () => {
        console.log(`Hilal Wholesaler Express Server listening on http://0.0.0.0:${PORT} (LAN Ready)`);
        // Initialize WhatsApp & Reminder Scheduler in background
        setTimeout(() => {
            try {
                whatsappService.initWhatsApp();
                schedulerService.scheduleReminderJob();
                schedulerService.scheduleAutoBackupJob();
            } catch (e) {
                console.error('[WhatsApp Service] Startup init failed:', e.message);
            }
        }, 1000);

        // Startup database optimization (15s after boot)
        setTimeout(() => {
            try {
                db.run("DELETE FROM sync_queue WHERE status = 'SYNCED' AND created_at < datetime('now', '-3 days')");
                db.run("PRAGMA optimize");
            } catch (e) { }
        }, 15000);

        // Daily Automatic Database Compaction & Defragmentation (keeps file size under 5-8 MB)
        const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;
        setInterval(() => {
            try {
                console.log('[Database Optimizer] Running scheduled daily auto-compaction...');
                if (typeof db.cleanAndCompactDatabase === 'function') {
                    db.cleanAndCompactDatabase((err) => {
                        if (err) console.error('[Database Optimizer] Scheduled compaction error:', err.message);
                        else console.log('[Database Optimizer] Scheduled compaction finished.');
                    });
                }
            } catch (e) {
                console.error('[Database Optimizer] Daily job error:', e);
            }
        }, TWENTY_FOUR_HOURS);
    });
}).catch((migErr) => {
    console.error('[Backend Server] Refusing to accept requests because database migrations failed:', migErr);
    process.exit(1);
});

// Optional secondary LAN static frontend listener on Port 3000 (skips gracefully if Next.js dev server is active)
try {
    if (fs.existsSync(frontendOutDir)) {
        const lanClientApp = express();
        lanClientApp.use(cors());
        mountLanStaticRoutes(lanClientApp);
        const lanClientServer = lanClientApp.listen(3000, '0.0.0.0', () => {
            console.log('[LAN Client Server] Serving frontend on http://0.0.0.0:3000 for LAN browsers/tablets');
        });
        lanClientServer.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                console.log('[LAN Client Server] Port 3000 already in use (Next.js dev server active), skipping secondary listener.');
            }
        });
    }
} catch (_) { }

// Process-level unhandled rejection & exception guards
process.on('unhandledRejection', (reason, promise) => {
    console.error('[Backend Server] Unhandled Promise Rejection:', reason);
});
process.on('uncaughtException', (err) => {
    console.error('[Backend Server] Uncaught Exception:', err);
});

module.exports = app;

