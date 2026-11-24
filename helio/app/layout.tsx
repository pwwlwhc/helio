import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hélio — Agenda pessoal",
  description: "Organize seus compromissos por escrito e revise sua agenda em um só lugar.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
