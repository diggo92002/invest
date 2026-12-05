/* 字體大小：整頁縮放（body zoom），設定存 cashflow-zoom-v1（試算頁、分攤頁共用）。
   放在 <head> 同步載入，畫面出現前就套用；按鈕放進 [data-zoom-slot] 元素。 */
(function () {
  const key = 'cashflow-zoom-v1';
  const levels = [['標準', 1], ['大', 1.2], ['特大', 1.4]];
  let zoom = 1;
  try { const v = Number(localStorage.getItem(key)); if (levels.some(l => l[1] === v)) zoom = v; } catch {}
  // 縮放套在 body（套在 html 上，Chromium 會讓整頁寬度超出螢幕）。用 <style> 是因為 head 載入時 body 還不存在。
  const zoomStyle = document.createElement('style');
  document.head.appendChild(zoomStyle);
  const apply = () => { zoomStyle.textContent = zoom === 1 ? '' : 'body{zoom:' + zoom + '}'; };
  apply();

  const css = '.zoom-ctl{display:inline-flex;align-items:center;gap:4px;font-size:13px;white-space:nowrap}'
    + '.zoom-ctl>span{color:inherit;opacity:.8}'
    + '.zoom-ctl button{font:inherit;font-weight:700;min-width:44px;min-height:30px;padding:2px 8px;border:1px solid #e5e7df;border-radius:8px;background:#fff;color:#1b6b4b;cursor:pointer}'
    + '.zoom-ctl button[aria-pressed=true]{background:#1b6b4b;border-color:#1b6b4b;color:#fff}';

  function mount() {
    const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
    document.querySelectorAll('[data-zoom-slot]').forEach(slot => {
      const box = document.createElement('div');
      box.className = 'zoom-ctl'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', '字體大小');
      box.innerHTML = '<span>字體</span>' + levels.map(([t, v]) => '<button type="button" data-zoom="' + v + '">' + t + '</button>').join('');
      const sync = () => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.zoom) === zoom)));
      box.addEventListener('click', e => {
        const b = e.target.closest('button[data-zoom]'); if (!b) return;
        zoom = Number(b.dataset.zoom); apply();
        try { localStorage.setItem(key, String(zoom)); } catch {}
        document.querySelectorAll('.zoom-ctl').forEach(c => c.dispatchEvent(new Event('zoom-sync')));
      });
      box.addEventListener('zoom-sync', sync);
      sync(); slot.appendChild(box);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
