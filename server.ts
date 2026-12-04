import express, { type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const clientDir = path.resolve(__dirname, "client");
const distDir = path.resolve(__dirname, "dist");

async function startServer(): Promise<void> {
  const app = express();
  app.disable("x-powered-by");

  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      configFile: path.resolve(__dirname, "vite.config.ts"),
      server: { middlewareMode: true },
      appType: "custom",
    });

    app.use(vite.middlewares);

    app.get(["/", "/index.html"], async (req: Request, res: Response) => {
      try {
        const htmlPath = path.join(clientDir, "index.html");
        const rawHtml = fs.readFileSync(htmlPath, "utf8");
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).setHeader("Content-Type", "text/html; charset=utf-8").send(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        res.status(500).send("Error al cargar la aplicación.");
      }
    });

    app.get(["/movil", "/movil.html"], async (req: Request, res: Response) => {
      try {
        const htmlPath = path.join(clientDir, "movil.html");
        const rawHtml = fs.readFileSync(htmlPath, "utf8");
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).setHeader("Content-Type", "text/html; charset=utf-8").send(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        res.status(500).send("Error al cargar la versión móvil.");
      }
    });

    app.use(async (req: Request, res: Response) => {
      try {
        const htmlPath = path.join(clientDir, "index.html");
        const rawHtml = fs.readFileSync(htmlPath, "utf8");
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).setHeader("Content-Type", "text/html; charset=utf-8").send(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        res.status(500).send("Error al cargar la aplicación.");
      }
    });
  } else {
    app.use(express.static(distDir));

    app.get(["/movil", "/movil.html"], (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "movil.html"));
    });

    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Hierros San Francisco escuchando en http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Error iniciando servidor:", err);
  process.exit(1);
});
