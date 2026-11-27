import type { Metadata } from "next";
import { preconnect } from "react-dom";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import "./globals.css";

const instrumentSerif = Instrument_Serif({
  variable: "--font-display",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
});

const geistSans = Geist({
  variable: "--font-sans-body",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-mono-code",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "FumeWatch — Fire & Smog Attribution Across Pakistan",
  description:
    "Satellite fire detections, wind-driven smoke transport, and ground AQI impact across Pakistan—ranked fire by fire.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  preconnect("https://api.mapbox.com", { crossOrigin: "anonymous" });

  return (
    <html
      lang="en"
      className={`${instrumentSerif.variable} ${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {/* eslint-disable-next-line @next/next/no-css-tags */}
        <link rel="stylesheet" href="/mapbox-gl.css" />
      </head>
      <body className="min-h-full bg-[#0b0b0a] text-[#f0ece5] font-sans">
        {children}
      </body>
    </html>
  );
}
