import Image from "next/image";

// MarketAtlas mark: white on transparent, so it sits on the dark surfaces as is.
export function Logo({ size = 40, className }: { size?: number; className?: string }) {
  return <Image src="/logo.png" alt="MarketAtlas" width={size} height={size} priority className={className} />;
}
