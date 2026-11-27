import { Asset } from "./asset";
import { audiences, business, company, destination, phone, services } from "./content";
import { SkyLink } from "./sky-link";

const apartment = [
  [services[0].label, services[0].path],
  [services[1].label, services[1].path],
  ["Телефония", "/telefoniya/"],
  [services[3].label, services[3].path],
  [services[4].label, services[4].path],
  [services[5].label, services[5].path],
] as const;

const footerGroups = [
  { label: "O SkyNet", path: audiences[0][1], links: company },
  { label: audiences[1][0], path: audiences[1][1], links: apartment },
  { label: audiences[3][0], path: audiences[3][1], links: business },
];

const socials = [
  ["ВКонтакте", "https://vk.com/skynetgroup", "i_vk.webp"],
  ["TikTok", "https://tiktok.com/@sknt.ru", "i_tiktok.webp"],
  ["YouTube", "https://youtube.com/channel/UCzzEyXpNzRFoPleACDgVxHg?view_as=subscriber", "i_yt.webp"],
  ["MAX", "https://max.ru/id7816223580_1_bot", "i_max.svg"],
] as const;

export function SiteFooter() {
  return <footer className="site-footer">
    <section className="mobile-content site-width footer-mobile-contacts">
    <h2 className="contacts-heading">Контакты</h2>
    <ul className="mobile-contacts">
      <li><a className="contact-phone" href={phone}><Asset file="phone_gr_24.svg" width={29} height={28} />+7 (812) 386-2020</a></li>
      <li><a href={destination("/chat/")}><Asset file="online_bg.svg" width={29} height={28} />Онлайн-консультант<Asset file="arrow_forward_thin.svg" width={10} height={16} className="contact-arrow" /></a></li>
      <li><a href={destination("/kontakty/")}><Asset file="adress_bg.svg" width={29} height={28} />Центры обслуживания<Asset file="arrow_forward_thin.svg" width={10} height={16} className="contact-arrow" /></a></li>
    </ul>
    </section>
    <div className="site-width footer-inner">
      <nav className="footer-nav" aria-label="Карта разделов">
        {footerGroups.map(({ label, path, links }) => <div key={label}>
          <a className="footer-group" href={destination(path)}>{label}</a>
          <ul>{links.map(([name, href]) => <li key={href}><SkyLink href={href}>{name}</SkyLink></li>)}</ul>
          {path === "/" && <a className="footer-house" href={destination(audiences[2][1])}>{audiences[2][0]}</a>}
        </div>)}
      </nav>
      <div className="footer-info">
        <div className="socials">{socials.map(([label, href, file]) =>
          <a key={label} href={href} aria-label={label}><Asset file={file} width={50} height={50} /></a>
        )}</div>
        <p>© Разработка и поддержка сайта — SkyNet, 2026</p>
        <p>Лицензия №167294 «Телематические услуги связи» от 18.08.18</p>
        <a href={destination("/speedtest")}>Измерить скорость</a>
        <a href={destination("/blog/")}>Статьи</a>
        <span className="ip-label">IP: (IPV4)</span>
      </div>
    </div>
  </footer>;
}

