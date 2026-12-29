import type { Metadata, Viewport } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Master of Thrones — Office Tournament", description: "A fast, simultaneous-turn multiplayer strategy game for workplace breaks.", applicationName: "Master of Thrones", appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Thrones" }, formatDetection: { telephone: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#070b14" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }
