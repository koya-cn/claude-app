// テスト 52〜54: 安全性・境界（spec 6 の N-3・N-4、spec 7 の E-1）。
// マシンに触る関数（design.md の probeMachines / loadSessions / searchMachine / loadDetail / runClaude /
// scanIncomplete / loadDoneMap / saveDone / removeDone / pickClaudeMachine と readChunked）を、
// recordExec で包んだ exec で実際に動かし、渡された `sh -c` のスクリプト本体（args[1]）を調べる。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { HOME_A, FAKE_BIN, SID, PROJECTS } from "./helpers/fixtures.js";
import { countingPace } from "./helpers/pace.js";

// ホームのフォルダ名に入れる、実行されたらカレントフォルダ（＝ホーム）にファイルを作る文字列
const HOME_MARKER = "pwned-home";

// 一時フォルダに、空白・引用符・$(...)・; を含む名前のホーム（home-a のコピー）を作る。
// 危険な値の中の `touch <marker>` が実行されたかどうかは、marker の有無で確かめる。
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-safety-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const marker = path.join(root, "pwned");
  const home = path.join(root, `home "dq" 'sq' $(touch ${HOME_MARKER}) ; x`);
  fs.cpSync(HOME_A, home, { recursive: true });
  const rec = recordExec(makeLocalExec({ machines: { "": { home, kind: "ok" } }, pathPrepend: [FAKE_BIN] }));
  return { root, marker, home, rec };
}

// 危険な値。token はスクリプト本体に埋め込まれたかを見分けるための、その値に固有の部分
function dangerousValues(marker) {
  return [
    { value: `"zq-dq-token"`, token: "zq-dq-token" },
    { value: `zq-sq-token's`, token: "zq-sq-token" },
    { value: `$(touch ${marker})zq-subst-token`, token: "zq-subst-token" },
    { value: `\`touch ${marker}\`zq-backquote-token`, token: "zq-backquote-token" },
    { value: `zq-semi-token; touch ${marker}`, token: "zq-semi-token" },
    { value: `zq-newline-token\ntouch ${marker}`, token: "zq-newline-token" },
    { value: "zq space token", token: "zq space token" },
    { value: "zq-glob-token*", token: "zq-glob-token" },
    { value: "zq-backslash-token\\", token: "zq-backslash-token" },
    // フィクスチャの SPECIAL_CHARS の語と、QUOTE_PATH の project（空白と ' を含むパス）
    { value: `"double-quoted"`, token: "double-quoted" },
    { value: "$(echo injected)", token: "injected" },
    { value: "C:\\demo\\dir", token: "C:\\demo" },
    { value: PROJECTS.QUOTE, token: "it's demo" },
  ];
}

// すべての呼び出しが sh -c で、スクリプト本体に危険な値・マーカー・ホームのパスが含まれないこと
function assertScriptsClean(calls, { values = [], marker, home, extra = [] }) {
  for (const c of calls) {
    assert.equal(c.cmd, "sh", `sh 以外を直接実行している: ${c.cmd}`);
    assert.equal(c.args[0], "-c");
    const body = c.args[1];
    assert.equal(typeof body, "string");
    for (const { value, token } of values) {
      assert.ok(!body.includes(value), `スクリプト本体に値が埋め込まれている: ${JSON.stringify(value)}`);
      assert.ok(!body.includes(token), `スクリプト本体に値の一部が埋め込まれている: ${JSON.stringify(token)}`);
    }
    for (const s of [marker, home, HOME_MARKER, ...extra]) {
      assert.ok(!body.includes(s), `スクリプト本体に ${JSON.stringify(s)} が含まれている`);
    }
  }
}

function assertNoMarker({ root, marker, home }) {
  assert.ok(!fs.existsSync(marker), "危険な値がマシン側でコマンドとして実行された");
  assert.ok(!fs.existsSync(path.join(home, HOME_MARKER)), "ホームのパスがマシン側でコマンドとして実行された");
  assert.ok(!fs.existsSync(path.join(root, HOME_MARKER)), "ホームのパスがマシン側でコマンドとして実行された");
}

// 位置引数（args[2] 以降）のどこかに s が入っていること（値が実際にマシンへ渡されている）
function passedAsArg(calls, s) {
  return calls.some((c) => c.args.slice(2).some((a) => String(a).includes(s)));
}

