export const assetRoot = "/sites/skynet/img/";
export const account = "https://lk.sknt.ru/";
export const phone = "tel:+78123862020";
export const newsPath = "/o-kompanii/novosti/page/1/";
export const orderPath = "/order/";

export { destination } from "./routes";

export const audiences = [
  ["О компании", "/o-kompanii/"],
  ["Для квартиры", "/"],
  ["Для частного дома", "/internet-v-chastnyj-dom/"],
  ["Для бизнеса", "/biznes/"],
] as const;

export const company = [
  ["О компании", "/o-kompanii/skynet/"],
  ["Новости", newsPath],
  ["Вакансии", "/o-kompanii/vakansii/"],
  ["Контакты", "/kontakty/"],
  ["Документация", "/o-kompanii/dokumenty/"],
  ["Партнерам", "/o-kompanii/partneram/"],
  ["Архив тарифов", "/o-kompanii/arhiv-tarifov/"],
  ["Карта сайта", "/sitemap/"],
] as const;

export const business = [
  ["Интернет", "/biznes/internet/"],
  ["Телефония", "/biznes/telephony/"],
  ["Телевидение HD", "/biznes/tv/"],
  ["Видеонаблюдение", "/biznes/videonablyudenie/"],
  ["SkyNet WiFi", "/biznes/wifi/"],
  ["Операторам", "/biznes/isp/"],
  ["Контакты", "/biznes/kontakty/"],
] as const;

export const services = [
  { label: "Интернет", path: "/internet/", icon: "internet.svg", hover: "internet-hover.svg", children: [
    ["Антивирусная защита", "/internet/antivirusnaya-zaschita/"],
    ["Дополнительные сервисы", "/internet/dopolnitelnye-servisy/"],
    ["Оборудование", "/internet/oborudovanie/"],
    ["Интернет тарифы", "/internet/tarify/"],
  ] },
  { label: "ТВ и Кино", path: "/tv/", icon: "tv.svg", hover: "tv-hover.svg", children: [
    ["Как смотреть ТВ", "/tv/kak-smotret-tv/"],
    ["Оборудование", "/tv/oborudovanie/"],
    ["ТВ тарифы и пакеты", "/tv/pakety/"],
  ] },
  { label: "Оборудование", path: "/vse-oborudovanie/", icon: "oborudovanie-01.svg", hover: "oborudovanie-02-2.svg", children: [
    ["Для интернета", "/vse-oborudovanie/internet/"],
    ["Для ТВ", "/vse-oborudovanie/tv/"],
  ] },
  { label: "Подключиться", path: orderPath, icon: "order.svg", hover: "order-hover.svg" },
  { label: "Оплата", path: "/metody-oplaty/", icon: "payment.svg", hover: "payment_hover.svg", children: [
    ["Автоплатеж", "/metody-oplaty/avtoplatezh/"],
    ["Отложенный платеж", "/metody-oplaty/otlozhennyj-platezh/"],
    ["Другие способы оплаты", "/metody-oplaty/sposob-oplaty/"],
  ] },
  { label: "Контакты", path: "/vopros-otvet/populyarnye/", icon: "contacts.svg", hover: "contacts-hover.svg" },
] as const;

export type MenuSection = {
  label: string;
  path: string;
  children?: readonly (readonly [string, string])[];
};

const country = "/internet-v-chastnyj-dom";
const companySections: readonly MenuSection[] = [
  ...company.slice(0, 7).map(([label, path]) => ({ label, path })),
  { label: "Реквизиты ООО «СкайНэт»", path: "/o-kompanii/rekvizity/" },
];

const vacancies = [
  ["Истории успеха", "istoriya-uspeha"],
  ["Корпоративная культура", "korporativnaya-kultura"],
  ["Менеджер по развитию сети в частном секторе (на подрядные работы)", "menedger_ChS"],
  ["Менеджер по продажам B2B", "menedzher-otdela-b2b"],
  ["Менеджер по продажам в объектах коммерческой недвижимости (сегмент В2В)", "menedzher-otdela-okn"],
  ["Менеджер активных продаж (подработка / совмещение)", "menedzher-otdela-pryamyh-prodazh"],
  ["Подрядчик по монтажу и обслуживанию сети в многоквартирных домах", "montazhnik-lvs"],
  ["Подрядчик по монтажу ВОЛС", "montazhnik-vols"],
  ["Подрядчик по монтажу PON в частном секторе Ленобласти", "montazhnik_chs"],
  ["Специалист по работе с клиентами", "specialist-po-rabote-s-klientami"],
  ["Специалист технической поддержки", "specialist-tehnicheskoy-podderzhki"],
  ["Специалист по работе с госзаказами", "spetsialist_po_goszacazam"],
] as const;

const countryEquipment = [
  ["CUDY M3000 (1-Pack) Mesh-система Wi-Fi 6 AX3000", "CUDY-M3000-(1-Pack)-Mesh-sistema-Wi-Fi-6-AX3000"],
  ["Cudy WR3000", "Cudy-WR3000"],
  ["Eltex NTU-1L", "ONU-Eltex-viborg"],
  ["Коммутатор Cudy", "kommutator-cudy"],
  ["Mesh Роутер TP-Link Deco M4 (3шт.)", "mesh-tp-link-deco-m4-3"],
  ["Устаревшие модели", "old-router"],
  ["PowerLine Tenda PH6", "powerline-tenda-ph6"],
  ["PowerLine TP-Link AV600", "powerline-tp-link-av600"],
] as const;

