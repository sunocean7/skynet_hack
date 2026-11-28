import type { Metadata } from "next";
import { AssistantWidget } from "@/components/assistant/assistant-widget";
import { CookieNotice, Header } from "@/components/sites/skynet/interactive";
import { SiteFooter } from "@/components/sites/skynet/site-footer";
import "./globals.css";

export const metadata: Metadata = {
  title: "SkyNet - интернет-провайдер в СПб - официальный сайт",
  description: "Домашний интернет, цифровое телевидение и Wi-Fi от SkyNet в Санкт-Петербурге.",
  icons: { icon: "/sites/skynet/img/favicon-32x32.webp" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <body>
        <div className="skynet">
          <Header />
          {children}
          <SiteFooter />
          <CookieNotice />
        </div>
        <AssistantWidget />
      </body>
    </html>
  );
}
