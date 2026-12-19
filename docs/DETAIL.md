# 升級哨兵 · 兩道機制

1. **每週巡看**（`watchdog.js`）：讀取官方 DSH 發版通道（npm dist-tags 與版本號）與各階段升級指南，把每個已安裝插件對最新目標版本分類，寫入 `$DSH_HOME/dsh-upgrade-sentinel/plan.json`。這一步只讀不寫，不會改動插件。
2. **啟動修復**（`guardian.js`）：引擎啟動約 10 秒後依計畫處理；若沒有符合當前版本的計畫，會退回舊版修復迴圈（先試更新，否則豁免）。

## 分類與動作

- `ok` — 相容性檢查通過，不動作。
- `update-available` — 作者已發布相容新版，自動安裝；失敗時回復舊版。
- `compat-layer` — 檢查未通過但沒有移除／改名的證據，授予精確版本豁免，讓插件留在相容層繼續跑。
- `incompatible` — 靜態掃描發現引用了已移除／改名的 DSH 介面，停用該 bundle。
- `conflict` — 兩個 bundle 宣告同一個 row id，兩者都移入相容層並記錄待分析。
- `import-failed` — 上次啟動時插件未成功載入，下次啟動再試新版。

相容層或不相容插件若連續 `warnAfterDays` 天（預設 14）沒有更新，會產生警告，寫入計畫、日誌與狀態檔。

## 自行修改

所有參數都在 `cordis.patch.yml` 的 `config`：registry、stateDir、autoUpdate、autoExempt、maxExemptionsPerRun、warnAfterDays、checkIntervalDays、startupDelayMs。改完重新啟用或重啟引擎即生效。

## 永久相容層翻譯（`lib/permanent-compat.js`）

對於已停止更新、無替代插件的套件，哨兵會：

1. 掃描插件實際引用的 `@deepseek-ai/*` 介面（`scanImports`）。
2. 從官方升級指南中挑出與該插件相關的指南正文（優先 `deepseek-request-auth`，再依 `changedTokens` 與 import 重疊評分），最多 6 份、每份約 2000 字、總計約 10k 字以內。
3. 用免費模型撰寫繁體中文轉譯分析（3–6 句，僅重述指南事實，不臆測）與 shim 草稿。
4. **嚴格驗證**：翻譯文字 ≥ 40 字、shim 不可空、shim 不得 import 已移除的 `assertUsableApiKey`、shim 只能 import 插件實際宣告的目標介面。
5. 驗證通過才標記 `validated`；否則為 `draft` / `needs-review`，**不自動套用**，不套用既有幻覺草稿。

查看：`GET /api/upgrade-sentinel?action=compat` → `translations`；或 `sentinel_compat_status()` 工具。

## 安全性

版本豁免是風險承擔，不是修復：執行環境 API 改變時，強制版本仍可能崩潰。每個決定與原因都能在 `plan.json` 與 `state.json` 查到。