export const audienceSections: readonly (readonly MenuSection[])[] = [
  companySections.map(section => {
    if (section.path === "/o-kompanii/vakansii/") {
      return { ...section, children: vacancies.map(([label, slug]) => [label, `${section.path}${slug}/`] as const) };
    }
    if (section.path === "/o-kompanii/partneram/") {
      return { ...section, children: [
        ["Стать дилером SkyNet", "/o-kompanii/partneram/stat-dilerom/"],
        ["Стать партнером SkyNet", "/o-kompanii/partneram/stat-partnerom/"],
      ] as const };
    }
    return section;
  }),
  services,
  [
    { label: "Интернет", path: country + "/#start" },
    { ...services[1], path: country + services[1].path, children: services[1].children.map(([label, path]) => [label, country + path]) },
    { label: "Оборудование", path: country + "/vse-oborudovanie/", children: countryEquipment.map(([label, slug]) => [label, `${country}/vse-oborudovanie/${slug}/`]) },
    { label: "Подключиться", path: country + "/order/" },
    { ...services[4], path: country + services[4].path, children: services[4].children.map(([label, path]) => [label, country + path]) },
    { label: "Личный кабинет", path: account },
  ],
  [
    ...business.map(([label, path]) => ({ label: label === "Телевидение HD" ? "Телевидение" : label, path })),
    { label: "Виртуальная частная сеть (VPN)", path: "/biznes/vpn/" },
  ],
];

export type LandingPromotion = "spb-promo-100" | "spb-promo-400";
export type LandingSlide = readonly [string, string, string, string, string, LandingPromotion?];
export const slides: readonly LandingSlide[] = [
  ["БЫСТРЫЙ ТАРИФ 3 В 1", "Интернет + ТВ + ИВИ за 575 руб./мес.", "ПОДКЛЮЧИТЬСЯ ПО АКЦИИ", "/internet/tarify/hochu-skynet-400/", "4000x455_575-gta-26.jpg", "spb-promo-400"],
  ["СкайНэт в Ленобласти", "Тариф для дачи 250 Мбит/с + ТВ", "ПОДРОБНЕЕ", "/internet-v-chastnyj-dom/tarif-internet-country/", "country_4000x455-spring-2026.jpg"],
  ["НОВЫЙ ТАРИФ 3 В 1", "Интернет + ТВ + ИВИ за 325 руб./мес.", "ПОДКЛЮЧИТЬСЯ ПО АКЦИИ", "/internet/tarify/hochu-skynet-100/", "4000x455_325-10-26.jpg", "spb-promo-100"],
  ["Будьте на шаг впереди вирусов", "Не просто антивирус, а комплексная защита для ваших устройств от 119 руб./мес.", "ПОДКЛЮЧИТЬСЯ СЕЙЧАС", "/internet/antivirusnaya-zaschita/kaspersky/", "kaspersky_4000Х455.jpg"],
  ["В тарифе «Медиа»", "Горячие премьеры по подписке Иви и цифровое телевидение за 250 ₽ в месяц", "ПОДКЛЮЧИТЬСЯ", "/tv/pakety/tarif-media/", "iv_banneri-2025.jpg"],
] as const;

export const cards = [
  { label: "Интернет", price: "325", promotion: "spb-promo-100" as const, path: "/internet/", image: "inet_gta.jpg", text: "Подключить интернет для дома до 1000 Мбит/с.", action: "узнать подробнее" },
  { label: "ТВ и Кино", price: "187", path: "/tv/", image: "tv_gta.jpg", text: "Более 150 цифровых каналов + более 100 000 фильмов, сериалов, мультфильмов.", action: "перейти" },
  { label: "SkyNet Wi-Fi", path: "/biznes/wifi/", image: "wifi_gta.jpg", text: "WI-FI подключение будет работать на максимуме!", action: "узнать больше" },
];

export const shortcuts = [
  ["Вход в личный кабинет", account, "lk_gr.svg"],
  ["Подключиться", orderPath, "plug_gr.svg"],
  ["Оплата", "/metody-oplaty/", "pay_gr.svg"],
  ["Интернет в квартиру", "/internet/", "inet_gr.svg"],
  ["Интернет на дачу", "/internet-v-chastnyj-dom/", "country-g.svg"],
  ["Для бизнеса", "/biznes/", "business_gr.svg"],
  ["ТВ и кино", "/tv/", "tv_gr.svg"],
  ["Оборудование", "/vse-oborudovanie/", "devices_gr.svg"],
  ["Новости", newsPath, "news_gr.svg"],
] as const;

const officeHours = "В остальные дни — офис работает в штатном режиме: 10:00 – 22:00";

export const news = [
  ["13.11.2026", "Изменение графика работы офиса", "3886", "Внимание! 22.11–23.11, 26.11–27.11, 30.11–01.12 офис работает с 10:00 до 20:00", officeHours],
  ["09.10.2026", "Внимание!", "3885", "С 6 октября c 8:15 на нашу сеть идёт DDoS-атака. Из-за этого сервисы, чувствительные к задержкам, — онлайн-игры, голосовые и видеочаты — могут работать нестабильно: лаги, высокий пинг, обрывы, прерывания звука и видео."],
  ["08.10.2026", "График работы офиса 12, 15 и 16 октября 2026", "3884", "Внимание! 12, 15 и 16 октября офис работает с 10:00 до 20:00", officeHours],
] as const;