function readDone(home) {
  return JSON.parse(fs.readFileSync(path.join(home, ".claude-resume-done.json"), "utf8")).done;
}

// ─── 52. 利用者の値をスクリプト本体に埋め込まない ───

test("[T52] searchMachine: 危険な検索語はスクリプト本体に含まれず、コマンドとして実行されない", async (t) => {
  const { searchMachine } = await importLib("search");
  const ctx = setup(t);
  const values = dangerousValues(ctx.marker);
  for (const { value } of values) {
    const before = ctx.rec.calls.length;
    await searchMachine(ctx.rec.exec, null, value, {});
    assert.ok(ctx.rec.calls.length > before, `空でない検索語で exec が呼ばれていない: ${JSON.stringify(value)}`);
  }
  assertScriptsClean(ctx.rec.calls, { values, ...ctx });
  assertNoMarker(ctx);
  // 引用符や空白を含むホームでも、値はそのまま渡って一致する（何も実行されずに通っただけではないこと）
  const { results } = await searchMachine(ctx.rec.exec, null, `"double-quoted"`, {});
  assert.ok(results.length >= 1);
});

test("[T52] session_id を受ける関数は、不正な session_id では exec を呼ばない（loadDetail / saveDone / removeDone）", async (t) => {
  const { loadDetail } = await importLib("detail");
  const { saveDone, removeDone } = await importLib("incomplete");
  const ctx = setup(t);
  const bad = [
    "",
    "a".repeat(129),
    `${SID.DETAIL}; touch ${ctx.marker}`,
    `$(touch ${ctx.marker})`,
    `\`touch ${ctx.marker}\``,
    `${SID.DETAIL}\ntouch ${ctx.marker}`,
    `../${SID.DETAIL}`,
    "a b",
    "it's",
    `"q"`,
    "*",
    "日本語",
  ];
  for (const sid of bad) {
    // 拒否の形（throw か空の結果か）は問わない。exec を呼ばないことだけを確かめる
    await loadDetail(ctx.rec.exec, null, sid, {}).catch(() => {});
    await saveDone(ctx.rec.exec, null, sid, 1794790000000).catch(() => {});
    await removeDone(ctx.rec.exec, null, sid).catch(() => {});
    assert.equal(ctx.rec.calls.length, 0, `不正な session_id で exec が呼ばれた: ${JSON.stringify(sid)}`);
  }
  assertNoMarker(ctx);
});

test("[T52] 正しい session_id もスクリプト本体には埋め込まず、位置引数で渡す（loadDetail / saveDone / removeDone）", async (t) => {
  const { loadDetail } = await importLib("detail");
  const { saveDone, removeDone } = await importLib("incomplete");
  const ctx = setup(t);

  const detail = await loadDetail(ctx.rec.exec, null, SID.DETAIL, {});
  assert.ok(detail.items.length > 0);
  assert.ok(passedAsArg(ctx.rec.calls, SID.DETAIL), "loadDetail が session_id を位置引数で渡していない");

  const sid = SID.DONE_STALE;
  await saveDone(ctx.rec.exec, null, sid, 1794790000000);
  assert.ok(sid in readDone(ctx.home));
  await removeDone(ctx.rec.exec, null, sid);
  assert.ok(!(sid in readDone(ctx.home)));

  assertScriptsClean(ctx.rec.calls, { ...ctx, extra: [SID.DETAIL, sid] });
  assertNoMarker(ctx);
});

test("[T52] runClaude: 危険な文字を含む prompt はスクリプト本体に含まれず、そのまま claude の標準入力に届く", async (t) => {
  const { runClaude } = await importLib("summary");
  const ctx = setup(t);
  const values = dangerousValues(ctx.marker);
  const prompt = values.map((v) => v.value).join("\n");
  const r = await runClaude(ctx.rec.exec, null, prompt, { timeoutSec: 30 });
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const { token } of values) assert.ok(r.text.includes(token), `prompt の一部が届いていない: ${token}`);
  assert.ok(ctx.rec.calls.length > 0);
  assertScriptsClean(ctx.rec.calls, { values, ...ctx });
  assertNoMarker(ctx);
});

