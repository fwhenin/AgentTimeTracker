import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["pdfkit", "postgres"],
  outputFileTracingIncludes: {
    "/**": ["./migrations/**/*", "./hook/**/*", "./node_modules/pdfkit/js/data/**/*"],
  },
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;
