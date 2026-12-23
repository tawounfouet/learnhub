import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);

function read(path) {
  return readFileSync(new URL(path, root), "utf8");
}

function filesUnder(directory, predicate) {
  const absolute = fileURLToPath(new URL(directory, root));
  const result = [];

  function walk(current) {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (predicate(path)) {
        result.push(path);
      }
    }
  }

  walk(absolute);
  return result;
}

function countMatches(files, expression) {
  return files.reduce((total, file) => {
    const matches = readFileSync(file, "utf8").match(expression);
    return total + (matches?.length ?? 0);
  }, 0);
}

function requireText(content, expected, source) {
  if (!content.includes(expected)) {
    throw new Error(`${source}: texte obligatoire absent: ${expected}`);
  }
}

const packageJson = JSON.parse(read("package.json"));
const readme = read("README.md");
const index = read("INDEX.md");
const analysis = read("CODEBASE_ANALYSIS.md");
const critique = read("ANALYSE_CRITIQUE.md");
const recommendations = read("RECOMMANDATIONS.md");

const vitestFiles = filesUnder("src/", (path) => /\.test\.tsx?$/.test(path));
const demoE2eFiles = filesUnder("e2e/", (path) => /\.spec\.ts$/.test(path));
const liveE2eFiles = filesUnder("e2e-live/", (path) => /\.spec\.ts$/.test(path));
const pytestFiles = filesUnder("backend/tests/", (path) => path.endsWith(".py"));

const declarations = {
  vitest: countMatches(vitestFiles, /\b(?:it|test)\s*\(/g),
  playwrightDemo: countMatches(demoE2eFiles, /\btest\s*\(/g),
  playwrightLive: countMatches(liveE2eFiles, /\btest\s*\(/g),
  pytest: countMatches(pytestFiles, /^(?:async\s+)?def\s+test_/gm),
};

const documentedRows = [
  `| Vitest | ${declarations.vitest} | 147 | 147 |`,
  `| Playwright demo | ${declarations.playwrightDemo} | 128 | 128 |`,
  `| Playwright API reelle | ${declarations.playwrightLive} | 24 | 24 |`,
  `| pytest backend | ${declarations.pytest} | 253 | 253 |`,
];

requireText(
  readme,
  `Prérequis : Node.js ${packageJson.engines.node.replace(">=", "")} ou plus récent`,
  "README.md",
);
for (const row of documentedRows) {
  requireText(readme, row, "README.md");
}

requireText(index, "docs/governance/HYBRID_STATUS_REGISTER.md", "INDEX.md");
requireText(index, "docs/governance/HYBRID_REMEDIATION_PLAN.md", "INDEX.md");
requireText(analysis, "ANALYSE DATEE - NON NORMATIVE", "CODEBASE_ANALYSIS.md");
requireText(critique, "ANALYSE DATEE - NON NORMATIVE", "ANALYSE_CRITIQUE.md");
requireText(recommendations, "PLAN HISTORIQUE - NON NORMATIF", "RECOMMANDATIONS.md");

console.log("Documentation coherente:");
console.log(`- Node: ${packageJson.engines.node}`);
for (const [name, count] of Object.entries(declarations)) {
  console.log(`- ${name}: ${count} declarations source`);
}
console.log(
  `- fichiers controles: ${
    [...vitestFiles, ...demoE2eFiles, ...liveE2eFiles, ...pytestFiles].length
  } (${relative(fileURLToPath(root), fileURLToPath(root)) || "racine"})`,
);
