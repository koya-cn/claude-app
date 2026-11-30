// 区切り（spec N-7）。Herdr.app は、ホストへ戻らずに JS が約 0.5 秒続く処理を黙って止める。
// 重い処理は、呼び出し側から受け取った pause を一定時間ごとに await してホストへ戻す。
// lib は herdr を import しないので、pause の中身（mod では cx.timer.after(0) を待つ）は呼び出し側が決める。
// `await Promise.resolve()` のような microtask だけではホストへ戻らないため、pause の代わりにはならない。

const PACER = Symbol("pacer");

const NO_PAUSE = () => undefined;
NO_PAUSE[PACER] = true;

// 戻り値の pace() は、区切りが要るときだけ Promise を返す。呼び出し側は `await pace()` と書く
export function createPacer(pause, { sliceMs = 100, now = () => Date.now() } = {}) {
  if (typeof pause !== "function") return NO_PAUSE;
  let last = now();
  const pace = () => {
    if (now() - last < sliceMs) return undefined;
    return (async () => {
      await pause();
      // pause の間は JS が止まっているので、数え直すのは pause が終わった時刻から
      last = now();
    })();
  };
  pace[PACER] = true;
  return pace;
}

// 作成済みの pace はそのまま返す。取りまとめの中で 1 つの時計を共有するため
export function toPacer(x) {
  return typeof x === "function" && x[PACER] ? x : createPacer(x);
}
