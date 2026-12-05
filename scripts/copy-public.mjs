// Copies the dashboard's static page next to the compiled server, which serves it from there.
import fs from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const from = path.join(root, "src", "dashboard", "public");
const to = path.join(root, "dist", "src", "dashboard", "public");
fs.cpSync(from, to, { recursive: true });
console.log(`copied ${path.relative(root, from)} to ${path.relative(root, to)}`);
