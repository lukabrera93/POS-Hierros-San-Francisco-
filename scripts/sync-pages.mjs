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

// 1. Add .nojekyll and a subpath-safe 404.html fallback in dist/ so GitHub Pages never breaks
fs.writeFileSync(path.join(distDir, ".nojekyll"), "", "utf8");
const notFoundHtml = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hierros San Francisco</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#DFDDD8;color:#222;font:400 15px/1.5 system-ui,-apple-system,sans-serif;padding:20px}
  .box{max-width:400px;width:100%;background:#F5F1E8;border:1px solid #CFC9BC;border-radius:12px;padding:24px;text-align:center}
  h1{margin:0 0 8px;font-size:19px}
  p{margin:0 0 16px;color:#5E5E5E;font-size:14px}
  .btns{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
  a{display:inline-block;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px}
  .pri{background:#A81212;color:#FAF6EE}
  .sec{background:#EAE5DA;color:#222;border:1px solid #CFC9BC}
</style>
<script>
(function(){
  try {
    var l = window.location;
    var parts = l.pathname.split("/").filter(Boolean);
    var isGithubProject = /\\.github\\.io$/i.test(l.hostname) && parts.length > 0;
    var base = isGithubProject ? "/" + parts[0] + "/" : "/";
    var isMobilePath = /\\/movil(\\.html)?\\/?$/i.test(l.pathname);
    var preferMobile = false;
    try {
      preferMobile = window.matchMedia && window.matchMedia("(max-width: 640px)").matches && localStorage.getItem("pos_view") !== "desktop";
    } catch (e) {}
    var target = (isMobilePath || preferMobile) ? "movil.html" : "index.html";
    var dest = l.origin + base + target + (l.search || "") + (l.hash || "");
    if (dest !== l.href) l.replace(dest);
  } catch (e) {}
})();
</script>
</head>
<body>
  <div class="box">
    <h1>Hierros San Francisco</h1>
    <p>Redirigiendo al sistema...</p>
    <div class="btns">
      <a class="pri" href="./index.html">Abrir escritorio</a>
      <a class="sec" href="./movil.html">Abrir móvil</a>
    </div>
  </div>
</body>
</html>
`;
fs.writeFileSync(path.join(distDir, "404.html"), notFoundHtml, "utf8");

// 2. Mirror dist/ -> docs/ (supports GitHub Pages "Deploy from branch -> /docs")
fs.rmSync(docsDir, { recursive: true, force: true });
fs.cpSync(distDir, docsDir, { recursive: true });

// 3. Mirror compiled static & PWA artifacts -> repo root (supports GitHub Pages "Deploy from branch -> / (root)")
for (const entry of fs.readdirSync(rootDir)) {
  if (/^workbox-.*\.js$/i.test(entry)) {
    fs.rmSync(path.join(rootDir, entry), { force: true });
  }
}

for (const entry of fs.readdirSync(distDir, { withFileTypes: true })) {
  const srcPath = path.join(distDir, entry.name);
  const destPath = path.join(rootDir, entry.name);
  if (entry.isDirectory()) {
    fs.rmSync(destPath, { recursive: true, force: true });
    fs.cpSync(srcPath, destPath, { recursive: true });
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
}

console.log("GitHub Pages & PWA artifacts synced to dist/, docs/, and root /.");
