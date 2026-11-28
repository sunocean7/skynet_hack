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
   :host{position:fixed;left:max(16px,env(safe-area-inset-left));bottom:max(14px,env(safe-area-inset-bottom));z-index:800;font:600 15px/1.2 Arial,sans-serif;color:#19241d}
   *,*::before,*::after{box-sizing:border-box}button{cursor:pointer;font:inherit;color:inherit}button:focus-visible{outline:3px solid #357406;outline-offset:3px}
   .launcher{display:flex;position:relative;align-items:center;gap:10px;border:1px solid #d9e2d5;border-radius:32px;background:#fff;padding:3px 16px 3px 5px;min-height:54px;box-shadow:0 6px 22px #11251930,0 1px 4px #18291a20;text-align:left}
   .portrait{position:relative;display:grid;place-items:center;width:48px;height:48px;border-radius:50%;background:radial-gradient(ellipse at 45% 70%,#e2edcd 36%,#f2f6eb 75%);flex:none}
   .portrait img{width:45px;height:45px;object-fit:contain;transform-origin:center 84%;filter:drop-shadow(0 2px 1px #24330e22)}
   .label{display:flex;flex-direction:column;gap:2px}.label strong{font:700 15px/1.1 Arial,sans-serif;letter-spacing:-.3px}.label small{font:400 11px/1.2 Arial,sans-serif;color:#496143}
   @media(prefers-reduced-motion:no-preference){.launcher:is(:hover,:focus-visible) .portrait img{animation:sky-look .42s ease-out both}@keyframes sky-look{0%,100%{transform:rotate(0)}42%{transform:rotate(-7deg) translateY(-2px)}75%{transform:rotate(3deg)}}}
   .panel{display:flex;flex-direction:column;width:min(470px,calc(100vw - 32px));height:min(720px,calc(100dvh - 89px));overflow:hidden;border:1px solid #bccbb1;border-radius:18px;background:#f6f7f2;box-shadow:0 15px 64px #15281854;margin-bottom:7px}
   .bar{display:flex;min-height:46px;align-items:center;justify-content:space-between;background:#243829;color:white;padding:0 6px 0 14px}.bar strong{display:flex;gap:8px;align-items:center;font-weight:600;font-size:14px}
   .bar strong::before{content:"";width:7px;height:7px;border-radius:50%;background:#bbec6a}
   .bar button{width:42px;height:42px;display:grid;place-items:center;background:transparent;color:white;border:0;border-radius:12px;font:400 24px/1 Arial,sans-serif}.bar button:focus-visible{outline-color:#b8e746;outline-offset:-4px}.bar button:hover{background:#ffffff14}
   iframe{flex:1;width:100%;min-height:0;border:0;background:#f6f7f2}[hidden]{display:none!important}
   @media(max-width:550px){:host{left:max(8px,env(safe-area-inset-left));bottom:max(8px,env(safe-area-inset-bottom))}.panel{width:calc(100vw - 16px);height:calc(100dvh - 80px)}.launcher .portrait{width:42px;height:42px}.launcher .portrait img{width:40px;height:40px}}
  `;
  const panel = document.createElement('section');
  panel.className = 'panel'; panel.hidden = true;
  panel.setAttribute('aria-label','Подбор домашнего интернета'); panel.id = 'sky-consult';
  const bar = document.createElement('div'); bar.className = 'bar';
  const heading = document.createElement('strong'); heading.textContent = 'Sky · Помощник SkyNet';bar.append(heading);
  const close = document.createElement('button'); close.type='button'; close.textContent='×'; close.setAttribute('aria-label','Свернуть чат');
  bar.append(close); panel.append(bar);
  const button = document.createElement('button'); button.type = 'button'; button.className = 'launcher';
  button.setAttribute('aria-expanded','false'); button.setAttribute('aria-controls','sky-consult');
  const portrait=document.createElement('span');portrait.className='portrait';
  const image = document.createElement('img'); image.src = new URL('brandsite/skai.webp', locationOfScript); image.alt = '';portrait.append(image);
  const label=document.createElement('span');label.className='label';
  const title = document.createElement('strong'); title.textContent = 'Помощник Sky';
  const caption=document.createElement('small');caption.textContent='Задать вопрос';caption.setAttribute('aria-hidden','true');
  label.append(title,caption);button.append(portrait,label);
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
      frame.title = 'Чат с помощником Sky';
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
    title.textContent = open ? 'Свернуть чат' : 'Помощник Sky';caption.hidden=open;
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
