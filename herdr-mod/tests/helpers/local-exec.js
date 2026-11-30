// テスト用の exec。herdr の exec と同じ形で、実際に sh などを spawn する。
// マシンごとに HOME を差し替え、8 MiB の出力上限と herdr の reject 文言を再現する。
// 出力が UTF-8 として正しくないときは、既定では herdr の exec と同じく U+FFFD に置き換えて返す（2026-11-20 実機で確認）。
// invalidUtf8: "reject" を渡すと reject する（マシン側が出力を文字の境目で切っていることを確かめるテスト用）
// 契約: docs/work/herdr-app-resume-mod/design.md「helpers/local-exec.js」
import { spawn } from "node:child_process";
import path from "node:path";

const DEFAULT_TIMEOUT = 30_000;
const INVALID_UTF8_MESSAGE = "local-exec: 出力が UTF-8 として正しくありません";
const strictDecoder = new TextDecoder("utf-8", { fatal: true });

function machineKey(on) {
  return on ?? "";
}

function machineName(on) {
  return on ?? "this computer";
}

export function makeLocalExec({ machines, maxOutput = 8 * 1024 * 1024, pathPrepend = [], invalidUtf8 = "replace" }) {
  return function exec(cmd, args = [], opts = {}) {
    const m = machines[machineKey(opts.on)];
    if (!m || m.kind === "unreachable") {
      return Promise.reject(new Error(`\`herdr.exec\`: machine ${machineName(opts.on)} is unreachable`));
    }
    if (m.kind === "nosh") {
      return Promise.reject(new Error(`\`herdr.exec\`: cannot run ${cmd}: program not found`));
    }
    const timeout = Math.min(opts.timeout ?? DEFAULT_TIMEOUT, 600_000);
    const env = {
      ...process.env,
      HOME: m.home,
      PATH: [...pathPrepend.map((p) => path.resolve(p)), process.env.PATH].join(":"),
    };
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(cmd, args, { cwd: opts.cwd ?? m.home, env, stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        reject(new Error(`\`herdr.exec\`: cannot run ${cmd}: program not found`));
        return;
      }
      const out = [];
      const err = [];
      let outBytes = 0;
      let failed = null;
      const timer = setTimeout(() => {
        failed = new Error(`\`herdr.exec\`: ${cmd} took longer than ${Math.round(timeout / 1000)} s on ${machineName(opts.on)} and was stopped`);
        child.kill("SIGKILL");
      }, timeout);
      child.stdout.on("data", (b) => {
        outBytes += b.length;
        if (outBytes > maxOutput && !failed) {
          failed = new Error(`\`herdr.exec\`: ${cmd} output exceeds ${maxOutput} bytes`);
          child.kill("SIGKILL");
          return;
        }
        out.push(b);
      });
      child.stderr.on("data", (b) => err.push(b));
      child.on("error", (e) => {
        clearTimeout(timer);
        if (e.code === "ENOENT") reject(new Error(`\`herdr.exec\`: cannot run ${cmd}: program not found`));
        else reject(new Error(`\`herdr.exec\`: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (failed) {
          reject(failed);
          return;
        }
        const stdoutBuf = Buffer.concat(out);
        let stdout;
        try {
          stdout = strictDecoder.decode(stdoutBuf);
        } catch {
          if (invalidUtf8 !== "replace") {
            reject(new Error(INVALID_UTF8_MESSAGE));
            return;
          }
          stdout = stdoutBuf.toString("utf8");
        }
        resolve({
          code: code ?? -1,
          stdout,
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
    });
  };
}

// exec の呼び出しを記録する（安全性テストで、スクリプト本体に利用者の値が入っていないかを調べる）
export function recordExec(exec) {
  const calls = [];
  return {
    calls,
    exec(cmd, args = [], opts = {}) {
      calls.push({ cmd, args: [...args], opts: { ...opts } });
      return exec(cmd, args, opts);
    },
  };
}
