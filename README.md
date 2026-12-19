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
| `autoSelfUpdate` | `true` | 是否自動追蹤 GitHub 新版更新自身（失敗回滾） |

## 免費模型自動化

- 啟動時若 `dsh-our-free-model` 未安裝，會自動安裝（可用 `autoInstallFreeModel: false` 關閉）。
- 修復完成後，用免費模型把結果寫成流暢中文摘要，寫入 `state.json` 的 `narration`。模型優先順序：`our-free-model` → `our-free-model-region` → `custom-agnes`；失敗自動跳下一個，全部失敗則保留結構化 report，不影響修復。
- **決策仍由程式確定性地執行**，模型只負責潤飾文字，不會自行停用或豁免插件。可用 `llmNarration: false` 關閉。
  - `llmChain`：模型優先順序，預設 `our-free-model` → `our-free-model-region` → `custom-agnes`。
  - `llmModels.<provider>`：指定該 provider 的模型 id（留空 = 自動取第一個）。
  - `llmTimeoutMs`：單次請求逾時，預設 25000 ms。
  - 適時處理 `finish` chunk：`error`/`aborted` 視為失敗並跳下一個模型；`max-tokens` 視為截斷，捨棄不完整文字；空文字同樣失敗。

## 永久相容層翻譯（`lib/permanent-compat.js`）

對於已停止更新、無替代插件的套件，哨兵會：

1. 掃描插件實際引用的 `@deepseek-ai/*` 介面（`scanImports`）。
2. 從官方升級指南中挑出與該插件相關的指南正文（優先 `deepseek-request-auth`，再依 `changedTokens` 與 import 重疊評分），最多 6 份、每份約 2000 字、總計約 10k 字以內。
3. 用免費模型撰寫繁體中文轉譯分析（3–6 句，僅重述指南事實，不臆測）與 shim 草稿。
4. **嚴格驗證**：翻譯文字 ≥ 40 字、shim 不可空、shim 不得 import 已移除的 `assertUsableApiKey`、shim 只能 import 插件實際宣告的目標介面。
5. 驗證通過才標記 `validated`；否則為 `draft` / `needs-review`，**不自動套用**，不套用既有幻覺草稿。

查看：`GET /api/upgrade-sentinel?action=compat` → `translations`；或 `sentinel_compat_status()` 工具。

## 自動更新自身（新舊相容）

- 啟動後 30 秒與每 `checkIntervalDays` 天，抓取 GitHub repo 的最新 commit；發現新版就自動 `git pull` 更新並重新載入。
- **新舊相容**：有未提交變更時拒絕更新（不覆蓋你的修改）；pull 失敗自動回滾到原 commit。可用 `autoSelfUpdate: false` 關閉自動更新。
- 桌面/網頁設定頁可手動「檢查更新 / 更新到最新版」，dsh-go 面板顯示目前版本狀態。
## dsh-go 手機版相容層

另附一個 dsh-go 原生小插件（`local-upgrade-sentinel`），在手機 App 顯示相容性狀態條與面板，讀取同一份 `plan.json` / `state.json`。桌面版與網頁版共用本 Cordis bundle。

## 三種圖形化操作介面

1. **桌面/網頁設定頁**（`settings.section`）：查看本機/遠端版本、檢查更新、一鍵更新，全中文。
2. **dsh-go 手機狀態面板**（`local-upgrade-sentinel`）：狀態條 + 面板 + 加號工具，讀取同一份 plan/state。
3. **常駐狀態介面**：網頁對話框的輕量狀態徽標（`conversation.composer.dock`），以及 dsh-go 的回合尾注（`turn.note`）與快捷膠囊（`composer.actions`），隨時可見相容性狀態。
## 安全性

版本豁免是風險承擔，不是修復：若執行環境 API 變了，強制版本仍可能崩潰。每一個決定與原因都能在 `plan.json` 與 `state.json` 查到。

## 授權

MIT
