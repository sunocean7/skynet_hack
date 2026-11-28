'use strict';

(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const make = (tag, text, attrs = {}) => {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    return element;
  };
  const button = (label, cls = '') => make('button', label, {type: 'button', class: cls});
  const skipToAssistant=button('Открыть чат с помощником Sky','sky-skip-chat');
  skipToAssistant.setAttribute('data-open-sky','');
  document.body.prepend(skipToAssistant);
  const page = document.body.dataset.sitePath || '/';
  const offerPages = {
    '/internet/tarify/hochu-skynet-100/': 'H100',
    '/internet/tarify/hochu-skynet-400/': 'H400',
    '/internet/tarify/hochu-skynet-1000/': 'H1000',
    '/internet/tarify/tarif-internet-t-100-t-100-pro-t-250/': 'T100',
    '/internet/tarify/tarif-internet-t-400-t-500/': 'T400',
    '/internet/tarify/tarif-internet-t-800-t-1000/': 'T800'
  };
  const homes = {
    H1:'Учебная, 10, корпус 1', H2:'Учебная, 10, корпус 2',
    H3:'Учебная, 14', H4:'Учебная, 20', H5:'Учебная, 22', H6:'Тестовая, 20, корпус 2', UNKNOWN:'Учебная, 99'
  };
  const offer = offerPages[page];
  const pairedOffers = {T100:'T250',T400:'T500',T800:'T1000'};
  const offerName = code => code.startsWith('H') ? 'Хочу СкайНэт '+code.slice(1) : 'Т-'+code.slice(1);
  if (offer) document.body.dataset.skyOffer = offer;
  if (page === '/internet/oborudovanie/Cudy-WR3000/') document.body.dataset.skyProduct = 'CUDY_WR3000';

  function showInfo(title, copy, source) {
    const dialog = make('dialog', '', {'class': 'sky-dialog', 'aria-labelledby': 'sky-dialog-title'});
    const heading = make('h2', title, {id:'sky-dialog-title'});
    const dismiss = button('Закрыть', 'sky-secondary');
    dialog.append(heading, make('p', copy));
    if (source) {
      const url = new URL(source, location.origin);
      if (url.protocol === 'https:' && url.hostname === 'skynet.ru') {
        dialog.append(make('a','Открыть на skynet.ru ↗',{href:url.href,target:'_blank',rel:'noopener noreferrer'}));
      }
    }
    dialog.append(dismiss); document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    dismiss.onclick = () => dialog.close();
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    dialog.showModal();
  }

  document.addEventListener('click', e => {
    const anchor = e.target.closest('a[data-offline-link]');
    if (!anchor) return;
    e.preventDefault();
    const feature = anchor.dataset.feature || anchor.textContent.trim() || 'Сервис SkyNet';
    const body = anchor.dataset.info || (feature === 'Личный кабинет'
      ? 'В этой учебной версии вход в аккаунт отключён. Для подбора интернета достаточно учебного адреса.'
      : 'Этот раздел находится за пределами учебного сценария подключения. Тарифы, оборудование и форма заявки доступны в локальной версии.');
    showInfo(feature, body, anchor.dataset.original);
  });
  $('#sky-demo-mark')?.addEventListener('click', () => showInfo('Учебный стенд SkyNet Signal',
    'Снимок открытых страниц SkyNet от 28 ноября 2026 года. Адреса и контакты заявок вымышлены. Подтверждённые заявки поступают в локальную очередь оператора.', 'https://skynet.ru'+page));

  const mobileButton = $('[data-site-mobile]');
  const drawer = $('[data-site-drawer]');
  if (mobileButton && drawer) {
    const closeMenu = button('Закрыть меню ×', 'sky-mobile-close');
    drawer.prepend(closeMenu);
    const toggle = open => {
      drawer.classList.toggle('sky-open',open);
      mobileButton.setAttribute('aria-expanded', String(open));
      if (open) closeMenu.focus(); else mobileButton.focus();
    };
    mobileButton.onclick = () => toggle(!drawer.classList.contains('sky-open'));
    closeMenu.onclick = () => toggle(false);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && drawer.classList.contains('sky-open')) toggle(false); });
    drawer.querySelectorAll('[data-go-section]').forEach(b => { b.onclick = () => location.assign(b.dataset.goSection); });
    drawer.querySelectorAll('a button').forEach(b => { b.remove(); });
  }

  for (const slider of document.querySelectorAll('.vueperslides')) {
    const slides = [...slider.querySelectorAll('.vueperslide')];
    if (slides.length < 2) continue;
    let current = 0;
    const controls = make('div','', {class:'sky-banner-controls'});
    const back = button('‹','sky-slide-back'), forward = button('›','sky-slide-next');
    back.setAttribute('aria-label','Предыдущий баннер');forward.setAttribute('aria-label','Следующий баннер');
    controls.append(back,forward); slider.append(controls);
    const show = position => {
      current = (position + slides.length) % slides.length;
      slides.forEach((slide,index) => {
        slide.hidden = index !== current;
        slide.inert = index !== current;
        slide.setAttribute('aria-hidden',String(index !== current));
        slide.classList.toggle('vueperslide--visible',index === current);
      });
    };
    back.onclick = () => show(current-1); forward.onclick = () => show(current+1); show(0);
  }

  for (const nav of document.querySelectorAll('nav.sk-margin section')) {
    if (nav.querySelectorAll(':scope > a.group').length>6) nav.classList.add('sky-dense-nav');
  }
  for (const carousel of document.querySelectorAll('section.carousel')) {
    const viewport=carousel.querySelector('.carousel__viewport');
    if (!viewport) continue;
    carousel.classList.add('sky-carousel');
    for (const child of [...carousel.children]) if (child!==viewport) child.remove();
    const back=button('‹','sky-carousel-prev'),next=button('›','sky-carousel-next');
    back.setAttribute('aria-label','Предыдущая карточка');next.setAttribute('aria-label','Следующая карточка');
    carousel.append(back,next);
    const move=direction=>{
      const card=viewport.querySelector('.carousel__slide');
      if (card) viewport.scrollBy({left:direction*card.getBoundingClientRect().width,behavior:'smooth'});
    };
    back.onclick=()=>move(-1);next.onclick=()=>move(1);
    const sync=()=>{
      back.disabled=viewport.scrollLeft<2;
      next.disabled=viewport.scrollLeft+viewport.clientWidth>=viewport.scrollWidth-2;
    };
    viewport.addEventListener('scroll',sync,{passive:true});
    new ResizeObserver(sync).observe(viewport);sync();
  }

  for (const answer of document.querySelectorAll('[itemprop=acceptedAnswer]')) {
    const trigger = answer.previousElementSibling;
    if (!trigger?.matches('a')) continue;
    const expanded = !answer.style.display || answer.style.display !== 'none';
    trigger.setAttribute('aria-expanded',String(expanded));
    trigger.onclick = e => {
      e.preventDefault();
      const opening=trigger.getAttribute('aria-expanded')!=='true';
      trigger.setAttribute('aria-expanded',String(opening));answer.style.display=opening?'block':'none';
    };
  }
  const terms = {
    H100:'1 300 ₽ при активации оплачивают первые 120 дней интернета. В пересчёте это 325 ₽ за 30 дней.',
    H400:'2 300 ₽ при активации оплачивают первые 120 дней интернета. В пересчёте это 575 ₽ за 30 дней.',
    H1000:'1 800 ₽ при активации оплачивают первые 100 дней интернета. В пересчёте это 540 ₽ за 30 дней.',
    T100:'Т-100 и Т-250 стоят 850 ₽ при оплате за 30 дней. Абонементы на 90, 180 и 365 дней стоят 2 400, 4 500 и 8 400 ₽. При оплате за 30 дней подключение стоит 250 ₽, при оплате от 90 дней — 0 ₽.',
    T400:'Т-400 и Т-500 стоят 1 700 ₽ при оплате за 30 дней. Абонементы на 90, 180 и 365 дней стоят 2 850, 5 400 и 10 200 ₽. Для Т-400 подключение стоит 1 500 ₽ при оплате за 30 или 90 дней, для Т-500 при оплате за 30 дней — 250 ₽.',
    T800:'Т-800 и Т-1000 стоят 2 000 ₽ при оплате за 30 дней. Абонементы на 90, 180 и 365 дней стоят 3 300, 6 300 и 12 000 ₽. Для Т-800 подключение стоит 1 500 ₽ при оплате за 30 или 90 дней, для Т-1000 при оплате за 30 дней — 250 ₽.'
  };
  for (const b of document.querySelectorAll('#app button')) {
    if (b.closest('nav') || b.dataset.goSection || b.dataset.siteMobile || [...b.classList].some(cls=>cls.startsWith('sky-'))) continue;
    const label = b.textContent.trim();
    if (offer && terms[offer] && /условия акции|абонемент|^инфо$/i.test(label)) {
      const extra=offer.startsWith('H')?' ТВ и Иви активируются в личном кабинете на 30 дней. Акция действует по 30 ноября 2026 года для новых абонентов, ранее не подключавших квартиру, по ограниченному списку адресов.':' Доступные скорость и технология зависят от адреса.';
      b.onclick=()=>showInfo('Условия тарифа',terms[offer]+extra,'https://skynet.ru'+page);
    } else if (label) {
      b.onclick=()=>showInfo(label,'Дополнительные условия опубликованы провайдером в этом разделе. Вопрос по подбору интернета можно задать помощнику Sky.','https://skynet.ru'+page);
    }
  }

  if (offer || document.body.dataset.skyProduct) {
    const action = [...document.querySelectorAll('a')].find(a =>
      (a.href.includes('/site/order/') && /подключить/i.test(a.textContent.trim()) && a.classList.contains('sk-action-button')) ||
      (document.body.dataset.skyProduct && a.textContent.trim()==='Связаться'));
    if (action) {
      const picker = make('span','',{class:'sky-context-actions'});
      if (pairedOffers[offer]) {
        const choice=make('select','',{'aria-label':'Вариант тарифа для подбора'});
        for (const code of [offer,pairedOffers[offer]]) choice.append(new Option(offerName(code),code));
        choice.onchange=()=>{document.body.dataset.skyOffer=choice.value;};
        picker.append(choice);
      }
      const ask=button(offer?'Проверить тариф с помощником':'Сравнить со своим роутером','sky-inline-action');
      ask.dataset.openSky='';picker.append(ask);action.insertAdjacentElement('afterend',picker);
      if (offer) {
        for (const link of document.querySelectorAll('a.sk-action-button[href*="/site/order/"]')) {
          link.addEventListener('click',()=>{const u=new URL(link.href);u.searchParams.set('offer',document.body.dataset.skyOffer);link.href=u.href;});
        }
      }
    }
  }

  const formRoot = $('#sky-application');
  if (!formRoot) return;
  const fromOffer=new URLSearchParams(location.search).get('offer');
  if ([...Object.values(offerPages),...Object.values(pairedOffers)].includes(fromOffer)) document.body.dataset.skyOffer=fromOffer;
  const selection = make('select','',{id:'sky-home'});
  selection.append(new Option('Выберите учебный адрес',''));
  for (const [id,label] of Object.entries(homes)) selection.append(new Option(label,id));
  selection.append(new Option('Другой учебный дом…','CUSTOM'));
  const check = button('Проверить адрес','sky-primary');
  const fields = make('div','',{class:'sky-application-fields'});
  const status = make('p','',{class:'sky-form-status',role:'status'});
  const actions = make('div','',{class:'sky-form-actions'});
  const talk = button('Подобрать с помощником','sky-secondary');talk.dataset.openSky='';
  const submit = button('Подтвердить и отправить заявку','sky-primary');
  const queue = make('a','Посмотреть статус заявки →',{href:'/status',class:'sky-queue-link'});
  actions.append(talk,submit,queue);
  const checker = make('div','',{class:'sky-address-check'});
  const pretty = make('label','Адрес подключения', {for:'sky-home'});
  checker.append(pretty,selection,check);
  const custom=make('div','',{class:'sky-custom-address',hidden:''});
  const street=make('select','',{id:'sky-street'});street.append(new Option('Учебная','Учебная'),new Option('Тестовая','Тестовая'));
  const number=make('input','',{type:'number',min:'1',max:'999',step:'1',id:'sky-number',placeholder:'Например, 42'});
  const corpus=make('input','',{type:'number',min:'1',max:'20',step:'1',id:'sky-corpus',placeholder:'Необязательно'});
  for (const [label,control] of [['Учебная улица',street],['Дом',number],['Корпус',corpus]]) {
    const wrap=make('label',label,{for:control.id});wrap.append(control);custom.append(wrap);
  }
  selection.onchange=()=>{custom.hidden=selection.value!=='CUSTOM';};
  checker.append(custom);
  const hint = make('p',(document.body.dataset.skyOffer ? 'Вы выбрали «'+offerName(document.body.dataset.skyOffer)+'». Проверим доступность по адресу. ' : '')+'Используйте адрес из учебной базы.',{class:'sky-form-hint'});
  formRoot.append(hint,checker,status,fields,actions);
  let revision = null;
  let loading = false;
  let seenOrder = null;
  let displayVersion = 0;
  function statusLine(text) {status.textContent=text;}
  async function call(path,data) {
    const response = await fetch(path, data===undefined ? {cache:'no-store'} :
      {method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(data)});
    const payload = await response.json();
    if (!response.ok) { const error = new Error(payload.error || 'Запрос не выполнен');error.status=response.status;throw error; }
    return payload;
  }
  function field(label,value) {
    if (value===null || value===undefined || value==='') return;
    const el=make('label',label);
    const input=make('input','',{type:'text',readonly:'',tabindex:'-1'});input.value=value;
    el.append(input);fields.append(el);
  }
  async function refresh(keepMessage=false) {
    const seq=++displayVersion;
    try {
      const session = await call('/api/session');
      const draft = await call('/api/application');
      if (seq!==displayVersion) return;
      const f = draft.form || {};
      revision=draft.revision;seenOrder=draft.order?.id || null;
      if (session.state?.home && !(session.state.home==='UNKNOWN' && !session.view?.quote?.address_ref)) {
        selection.value=session.state.home;
        if (session.state.home==='UNKNOWN' && session.view.quote?.address_ref!=='DEMO-099') {
          const captured=/^(Учебная|Тестовая), (\d+)(?:, корпус (\d+))?$/.exec(f.address || '');
          if (captured) {selection.value='CUSTOM';street.value=captured[1];number.value=captured[2];corpus.value=captured[3]||'';}
        }
        custom.hidden=selection.value!=='CUSTOM';
      }
      fields.replaceChildren();
      field('Тип обращения',draft.kind === 'coverage'?'Проверка возможности подключения':(f.tariff?'Подключение домашнего интернета':''));
      field('Адрес',f.address);field('Тариф',f.tariff);field('Оборудование',f.equipment);
      if (draft.kind!=='coverage') {
        field('Роутер клиента',f.router);
        if (Number.isFinite(f.speed_mbps)) field('Предел скорости по кабелю',f.speed_mbps+' Мбит/с');
      }
        if (f.optical_note) field('Оптическое подключение', f.optical_note);
        if (f.payment_days > 30) field('Оплачиваемый период',f.payment_days+' дней');
      if (typeof f.first_payment_rub==='number') field('Первый платёж',f.first_payment_rub.toLocaleString('ru-RU')+' ₽');
      if (draft.ready || seenOrder) {
        field('Имя для связи',f.customer_name);field('Телефон для связи',f.phone);field('Учебный контакт',f.contact_ref);
      }
      fields.hidden=!fields.childElementCount;submit.hidden=!draft.ready || !!seenOrder;queue.hidden=!seenOrder;
      talk.textContent = draft.ready ? 'Изменить с помощником' : 'Подобрать с помощником';
      if (seenOrder) statusLine('Заявка '+seenOrder+' принята в учебную очередь.');
      else if (!keepMessage) statusLine(draft.ready ? 'Sky заполнил форму. Проверьте условия перед отправкой.' :
        f.address ? (session.view?.budget_no_match && session.view?.budget_note || session.view?.eligibility_note || session.view?.coverage_reason || 'Адрес выбран. Уточните задачу и роутер в чате.') :
        'Выберите адрес или перенесите сюда подбор из чата.');
    } catch {
      if (seq!==displayVersion) return;
      submit.hidden=true;queue.hidden=true;fields.hidden=true;statusLine('Форма временно недоступна. Обновите страницу, чтобы повторить.');
    }
  }
  async function act(fn) {
    if (loading) return;
    ++displayVersion;loading=true;check.disabled=true;submit.disabled=true;selection.disabled=true;
    try { await fn(); }
    catch(e) { await refresh(); statusLine(e.status===409 ? 'Подбор обновился. Сверьте условия и повторите подтверждение.' : String(e.message || 'Не удалось выполнить запрос.')); }
    finally {loading=false;check.disabled=false;submit.disabled=false;selection.disabled=false;}
  }
  check.onclick=()=>act(async()=>{
    const home=selection.value;
    if (!Object.hasOwn(homes,home) && home!=='CUSTOM') {statusLine('Сначала выберите учебный адрес.');return;}
    const before=await call('/api/session');
    let session;
    if (home==='CUSTOM') {
      if (!/^[1-9]\d{0,2}$/.test(number.value) || (corpus.value && !/^(?:[1-9]|1[0-9]|20)$/.test(corpus.value))) {
        statusLine('Введите номер дома от 1 до 999 и при необходимости корпус от 1 до 20.');return;
      }
      session=await call('/api/action',{revision:before.revision,changes:{home:'UNKNOWN'},
        address_fixture:{street:street.value,number:Number(number.value),corpus:corpus.value?Number(corpus.value):null}});
    } else session=await call('/api/action',{revision:before.revision,changes:{home}});
    const available=session.view.available_offer_ids || session.view.offers.map(item=>item.id);
    if (document.body.dataset.skyOffer && available.includes(document.body.dataset.skyOffer)) {
      session=await call('/api/action',{revision:session.revision,changes:{offer:document.body.dataset.skyOffer}});
    }
    let summary=session.view.coverage_reason || 'Адрес проверен.';
    if (document.body.dataset.skyOffer && !available.includes(document.body.dataset.skyOffer)) {
      summary+=' У тарифа «'+offerName(document.body.dataset.skyOffer)+'» нет подтверждения доступности в этом доме.';
    }
    if (available.length) summary+=' Доступны '+available.map(offerName).join(', ')+'.';
    statusLine(summary);await refresh(true);
    window.dispatchEvent(new Event('sky:revision-changed'));
  });
  submit.onclick=()=>act(async()=>{
    if (!Number.isInteger(revision)) return;
    await call('/api/confirm',{revision});
    window.dispatchEvent(new Event('sky:revision-changed'));await refresh();
  });
  window.addEventListener('sky:widget-close',()=>refresh());
  window.addEventListener('focus',()=>{if (!loading) refresh();});
  document.addEventListener('visibilitychange',()=>{if (!document.hidden && !loading) refresh();});
  submit.hidden=true;queue.hidden=true;refresh();
})();

