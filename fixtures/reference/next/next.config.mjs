/** @type {import("next").NextConfig} */
const config = {
  // Build output goes to dist/ (default .next/), which the repository's root .gitignore, Prettier
  // and ESLint already skip.
  distDir: "dist",
  // Otherwise `next dev` writes an AGENTS.md into the app when it detects a coding agent.
  agentRules: false,
  experimental: {
    // Otherwise every `next build` queries npm's security advisories over the network.
    agentUpgrade: false,
  },
};

export default config;
