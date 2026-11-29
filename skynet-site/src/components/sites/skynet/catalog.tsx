import { createElement, Fragment, type CSSProperties, type ReactNode } from "react";
import { Asset } from "./asset";
import snapshot from "./catalog-data.json";
import { orderPath, services } from "./content";
import { equipmentPath, filteredEquipmentPath, internetEquipmentPath, internetPath, tariffPath } from "./routes";
import { SkyLink } from "./sky-link";
import { PromotionWindow } from "./interactive";
import { publishedPromotion } from "./promotion-catalog";

type RichNode = string | { tag: string; href?: string; children?: RichNode[] };
type Tariff = typeof snapshot.tariffs[number];
type Device = typeof snapshot.devices[number];
type ShortCard = typeof snapshot.shortCards[number];
type Crumb = { label: string; path?: string };

function promotionFor(tariff: Tariff) {
  const speed = /^\/internet\/tarify\/hochu-skynet-(\d+)\/$/.exec(tariff.path)?.[1];
  return speed ? publishedPromotion("spb-promo-" + speed) : null;
}
type PublishedOffer = NonNullable<ReturnType<typeof publishedPromotion>>;

function PromoTerms({ offer }: { offer: PublishedOffer }) {
  const { promo } = offer;
  return <ul className="catalog-copy">
    <li>Для активации пополните счёт на {promo.activation_topup_rub} ₽.</li>
    <li>Подключение по акции доступно по {promo.connect_by.split("-").reverse().join(".")} включительно. Доступность зависит от адреса.</li>
    {promo.new_subscriber_required && <li>Предложение для новых абонентов.</li>}
    {promo.promo_code_required && <li>Требуется промокод.</li>}
    <li>Предложение не суммируется с другими акциями.</li>
    <li>{promo.duration_months == null ? "Длительность скидки не опубликована." : "Длительность скидки — " + promo.duration_months + " мес."}</li>
    <li>{promo.after_promo_price_rub == null ? "Цена после акции не опубликована." : "После акции — " + promo.after_promo_price_rub + " ₽/мес."}</li>
  </ul>;
}

function renderContent(nodes: RichNode[]): ReactNode {
  return nodes.map((node, index) => {
    if (typeof node === "string") return node;
    const children = node.children && renderContent(node.children);
    if (node.tag === "a") {
      if (node.href === "/internet/tarify/hochu-skynet/") return <SkyLink key={index} href={tariffPath}>тариф для вашего адреса</SkyLink>;
      return node.href
        ? <SkyLink key={index} href={node.href}>{children}</SkyLink>
        : <Fragment key={index}>{children}</Fragment>;
    }
    if (["table", "thead", "tbody", "tr"].includes(node.tag)) {
      return createElement(node.tag, { key: index }, renderContent((node.children ?? []).filter(child => typeof child !== "string")));
    }
    return createElement(node.tag, { key: index }, children);
  });
}

function RichText({ nodes }: { nodes: RichNode[] }) {
  if (!nodes.length) return null;
  return <div className="catalog-copy">{renderContent(nodes)}</div>;
}

export function getCatalogItem(path: string) {
  return snapshot.tariffs.find(tariff => tariff.path === path)
    ?? snapshot.devices.find(device => device.path === path && device.detail);
}

function CatalogFrame({ path, crumbs, children }: { path: string; crumbs: Crumb[]; children: ReactNode }) {
  const equipment = path.startsWith(equipmentPath);
  const menu = equipment ? services[2].children : services[0].children;
  const parents: Crumb[] = equipment
    ? path === equipmentPath ? [] : [{ label: "Оборудование", path: equipmentPath }]
    : path === internetPath ? [] : [{ label: "Интернет", path: internetPath }];

  return <main className="catalog">
    <div className="catalog-navigation">
      <nav className="site-width catalog-menu" aria-label={equipment ? "Разделы оборудования" : "Разделы домашнего интернета"}>
        {menu.map(([label, href]) => <SkyLink key={href} href={href} data-current={path.startsWith(href) || undefined}>{label}</SkyLink>)}
      </nav>
      <nav className="site-width catalog-crumbs" aria-label="Путь к странице">
        <ol>
          {[{ label: "Для квартиры", path: "/" }, ...parents, ...crumbs].map(({ label, path }, index) => <li key={index}>
            {path ? <SkyLink href={path}>{label}</SkyLink> : <span aria-current="page">{label}</span>}
          </li>)}
        </ol>
      </nav>
    </div>
    <div className="site-width catalog-inner">{children}</div>
  </main>;
}

