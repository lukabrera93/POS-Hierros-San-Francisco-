import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const docsDir = path.join(rootDir, "docs");

if (!fs.existsSync(distDir)) {
  throw new Error("dist/ directory not found. Run vite build first.");
}

// 1. Add .nojekyll and 404.html fallback in dist/ so GitHub Pages never breaks
fs.writeFileSync(path.join(distDir, ".nojekyll"), "", "utf8");
const indexHtmlPath = path.join(distDir, "index.html");
if (fs.existsSync(indexHtmlPath)) {
  fs.copyFileSync(indexHtmlPath, path.join(distDir, "404.html"));
}

// 2. Mirror dist/ -> docs/ (supports GitHub Pages "Deploy from branch -> /docs")
fs.rmSync(docsDir, { recursive: true, force: true });
fs.cpSync(distDir, docsDir, { recursive: true });

// 3. Mirror compiled static artifacts -> repo root (supports GitHub Pages "Deploy from branch -> / (root)")
const rootAssetsDir = path.join(rootDir, "assets");
const distAssetsDir = path.join(distDir, "assets");
if (fs.existsSync(distAssetsDir)) {
  fs.rmSync(rootAssetsDir, { recursive: true, force: true });
  fs.cpSync(distAssetsDir, rootAssetsDir, { recursive: true });
}

for (const file of ["index.html", "movil.html", "404.html", ".nojekyll"]) {
  const srcFile = path.join(distDir, file);
  if (fs.existsSync(srcFile)) {
    fs.copyFileSync(srcFile, path.join(rootDir, file));
  }
}

console.log("GitHub Pages artifacts synced to dist/, docs/, and root /.");
