"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight, ChevronDown, ChevronRight, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Asset } from "./asset";
import { account, assetRoot, audiences, audienceSections, phone, services, slides, type LandingSlide, type LandingPromotion } from "./content";
import { SkyLink } from "./sky-link";
import { dismissNotice, useNoticeDismissed } from "./browser-notice";

export function Header() {
  const [open, setOpen] = useState(false);
  const [audience, setAudience] = useState(1);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const menuButton = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    if (!open) return;
    const query = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => { if (query.matches) setOpen(false); };
    query.addEventListener("change", closeOnDesktop);
    return () => query.removeEventListener("change", closeOnDesktop);
  }, [open]);

  function toggleSection(label: string) {
    setCollapsed(current => current.includes(label) ? current.filter(item => item !== label) : [...current, label]);
  }

  return <header className={open ? "site-header menu-open" : "site-header"} onKeyDown={event => {
    if (event.key === "Escape" && open) {
      setOpen(false);
      menuButton.current?.focus();
    }
  }}>
    <div className="desktop-header">
      <div className="utility">
        <div className="site-width utility-row">
          <span className="age">18+</span>
          <nav aria-label="Разделы сайта">{audiences.map(([label, path]) =>
            <SkyLink key={label} href={path} aria-current={path === "/" ? "page" : undefined}>{label}</SkyLink>
          )}</nav>
          <a className="phone" href={phone}><Asset file="phone.svg" width={24} height={24} /> +7 (812) 386-20-20</a>
          <a className="account" href={account}>Личный кабинет</a>
        </div>
      </div>
      <nav className="site-width service-nav" aria-label="Услуги">
        <Link className="logo" href="/" aria-label="SkyNet, главная">
          <span><Asset file="logo.svg" width={139} height={83} /></span>
          <Asset file="arr_logo.webp" width={40} height={132} className="logo-arrow" />
        </Link>
        {services.map(({ label, path, icon, hover }) => <SkyLink key={path} href={path} className="service-link" data-current={pathname === path.slice(0, -1) || pathname.startsWith(path) || undefined}>
          <span className="service-icon">
            <Asset file={icon} width={72} height={55} />
            <Asset file={hover} width={72} height={55} className="service-hover" />
          </span>
          {label}
        </SkyLink>)}
      </nav>
    </div>
    <nav className="mobile-header" aria-label="Навигация на телефоне">
      <span className="age">18+</span>
      <Link className="mobile-logo" href="/" aria-label="SkyNet, главная"><Asset file="logo.svg" width={62} height={40} /></Link>
      <a href={account} className="mobile-control"><Asset file="lk_g.svg" width={22} height={22} />кабинет</a>
      <button ref={menuButton} type="button" className="mobile-control" aria-expanded={open} aria-controls="mobile-menu" onClick={() => setOpen(!open)}>
        {open ? <ArrowRight size={23} /> : <Menu size={23} />}меню
      </button>
    </nav>
    <button className="drawer-backdrop" type="button" tabIndex={-1} aria-label="Закрыть меню" onClick={() => {
      setOpen(false);
      menuButton.current?.focus();
    }} hidden={!open} />
    <nav id="mobile-menu" className="mobile-menu" aria-label="Разделы мобильного меню" hidden={!open}>
      <div className="audience-tabs">
        {audiences.map(([label], index) => <button key={label} type="button" aria-pressed={index === audience} onClick={() => setAudience(index)}>{label}</button>)}
      </div>
      {audienceSections[audience].map(({ label, path, children }) => {
        const expanded = !collapsed.includes(path);
        return <div key={path} className="drawer-section">
          <div className="drawer-row">
            <SkyLink href={path} onClick={() => setOpen(false)}>{label}{!children && <ChevronRight size={16} />}</SkyLink>
            {children && <button type="button" aria-label={label} aria-expanded={expanded} onClick={() => toggleSection(path)}>
              <ChevronDown size={16} />
            </button>}
          </div>
          {children && expanded && <ul>{children.map(([child, href]) => <li key={href}>
            <SkyLink href={href} onClick={() => setOpen(false)}>{child}<ChevronRight size={16} /></SkyLink>
          </li>)}</ul>}
        </div>;
      })}
    </nav>
  </header>;
}

const moscowDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
});
const currentDay = () => moscowDay.format(new Date());
const staticDay = () => "";

function subscribeToDay(notify: () => void) {
  let timer: number;
  function schedule() {
    window.clearTimeout(timer);
    const nextMidnight = Date.parse(currentDay() + "T00:00:00+03:00") + 86_400_000;
    timer = window.setTimeout(refresh, Math.max(1, nextMidnight - Date.now()));
  }
  function refresh() { notify(); schedule(); }
  schedule();
  window.addEventListener("focus", refresh);
  return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
}

