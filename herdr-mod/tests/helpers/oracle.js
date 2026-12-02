// Python 版 claude-resume.py を「正解」として呼ぶ。
// 契約: docs/work/herdr-app-resume-mod/design.md「helpers/oracle.js と oracle/py_oracle.py」
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORACLE = path.resolve(HERE, "../oracle/py_oracle.py");

let pythonChecked = null;

export function hasPython() {
  if (pythonChecked === null) {
    const r = spawnSync("python3", ["-I", "-c", "print(1)"], { encoding: "utf8" });
    pythonChecked = r.status === 0;
  }
  return pythonChecked;
}

export async function oracle(op, payload, { home }) {
  const r = spawnSync("python3", ["-I", ORACLE], {
    input: JSON.stringify({ op, payload }),
    encoding: "utf8",
    env: { ...process.env, HOME: path.resolve(home), TZ: "Asia/Tokyo" },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`py_oracle ${op} failed (exit ${r.status}): ${r.stderr}`);
  }
  return JSON.parse(r.stdout);
}
