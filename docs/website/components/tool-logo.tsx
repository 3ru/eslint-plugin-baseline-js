import Image from "next/image";

export function ToolLogo({ src, size }: { src: string; size: number }) {
  return (
    <Image
      src={src}
      width={size}
      height={size}
      alt=""
      className="aspect-square shrink-0 object-contain"
      unoptimized
      loading="eager"
    />
  );
}
