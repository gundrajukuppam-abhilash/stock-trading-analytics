import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TradeLens — analytics for your Zerodha trades",
  description: "Log in with Zerodha Kite and get a clear analysis of your trade book, P&L, charges and habits.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
