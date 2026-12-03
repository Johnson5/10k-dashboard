import { cp, mkdir, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
for (const path of ["index.html", "src", "assets"]) {
  await cp(path, `dist/${path}`, { recursive: true });
}
console.log("Built dashboard assets in dist/. The dashboard uses the Worker's same-origin /api/progress endpoint.");
