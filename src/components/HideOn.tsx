"use client";

/**
 * Renders its children except on the given paths. Lets the server-rendered
 * header leave out the company menu on the start page, where no company is
 * being looked at even if one was opened before.
 */
import { usePathname } from "next/navigation";

export function HideOn({ paths, children }: { paths: string[]; children: React.ReactNode }) {
  const pathname = usePathname();
  return paths.includes(pathname) ? null : <>{children}</>;
}
