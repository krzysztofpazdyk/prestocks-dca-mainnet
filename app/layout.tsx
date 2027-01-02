import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { PrivyClientProvider } from "@/components/PrivyClientProvider";
import { SolanaWalletProvider } from "@/components/SolanaWalletProvider";
import { I18nProvider } from "@/lib/i18n";
import {
  AutoWeeklyBuyBanner,
  AutoWeeklyBuyProvider,
} from "@/lib/hooks/useAutoWeeklyBuy";
import { FeeTermsConfirm } from "@/components/FeeTermsConfirm";
import { Nav } from "@/components/Nav";
import { OkMsgRouteReset } from "@/components/OkMsgRouteReset";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Pre·DCA",
  description: "Pre·DCA",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} min-h-dvh antialiased`}
    >
      <body className="flex min-h-dvh flex-col bg-[#0c0e12] text-[#e8eef5]">
        <PrivyClientProvider>
          <SolanaWalletProvider>
            <I18nProvider>
              <AutoWeeklyBuyProvider>
                <OkMsgRouteReset />
                <Nav />
                <AutoWeeklyBuyBanner />
                <FeeTermsConfirm />
                <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
                  {children}
                </main>
              </AutoWeeklyBuyProvider>
            </I18nProvider>
          </SolanaWalletProvider>
        </PrivyClientProvider>
      </body>
    </html>
  );
}