test("[T52] readChunked: 引数・offset・分割単位はすべて位置引数で渡す", async (t) => {
  const { readChunked } = await importLib("remote");
  const ctx = setup(t);
  const values = dangerousValues(ctx.marker);
  const danger = values.map((v) => v.value).join(" ");
  const chunkSize = 4093;
  // 1,000 バイトの x の行を 20 行出したあとに引数を出す（分割単位より大きいので、何回かに分けて取得される）。
  // 1 行は分割単位より短くしておく（長い行は読み飛ばす契約のため）
  const line = "x".repeat(1000) + "\n";
  const script = `for i in $(seq 20); do head -c 1000 /dev/zero | tr '\\0' x; echo; done; printf '%s' "$@"`;
  const out = await readChunked(ctx.rec.exec, null, script, [danger], { chunkSize, timeout: 30_000 });
  assert.equal(out.text, line.repeat(20) + danger);
  assert.equal(out.partial, false);
  assert.ok(ctx.rec.calls.length >= 2, "分割して取得していない");
  for (const c of ctx.rec.calls) {
    assert.ok(c.args.slice(2).includes(danger), "利用者の値が位置引数にそのまま入っていない");
  }
  // 0 始まり・1 始まりのどちらの offset でも、2 回目までの値と分割単位が本体に入っていないこと
  assertScriptsClean(ctx.rec.calls, { values, ...ctx, extra: [String(chunkSize), String(chunkSize + 1), String(chunkSize * 2), String(chunkSize * 2 + 1)] });
  assertNoMarker(ctx);
});

test("[T52] 利用者の値を受けない関数も sh -c の固定スクリプトで動き、ホームのパスを埋め込まない（probeMachines / loadSessions / scanIncomplete / loadDoneMap / pickClaudeMachine）", async (t) => {
  const { probeMachines } = await importLib("machines");
  const { loadSessions } = await importLib("sessions");
  const { scanIncomplete, loadDoneMap } = await importLib("incomplete");
  const { pickClaudeMachine } = await importLib("triage");
  const ctx = setup(t);
  const exec = ctx.rec.exec;

  const statuses = await probeMachines(exec, [{ name: null, layout: "ready" }]);
  assert.deepEqual(statuses, [{ name: null, status: "ok" }]);
  const { sessions } = await loadSessions(exec, null);
  assert.ok(sessions.length > 0, "引用符や空白を含むホームで一覧が空になった");
  const doneMap = await loadDoneMap(exec, null);
  assert.ok(Object.keys(doneMap).length > 0);
  await scanIncomplete(exec, null, { strict: false, doneMap });
  assert.equal(await pickClaudeMachine(exec, statuses), null);

  assert.ok(ctx.rec.calls.length >= 5);
  assertScriptsClean(ctx.rec.calls, ctx);
  assertNoMarker(ctx);
});

// ─── 53. 範囲付き正規表現を使わない ───

test("[T53] マシン側スクリプトに範囲付き正規表現（.{0,N}）が含まれない", async (t) => {
  const { probeMachines } = await importLib("machines");
  const { loadSessions } = await importLib("sessions");
  const { searchMachine } = await importLib("search");
  const { loadDetail } = await importLib("detail");
  const { runClaude } = await importLib("summary");
  const { scanIncomplete, loadDoneMap, saveDone, removeDone } = await importLib("incomplete");
  const { pickClaudeMachine } = await importLib("triage");
  const { readChunked } = await importLib("remote");
  const ctx = setup(t);
  const exec = ctx.rec.exec;

  const statuses = await probeMachines(exec, [{ name: null, layout: "ready" }]);
  await loadSessions(exec, null);
  for (const kw of ["LOGINFORM", "設定ファイル", "toolcmd-token", "の", "a"]) {
    await searchMachine(exec, null, kw, {});
    await searchMachine(exec, null, kw, { chunkSize: 1024 });
  }
  await loadDetail(exec, null, SID.DETAIL, {});
  await loadDetail(exec, null, SID.DETAIL, { chunkSize: 1024 });
  await runClaude(exec, null, "要約してください", { timeoutSec: 30 });
  const doneMap = await loadDoneMap(exec, null);
  await scanIncomplete(exec, null, { strict: false, doneMap });
  await scanIncomplete(exec, null, { strict: true, doneMap });
  await saveDone(exec, null, SID.DONE_STALE, 1794790000000);
  await removeDone(exec, null, SID.DONE_STALE);
  await pickClaudeMachine(exec, statuses);
  await readChunked(exec, null, "printf '%s' \"$@\"", ["abc"], { chunkSize: 2, timeout: 30_000 });

  assert.ok(ctx.rec.calls.length > 0);
  for (const c of ctx.rec.calls) {
    const body = String(c.args[1] ?? "");
    // ERE の .{0,N} と、BRE の .\{0,N\} の両方を見る
    assert.ok(!/\.\\?\{0,/.test(body), `範囲付き正規表現を使っている: ${body}`);
  }
});

// ─── 54. 壊れた行の読み飛ばし ───

// 期待値の作り方（design.md の parseJsonl の契約をそのまま書いたもの）: 行ごとに trim し、
// `{` で始まらない行と JSON として読めない行を捨てる
function referenceParse(text) {
  const out = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // 捨てる
    }
  }
  return out;
}

