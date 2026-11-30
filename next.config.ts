import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite loads its WebAssembly and data files from its own package folder at
  // runtime; bundling it breaks those paths.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Migrations are read from disk when a PGlite database opens (demo mode on
  // a host), so they must ship with every server function.
  outputFileTracingIncludes: { "/**": ["./supabase/migrations/*.sql"] },
};

export default nextConfig;
