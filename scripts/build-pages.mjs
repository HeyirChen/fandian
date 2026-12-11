import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "docs");
rmSync(output, { recursive: true, force: true });
mkdirSync(resolve(output, "data"), { recursive: true });

for (const file of ["styles.css", "app.js", "static-api.js"]) {
  copyFileSync(resolve(root, "public", file), resolve(output, file));
}
for (const file of [
  "seed_dishes.json",
  "seed_food_categories.json",
  "seed_meal_catalog.json",
  "seed_tea_brands.json",
]) {
  copyFileSync(resolve(root, "data", file), resolve(output, "data", file));
}

let html = readFileSync(resolve(root, "public", "index.html"), "utf8");
html = html
  .replace('href="/styles.css"', 'href="./styles.css"')
  .replace('src="/app.js"', 'src="./app.js"')
  .replace(/\s*<a class="mobile-entry"[^>]*>.*?<\/a>/s, "")
  .replace(
    '<script type="module" src="./app.js"></script>',
    '<script src="./static-api.js"></script>\n  <script type="module" src="./app.js"></script>',
  );
writeFileSync(resolve(output, "index.html"), html);
writeFileSync(resolve(output, ".nojekyll"), "");
