import { SkyLink } from "@/components/sites/skynet/sky-link";
import { Asset } from "@/components/sites/skynet/asset";
import { AdvertisedPrice, Carousel } from "@/components/sites/skynet/interactive";
import { cards, destination, news, newsPath, orderPath, shortcuts } from "@/components/sites/skynet/content";
import { bannerDeadline } from "@/components/sites/skynet/promotion-catalog";

const homeTitle = "Интернет-провайдер в Санкт-Петербурге";

const deadlines = { "spb-promo-100": bannerDeadline("spb-promo-100", 325), "spb-promo-400": bannerDeadline("spb-promo-400", 575) };

function ServiceCards() {
  return <section className="service-cards desktop-content" aria-label="Услуги SkyNet">
    {cards.map(({ label, price, promotion, path, image, text, action }) => <article className="service-card panel" key={path}>
      <div className="card-heading">
        <h2><SkyLink href={path}>{label}</SkyLink></h2>
        {price && <AdvertisedPrice price={price} until={promotion ? deadlines[promotion] : undefined} />}
      </div>
      <SkyLink href={path} aria-label={label}><Asset file={image} className="card-image" width={700} height={300} /></SkyLink>
      <p className="card-description">{text}</p>
      <SkyLink className="card-action" href={path}>{action}</SkyLink>
    </article>)}
  </section>;
}

function AddressPanel() {
  const href = destination(orderPath);
  return <section className="address-panel panel desktop-content">
    <h2><a href={href}>Проверить адрес</a></h2>
    <div className="address-columns">
      <p>Напишите улицу и номер дома. Скай проверит, какие тарифы доступны по этому адресу.</p>
      <div>
        <h3>Подключить интернет и цифровое ТВ</h3>
        <p>Подберите тариф и оборудование. Перед отправкой заявки вы сможете проверить условия и сумму.</p>
        <a href={href} className="green-button">ПОДКЛЮЧИТЬСЯ СЕЙЧАС</a>
      </div>
    </div>
  </section>;
}

function NewsPanel() {
  return <section className="news-panel panel desktop-content">
    <h2><a href={destination(newsPath)}>Новости</a></h2>
    <div className="news-columns">
      {news.map(([date, title, id, ...paragraphs]) => <article key={id}>
        <time dateTime={date.split(".").reverse().join("-")}>{date}</time>
        <h3><a href={destination(`/o-kompanii/novosti/card/${id}/`)}>{title}</a></h3>
        {paragraphs.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
      </article>)}
    </div>
  </section>;
}

function MobileShortcuts() {
  return <section className="mobile-content" aria-label="Быстрые ссылки">
    <ul className="shortcuts">
      {shortcuts.map(([label, path, image]) => <li key={path}>
        <SkyLink href={path}>{label}<Asset file={image} width={42} height={35} /></SkyLink>
      </li>)}
    </ul>
  </section>;
}

export default function Home() {
  return <main>
    <Carousel deadlines={deadlines} />
    <div className="site-width home-content">
      <ServiceCards />
      <AddressPanel />
      <h1>{homeTitle}</h1>
      <NewsPanel />
      <MobileShortcuts />
    </div>
  </main>;
}
