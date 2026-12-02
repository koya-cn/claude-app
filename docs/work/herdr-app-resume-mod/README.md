# herdr-app-resume-mod

- Status: done（2026-11-30。I1〜I12 を実装し、実機確認と N-1 の計測まで済み。残す内容は `docs/permanent/reference/herdr-app-resume-mod.md` と ADR 0003〜0005 に promote した。このフォルダは開発時の作業記録として残す）
- Branch: `feature/herdr-app-resume-mod`
- Issue: なし（未作成）
- Decision: [0002. claude-resume を Herdr.app mod として JS で再実装する](../../permanent/adr/0002-herdr-app-resume-mod.md)
- Promoted: [開発リファレンス](../../permanent/reference/herdr-app-resume-mod.md)・[0003](../../permanent/adr/0003-herdr-mod-remote-fetch-via-exec.md)・[0004](../../permanent/adr/0004-herdr-mod-store-in-app-data-files.md)・[0005](../../permanent/adr/0005-herdr-mod-yield-to-host.md)

## ファイル

- `spec.md` — 仕様（approved）
- `test-plan.md` — テスト計画（approved）
- `design.md` — API 契約（テストと実装の前提）
- `ledger.md` — オーケストレーション台帳（担当・監査結果）
- `spike.md` — データ取得方式を決めるための計測結果（2026-11-16）
- `i7-plan.md` — I7（画面・導入）の計画・決まったこと・Herdr.app の mod API の要点（2026-11-18）
