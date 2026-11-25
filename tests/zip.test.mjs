// Checks that assets/zip.js writes archives that unzip to the original JSON.
// Run with: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const here = path.dirname(new URL(import.meta.url).pathname);
new Function(fs.readFileSync(path.join(here, "..", "assets", "zip.js"), "utf8"))();
const { ZipWriter, gzipToDeflate } = globalThis.RubricZip;

async function buildZip(files, text) {
  const chunks = [];
  const zip = ZipWriter((c) => { chunks.push(Buffer.from(c)); });
  for (const [name, body] of files) await zip.addGzip(name, new Uint8Array(zlib.gzipSync(body)));
  if (text) await zip.addText(text[0], text[1]);
  await zip.finish();
  return Buffer.concat(chunks);
}

function unzipTo(buf) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rubric-zip-"));
  fs.writeFileSync(path.join(dir, "out.zip"), buf);
  execFileSync("unzip", ["-q", "out.zip", "-d", "x"], { cwd: dir });
  return path.join(dir, "x");
}

test("gzip members are copied into the ZIP and unzip to the original bytes", async () => {
  const files = [
    ["reports/1EHZ.json", JSON.stringify({ pdb_id: "1EHZ", pairs: Array.from({ length: 500 }, (_, i) => ({ i })) })],
    ["reports/EMPTY.json", ""],
    ["reports/4V4G.json", "x".repeat(2_000_000)],
  ];
  const dir = unzipTo(await buildZip(files, ["reports/missing.txt", "9ZZZ\n"]));
  for (const [name, body] of files) assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), body);
  assert.equal(fs.readFileSync(path.join(dir, "reports/missing.txt"), "utf8"), "9ZZZ\n");
});

test("the archive passes unzip's integrity check", async () => {
  const buf = await buildZip([["a.json", "{}"]]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rubric-zip-"));
  fs.writeFileSync(path.join(dir, "t.zip"), buf);
  execFileSync("unzip", ["-tq", "t.zip"], { cwd: dir });
});

test("files added by parallel workers stay whole and keep their names", async () => {
  // Same pattern as the site: 12 workers take ids from a shared list and add each
  // report once its (randomly delayed) download finishes, while writes are slow too.
  const ids = Array.from({ length: 300 }, (_, i) => `ID${String(i).padStart(4, "0")}`);
  const body = (id) => JSON.stringify({ pdb_id: id, pad: id.repeat(50 + (Number(id.slice(2)) % 37) * 40) });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const chunks = [];
  const zip = ZipWriter(async (c) => { await wait(Math.random() * 2); chunks.push(Buffer.from(c)); });
  let next = 0;
  async function worker() {
    while (next < ids.length) {
      const id = ids[next++];
      await wait(Math.random() * 5);
      await zip.addGzip(`rubric_pdb_reports/${id}.json`, new Uint8Array(zlib.gzipSync(body(id))));
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  await zip.finish();
  const buf = Buffer.concat(chunks);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rubric-zip-"));
  fs.writeFileSync(path.join(dir, "t.zip"), buf);
  execFileSync("unzip", ["-tq", "t.zip"], { cwd: dir });
  const out = unzipTo(buf);
  assert.equal(fs.readdirSync(path.join(out, "rubric_pdb_reports")).length, ids.length);
  for (const id of ids) assert.equal(fs.readFileSync(path.join(out, `rubric_pdb_reports/${id}.json`), "utf8"), body(id));
});

test("gzip headers with a file name are skipped correctly", () => {
  const body = Buffer.from('{"a":1}');
  const plain = zlib.gzipSync(body);
  // Set FNAME and insert a name after the 10-byte header, as gzip(1) does.
  const named = Buffer.concat([plain.subarray(0, 3), Buffer.from([8]), plain.subarray(4, 10),
    Buffer.from("x.json\0"), plain.subarray(10)]);
  const d = gzipToDeflate(new Uint8Array(named));
  assert.equal(d.size, body.length);
  assert.deepEqual(zlib.inflateRawSync(d.data), body);
});

test("input that is not gzip is rejected", () => {
  assert.throws(() => gzipToDeflate(new Uint8Array(Buffer.from('{"not":"gzip","padding":"........"}'))), /not gzip/);
});