test("[T54] parseJsonl: 壊れた行・空行・{ で始まらない行・複数行にまたがる JSON を読み飛ばす", async () => {
  const { parseJsonl } = await importLib("jsonl");
  const text = [
    '{"a":1}',
    "",
    "   ",
    "not json at all",
    '{"broken": ',
    '  {"b":2}  ',
    "[1,2,3]",
    '"just a string"',
    "123",
    "null",
    "{",
    '  "multi": "line",',
    '  "c": 3',
    "}",
    '{"d":4} trailing',
    '{"e":"改行\\nを含む文字列"}',
    '{"f":5}\r',
    "\t",
  ].join("\n");
  assert.deepEqual(parseJsonl(text), [{ a: 1 }, { b: 2 }, { e: "改行\nを含む文字列" }, { f: 5 }]);
  assert.deepEqual(parseJsonl(""), []);
  assert.deepEqual(parseJsonl("\n\n  \n"), []);
  // 末尾に改行が無くても最後の行を読む
  assert.deepEqual(parseJsonl('{"x":1}\n{"y":2}'), [{ x: 1 }, { y: 2 }]);
});

test("[T54] parseJsonl: フィクスチャの壊れた行（DETAIL・history.jsonl・sessions/40199.json）を読み飛ばす", async () => {
  const { parseJsonl } = await importLib("jsonl");
  const projects = path.join(HOME_A, ".claude", "projects");
  const detailDir = fs.readdirSync(projects).find((d) => fs.existsSync(path.join(projects, d, `${SID.DETAIL}.jsonl`)));
  const files = [
    path.join(projects, detailDir, `${SID.DETAIL}.jsonl`),
    path.join(HOME_A, ".claude", "history.jsonl"),
  ];
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    const expected = referenceParse(text);
    // フィクスチャに捨てるべき行が本当にあること
    assert.ok(expected.length < text.split("\n").length - 1, `${f} に読み飛ばす行が無い`);
    assert.deepEqual(parseJsonl(text), expected, f);
  }
  const detail = parseJsonl(fs.readFileSync(files[0], "utf8"));
  assert.ok(detail.every((e) => e && typeof e === "object" && !Array.isArray(e) && !("broken" in e)));
  assert.deepEqual(parseJsonl(fs.readFileSync(path.join(HOME_A, ".claude", "sessions", "40199.json"), "utf8")), []);
});

// ─── 区切り（spec N-7） ───

// 取得した分のバイト数はマシン側が数えて返すので、JS で全文の UTF-8 バイト数を数えることは無い（区切りの回数は確かめない）
test("[N-7] readChunked: pause を渡しても結果は同じ", async () => {
  const { readChunked } = await importLib("remote");
  const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } });
  // 1,000 文字の行を 300 行（30 万文字）。既定の分割単位より小さいので 1 回で取れる
  const script = `for i in $(seq 300); do head -c 999 /dev/zero | tr '\\0' x; echo; done`;
  const base = await readChunked(exec, null, script, [], { timeout: 30_000 });
  assert.equal(base.text.length, 300_000);
  const { pace, count } = await countingPace();
  assert.deepEqual(await readChunked(exec, null, script, [], { timeout: 30_000, pause: pace }), base);
  // 分けて取得する場合も同じ
  const small = await readChunked(exec, null, script, [], { chunkSize: 65_537, timeout: 30_000, pause: pace });
  assert.deepEqual(small, base);
  assert.ok(count() > 0, "分けて取得したのに区切りが呼ばれない");
});

