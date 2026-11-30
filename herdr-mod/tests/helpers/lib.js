// lib/*.js を各テストの中で読み込む。
// 静的 import にすると、モジュールが無いだけでファイル全体が読み込みエラーになり、
// どのテストが Red なのか見分けられない。テストごとに動的 import して、1 件ずつ失敗させる。
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../claude-resume/lib");

export async function importLib(name) {
  return import(pathToFileURL(path.join(LIB_DIR, `${name}.js`)).href);
}
