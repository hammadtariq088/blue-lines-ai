import type { NextConfig } from 'next';
const config: NextConfig = {
    transpilePackages: ['@blue-lines/shared'],
    poweredByHeader: false,
    // Use the compiler API so production builds do not need a detached tsc subprocess.
    experimental: { useTypeScriptCli: false },
};
export default config;
