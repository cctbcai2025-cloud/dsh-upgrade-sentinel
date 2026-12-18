# dsh-upgrade-sentinel（升級哨兵）

DeepSeek Harness 的升級守護插件：不再讓版本相容性檢查把插件悄悄跳過，而是每週監看官方發版、每次啟動自動熱修復，讓整組插件在升級後仍能運作。

## 它做什麼

- **每週巡看**（`watchdog.js`）：讀取官方 DSH 發版通道（npm dist-tags + 版本號）與各階段升級指南，把每個已安裝插件對最新版本逐一分類，把結果寫到 `$DSH_HOME/dsh-upgrade-sentinel/plan.json`。這一步只讀不寫，不會改動任何插件。
- **啟動修復**（`guardian.js`）：引擎啟動約 10 秒後依計畫處理：
  - `ok` — 相容，不動作。
  - `update-available` — 安裝作者發布的相容新版；失敗則回復舊版。
  - `compat-layer` — 授予精確版本豁免，讓插件留在相容層繼續跑，直到作者更新。
  - `incompatible` — 靜態掃描發現引用了已移除／改名的 DSH 介面，直接停用。
  - `conflict` — 兩個套件宣告同一個 row id，移入相容層並記錄待分析。
  - `import-failed` — 上次啟動時未成功載入，下次啟動再試新版。
- **逾期告警**：卡在相容層超過 `warnAfterDays` 天仍無更新的插件，會寫進 state 檔與日誌提醒你。

## 安裝

在 DSH 的插件管理中加入本 repo（Plugins → Add plugin → 本目錄），或用 `plugin_manager({ action: "install_bundle", target: "<repo URL>" })` 安裝。

## 手動 / 定時執行

```sh
node watchdog-cli.mjs [--force] [--version X.Y.Z]
```

本機已建立每週日 09:00（台北時區）自動執行此指令的排程。

## 自行修改設定

所有設定都在插件的 `cordis.patch.yml` → `config` 裡，可直接改；改完重新啟用插件或重啟引擎生效。

| 設定 | 預設 | 說明 |
|---|---|---|
| `registry` | `https://registry.npmmirror.com` | 查版本的 npm registry；可改 `https://registry.npmjs.org` |
| `stateDir` | `$DSH_HOME/dsh-upgrade-sentinel` | 狀態檔 `state.json` 與計畫檔 `plan.json` 的存放位置 |
| `autoUpdate` | `true` | 是否自動安裝相容新版（false = 只豁免不更新） |
| `autoExempt` | `true` | 是否自動授予精確版本豁免，讓插件留在相容層 |
| `maxExemptionsPerRun` | `50` | 每次最多授予幾個豁免（安全上限） |
| `warnAfterDays` | `14` | 相容層插件久未更新多少天發出警告 |
| `checkIntervalDays` | `7` | 引擎活著時每幾天巡看一次官方發版 |
| `startupDelayMs` | `10000` | 啟動後延遲多少毫秒執行修復 |

## 安全性

版本豁免是風險承擔，不是修復：若執行環境 API 變了，強制版本仍可能崩潰。每一個決定與原因都能在 `plan.json` 與 `state.json` 查到。

## 授權

MIT
