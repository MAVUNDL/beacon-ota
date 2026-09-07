import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @beacon/shared ships raw TypeScript source (see its package.json `main`), so Next needs to
  // run it through its own transpiler instead of expecting a prebuilt dist/.
  transpilePackages: ["@beacon/shared"],
  eslint: {
    ignoreDuringBuilds: true,
  },
  webpack: (config) => {
    // @beacon/shared's source uses NodeNext-style relative imports ("./types.js") that point
    // at sibling .ts files (they'd resolve post-build, but we're transpiling the .ts directly
    // via transpilePackages) — teach webpack's resolver to try .ts/.tsx first for those.
    config.resolve = config.resolve ?? {};
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

export default nextConfig;
