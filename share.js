/** QR code and "add to home screen" help. The code always encodes the address the app is open at. */
import { qrcode } from './qrcode.js?v=30';

export function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}
export function renderShareCard(open) {
    const url = location.origin + location.pathname.replace(/index\.html$/, '');
    return `<details class="farm-card share-card" data-share ${open ? 'open' : ''}><summary>بارکد برنامه و نصب روی گوشی</summary>
    <div class="share-qr" role="img" aria-label="بارکد نشانی برنامه">${qrSvg(url)}</div>
    <p class="share-url" dir="ltr">${url.replace(/[&<>"]/g, '')}</p>
    <p><strong>آیفون:</strong> در Safari دکمهٔ اشتراک‌گذاری، سپس Add to Home Screen.</p>
    <p><strong>اندروید:</strong> در Chrome منوی سه‌نقطه، سپس Add to Home screen.</p></details>`;
}
