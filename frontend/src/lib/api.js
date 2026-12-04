/**
 * Centralized API & Server Configuration for Local Desktop + Multi-Device LAN Access.
 * Automatically adapts between:
 *  1. Secondary Electron PCs / Clients with a saved LAN Server IP in localStorage (`lan_server_ip`)
 *  2. Remote LAN Browsers (Phones, Tablets, Laptops opening http://<SERVER-IP>:5000 or :3000)
 *  3. Main Server PC (Electron / localhost)
 */

export function normalizeServerBase(raw) {
    if (!raw) return null;
    const trimmed = String(raw).trim().replace(/\/+$/, '');
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed;
    }
    if (/:\d+$/.test(trimmed)) {
        return `http://${trimmed}`;
    }
    return `http://${trimmed}:5000`;
}

export function getStoredLanServerUrl() {
    if (typeof window === 'undefined') return '';
    try {
        const stored = window.localStorage.getItem('lan_server_ip') || window.localStorage.getItem('lan_server_url') || '';
        return stored.trim();
    } catch (_) {
        return '';
    }
}

export function setStoredLanServerUrl(rawIpOrUrl) {
    if (typeof window === 'undefined') return;
    try {
        const cleaned = String(rawIpOrUrl || '').trim();
        if (!cleaned || cleaned === 'localhost' || cleaned === '127.0.0.1' || cleaned === 'http://localhost:5000') {
            window.localStorage.removeItem('lan_server_ip');
            window.localStorage.removeItem('lan_server_url');
        } else {
            window.localStorage.setItem('lan_server_ip', cleaned);
        }
    } catch (_) { }
}

export function getServerHost() {
    if (typeof window !== 'undefined' && window.location) {
        const stored = getStoredLanServerUrl();
        if (stored && stored !== 'localhost' && stored !== '127.0.0.1') {
            try {
                const parsed = new URL(normalizeServerBase(stored));
                if (parsed.hostname) return parsed.hostname;
            } catch (_) {
                return stored.replace(/^https?:\/\//i, '').split(':')[0];
            }
        }

        const protocol = window.location.protocol;
        const hostname = window.location.hostname;

        if (
            protocol === 'app:' ||
            protocol === 'file:' ||
            !hostname ||
            hostname === '.' ||
            hostname === 'localhost' ||
            hostname === '127.0.0.1'
        ) {
            return 'localhost';
        }

        return hostname;
    }
    return 'localhost';
}

export function getApiBase() {
    if (typeof window !== 'undefined') {
        const stored = getStoredLanServerUrl();
        if (stored) {
            const normalized = normalizeServerBase(stored);
            if (normalized) return normalized;
        }
        // When opened from a LAN device (e.g. phone/tablet at http://192.168.x.x:5000 or :3000),
        // ALWAYS talk to that same LAN server IP — never override with .env.local's localhost:5000!
        const host = getServerHost();
        if (host && host !== 'localhost' && host !== '127.0.0.1') {
            return `http://${host}:5000`;
        }
    }
    if (typeof process !== 'undefined' && process.env && process.env.NEXT_PUBLIC_API_URL) {
        return process.env.NEXT_PUBLIC_API_URL.replace(/\/+$/, '');
    }
    const host = getServerHost();
    return `http://${host}:5000`;
}

export const API_BASE = getApiBase();

export function apiUrl(path) {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    return `${getApiBase()}${cleanPath}`;
}

export function resolveMediaUrl(mediaPath) {
    if (!mediaPath) return '';
    if (mediaPath.startsWith('http://') || mediaPath.startsWith('https://') || mediaPath.startsWith('data:')) {
        return mediaPath;
    }
    const cleanPath = mediaPath.startsWith('/') ? mediaPath : `/${mediaPath}`;
    return `${getApiBase()}${cleanPath}`;
}

export default apiUrl;
