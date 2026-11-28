import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
test("ponto de retomada, índice e laboratório têm caminhos canônicos", () => {
  for (const f of [
    "AGENTS.md",
    "docs/CONTINUIDADE.md",
    "docs/ORGANIZACAO.md",
    "tests/README.md",
    "laboratorios/motor-novo/README.md",
    "laboratorios/motor-novo/src/conversas.mjs",
    "laboratorios/motor-novo/tests/conversas.test.mjs",
  ])
    assert.ok(fs.existsSync(path.join(root, f)), f);
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  assert.equal(
    pkg.scripts["test:motor-novo"],
    "npm test --prefix laboratorios/motor-novo",
  );
});
test("segredos e dados dos laboratórios são ignorados mesmo fora da produção", () => {
  const fixtures = [
    "laboratorios/motor-novo/private/creds.json",
    "laboratorios/motor-novo/privado/contatos.json",
    "laboratorios/motor-novo/.runtime/lock",
    "laboratorios/motor-novo/wa_auth/creds.json",
    "laboratorios/motor-novo/data/fila.json",
    "laboratorios/motor-novo/.env",
  ];
  const result = execFileSync(
    "git",
    ["check-ignore", "--no-index", "--stdin"],
    { cwd: root, input: fixtures.join("\n") + "\n", encoding: "utf8" },
  )
    .trim()
    .split("\n");
  assert.deepEqual(result, fixtures);
});
