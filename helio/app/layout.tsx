import type { Metadata } from "next";
import eyesClosed from "@/icon/helio.png";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hélio — Agenda pessoal",
  icons: { icon: { url: eyesClosed.src, type: "image/png", sizes: `${eyesClosed.width}x${eyesClosed.height}` } },
  description: "Organize seus compromissos por escrito e revise sua agenda em um só lugar.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
