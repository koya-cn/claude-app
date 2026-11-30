// 区切り（spec N-7）のテスト用。sliceMs: 0 の pace を作り、区切りが呼ばれた回数を数える。
// sliceMs: 0 なら、lib が区切りを確かめるたびに必ず pause が呼ばれるので、回数でループの中の確認を見られる
import { importLib } from "./lib.js";

export async function countingPace() {
  const { createPacer } = await importLib("pace");
  let n = 0;
  const pace = createPacer(
    async () => {
      n += 1;
    },
    { sliceMs: 0 },
  );
  return { pace, count: () => n };
}
