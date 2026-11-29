import type { ChatCard, ChatSourceRef } from "./types";

type OfficialPage = { label: string; path: string; ids: string[] };

// The IDs identify catalog records. Links come from TARIFS_PEOPLE.md and PRODUCT_PEOPLE.md.
const pages: OfficialPage[] = [
  { label: "Тарифы T-100 и T-250", path: "/internet/tarify/tarif-internet-t-100-t-100-pro-t-250/", ids: ["spb-t100", "spb-t250"] },
  { label: "Анонс T-100 Pro", path: "/o-kompanii/novosti/card/3879/", ids: ["spb-t100-pro"] },
  { label: "Тарифы T-400 и T-500", path: "/internet/tarify/tarif-internet-t-400-t-500/", ids: ["spb-t400", "spb-t500"] },
  { label: "Тарифы T-800 и T-1000", path: "/internet/tarify/tarif-internet-t-800-t-1000/", ids: ["spb-t800", "spb-t1000"] },
  { label: "Хочу СкайНэт 100", path: "/internet/tarify/hochu-skynet-100/", ids: ["spb-promo-100"] },
  { label: "Хочу СкайНэт 400", path: "/internet/tarify/hochu-skynet-400/", ids: ["spb-promo-400"] },
  { label: "Хочу СкайНэт 1000", path: "/internet/tarify/hochu-skynet-1000/", ids: ["spb-promo-1000"] },
  { label: "Выборг · М-50 и М-100", path: "/vyborg/m-50-p-100/", ids: ["vy-m50", "vy-m50-100"] },
  { label: "Выборг · М-100 и М-200", path: "/vyborg/m-100-p-200/", ids: ["vy-m100-100", "vy-m100-200"] },
  { label: "Выборг · М-400", path: "/vyborg/m-400/", ids: ["vy-m400"] },
  { label: "Кантри", path: "/internet-v-chastnyj-dom/tarif-internet-country/", ids: ["lo-country-250", "vy-country-250"] },
  { label: "Кантри Pro", path: "/internet-v-chastnyj-dom/tarif-internet-country-pro/", ids: ["lo-country-pro-600", "vy-country-pro-500"] },
  { label: "Промо Кантри 250", path: "/internet-v-chastnyj-dom/tarif-internet-promo-country-250/", ids: ["lo-country-promo-250"] },
  { label: "ТВ-пакет «Медиа»", path: "/tv/pakety/tarif-media/", ids: ["tv-media"] },
  { label: "ТВ-пакет «ХочуТВ HD»", path: "/tv/pakety/tarif-hochutv-hd/", ids: ["tv-hd"] },
  { label: "Домашняя телефония", path: "/telefoniya/", ids: ["phone-metered", "phone-city"] },
  { label: "Подписки Kaspersky", path: "/internet/antivirusnaya-zaschita/kaspersky/", ids: [
    "kaspersky-plus-1", "kaspersky-plus-3", "kaspersky-safe-kids-1", "kaspersky-mobile-1", "kaspersky-mobile-3", "kaspersky-standard-3", "kaspersky-who-calls-1",
  ] },
  { label: "Интернет для бизнеса", path: "/biznes/internet/", ids: ["business-internet"] },
  { label: "Роутер Cudy WR3000", path: "/internet/oborudovanie/Cudy-WR3000/", ids: ["cudy-wr3000"] },
  { label: "Cudy M3000 (1-Pack)", path: "/internet/oborudovanie/CUDY-M3000-%281-Pack%29-Mesh-sistema-Wi-Fi-6-AX3000/", ids: ["cudy-m3000"] },
  { label: "TP-Link Deco M4 · комплект из трёх узлов", path: "/internet/oborudovanie/mesh-tp-link-deco-m4-3/", ids: ["tp-link-deco-m4-3"] },
  { label: "Терминал Eltex NTU-1L", path: "/internet/oborudovanie/ONU-Eltex-viborg/", ids: ["eltex-ntu-1l"] },
];

export function officialPages(cards: ChatCard[], sources: ChatSourceRef[]) {
  const ids = new Set<string>();
  for (const card of cards) {
    if (card.type === "tariff") ids.add(card.tariffId);
    if (card.type === "router_offer") ids.add(card.routerId);
  }
  for (const source of sources) {
    const record = /^(?:TARIFS_RAG\.md::(?:tariff_id|service_id)|PRODUCT_(?:RAG|PEOPLE)\.md::(?:product_id|device_id)):([a-z0-9-]+)$/.exec(source.id);
    if (record) ids.add(record[1]);
  }
  return pages.filter(page => page.ids.some(id => ids.has(id)));
}
