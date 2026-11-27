import { assetRoot } from "./content";

export function Asset({ file, width, height, alt = "", className }: {
  file: string;
  width: number;
  height: number;
  alt?: string;
  className?: string;
}) {
  // Preserve the source formats and let each layout set its own rendered dimensions.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={assetRoot + file} width={width} height={height} alt={alt} className={className} />;
}
