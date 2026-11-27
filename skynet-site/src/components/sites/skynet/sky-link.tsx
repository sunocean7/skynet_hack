import Link from "next/link";
import type { ComponentProps } from "react";
import { destination } from "./routes";

export function SkyLink({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  const target = destination(href);
  return target.startsWith("/") && !target.startsWith("//")
    ? <Link href={target} {...props} />
    : <a href={target} {...props} />;
}
