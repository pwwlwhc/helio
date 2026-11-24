import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pdfjs-dist"],
  logging: { incomingRequests: { ignore: [/\/api\/auth\/google\/callback(?:[?\s]|$)/] } },
};

export default nextConfig;