function Money({ amount, from = false, monthly = false }: { amount: string; from?: boolean; monthly?: boolean }) {
  return <span className="catalog-money">
    {from && <small>от</small>}
    <span className="money-number">{amount}</span>
    <span className="money-units"><span>руб</span>{monthly && <span>мес</span>}</span>
  </span>;
}

function TariffNumbers({ tariff }: { tariff: Tariff }) {
  return <div className="tariff-numbers">
    <div className="tariff-speed">
      {tariff.speedImage
        ? <Asset file={tariff.speedImage} width={110} height={54} className="speed-pair" alt={tariff.title} />
        : <span>{tariff.speed}</span>}
      <small><span>Мбит</span><span>сек</span></small>
    </div>
    <Money amount={tariff.price} from={tariff.from} monthly />
  </div>;
}

function FeatureList({ items }: { items: { image: string; text: string }[] }) {
  return <ul className="tariff-features">
    {items.map(({ image, text }, index) => <li key={index}>
      <Asset file={image} width={38} height={28} />
      <span>{text}</span>
    </li>)}
  </ul>;
}

function TariffCard({ tariff }: { tariff: Tariff }) {
  const title = tariff.badge === "Акция"
    ? <>{tariff.title.slice(0, -tariff.speed.length).trimEnd()} <br />{tariff.speed}</>
    : tariff.title;

  return <article className="panel tariff-card" style={{ "--tariff-color": tariff.color } as CSSProperties}>
    <header className="tariff-heading">
      <h2><SkyLink href={tariff.path}>{title}</SkyLink></h2>
      <div className="tariff-badge">
        {tariff.badge && <span>{tariff.badge}</span>}
        <Asset file={tariff.badgeImage} width={52} height={52} />
      </div>
    </header>
    <TariffNumbers tariff={tariff} />
    <FeatureList items={tariff.features} />
    <p className="tariff-description">{tariff.description}</p>
    <SkyLink className="card-action" href={tariff.path}>узнать подробнее</SkyLink>
  </article>;
}

function Faq({ questions }: { questions: { title: string; id: string; body: RichNode[] }[] }) {
  return <section className="panel catalog-faq">
    <h2>Часто задаваемые вопросы</h2>
    {questions.map(({ title, id, body }) => <details key={id} id={id}>
      <summary>{title}</summary>
      <RichText nodes={body} />
    </details>)}
  </section>;
}

function RelatedCards({ title, href, items }: { title: string; href: string; items: ShortCard[] }) {
  return <section className="catalog-related">
    <h2 className="catalog-title"><SkyLink href={href}>{title}</SkyLink></h2>
    <div className="related-grid">
      {items.map(item => <article className="panel related-card" key={item.path}>
        <h3><SkyLink href={item.path}>{item.title}</SkyLink></h3>
        <SkyLink href={item.path} aria-label={item.title}><Asset file={item.image} width={360} height={250} /></SkyLink>
        <SkyLink className="card-action" href={item.path}>{item.action}</SkyLink>
      </article>)}
    </div>
  </section>;
}

const relatedEquipment = snapshot.shortCards.filter(item => item.path.startsWith(internetEquipmentPath));
const relatedServices = snapshot.shortCards.filter(item => !item.path.startsWith(internetEquipmentPath));

