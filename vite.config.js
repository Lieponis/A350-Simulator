import { defineConfig } from 'vite';

export default defineConfig({
  // This repo deploys to GitHub Pages at a subpath
  // (https://lieponis.github.io/A350-Simulator/), not the domain root, so
  // the base path must match the repo name or built asset URLs 404 once
  // published.
  base: '/A350-Simulator/',
});
