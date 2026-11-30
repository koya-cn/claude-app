// 要約・トリアージ・PR 判定の保存（spec R10-18・R8-4・R9-3）。
// localStorage はタブごとに分かれ、書き込み先が別の mod にずれることもあるため（spike 2026-11-18）、
// ファイルに JSON で置く。ファイルの読み書きは backend に任せ、lib は herdr を import しない。
import { isDict } from "./jsonl.js";

const SUMMARIES = "summaries.json";
const TRIAGE = "triage.json";
const PRSTATE = "prstate.json";

// fs は fs/promises と同じ形のもの（mod では Herdr の fs/promises、テストでは node:fs/promises）
export function makeFsBackend(fs, dir) {
  return {
    async read(name) {
      try {
        return await fs.readFile(`${dir}/${name}`, "utf8");
      } catch {
        return null;
      }
    },
    async write(name, text) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(`${dir}/${name}`, text);
    },
  };
}

// 無い・壊れている・オブジェクトでないときは空のオブジェクト
function parseObject(text) {
  if (text === null || text === undefined) return {};
  try {
    const v = JSON.parse(text);
    return isDict(v) ? v : {};
  } catch {
    return {};
  }
}

function prCacheOf(all, machine) {
  const m = all[machine ?? ""];
  return {
    prs: isDict(m?.prs) ? m.prs : {},
    links: isDict(m?.links) ? m.links : {},
  };
}

export function createStore(backend) {
  // 同じ store の書き込みは 1 件ずつ。失敗しても次の書き込みは続ける
  let tail = Promise.resolve();

  async function readObject(name) {
    return parseObject(await backend.read(name));
  }

  // ほかのタブが書いた分を消さないよう、毎回読み直してから変更して書く
  function update(name, change) {
    const job = tail.then(async () => {
      const data = await readObject(name);
      const next = change(data);
      await backend.write(name, JSON.stringify(next, null, 2));
    });
    tail = job.catch(() => {});
    return job;
  }

  return {
    getSummaries() {
      return readObject(SUMMARIES);
    },
    async putSummary(key, entry) {
      // partial の本文で作った要約は makeSummaryEntry が null を返す。保存しない（spec E-6）
      if (entry === null || entry === undefined) return;
      await update(SUMMARIES, (data) => ({ ...data, [key]: entry }));
    },
    async getTriage() {
      const text = await backend.read(TRIAGE);
      if (text === null) return null;
      const data = parseObject(text);
      return Object.keys(data).length ? data : null;
    },
    async putTriage(triage) {
      await update(TRIAGE, () => triage);
    },
    async getPrCache(machine) {
      return prCacheOf(await readObject(PRSTATE), machine);
    },
    async mergePrCache(machine, prUpdates, linkUpdates) {
      if (!Object.keys(prUpdates ?? {}).length && !Object.keys(linkUpdates ?? {}).length) return;
      await update(PRSTATE, (data) => {
        const cur = prCacheOf(data, machine);
        return {
          ...data,
          [machine ?? ""]: {
            prs: { ...cur.prs, ...prUpdates },
            links: { ...cur.links, ...linkUpdates },
          },
        };
      });
    },
  };
}