function InternetExtras() {
  return <>
    <RelatedCards title="Оборудование" href={internetEquipmentPath} items={relatedEquipment} />
    <RelatedCards title="Дополнительные сервисы" href={services[0].children[1][1]} items={relatedServices} />
  </>;
}

function InternetOverview({ path }: { path: string }) {
  const isOverview = path === internetPath;
  const intro = isOverview ? snapshot.intro.internet : snapshot.intro.tariffs;
  const label = isOverview ? "Интернет" : "Интернет тарифы";

  return <CatalogFrame path={path} crumbs={[{ label }]}>
    <section className="catalog-intro">
      <h1 className="catalog-title">{intro.title}</h1>
      <RichText nodes={intro.body} />
    </section>
    <section className="tariff-grid" aria-label="Домашние тарифы">
      {snapshot.tariffs.map(tariff => {
        if (tariff.badge !== "Акция") return <TariffCard key={tariff.path} tariff={tariff} />;
        const offer = promotionFor(tariff);
        return offer && <PromotionWindow key={tariff.path} until={offer.promo.connect_by}>
          <TariffCard tariff={{ ...tariff, price: String(offer.promo.monthly_price_rub) }} />
        </PromotionWindow>;
      })}
    </section>
    {isOverview && <InternetExtras />}
    <Faq questions={intro.faq} />
  </CatalogFrame>;
}

function DeviceCard({ device }: { device: Device }) {
  return <article className="panel equipment-card">
    <h2><SkyLink href={device.path}>{device.title}</SkyLink></h2>
    <div className="equipment-picture">
      <SkyLink href={device.path} aria-label={device.title}>
        <Asset file={device.image} width={560} height={400} />
      </SkyLink>
      {device.price && <div className="equipment-price">
        <Money amount={device.price} from={device.from} monthly={device.monthly} />
      </div>}
    </div>
    <RichText nodes={device.body} />
    <SkyLink className="card-action" href={device.path}>{device.action}</SkyLink>
  </article>;
}

function EquipmentOverview({ path }: { path: string }) {
  const isGeneral = path === equipmentPath;
  const devices = isGeneral ? snapshot.devices : snapshot.devices.filter(device => device.detail);
  const label = path === filteredEquipmentPath ? "Для интернета" : "Оборудование";
  const intro = path === filteredEquipmentPath ? snapshot.intro.filtered : snapshot.intro.devices;
  return <CatalogFrame path={path} crumbs={[{ label }]}>
    <div className={isGeneral ? "equipment-layout equipment-general" : "equipment-layout"}>
      {isGeneral ? <h1 className="sr-only">Оборудование</h1> : <aside className="equipment-intro">
        <h1 className="catalog-title">{intro.title}</h1>
        <RichText nodes={intro.body} />
      </aside>}
      <div className="equipment-grid">
        {devices.map(device => <DeviceCard key={device.path} device={device} />)}
      </div>
    </div>
  </CatalogFrame>;
}

function DeviceDetail({ device }: { device: Device }) {
  const detail = device.detail!;
  return <CatalogFrame path={device.path} crumbs={[{ label: "Оборудование", path: internetEquipmentPath }, { label: detail.title }]}>
    <div className="equipment-layout device-detail">
      <article className="panel device-information">
        <h1 className="catalog-title">{detail.title}</h1>
        <div className="device-columns">
          <div>
            {(detail.images.length ? detail.images : [device.image]).map(img => <Asset key={img} file={img} alt={detail.title} width={560} height={400} />)}
            <RichText nodes={detail.specifications} />
          </div>
          <div>
            {device.price && <p className="device-cost"><span>Стоимость</span><Money amount={device.price} from={device.from} monthly={device.monthly} /></p>}
            {detail.contact && <p className="device-contact"><SkyLink className="catalog-button" href={detail.contact}>{detail.contactLabel}</SkyLink></p>}
            <RichText nodes={detail.description} />
            <RichText nodes={detail.more} />
          </div>
        </div>
      </article>
      {detail.asideTitle && <aside className="device-aside">
        <h2 className="catalog-title">{detail.asideTitle}</h2>
        <RichText nodes={detail.aside} />
      </aside>}
    </div>
  </CatalogFrame>;
}

