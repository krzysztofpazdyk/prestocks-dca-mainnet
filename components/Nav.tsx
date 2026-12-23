"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { useIsClient } from "@/lib/hooks/useIsClient";

export function Nav() {
  const pathname = usePathname();
  const { t } = useI18n();
  // False on the server and during hydration, true on the next client render.
  const walletReady = useIsClient();

  const links = [
    { href: "/", label: t("nav.overview") },
    { href: "/ustawienia", label: t("nav.settings") },
    { href: "/historia", label: t("nav.history") },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-[#1e2633] bg-[#0c0e12]/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:px-4">
        <Link href="/" className="flex min-w-0 items-center gap-2">
          <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#2dd4bf] shadow-[0_0_10px_#2dd4bf]" />
          <span className="truncate text-sm font-semibold tracking-widest text-[#e8eef5] uppercase">
            PreStocks<span className="text-[#a78bfa]">·</span>DCA
          </span>
        </Link>
        <div className="shrink-0">
          {walletReady ? (
            <ConnectWalletButton />
          ) : (
            <div
              className="wallet-adapter-button wallet-adapter-button-trigger"
              style={{ pointerEvents: "none", opacity: 0.5 }}
              aria-hidden
            >
              {t("nav.selectWallet")}
            </div>
          )}
        </div>
      </div>
      <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3 pb-2">
        {links.map((l) => {
          const norm = (p: string) =>
            p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
          const active = norm(pathname) === norm(l.href);
          return (
            <Link
              key={l.href}
              href={l.href}
              className={`inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded px-3 text-xs tracking-wide uppercase transition ${
                active
                  ? "bg-[#1a2330] text-[#2dd4bf] border border-[#2dd4bf33]"
                  : "text-[#8b95a8] hover:text-[#e8eef5]"
              }`}
            >
              {l.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
