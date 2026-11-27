import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CatalogPage, getCatalogItem } from "@/components/sites/skynet/catalog";
import { catalogPaths, internetPath, tariffPath } from "@/components/sites/skynet/routes";

type CatalogParams = { catalog: string[] };

export const dynamicParams = false;

export function generateStaticParams(): CatalogParams[] {
  return catalogPaths.map(path => ({ catalog: path.split("/").filter(Boolean) }));
}

export async function generateMetadata({ params }: { params: Promise<CatalogParams> }): Promise<Metadata> {
  const { catalog } = await params;
  const path = `/${catalog.join("/")}/`;
  const item = getCatalogItem(path);
  const title = item?.title ?? (path === internetPath ? "Подключить домашний интернет" : path === tariffPath ? "Интернет тарифы" : "Оборудование");
  return { title: `${title} — SkyNet` };
}

export default async function Page({ params }: { params: Promise<CatalogParams> }) {
  const { catalog } = await params;
  const path = `/${catalog.join("/")}/`;
  if (!catalogPaths.includes(path)) notFound();
  return <CatalogPage path={path} />;
}
