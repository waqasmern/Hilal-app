/**
 * High-Density Standard Code 39 Barcode Generator & Label Printing Engine
 * Adapted from the Pharmacy Portal (Hospital Management System)
 * Optimized for 4BARCODE 4B-2054K, Xprinter, and standard thermal label printers (50×30mm, 38×25mm, 30×20mm, 25×15mm).
 * 100% optical readability for handheld USB & wireless laser/CCD barcode guns.
 */
import { triggerPrintHtml } from './printHelper';

export const CODE39_PATTERNS = {
    '0': '000110100', '1': '100100001', '2': '001100001', '3': '101100000',
    '4': '000110001', '5': '100110000', '6': '001110000', '7': '000100101',
    '8': '100100100', '9': '001100100', 'A': '100001001', 'B': '001001001',
    'C': '101001000', 'D': '000011001', 'E': '100011000', 'F': '001011000',
    'G': '000001101', 'H': '100001100', 'I': '001001100', 'J': '000011100',
    'K': '100000011', 'L': '001000011', 'M': '101000010', 'N': '000010011',
    'O': '100010010', 'P': '001010010', 'Q': '000000111', 'R': '100000110',
    'S': '001000110', 'T': '000010110', 'U': '110000001', 'V': '011000001',
    'W': '111000000', 'X': '010010001', 'Y': '110010000', 'Z': '011010000',
    '-': '010000101', '.': '110000100', ' ': '011000100', '$': '010101000',
    '/': '010100010', '+': '010001010', '%': '000101010', '*': '010010100'
};

/**
 * Standard Barcode Sticker Sizes with integer pixel ratios for optical readability
 * Exactly matching the Pharmacy Portal in Hospital Management System
 */
export const BARCODE_SIZES = {
    micro: {
        id: 'micro',
        label: 'Micro',
        desc: '25×15mm',
        sub: 'Tiny Packs / Pieces',
        widthMm: 25,
        heightMm: 15,
        narrowWidth: 1,
        wideWidth: 2,
        charGap: 1,
        quietZone: 8,
        canvasHeight: 44,
        barHeight: 26,
        topMargin: 4,
        fontSize: 8.5
    },
    mini: {
        id: 'mini',
        label: 'Mini',
        desc: '30×20mm',
        sub: 'Small Roll (Popular)',
        widthMm: 30,
        heightMm: 20,
        narrowWidth: 1,
        wideWidth: 2,
        charGap: 1,
        quietZone: 10,
        canvasHeight: 52,
        barHeight: 32,
        topMargin: 5,
        fontSize: 9.5
    },
    small: {
        id: 'small',
        label: 'Small',
        desc: '38×25mm',
        sub: 'Box / 2 in a Row (Default)',
        widthMm: 38,
        heightMm: 25,
        narrowWidth: 1.2,
        wideWidth: 3.2,
        charGap: 1.2,
        quietZone: 12,
        canvasHeight: 64,
        barHeight: 38,
        topMargin: 5,
        fontSize: 10.5
    },
    standard: {
        id: 'standard',
        label: 'Standard',
        desc: '50×30mm',
        sub: 'Medium / Large Roll',
        widthMm: 50,
        heightMm: 30,
        narrowWidth: 2,
        wideWidth: 5,
        charGap: 2,
        quietZone: 18,
        canvasHeight: 88,
        barHeight: 55,
        topMargin: 7,
        fontSize: 12.5
    }
};

/**
 * Generate a standalone vector Code 39 SVG string
 */