export function PromotionWindow({ until, children, fallback = null }: { until: string; children: ReactNode; fallback?: ReactNode }) {
  const today = useSyncExternalStore(subscribeToDay, currentDay, staticDay);
  return today && today <= until ? children : fallback;
}

export function AdvertisedPrice({ price, until }: { price: string; until?: string }) {
  const display = <p className="price">от <strong>{price}</strong><span>руб<br />мес</span></p>;
  return until === undefined ? display : <PromotionWindow until={until}>{display}</PromotionWindow>;
}

export function Carousel({ deadlines }: { deadlines: Record<LandingPromotion, string> }) {
  const today = useSyncExternalStore(subscribeToDay, currentDay, staticDay);
  const visible = slides.filter(([, , , , , promotion]) => !promotion || today && today <= deadlines[promotion]);
  return <CarouselTrack key={visible.length} slides={visible} />;
}

function CarouselTrack({ slides }: { slides: readonly LandingSlide[] }) {
  const [position, setPosition] = useState(1);
  const [animate, setAnimate] = useState(true);
  const [paused, setPaused] = useState(false);
  const swipeStart = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const last = slides.length;
  const active = (position + last - 1) % last;

  useEffect(() => {
    if (paused || position < 1 || position > last || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timeout = window.setTimeout(() => {
      setAnimate(true);
      setPosition(position + 1);
    }, 5000);
    return () => window.clearTimeout(timeout);
  }, [position, paused, last]);

  function advance(direction: number) {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion && (position < 1 || position > last)) return;
    setAnimate(!reduceMotion);
    setPosition(reduceMotion ? (active + direction + last) % last + 1 : position + direction);
  }

  return <section className="hero" aria-label="Акции SkyNet" onMouseEnter={() => setPaused(true)} onMouseLeave={() => {
    if (!document.activeElement?.closest(".hero")) setPaused(false);
  }} onFocus={() => setPaused(true)} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(":hover")) setPaused(false);
  }} onKeyDown={event => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      advance(event.key === "ArrowLeft" ? -1 : 1);
    }
  }} onTouchStart={event => {
    suppressClick.current = false;
    swipeStart.current = event.touches[0].clientX;
  }} onTouchEnd={event => {
    if (swipeStart.current === null) return;
    const distance = event.changedTouches[0].clientX - swipeStart.current;
    swipeStart.current = null;
    if (Math.abs(distance) > 45) {
      suppressClick.current = true;
      advance(distance > 0 ? -1 : 1);
    }
  }} onClickCapture={event => {
    if (suppressClick.current) {
      event.preventDefault();
      suppressClick.current = false;
    }
  }}>
    <div className="hero-track" style={{ transform: `translateX(-${position * 100}%)`, transition: animate ? undefined : "none" }} onTransitionEnd={event => {
      if (event.target === event.currentTarget && (position === 0 || position === last + 1)) {
        setAnimate(false);
        setPosition(active + 1);
      }
    }}>
      {[slides[last - 1], ...slides, slides[0]].map(([title, text, action, path, file], index) =>
        <div key={`${path}-${index}`} className="hero-slide" aria-hidden={index !== position} inert={index !== position}>
          <div className="hero-image" style={{ backgroundImage: `url("${assetRoot + encodeURIComponent(file)}")` }} />
          <div className="site-width hero-inner">
            <div className="hero-copy">
              <p className="hero-title">{title}</p>
              <p className="hero-description">{text}</p>
              <SkyLink className="green-button" href={path}>{action}</SkyLink>
            </div>
          </div>
        </div>
      )}
    </div>
    <button className="hero-arrow previous" type="button" aria-label="Предыдущий слайд" onClick={() => advance(-1)}><Asset file="page_arrow_prev.svg" width={15} height={40} /></button>
    <button className="hero-arrow next" type="button" aria-label="Следующий слайд" onClick={() => advance(1)}><Asset file="page_arrow_next.svg" width={15} height={40} /></button>
  </section>;
}

export function CookieNotice() {
  const dismissed = useNoticeDismissed();
  if (dismissed) return null;
  return <aside className="cookie-notice" aria-label="Сохранение диалога">
    <p>Сайт может сохранить в этом браузере номер сессии, чтобы вы могли вернуться к подбору тарифа.</p>
    <button type="button" className="green-button" onClick={dismissNotice}>Понятно</button>
  </aside>;
}
