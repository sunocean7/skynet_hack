import tariffCatalog from "../../../../../demo-data/tariffs.json";

export function publishedPromotion(id: string) {
  const plan = tariffCatalog.tariffs.find(tariff => tariff.id === id);
  const promo = plan?.promotion;
  if (plan?.type !== "promo" || plan.status !== "published" || !promo ||
      !Number.isSafeInteger(promo.monthly_price_rub) || promo.monthly_price_rub < 0 ||
      !Number.isSafeInteger(promo.activation_topup_rub) || promo.activation_topup_rub < 0) return null;
  const date = new Date(promo.connect_by + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== promo.connect_by) return null;
  return { plan, promo };
}

// Artwork quotes a specific bundle and price. It cannot advertise replacement terms.
export function bannerDeadline(id: string, advertisedRubles: number): string {
  const offer = publishedPromotion(id);
  return offer?.plan.tv && offer.plan.ivi && offer.promo.monthly_price_rub === advertisedRubles
    ? offer.promo.connect_by : "";
}