export function generateCode39Svg(rawText, options = {}) {
    const {
        height = 34,
        narrowWidth = 1.4,
        wideWidth = 3.6,
        charGap = 1.4,
        quietZone = 8,
        showText = true,
        fontSize = 10,
        fillColor = '#000000',
        bgColor = '#ffffff',
        className = ''
    } = options;

    const cleanText = String(rawText || 'PRODUCT')
        .toUpperCase()
        .replace(/[^A-Z0-9\-\.\s\$\/\+\%]/g, '');

    const fullString = `*${cleanText}*`;

    let currentX = quietZone;
    const rects = [];

    for (let i = 0; i < fullString.length; i++) {
        const char = fullString[i];
        const pattern = CODE39_PATTERNS[char] || CODE39_PATTERNS['-'];

        for (let p = 0; p < 9; p++) {
            const isBar = p % 2 === 0;
            const isWide = pattern[p] === '1';
            const width = isWide ? wideWidth : narrowWidth;

            if (isBar) {
                rects.push(
                    `<rect x="${currentX.toFixed(1)}" y="0" width="${width.toFixed(1)}" height="${height}" fill="${fillColor}" shape-rendering="crispEdges" />`
                );
            }
            currentX += width;
        }
        currentX += charGap;
    }

    const totalWidth = Math.ceil(currentX + quietZone);
    const textSpace = showText ? fontSize + 4 : 0;
    const totalHeight = Math.ceil(height + textSpace);

    const textElement = showText
        ? `<text x="${(totalWidth / 2).toFixed(1)}" y="${(height + fontSize).toFixed(1)}" text-anchor="middle" font-family="monospace, Courier, sans-serif" font-size="${fontSize}px" font-weight="bold" fill="${fillColor}" letter-spacing="1px">${cleanText}</text>`
        : '';

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="${totalWidth}" height="${totalHeight}" class="${className}" style="display:inline-block;max-width:100%;height:auto;background:${bgColor};">
    ${bgColor ? `<rect width="100%" height="100%" fill="${bgColor}"/>` : ''}
    ${rects.join('')}
    ${textElement}
  </svg>`;
}

/**
 * Render Authentic Code 39 Barcode onto an HTML5 Canvas with exact size configuration
 */
export function renderCode39ToCanvas(canvas, rawBarcode, sizeKeyOrOptions = 'small') {
    if (!canvas) return;
    const config = typeof sizeKeyOrOptions === 'string'
        ? (BARCODE_SIZES[sizeKeyOrOptions] || BARCODE_SIZES.small)
        : { ...(BARCODE_SIZES.small), ...sizeKeyOrOptions };

    const cleanText = String(rawBarcode || '000000').toUpperCase().replace(/[^A-Z0-9\-\.\s]/g, '');
    const codeToDraw = `*${cleanText}*`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const narrowWidth = config.narrowWidth;
    const wideWidth = config.wideWidth;
    const charGap = config.charGap;
    const quietZone = config.quietZone;

    const charWidth = (3 * wideWidth) + (6 * narrowWidth) + charGap;
    const totalContentWidth = codeToDraw.length * charWidth;
    const canvasWidth = Math.round(totalContentWidth + (quietZone * 2));
    const canvasHeight = config.canvasHeight || 64;
    const barHeight = config.barHeight || 38;
    const topMargin = config.topMargin || 5;

    canvas.width = canvasWidth;
    canvas.height = canvasHeight;

    ctx.imageSmoothingEnabled = false;
    if ('webkitImageSmoothingEnabled' in ctx) ctx.webkitImageSmoothingEnabled = false;
    if ('mozImageSmoothingEnabled' in ctx) ctx.mozImageSmoothingEnabled = false;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    let x = quietZone;
    ctx.fillStyle = '#000000';

    for (let charIndex = 0; charIndex < codeToDraw.length; charIndex++) {
        const char = codeToDraw[charIndex];
        const pattern = CODE39_PATTERNS[char] || CODE39_PATTERNS['*'];

        for (let i = 0; i < 9; i++) {
            const bit = pattern[i];
            const isBar = i % 2 === 0;
            const w = bit === '1' ? wideWidth : narrowWidth;

            if (isBar) {
                ctx.fillRect(Math.round(x), topMargin, Math.round(w), barHeight);
            }
            x += w;
        }
        x += charGap;
    }

    ctx.font = `bold ${config.fontSize}px "Courier New", Courier, monospace`;
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cleanText.split('').join(' '), canvasWidth / 2, topMargin + barHeight + Math.round(config.fontSize * 1.15));
}

/**
 * Generate Complete Product Label Sticker Canvas (Shop, Name, Price, Packaging, Barcode)
 */
export function generateProductStickerCanvas({
    productName = 'Product',
    packagingName = 'Piece',
    barcode = '000000',
    price = 0,
    shopName = 'HILAL FOODS SOLUTIONS',
    sizeKey = 'small'
}) {
    const config = BARCODE_SIZES[sizeKey] || BARCODE_SIZES.small;
    const cleanText = String(barcode || '000000').toUpperCase().replace(/[^A-Z0-9\-\.\s]/g, '');
    const codeToDraw = `*${cleanText}*`;

    const charWidth = (3 * config.wideWidth) + (6 * config.narrowWidth) + config.charGap;
    const totalContentWidth = codeToDraw.length * charWidth;
    const stickerWidth = Math.max(190, Math.round(totalContentWidth + (config.quietZone * 2)));

    const headerH = Math.round(config.fontSize * 2.6);
    const barcodeSecH = config.barHeight + Math.round(config.fontSize * 1.35) + 6;
    const footerH = Math.round(config.fontSize * 2.2);
    const stickerHeight = headerH + barcodeSecH + footerH + 10;

    const canvas = document.createElement('canvas');
    canvas.width = stickerWidth;
    canvas.height = stickerHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;

    ctx.imageSmoothingEnabled = false;
    if ('webkitImageSmoothingEnabled' in ctx) ctx.webkitImageSmoothingEnabled = false;

    // Background & Outer Crisp Border
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, stickerWidth, stickerHeight);

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#000000';
    ctx.strokeRect(1, 1, stickerWidth - 2, stickerHeight - 2);

    // 1. Shop Header
    ctx.fillStyle = '#000000';
    ctx.font = `bold ${Math.max(7.5, Math.round(config.fontSize * 0.8))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(String(shopName || 'HILAL FOODS SOLUTIONS').substring(0, 32).toUpperCase(), stickerWidth / 2, 4);

    // Product Name
    ctx.font = `bold ${Math.max(9, Math.round(config.fontSize * 1.05))}px sans-serif`;
    ctx.fillText(String(productName || 'Product').substring(0, 26), stickerWidth / 2, 4 + Math.round(config.fontSize * 0.95));

    // Divider Line 1
    const line1Y = headerH + 2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(4, line1Y);
    ctx.lineTo(stickerWidth - 4, line1Y);
    ctx.stroke();

    // 2. Barcode Bars
    const barcodeStartX = Math.round((stickerWidth - totalContentWidth) / 2);
    let x = barcodeStartX;
    const barcodeStartY = line1Y + 4;

    for (let charIndex = 0; charIndex < codeToDraw.length; charIndex++) {
        const char = codeToDraw[charIndex];
        const pattern = CODE39_PATTERNS[char] || CODE39_PATTERNS['*'];

        for (let i = 0; i < 9; i++) {
            const bit = pattern[i];
            const isBar = i % 2 === 0;
            const w = bit === '1' ? config.wideWidth : config.narrowWidth;

            if (isBar) {
                ctx.fillRect(Math.round(x), barcodeStartY, Math.round(w), config.barHeight);
            }
            x += w;
        }
        x += config.charGap;
    }

    // Barcode Digits
    ctx.font = `bold ${config.fontSize}px "Courier New", Courier, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(cleanText.split('').join(' '), stickerWidth / 2, barcodeStartY + config.barHeight + 2);

    // Divider Line 2
    const line2Y = barcodeStartY + config.barHeight + Math.round(config.fontSize * 1.3) + 4;
    ctx.beginPath();
    ctx.moveTo(4, line2Y);
    ctx.lineTo(stickerWidth - 4, line2Y);
    ctx.stroke();

    // 3. Footer: Packaging & Price
    ctx.font = `bold ${Math.max(8.5, Math.round(config.fontSize * 0.9))}px sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const footerY = line2Y + Math.round(footerH / 2);
    ctx.fillText(String(packagingName || 'Piece').toUpperCase().substring(0, 16), 8, footerY);

    ctx.font = `bold ${Math.max(9.5, Math.round(config.fontSize * 1.05))}px sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText(`Rs. ${Number(price || 0).toLocaleString()}`, stickerWidth - 8, footerY);

    return canvas;
}

/**
 * Generate Printable Barcode Stickers HTML with dynamic sizing
 */
export function generateBarcodeStickersHtml({
    productName = 'Product',
    packagingName = 'Unit',
    barcode = '000000',
    price = 0,
    shopName = 'HILAL FOODS SOLUTIONS',
    quantity = 10,
    sizeKey = 'small',
    layoutMode = 'dual', // 'dual' | 'single'
    rotate90 = false
}) {
    const qty = Math.min(200, Math.max(1, parseInt(quantity, 10) || 1));
    const sizeConfig = BARCODE_SIZES[sizeKey] || BARCODE_SIZES.small;
    const cleanBarcode = String(barcode || '000000').toUpperCase().replace(/[^A-Z0-9\-\.\s]/g, '');

    const barcodeSvg = generateCode39Svg(cleanBarcode, {
        height: Math.round(sizeConfig.barHeight * 0.75),
        narrowWidth: sizeConfig.narrowWidth * 0.9,
        wideWidth: sizeConfig.wideWidth * 0.9,
        charGap: sizeConfig.charGap * 0.9,
        quietZone: 6,
        fontSize: Math.round(sizeConfig.fontSize * 0.85),
        showText: true
    });

    const priceFormatted = Number(price || 0).toLocaleString();

    const singleCard = `
      <div class="sticker-card size-${sizeKey}">
        <div class="shop-title">${shopName}</div>
        <div class="prod-title">${productName}</div>
        <div class="barcode-box">
          ${barcodeSvg}
        </div>
        <div class="footer-row">
          <span class="pack-name">${packagingName}</span>
          <span class="price-val">Rs. ${priceFormatted}</span>
        </div>
      </div>
    `;

    let contentHtml = '';
    if (layoutMode === 'dual') {
        const rows = [];
        for (let i = 0; i < qty; i += 2) {
            const leftCard = singleCard;
            const rightCard = (i + 1 < qty) ? singleCard : '<div class="sticker-card empty"></div>';
            rows.push(`
              <div class="sticker-row">
                ${leftCard}
                ${rightCard}
              </div>
            `);
        }
        contentHtml = `<div class="stickers-container ${rotate90 ? 'is-rotated' : ''}">${rows.join('\n')}</div>`;
    } else {
        contentHtml = `
          <div class="stickers-single-container ${rotate90 ? 'is-rotated' : ''}">
            ${Array.from({ length: qty }).map(() => singleCard).join('\n')}
          </div>
        `;
    }

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Barcode Stickers (${qty}x - ${sizeConfig.desc}) - ${productName}</title>
  <style>
    @page {
      ${layoutMode === 'dual'
            ? (rotate90 ? 'size: 25mm 80mm;' : 'size: 80mm 25mm;')
            : `size: ${sizeConfig.widthMm}mm ${sizeConfig.heightMm}mm;`}
      margin: 0;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #fff;
      color: #000;
      margin: 0 auto;
      padding: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    /* DUAL COLUMN (2 IN A ROW FOR 4BARCODE & 80mm ROLLS) */
    .stickers-container {
      width: 78mm;
      margin: 0 auto;
    }
    .stickers-container.is-rotated {
      transform: rotate(-90deg);
      transform-origin: top left;
      position: absolute;
      left: 0;
      top: 78mm;
    }
    .sticker-row {
      display: flex;
      flex-direction: row;
      justify-content: space-between;
      align-items: center;
      width: 78mm;
      height: 24.8mm;
      max-height: 24.8mm;
      page-break-inside: avoid;
      break-inside: avoid;
      padding: 0 0.5mm;
      overflow: hidden;
      box-sizing: border-box;
    }
    .sticker-row .sticker-card {
      width: 37.5mm;
      max-width: 37.5mm;
      height: 23.5mm;
      max-height: 23.5mm;
      padding: 0.8mm 1.2mm;
      border: 1px dashed #cbd5e1;
      border-radius: 2px;
      text-align: center;
      background: #fff;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
      box-sizing: border-box;
    }

    /* SINGLE COLUMN ROLL */
    .stickers-single-container {
      width: ${sizeConfig.widthMm}mm;
      margin: 0 auto;
    }
    .stickers-single-container .sticker-card {
      width: ${sizeConfig.widthMm}mm;
      height: ${sizeConfig.heightMm}mm;
      max-height: ${sizeConfig.heightMm}mm;
      padding: 1mm 1.5mm;
      page-break-after: always;
      break-after: page;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      text-align: center;
      overflow: hidden;
      box-sizing: border-box;
      border-bottom: 1px dashed #cbd5e1;
    }

    @media print {
      .sticker-row .sticker-card,
      .stickers-single-container .sticker-card {
        border: none !important;
      }
    }
    .sticker-card.empty {
      visibility: hidden;
      border: none !important;
    }

    .shop-title {
      font-size: ${sizeKey === 'micro' ? '5pt' : sizeKey === 'mini' ? '5.5pt' : '6pt'};
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      border-bottom: 0.5px solid #000;
      padding-bottom: 0.3mm;
      line-height: 1;
    }
    .prod-title {
      font-size: ${sizeKey === 'micro' ? '6.5pt' : sizeKey === 'mini' ? '7pt' : '7.5pt'};
      font-weight: 900;
      line-height: 1.1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin: 0.2mm 0;
    }
    .barcode-box {
      display: flex;
      justify-content: center;
      align-items: center;
      margin: 0.2mm 0;
      overflow: hidden;
    }
    .barcode-box svg {
      width: 100%;
      max-height: ${sizeKey === 'micro' ? '9mm' : sizeKey === 'mini' ? '11mm' : '14mm'};
    }
    .footer-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: ${sizeKey === 'micro' ? '5.5pt' : sizeKey === 'mini' ? '6pt' : '6.5pt'};
      font-weight: 800;
      border-top: 0.5px dotted #666;
      padding-top: 0.3mm;
      line-height: 1;
    }
    .pack-name {
      text-transform: uppercase;
      color: #333;
      max-width: 50%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .price-val {
      font-weight: 900;
      color: #000;
    }
  </style>
</head>
<body>
  ${contentHtml}
  <script>
    window.onload = function() {
      setTimeout(function() {
        window.print();
        setTimeout(function() { window.close(); }, 1200);
      }, 150);
    };
  </script>
</body>
</html>`;
}

/**
 * Fast print barcode stickers using triggerPrintHtml or hidden iframe
 */
export async function printBarcodeStickers(params, settings = {}) {
    const html = generateBarcodeStickersHtml({
        ...params,
        shopName: params.shopName || settings.shop_name || 'HILAL FOODS SOLUTIONS'
    });

    const isSilent = settings.silent_print === 'true';
    const targetPrinter = settings.selected_printer || null;

    try {
        const success = await triggerPrintHtml(html, {
            silent: isSilent,
            printerName: targetPrinter,
            format: 'thermal'
        });
        if (success) {
            return { success: true, method: 'direct' };
        }
    } catch (e) {
        console.warn('Silent/direct print fallback:', e);
    }

    if (typeof window !== 'undefined') {
        const win = window.open('', '_blank', 'width=650,height=700');
        if (win) {
            win.document.open();
            win.document.write(html);
            win.document.close();
            return { success: true, method: 'window' };
        }
    }

    return { success: false, error: 'Could not open print window' };
}

/**
 * Audio Synthesizer Beep for successful barcode scan (< 60ms, 1200Hz)
 */
export function playBarcodeBeep(isSuccess = true) {
    if (typeof window === 'undefined') return;
    try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(isSuccess ? 1200 : 400, ctx.currentTime);
        if (!isSuccess) {
            osc.frequency.setValueAtTime(300, ctx.currentTime + 0.08);
        }

        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (isSuccess ? 0.08 : 0.18));

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start();
        osc.stop(ctx.currentTime + (isSuccess ? 0.08 : 0.18));
    } catch (e) {
        // fail silently
    }
}
