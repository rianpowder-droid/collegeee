// Satu sumber CSP (security/csp.txt) -> <meta> di index.html, firebase.json, dan _headers.
import { readFileSync, writeFileSync } from 'node:fs';

const lines = readFileSync('security/csp.txt', 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const headerCsp = lines.join('; ');
// <meta> tidak mendukung frame-ancestors / upgrade-insecure-requests (yang terakhir merusak http://localhost)
const metaCsp = lines.filter((l) => !/^(frame-ancestors|upgrade-insecure-requests)\b/.test(l)).join('; ');

let html = readFileSync('index.html', 'utf8');
html = html.replace(/(<!-- CSP:START[^>]*-->\s*)<meta http-equiv="Content-Security-Policy"[^>]*\/>/, `$1<meta http-equiv="Content-Security-Policy" content="${metaCsp}" />`);
writeFileSync('index.html', html);

const COMMON = {
  'Content-Security-Policy': headerCsp,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  // same-origin-allow-popups: wajib agar login Google (popup) tetap bekerja
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)'
};

const fb = JSON.parse(readFileSync('firebase.json', 'utf8'));
fb.hosting.headers = [{ source: '**', headers: Object.entries(COMMON).map(([key, value]) => ({ key, value })) }];
writeFileSync('firebase.json', JSON.stringify(fb, null, 2) + '\n');

writeFileSync('_headers', '/*\n' + Object.entries(COMMON).map(([k, v]) => `  ${k}: ${v}`).join('\n') + '\n');
console.log('CSP synced');