function TariffDetail({ tariff: snapshotTariff }: { tariff: Tariff }) {
  const isPromo = snapshotTariff.badge === "Акция";
  const offer = isPromo ? promotionFor(snapshotTariff) : null;
  const tariff = offer ? { ...snapshotTariff, price: String(offer.promo.monthly_price_rub) } : snapshotTariff;
  const detail = tariff.detail;
  const information = <article className="panel tariff-detail" style={{ "--tariff-color": tariff.color } as CSSProperties}>
      <section className="tariff-overview">
        <header className="tariff-heading">
          <h1>{detail.title || tariff.title}</h1>
          {tariff.badge === "Акция" && <span className="detail-badge">Акция</span>}
        </header>
        {detail.variants.length ? <div className="tariff-variants">
          <ul>{detail.variants.map(([name, speed]) => <li key={name}>{name} <strong>{speed}</strong></li>)}</ul>
          <Money amount={tariff.price} monthly />
        </div> : <TariffNumbers tariff={tariff} />}
        <FeatureList items={detail.variants.length ? tariff.features.slice(1) : tariff.features} />
        <RichText nodes={detail.body} />
        <div className="tariff-apply"><SkyLink className="catalog-button" href={detail.action || orderPath}>ПОДКЛЮЧИТЬ</SkyLink></div>
      </section>
      <section>
        <h2 className="catalog-title">{detail.optionTitle}</h2>
        {detail.subscriptions.map(({ body, period, price, href }) => <article className="tariff-subscription" key={period}>
          <div><h3>{period}</h3><span>{price.replace("рубмес", " руб/мес")}</span></div>
          <div><RichText nodes={body} /><SkyLink className="catalog-button" href={href || orderPath}>ПОДКЛЮЧИТЬ</SkyLink></div>
        </article>)}
        {offer ? <PromoTerms offer={offer} /> : detail.subscriptions.length ? <details className="tariff-terms"><summary>Условия</summary><RichText nodes={detail.terms} /></details> : <RichText nodes={detail.terms} />}
      </section>
      <section className="tariff-benefits">
        <h2 className="catalog-title">{detail.benefitTitle}</h2>
        <FeatureList items={detail.benefits.filter(item => item.text !== detail.benefitTitle)} />
      </section>
    </article>;
  const archived = <article className="panel tariff-detail">
    <section>
      <h1 className="catalog-title">{detail.title || tariff.title}</h1>
      <p>{offer ? "Опубликованный срок подключения по акции — по " + offer.promo.connect_by.split("-").reverse().join(".") + " включительно." : "Условия для нового подключения по этой акции нужно уточнить."}</p>
      <SkyLink className="catalog-button" href={tariffPath}>Посмотреть доступные тарифы</SkyLink>
      <details className="tariff-terms"><summary>Архивные условия за ноябрь 2026 года</summary><RichText nodes={detail.terms} /></details>
    </section>
  </article>;
  return <CatalogFrame path={tariff.path} crumbs={[{ label: "Интернет тарифы", path: tariffPath }, { label: tariff.title }]}>
    {isPromo ? <PromotionWindow until={offer?.promo.connect_by ?? ""} fallback={archived}>{information}</PromotionWindow> : information}
    <InternetExtras />
  </CatalogFrame>;
}

export function CatalogPage({ path }: { path: string }) {
  const item = getCatalogItem(path);
  if (item) return "features" in item ? <TariffDetail tariff={item} /> : <DeviceDetail device={item} />;
  if (path === internetPath || path === tariffPath) return <InternetOverview path={path} />;
  return <EquipmentOverview path={path} />;
}