test("[N-7] readChunked: 日本語を小さい分割単位で取る場合も、行を読み飛ばす場合も、pause を渡した結果は同じ", async () => {
  const { readChunked } = await importLib("remote");
  const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } });
  const cases = [
    // 何回かに分けて取得する（文字の境目・UTF-8 のバイト数の計算を通る）
    { script: "yes 'あいうえお日本語テキスト😀' | head -n 2000", chunkSize: 4093, partial: false },
    // 分割単位より長い 1 行を読み飛ばす
    { script: "printf 'short\\n'; head -c 10000 /dev/zero | tr '\\0' y; printf '\\nend\\n'", chunkSize: 4096, partial: true },
  ];
  for (const c of cases) {
    const base = await readChunked(exec, null, c.script, [], { chunkSize: c.chunkSize, timeout: 30_000 });
    assert.equal(base.partial, c.partial, c.script);
    const { pace, count } = await countingPace();
    assert.deepEqual(await readChunked(exec, null, c.script, [], { chunkSize: c.chunkSize, timeout: 30_000, pause: pace }), base, c.script);
    assert.ok(count() > 0, `区切りが呼ばれない: ${c.script}`);
  }
});

// ─── 文字の途中で区切らない・出力の上限（2026-11-20 実機） ───
// マシン側は取得した分を文字の境目で切り、バイト数を 1 行目で返す。JS で全文の UTF-8 バイト数を数えずに済むようにするため
// （Herdr.app の QuickJS では数百万文字の計算が重い）。各回の出力を UTF-8 として厳しく検証する exec で確かめる

const strictExec = () => makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } }, invalidUtf8: "reject" });

test("[R3-5・E-6] readChunked: 区切りが文字の途中に当たっても、各回の出力は正しい UTF-8 で、連結すると元の出力と同じ", async () => {
  const { readChunked } = await importLib("remote");
  const exec = strictExec();
  // 1〜4 バイトの文字を混ぜた行。分割単位を 1 バイトずつずらし、区切りがどの位置にも当たるようにする
  const script = "yes 'aé日😀日本語のテキスト' | head -n 3000";
  const full = await readChunked(exec, null, script, [], { chunkSize: 64 * 1024 * 1024, timeout: 30_000 });
  for (let chunkSize = 4093; chunkSize <= 4100; chunkSize += 1) {
    const got = await readChunked(exec, null, script, [], { chunkSize, timeout: 30_000 });
    assert.equal(got.text, full.text, `chunkSize ${chunkSize}`);
    assert.equal(got.partial, false);
  }
});

test("[R3-5・E-6] readChunked: 多バイト文字の長い行を読み飛ばすときも、各回の出力は正しい UTF-8 で、残りの行は返る", async () => {
  const { readChunked } = await importLib("remote");
  const exec = strictExec();
  // 1 行目は短い行、2 行目は分割単位より長い日本語だけの行、3 行目は短い行
  const script = "printf 'head\\n'; yes '日本語😀' | head -n 2000 | tr -d '\\n'; printf '\\ntail 末尾\\n'";
  for (let chunkSize = 4093; chunkSize <= 4096; chunkSize += 1) {
    const got = await readChunked(exec, null, script, [], { chunkSize, timeout: 30_000 });
    assert.equal(got.text, "head\ntail 末尾\n", `chunkSize ${chunkSize}`);
    assert.equal(got.partial, true);
  }
});

// WSL などのマシンへの exec は hc exec を通る。その出力は base64 で受け渡され、base64 にして 8 MiB を超えると失敗する
// （実機で 6,200,000 バイトは成功、6,400,000 バイトは失敗）。1 回の取得は元の大きさで 6 MiB 未満にする
test("[R3-5・E-6] readChunked: 既定の分割単位は、hc exec 経由の出力の上限（6 MiB）より小さい", async () => {
  const { readChunked } = await importLib("remote");
  const rec = recordExec(makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } }));
  await readChunked(rec.exec, null, "printf 'x\\n'", [], { timeout: 30_000 });
  const chunkSize = Number(rec.calls[0].args[4]);
  // 1 行目の「バイト数 切れたバイト数」の分も含めて 6 MiB に収まる
  assert.ok(chunkSize > 0 && chunkSize + 64 <= 6 * 1024 * 1024, `分割単位が大きすぎる: ${chunkSize}`);
});
