// Event delegation: pengganti atribut inline onclick/onchange/oninput/onsubmit (dilarang oleh CSP).
// Markup memakai:  data-click="namaAksi"  data-args='["a","b"]'  [data-self]
// Hanya aksi yang terdaftar di whitelist `actions` yang bisa dipanggil.
const TYPES = ['click', 'change', 'input', 'submit'];

export function initEvents(actions) {
  for (const type of TYPES) {
    const attr = 'data-' + type;
    document.addEventListener(type, (event) => {
      const t = event.target;
      if (!(t instanceof Element)) return;
      const el = t.closest('[' + attr + ']');
      if (!el) return;
      if (el.hasAttribute('data-self') && t !== el) return;      // klik backdrop modal saja
      const name = el.getAttribute(attr);
      if (!Object.prototype.hasOwnProperty.call(actions, name)) return;
      let args = [];
      const raw = el.getAttribute('data-args');
      if (raw) {
        try { const p = JSON.parse(raw); if (Array.isArray(p)) args = p; } catch (_) { return; }
      }
      actions[name](...args, { el, event });
    });
  }
}
