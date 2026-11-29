export const internetPath = "/internet/";
export const tariffPath = "/internet/tarify/";
export const internetEquipmentPath = "/internet/oborudovanie/";
export const equipmentPath = "/vse-oborudovanie/";
export const filteredEquipmentPath = "/vse-oborudovanie/internet/";

const tariffSlugs = [
  "hochu-skynet-100",
  "hochu-skynet-400",
  "hochu-skynet-1000",
  "tarif-internet-t-100-t-100-pro-t-250",
  "tarif-internet-t-400-t-500",
  "tarif-internet-t-800-t-1000",
];

const deviceSlugs = [
  "CUDY-M3000-(1-Pack)-Mesh-sistema-Wi-Fi-6-AX3000",
  "Cudy-WR3000",
  "mesh-tp-link-deco-m4-3",
  "ONU-Eltex-viborg",
  "kommutator-cudy",
  "powerline-tenda-ph6",
  "powerline-tp-link-av600",
  "old-router",
];

export const catalogPaths = [
  internetPath, tariffPath, internetEquipmentPath, equipmentPath, filteredEquipmentPath,
  ...tariffSlugs.map(slug => `${tariffPath}${slug}/`),
  ...deviceSlugs.map(slug => `${internetEquipmentPath}${slug}/`),
];

const local = new Set(["/", ...catalogPaths]);
export const pathWithSlash = (path: string) => path.endsWith("/") ? path : `${path}/`;

export function destination(href: string) {
  const path = href.replace(/^https?:\/\/skynet\.ru(?=\/|$)/i, "");
  if (!path.startsWith("/") || path.startsWith("//")) return href;
  const url = new URL(path, "https://skynet.ru");
  const pathname = decodeURI(url.pathname);

  if (pathWithSlash(pathname) === "/order/") return "#skay";
  if (local.has(pathWithSlash(pathname))) {
    return (url.pathname.replace(/\/$/, "") || "/") + url.search + url.hash;
  }
  if (pathname === "/internet/oborudovanie/kommutator-tp-link/") {
    return internetEquipmentPath.slice(0, -1);
  }
  return url.href;
}
