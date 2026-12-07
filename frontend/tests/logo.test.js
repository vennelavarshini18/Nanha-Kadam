import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("FootprintLogo renders the new Nanha Kadam SVG with accessible attributes", () => {
  const src = fs.readFileSync(path.resolve("src/components/BrandIllustrations.jsx"), "utf8");
  assert.match(src, /export function FootprintLogo/);
  assert.match(src, /alt = "Nanha Kadam"/);
  assert.match(src, /role="img"/);
  assert.match(src, /aria-label=\{alt\}/);
  assert.match(src, /viewBox="0 0 100 100"/);
  assert.match(src, /#D8CAE8/);
  assert.match(src, /#513366/);
});

test("public/favicon.svg uses the updated Nanha Kadam logo", () => {
  const favicon = fs.readFileSync(path.resolve("public/favicon.svg"), "utf8");
  assert.match(favicon, /viewBox="0 0 100 100"/);
  assert.match(favicon, /#D8CAE8/);
  assert.match(favicon, /#513366/);
});

test("App.jsx and LandingPage.jsx render FootprintLogo", () => {
  const appSrc = fs.readFileSync(path.resolve("src/App.jsx"), "utf8");
  const landingSrc = fs.readFileSync(path.resolve("src/components/LandingPage.jsx"), "utf8");
  assert.match(appSrc, /<FootprintLogo\s+size=\{46\}/);
  assert.match(landingSrc, /<FootprintLogo/);
});
