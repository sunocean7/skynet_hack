// Drop this script on a page served from the same origin as the assistant.
(() => {
  'use strict';
  if (document.querySelector('sky-mascot-widget')) return;
  const locationOfScript = new URL(document.currentScript.src);
  const host = document.createElement('sky-mascot-widget');
  document.body.append(host);
  const root = host.attachShadow({mode:'open'});
  const style = document.createElement('style');
  style.textContent = `
   :host{position:fixed;left:17px;bottom:17px;z-index:800;font:600 15px system-ui;color:#263c26}
   button{cursor:pointer;font:inherit;color:inherit}button:focus-visible{outline:3px solid #568639;outline-offset:3px}
   .launcher{display:flex;align-items:center;gap:8px;border:1px solid #b4ca9b;border-radius:30px;background:#fff;padding:3px 17px 3px 3px;box-shadow:0 5px 21px #182a1b38}
   .launcher img{width:48px;height:48px;object-fit:contain;background:#e0edce;border-radius:50%}.panel{display:flex;flex-direction:column;width:min(470px,calc(100vw - 34px));height:min(720px,calc(100dvh - 95px));overflow:hidden;border:1px solid #829578;border-radius:16px;background:#f5f5ee;box-shadow:0 12px 60px #203a2860;margin-bottom:8px}
   .bar{display:flex;align-items:center;justify-content:space-between;background:#304c2b;color:white;padding:8px 12px 8px 18px}.bar button{background:transparent;color:white;border:0;font-size:23px;line-height:1}
   iframe{flex:1;width:100%;border:0;background:#f5f5ee}[hidden]{display:none!important}
   @media(max-width:550px){:host{left:8px;bottom:8px}.panel{width:calc(100vw - 16px);height:calc(100dvh - 76px)}}
  `;
  const panel = document.createElement('section');
  panel.className = 'panel'; panel.hidden = true;
  panel.setAttribute('aria-label','Подбор домашнего интернета'); panel.id = 'sky-consult';
  const bar = document.createElement('div'); bar.className = 'bar'; bar.textContent = 'Скай · Подбор тарифа';
  const close = document.createElement('button'); close.type='button'; close.textContent='×'; close.setAttribute('aria-label','Свернуть чат');
  bar.append(close); panel.append(bar);
  const button = document.createElement('button'); button.type = 'button'; button.className = 'launcher';
  button.setAttribute('aria-expanded','false'); button.setAttribute('aria-controls','sky-consult');
  const image = document.createElement('img'); image.src = new URL('sky.webp', locationOfScript); image.alt = '';
  const title = document.createElement('span'); title.textContent = 'Спросить Ская'; button.append(image,title);
  root.append(style,panel,button);
  let lastFocus = button;
  let stale = false;
  function frameURL() {
    const url = new URL('/?embed=1', locationOfScript);
    if (document.body.dataset.skyOffer) url.searchParams.set('offer',document.body.dataset.skyOffer);
    if (document.body.dataset.skyProduct) url.searchParams.set('product',document.body.dataset.skyProduct);
    return url.href;
  }
  function toggle(open) {
    if (open && !panel.querySelector('iframe')) {
      const frame = document.createElement('iframe');
      frame.title = 'Чат со Скаем';
      frame.addEventListener('load', () => {
        const doc=frame.contentDocument;
        if (!doc || frame.contentWindow.location.origin!==location.origin || frame.contentWindow.location.pathname!=='/') return;
        const link=doc.createElement('link');link.rel='stylesheet';link.href='/static/site-embed.css';doc.head.append(link);
        doc.addEventListener('keydown', e => { if (e.key==='Escape') toggle(false); });
      });
      frame.src = frameURL(); panel.append(frame); stale=false;
    } else if (open && (stale || panel.querySelector('iframe').src!==frameURL())) {
      panel.querySelector('iframe').src=frameURL();stale=false;
    }
    panel.hidden = !open; button.setAttribute('aria-expanded',String(open));
    title.textContent = open ? 'Свернуть чат' : 'Спросить Ская';
    (open ? close : lastFocus).focus();
    window.dispatchEvent(new Event(open?'sky:widget-open':'sky:widget-close'));
  }
  button.onclick = () => {lastFocus=button;toggle(panel.hidden);}; close.onclick = () => toggle(false);
  document.addEventListener('click', e => {
    const entry=e.target.closest('[data-open-sky]');
    if (entry) {e.preventDefault();lastFocus=entry;toggle(true);}
  });
  window.addEventListener('sky:revision-changed',()=>{stale=true;});
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) toggle(false); });
})();
