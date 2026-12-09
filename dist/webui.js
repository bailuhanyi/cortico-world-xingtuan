/**
 * 记忆星团面板的浏览器端（Coo WebUI 扩展面板）。
 *
 * 约定（见 build/cortico/src/web/shared/client-panel.ts）：
 *   · 默认导出 `{ panels: { <panelId>: { mount(ctx) } } }`
 *   · 只往 `ctx.root` 里写 DOM，不碰 document.body
 *   · 数据一律走 `ctx.invoke(method, args)` / `ctx.invokeBinary(method, args)`
 *
 * 面板做的事：星空里看记忆（星核 = 现在、行星 = 分区、节点 = 记忆/人/会话/情绪）→
 * 点一颗星看它是什么；右上「歌曲库」抽屉能试听翻唱成品。
 * 表情包那一套（表情库墙 / 表情层 / 打标）已于 2026-10-30 整块删除 ——
 * 「情绪流星」现在吃的是情绪台账（kind: emotion），不再是表情图。
 */

const EMOTIONS = ['笑', '无语', '生气', '委屈', '惊', '可爱', '赞', '骂', '敷衍', '色', '哭', '疑问'];

/**
 * 面板自己的「星空」样式（2026-10-30）。
 *
 * 为什么不像以前那样只靠 dist/webui.css：实测面板没吃到外链样式（截图里还是宿主主题的
 * 按钮/文字），而画布和 HTML 混在一起时，少一条规则就会变成"黑底黑字"。
 * 这里把样式随面板一起注入 ctx.root：宿主是普通 DOM 还是 shadow root 都能生效。
 * 配色：深空底 + 星蓝字 + 青/金高光（与画布的星团、星核同色系）。
 */
/* 公共主题；外链 dist/webui.css 镜像下面的三个样式块。 */
const XT_CSS = `
.ft-brain,.ft-mood,.fts,.ft-brain[data-theme="light"],.ft-mood[data-theme="light"],.fts[data-theme="light"]{
  --xt-bg:#f4f6f1;--xt-panel:#ffffff;
  --xt-card:linear-gradient(180deg,#ffffff,#f7f9fc);
  --xt-glow:radial-gradient(ellipse at 50% 0%,rgba(80,125,155,.08),transparent 68%);
  --xt-border:rgba(45,75,110,.16);--xt-border-hi:rgba(45,105,180,.48);
  --xt-text:#1f2a24;--xt-muted:#5b6770;--xt-accent:#2f6ea8;
  --xt-warn:#9a5b13;--xt-danger:#b83b32;--xt-positive:#1f7a4c;
  --xt-hover:rgba(47,110,168,.08);--xt-selected:rgba(47,110,168,.14);
  --xt-danger-bg:rgba(184,59,50,.08);--xt-danger-border:rgba(184,59,50,.4);
  --xt-shadow:0 16px 40px rgba(45,65,80,.12);
  --xt-inset:inset 0 1px 0 rgba(255,255,255,.7);--xt-chart-self:#16766e;
  --xt-bar:linear-gradient(90deg,#2f6ea8,#647bb0);
  --xt-source-bg:#f5f7f9;--xt-source-line:#f0f3f6;
  --xt-warn-bg:rgba(154,91,19,.08);--xt-expired-bg:rgba(154,91,19,.12);
  --xt-backdrop:rgba(35,50,65,.28);--xt-focus:rgba(47,110,168,.14);
  --xt-region-hover:#e9f0f6;--xt-region-border:rgba(45,105,180,.48);
  --xt-region-shadow:0 0 20px rgba(45,75,110,.12);
  --xt-region-hover-shadow:0 0 22px rgba(45,105,180,.2);
  --xt-region-selected-shadow:0 0 24px rgba(45,105,180,.28);
  --xt-tip-shadow:0 8px 24px rgba(45,65,80,.16);
  --xt-time-shadow:0 0 12px rgba(47,110,168,.12);--xt-status-dot:#1f7a4c;
  --xt-track:rgba(45,75,110,.12);--xt-bar-end:#ffffff;
  --xt-chart-active:rgba(47,110,168,.1);
  --xt-space-bg:#04060b;--xt-space-text:#a5b9da;
  --xt-space-empty:radial-gradient(ellipse,rgba(30,50,90,.2),transparent 65%);
  --xt-space-loading:radial-gradient(circle at 50% 45%,rgba(20,32,64,.35),transparent 60%);
  color-scheme:light;color:var(--xt-text);accent-color:var(--xt-accent);
  font:13px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
}
.ft-brain[data-theme="dark"],.ft-mood[data-theme="dark"],.fts[data-theme="dark"]{
  --xt-bg:#04060b;--xt-panel:rgba(8,13,28,.96);
  --xt-card:linear-gradient(180deg,rgba(19,31,56,.84),rgba(11,19,37,.9));
  --xt-glow:radial-gradient(ellipse at 50% 0%,rgba(48,76,138,.3),transparent 68%);
  --xt-border:rgba(120,170,255,.24);--xt-border-hi:rgba(160,205,255,.6);
  --xt-text:#e1ecff;--xt-muted:#a5b9da;--xt-accent:#9acbff;
  --xt-warn:#ffd48a;--xt-danger:#ffb4a8;--xt-positive:#8ae5b3;
  --xt-hover:rgba(100,155,255,.15);--xt-selected:rgba(100,155,255,.28);
  --xt-danger-bg:rgba(255,110,90,.16);--xt-danger-border:rgba(255,155,140,.42);
  --xt-shadow:0 16px 40px rgba(0,0,0,.35);
  --xt-inset:inset 0 1px 0 rgba(255,255,255,.04);--xt-chart-self:#80e4dc;
  --xt-bar:linear-gradient(90deg,rgba(120,190,255,.85),rgba(120,140,255,.5));
  --xt-source-bg:rgba(255,255,255,.02);--xt-source-line:rgba(4,6,11,.55);
  --xt-warn-bg:rgba(220,170,80,.08);--xt-expired-bg:rgba(255,190,80,.14);
  --xt-backdrop:rgba(2,5,14,.8);--xt-focus:rgba(90,150,255,.12);
  --xt-region-hover:rgba(20,32,58,.9);--xt-region-border:rgba(200,225,255,.85);
  --xt-region-shadow:0 0 20px rgba(70,120,255,.14),inset 0 0 12px rgba(120,170,255,.06);
  --xt-region-hover-shadow:0 0 22px rgba(90,150,255,.35);
  --xt-region-selected-shadow:0 0 24px rgba(120,180,255,.5);
  --xt-tip-shadow:0 8px 24px rgba(0,0,0,.55);
  --xt-time-shadow:0 0 12px rgba(90,150,255,.2);--xt-status-dot:#5ee0b0;
  --xt-track:rgba(120,170,255,.09);--xt-chart-active:rgba(154,203,255,.08);
  color-scheme:dark;
}
.ft-navigation,.ft-mood{position:relative;box-sizing:border-box;padding:12px;background:var(--xt-glow),var(--xt-bg);border:1px solid var(--xt-border);border-radius:10px;box-shadow:var(--xt-shadow)}
.ft-nav,.ft-inspect,.fts-songs,.xt-toast,.xt-confirm{background:var(--xt-panel);border:1px solid var(--xt-border);box-shadow:var(--xt-shadow);backdrop-filter:blur(12px)}
.ft-mood-card,.ft-review .ft-import,.fts-card,.fts-detail,.ft-nav-row{background:var(--xt-card);border:1px solid var(--xt-border);border-radius:9px;box-shadow:var(--xt-inset)}
.ft-btn,.fts-refresh,.fts-ghost,.fts-ctrl button,.fts-song .ac button,.fts-detail .acts button,.fts-detail-h .x,.fts-crumb .back,.xt-toast button,.xt-confirm button{background:var(--xt-card);border:1px solid var(--xt-border);color:var(--xt-text);border-radius:6px;cursor:pointer;font:inherit;transition:border-color .16s,background-color .16s}
.ft-nav-tab,.ft-chip,.fts-chip,.fts-emo{border:1px solid var(--xt-border);border-radius:999px;background:var(--xt-hover);color:var(--xt-text)}
:is(.ft-btn,.ft-nav-tab,.ft-chip,.fts-chip,.fts-refresh,.fts-ghost):hover:not(:disabled),:is(.fts-ctrl,.fts-song .ac,.fts-detail .acts,.xt-toast,.xt-confirm) button:hover,.fts-detail-h .x:hover,.fts-crumb .back:hover{background:var(--xt-hover);border-color:var(--xt-border-hi)}
.ft-btn.is-on,.ft-btn.is-primary,.ft-nav-tab.is-on,.ft-chip.is-on,.fts-ctrl button.is-on{background:var(--xt-selected);border-color:var(--xt-border-hi)}
.ft-btn:disabled,.fts-song .ac button:disabled{opacity:.55;cursor:default}
.ft-input,.ft-nav-search,.ft-nav-foot select,.ft-edit,.ft-review .ft-review-edit textarea{background:var(--xt-bg);border:1px solid var(--xt-border);border-radius:7px;color:var(--xt-text);font-family:inherit}
.ft-input::placeholder,.ft-nav-search::placeholder{color:var(--xt-muted);opacity:1}
:is(.ft-brain,.ft-mood,.fts) :is(button,input,textarea,select,a):focus-visible{outline:2px solid var(--xt-accent);outline-offset:2px}
:is(.ft-brain,.ft-mood,.fts),:is(.ft-brain,.ft-mood,.fts) *{scrollbar-width:thin;scrollbar-color:var(--xt-border-hi) transparent}
:is(.ft-brain,.ft-mood,.fts) ::-webkit-scrollbar{width:7px;height:7px}
:is(.ft-brain,.ft-mood,.fts) ::-webkit-scrollbar-thumb{background:var(--xt-border-hi);border-radius:8px}
.xt-toast-stack{position:fixed;inset:auto 16px 16px auto;z-index:1000;display:flex;flex-direction:column;gap:8px;width:min(420px,calc(100vw - 32px));pointer-events:none}
.xt-toast,.xt-confirm{box-sizing:border-box;padding:10px 12px;border-color:var(--xt-border-hi);border-radius:9px;overflow-wrap:anywhere;animation:xt-feedback-in .18s ease-out}
.xt-toast{display:flex;align-items:flex-start;gap:10px;pointer-events:auto;transition:opacity .18s,transform .18s;border-left:3px solid var(--xt-accent)}
.xt-toast.is-error{border-left-color:var(--xt-danger)}
.xt-toast.is-warn{border-left-color:var(--xt-warn)}
.xt-toast.is-leaving{opacity:0;transform:translateY(6px);pointer-events:none}
.xt-toast-message{flex:1;min-width:0;white-space:pre-wrap;max-height:30vh;overflow:auto;overscroll-behavior:contain}
.xt-toast button,.xt-confirm button{flex:none;padding:3px 9px}
.xt-confirm{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:7px 0;width:100%;border-left:3px solid var(--xt-warn);font-size:12px}
.xt-confirm-message{flex:1 1 180px;white-space:pre-wrap}
.xt-confirm .xt-confirm-yes{border-color:var(--xt-accent);color:var(--xt-accent)}
.xt-confirm.is-danger{border-left-color:var(--xt-danger)}
.xt-confirm.is-danger .xt-confirm-yes{border-color:var(--xt-danger);color:var(--xt-danger)}
.fts-search{display:flex;align-items:center;gap:5px;min-width:0;max-width:300px;padding:3px 6px;border:1px solid var(--xt-border);border-radius:9px;background:var(--xt-panel)}
.fts-search input{width:140px;min-width:70px;flex:1;margin:0;padding:3px 5px;font-size:11.5px}
.fts-search button{padding:1px 6px}
.fts-search-count{font-size:10.5px;color:var(--xt-muted);white-space:nowrap}
.fts-empty{position:absolute;inset:0;display:grid;place-content:center;gap:8px;padding:80px 24px;text-align:center;pointer-events:none;color:var(--xt-space-text);font-size:13px;z-index:2;background:var(--xt-space-empty)}
.fts-empty[hidden]{display:none}
.fts-top{flex-wrap:wrap}
.ft-btn.xt-theme-toggle{flex:none;padding:4px 8px;font-size:11.5px;white-space:nowrap}
.ft-nav-head{flex-wrap:wrap}
.fts .ft-inspect{font-size:13px;line-height:1.5}
.ft-review{position:relative}
.ft-review .ft-inspect{inset:8px;max-height:calc(100vh - 200px);min-height:320px}
.ft-op-row{width:100%;text-align:left;color:inherit;font:inherit;cursor:pointer!important}
.ft-mood-record{padding:0;border:1px solid var(--xt-border);border-left:3px solid transparent;border-radius:9px;background:var(--xt-card)}
.ft-mood-record.is-self{border-left-color:var(--xt-warn)}
.ft-mood-record summary{padding:6px 10px;cursor:pointer}
.ft-mood-record[open] .ft-nav-text{display:block;white-space:pre-wrap;-webkit-line-clamp:unset}
.ft-mood-source{padding:0 10px 9px;color:var(--xt-muted);overflow-wrap:anywhere;white-space:pre-wrap;font-size:11px}
.fts-slices{display:flex;flex-wrap:wrap;align-items:center;gap:6px;width:100%;color:var(--xt-muted)}
.fts-slices label{display:flex;align-items:center;gap:5px;font-size:11px;cursor:pointer}
.fts-slice-note{width:100%;font-size:10.5px;color:var(--xt-muted)}
.ft-mood-drill{margin:12px 0;padding:12px;border:1px solid var(--xt-border-hi);border-radius:9px;background:var(--xt-card);scroll-margin-top:12px}
.ft-mood-drill[hidden]{display:none}
.ft-mood-drill-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.ft-mood-drill-head .ft-input{padding:4px;color:var(--xt-text)}
.ft-mood-drill-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:10px}
.ft-mood-drill-list{display:flex;flex-direction:column;gap:8px;max-height:380px;overflow:auto;margin-top:8px}
.ft-mood-drill-item{margin:0;padding:10px;border:1px solid var(--xt-border);border-radius:7px;background:var(--xt-panel);color:var(--xt-text);font:inherit;text-align:left;overflow-wrap:anywhere;white-space:pre-wrap}
button.ft-mood-drill-item{cursor:pointer}
button.ft-mood-drill-item:hover{border-color:var(--xt-border-hi);background:var(--xt-hover)}
.ft-mood-drill-item .ft-mood-meta{white-space:normal}
.ft-mood .ft-inspect{position:fixed;inset:10vh max(16px,calc((100vw - 800px)/2));max-height:80vh}
.ft-mood-chart-target{cursor:pointer}
.ft-mood-chart-target[aria-pressed="true"]{fill:var(--xt-selected)}
@media(max-width:600px){.ft-mood-drill-grid{grid-template-columns:1fr}.ft-mood-drill-head .ft-input{max-width:100%}}
@media(max-width:600px){.fts-search{max-width:100%}.fts-top{gap:5px;left:8px;right:8px}.fts-search input{width:95px}.fts-time button{padding:3px 6px}}
@keyframes xt-feedback-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){.xt-toast,.xt-confirm{animation:none;transition:none}}
`;

const FT_CSS = `
/* ── 「情绪」页签（2026-10-30 晚）────────────────────────────── */
.ft-mood-title{font-weight:600;font-size:13.5px}
.ft-mood-cards{display:flex;gap:10px;flex-wrap:wrap;margin:6px 0 10px}
.ft-mood-card{flex:1;min-width:230px;padding:9px 12px}
.ft-mood-live{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px;margin:6px 0 12px}
.ft-mood-live>.ft-mood-card{min-width:0}
.ft-mood-axis{margin-top:14px}
.ft-mood-axis-head,.ft-mood-axis-ends{display:flex;justify-content:space-between;gap:8px;font-size:11px}
.ft-mood-axis-head{color:var(--xt-text);margin-bottom:7px}
.ft-mood-axis-ends{color:var(--xt-muted);margin-top:6px}
.ft-mood-track{position:relative;height:8px;margin:0 6px;border-radius:999px;background:var(--xt-bg);box-shadow:inset 0 0 0 1px var(--xt-border)}
.ft-mood-fill{position:absolute;top:0;height:100%;border-radius:999px;background:var(--xt-accent);opacity:.65}
.ft-mood-base{position:absolute;top:-4px;bottom:-4px;border-left:1px dashed var(--xt-muted);transform:translateX(-50%)}
.ft-mood-dot{position:absolute;top:50%;width:10px;height:10px;border:1px solid var(--xt-text);border-radius:50%;background:var(--xt-accent);transform:translate(-50%,-50%);box-shadow:0 0 8px var(--xt-accent)}
.ft-mood-preview{margin:12px 0 6px;padding:12px;border:1px dashed var(--xt-border-hi);border-radius:7px;background:var(--xt-panel);color:var(--xt-text);font:12px/1.8 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.ft-mood-quote{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:4px 0 8px;padding:8px 10px;border-left:3px solid var(--xt-accent);background:var(--xt-hover);color:var(--xt-text);line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}
.ft-mood-record[open] .ft-mood-quote{display:block;-webkit-line-clamp:unset}
.ft-mood-record.is-ignored .ft-mood-quote{text-decoration:line-through}
.ft-mood-card-h{font-size:11px;color:var(--xt-muted)}
.ft-mood-card-v{display:flex;align-items:baseline;gap:8px;margin-top:4px}
.ft-mood-tone{font-size:17px;font-weight:600;color:var(--xt-text)}
.ft-mood-tone.is-pos{color:var(--xt-positive)}
.ft-mood-tone.is-neg{color:var(--xt-danger)}
.ft-mood-label{font-size:11.5px;color:var(--xt-muted)}
.ft-mood-meta{font-size:10.5px;color:var(--xt-muted);margin-top:3px}
.ft-mood-empty{font-size:11.5px;color:var(--xt-muted);margin-top:6px;line-height:1.5}
.ft-mood-people{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 8px;font-size:11px;color:var(--xt-muted)}
.ft-mood-people-h{color:var(--xt-muted)}
.ft-mood-pos{color:var(--xt-positive)}
.ft-mood-neg{color:var(--xt-danger)}
.ft-mood-self{color:var(--xt-warn)}
.ft-mood-chart,.ft-mood-influences{position:relative;margin:10px 0;padding:12px;border:1px solid var(--xt-border);border-radius:9px;background:var(--xt-card)}
.ft-mood-section-title{font-size:12px;font-weight:600;color:var(--xt-text)}
.ft-mood-legend,.ft-mood-influence-row,.ft-mood-filters{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:8px;font-size:11px;color:var(--xt-muted)}
.ft-mood-chart svg{display:block;width:100%;height:auto;max-height:260px;margin-top:8px;overflow:visible}
.ft-mood-chart svg text{fill:var(--xt-muted);font:11px system-ui,sans-serif}
.ft-mood-grid{stroke:var(--xt-border);stroke-width:1}
.ft-mood-zero{stroke:var(--xt-muted);stroke-width:1;stroke-dasharray:4 4}
.ft-mood-line-self{color:var(--xt-chart-self);stroke:var(--xt-chart-self)}
.ft-mood-line-ambient{color:var(--xt-warn);stroke:var(--xt-warn)}
.ft-mood-chart path.ft-mood-line-ambient{stroke-dasharray:6 4}
.ft-mood-chart circle{fill:var(--xt-bg);stroke-width:2}
.ft-mood-chart-target:focus{outline:none;stroke:var(--xt-accent);stroke-dasharray:3 3}
.ft-mood-chart-tip{position:absolute;z-index:1;top:44px;left:50%;transform:translateX(-50%);box-sizing:border-box;width:max-content;max-width:calc(100% - 24px);padding:8px 10px;border:1px solid var(--xt-border-hi);border-radius:7px;background:var(--xt-panel);color:var(--xt-text);font-size:11px;pointer-events:none;box-shadow:var(--xt-shadow)}
.ft-mood-chart-tip[hidden]{display:none}
.ft-mood-filters{margin:12px 0}
.ft-mood-filters label{display:flex;align-items:center;gap:4px;white-space:nowrap}
.ft-mood-filters .ft-input{padding:6px 8px;min-width:0;font-size:12px}
.ft-mood-search{flex:1 1 180px}
.ft-mood-record-actions{display:flex;gap:6px;padding:0 10px 10px}
.ft-mood-record.is-ignored{opacity:.58}
.ft-mood-record.is-ignored .ft-nav-text{text-decoration:line-through}
.ft-mood-record.is-ignored:focus-within,.ft-mood-record.is-ignored:hover{opacity:.85}
.ft-mood-ignored-label{color:var(--xt-muted)}
.ft-mood-chart-target{cursor:pointer}
.ft-mood-chart-target.is-active{stroke:var(--xt-accent);stroke-width:1.5;fill:var(--xt-chart-active)}
.ft-mood-drilldown{margin:10px 0;padding:12px;border:1px solid var(--xt-border-hi);border-radius:9px;background:var(--xt-card);box-shadow:var(--xt-inset)}
.ft-mood-drilldown[hidden]{display:none}
.ft-mood-drilldown-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.ft-mood-drilldown-sub{font-size:11px;color:var(--xt-muted)}
.ft-mood-drilldown-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px}
.ft-mood-drilldown-col{display:flex;flex-direction:column;gap:6px;min-width:0}
.ft-mood-drilldown-col h5{margin:0;font-size:11.5px;color:var(--xt-muted);font-weight:600}
.ft-mood-drill-item{padding:7px 9px;border:1px solid var(--xt-border);border-radius:7px;background:var(--xt-bg);font-size:12px;line-height:1.45}
.ft-mood-drill-mem{width:100%;text-align:left;color:inherit;font:inherit;cursor:pointer;transition:border-color .16s,background-color .16s}
.ft-mood-drill-mem:hover{background:var(--xt-hover);border-color:var(--xt-border-hi)}
@media(max-width:720px){.ft-mood-drilldown-grid{grid-template-columns:1fr}}
@media(max-width:600px){.ft-mood-card{min-width:0;flex-basis:100%}.ft-mood-legend{gap:5px;font-size:10px}.ft-mood-chart,.ft-mood-influences{padding:9px}.ft-mood-filters .ft-mood-search{flex-basis:100%}}
.ft-nav-row.is-self{border-left-color:var(--xt-warn)}
.ft-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.ft-btn{padding:4px 10px}
.ft-count{margin-left:auto;color:var(--xt-muted)}
.ft-input{width:100%;box-sizing:border-box;margin-top:2px;padding:3px 6px;font:inherit}
.ft-chip{font-size:11px;padding:1px 7px;cursor:pointer}
.ft-status{font-size:11px;color:var(--xt-muted)}
/* ── 记忆导航 / 记忆检视（2026-10-30 晚）──────────────────────── */
.ft-nav{position:absolute;top:8px;left:8px;width:352px;max-width:calc(100% - 16px);max-height:calc(100% - 16px);display:none;flex-direction:column;z-index:7;overflow:hidden;border-radius:10px}
.ft-nav.is-open{display:flex}
.ft-navigation{position:relative;min-height:420px}
.ft-navigation .ft-nav{position:static;display:flex;width:auto;max-width:none;max-height:none;margin:0;border-radius:8px;box-shadow:none}
.ft-navigation .ft-inspect{bottom:auto;height:min(720px,calc(100vh - 240px));min-height:320px}
.ft-nav-head{display:flex;align-items:center;gap:6px;padding:6px 8px;flex:none;border-bottom:1px solid var(--xt-border)}
.ft-nav-title{font-weight:600;font-size:12.5px}
.ft-nav-count{font-size:10.5px;color:var(--xt-muted)}
.ft-nav-search{flex:none;margin:6px 8px 2px;padding:3px 8px;font-size:12px;outline:none}
.ft-nav-tabs{flex:none;display:flex;flex-wrap:wrap;gap:4px;padding:6px 8px 2px}
.ft-nav-tab{flex:none;font-size:11px;padding:1px 8px;cursor:pointer}
.ft-nav-chips{flex:none;display:flex;flex-wrap:wrap;gap:4px;padding:4px 8px 6px;max-height:104px;overflow:auto}
.ft-chip{font-size:10.5px;padding:1px 7px;cursor:pointer;white-space:nowrap}
.ft-chip b{font-weight:400;color:var(--xt-muted);margin-left:4px}
.ft-nav-node{flex:none;display:none;align-items:center;gap:6px;margin:0 8px 4px;padding:2px 6px;border-radius:7px;background:var(--xt-hover);font-size:10.5px;color:var(--xt-muted)}
.ft-nav-node.is-on{display:flex}
.ft-nav-list{flex:1 1 auto;overflow:auto;padding:2px 0 4px}
.ft-nav-row{padding:6px 10px 6px 12px;border-left:3px solid transparent;border-bottom:1px dashed var(--xt-border);cursor:pointer}
.ft-nav-row:hover{background:var(--xt-hover)}
.ft-nav-row.is-dead{opacity:.6}
.ft-nav-day{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;padding:4px 10px;background:var(--xt-panel);border-bottom:1px solid var(--xt-border);font-size:11px;color:var(--xt-muted)}
.ft-nav-day-n{color:var(--xt-muted);font-size:10.5px}
.ft-nav-hm{color:var(--xt-muted);font-variant-numeric:tabular-nums}
.ft-nav-region{color:var(--xt-muted)}
.ft-nav-text{font-size:12px;line-height:1.45;color:var(--xt-text);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.ft-nav-meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:2px;font-size:10.5px;color:var(--xt-muted)}
.ft-nav-meta .hi{color:var(--xt-accent)}
.ft-nav-meta .warn{color:var(--xt-warn)}
.ft-nav-empty{color:var(--xt-muted);padding:14px 10px;font-size:12px;line-height:1.6}
.ft-nav-foot{flex:none;display:flex;align-items:center;gap:6px;padding:4px 8px;border-top:1px solid var(--xt-border);font-size:10.5px;color:var(--xt-muted)}
.ft-nav-foot select{font-size:10.5px;padding:1px 3px}
.ft-inspect{position:absolute;inset:8px;display:none;flex-direction:column;z-index:9;overflow:hidden;border-radius:10px}
.ft-inspect.is-open{display:flex}
.ft-inspect-head{flex:none;display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid var(--xt-border);font-size:12.5px;font-weight:600}
.ft-inspect-id{font-weight:400;font-size:10.5px;color:var(--xt-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ft-inspect-body{flex:1 1 auto;overflow:auto;padding:8px 10px 14px}
.ft-inspect-quote{margin:2px 0 8px;padding:7px 9px;border-left:2px solid var(--xt-border-hi);background:var(--xt-hover);border-radius:0 7px 7px 0;font-size:12.5px;line-height:1.6;color:var(--xt-text);word-break:break-word}
.ft-sec{font-size:11px;color:var(--xt-muted);margin:12px 0 4px;letter-spacing:.5px}
.ft-param{display:grid;grid-template-columns:96px 1fr;gap:2px 10px;font-size:11.5px;line-height:1.55}
.ft-param .k{color:var(--xt-muted)}
.ft-param .v{color:var(--xt-text);word-break:break-word}
.ft-param .v s{color:var(--xt-muted)}
.ft-bar{display:inline-block;height:6px;border-radius:3px;background:var(--xt-bar);vertical-align:middle;margin-right:6px}
.ft-yao{font-size:11.5px;line-height:1.7;color:var(--xt-text)}
.ft-yao .on{color:var(--xt-positive)}
.ft-yao .off{color:var(--xt-muted)}
.ft-inspect pre{margin:4px 0 0;padding:7px 9px;border-radius:7px;background:var(--xt-bg);border:1px solid var(--xt-border);font-size:10.5px;line-height:1.5;color:var(--xt-muted);white-space:pre-wrap;word-break:break-all;max-height:260px;overflow:auto}
.ft-inspect details{margin-top:4px}
.ft-inspect summary{cursor:pointer;font-size:11px;color:var(--xt-muted)}
.ft-source-window{margin:8px 0;padding:7px;border:1px solid var(--xt-border);border-radius:8px;background:var(--xt-source-bg)}
.ft-source-window>summary{color:var(--xt-text);font-weight:500}
.ft-source-window-body{margin-top:7px;min-width:0}
.ft-source-window-status{margin:4px 0;color:var(--xt-muted);font-size:10.5px;overflow-wrap:anywhere}
.ft-source-window-lines{display:grid;gap:3px;max-height:320px;overflow:auto;overscroll-behavior:contain}
.ft-source-line{display:grid;grid-template-columns:42px minmax(0,1fr);gap:7px;padding:4px 6px;border:1px solid transparent;border-radius:5px;background:var(--xt-source-line)}
.ft-source-line.is-focus{background:var(--xt-selected);border-color:var(--xt-border-hi)}
.ft-source-line-no{color:var(--xt-muted);font-size:10px;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.ft-source-line-text{min-width:0;color:var(--xt-text);font-size:10.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.ft-source-window-nav{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-top:6px}
.ft-source-window-range{flex:1;min-width:120px;text-align:center;color:var(--xt-muted);font-size:10.5px;font-variant-numeric:tabular-nums}
.ft-source-window-nav .ft-btn{padding:1px 8px;font-size:10.5px}
.ft-source-window-retry[hidden]{display:none}
.ft-inspect-acts{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 2px}
.ft-inspect-acts .ft-btn{padding:1px 8px;font-size:11px}
/* 治理区（2026-11-01）：.ft-edit 一直没写样式 —— 截图里那块裸 textarea 又大又没边框，
   正文直接糊在面板上；操作结果以前只有 alert，窗口里看不见就等于「键没反应」。 */
.ft-edit{display:block;width:100%;box-sizing:border-box;margin:6px 0 2px;padding:6px 8px;font-size:12px;line-height:1.55;resize:vertical;min-height:64px;outline:none}
.ft-edit:focus{border-color:var(--xt-border-hi);box-shadow:0 0 0 2px var(--xt-focus)}
.ft-gov-msg{margin:6px 0 0;padding:5px 8px;border-radius:6px;font-size:11.5px;line-height:1.5;background:var(--xt-hover);border:1px solid var(--xt-border);color:var(--xt-text);word-break:break-all;display:none}
.ft-gov-msg.is-bad{background:var(--xt-danger-bg);border-color:var(--xt-danger-border);color:var(--xt-danger)}
.ft-gov-msg.is-busy{opacity:.85}
/* ── 「记忆审核」页签（v0.7.2）────────────────────────────────── */
.ft-review .ft-nav-row{cursor:default}
.ft-review .ft-import{flex:none;margin:4px 0 2px;padding:9px 12px}
.ft-review .ft-import .ft-input{flex:1;min-width:240px;padding:3px 8px;font-size:12px}
.ft-review .ft-review-acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px}
.ft-review .ft-review-acts .ft-btn{padding:0 8px;font-size:11px}
.ft-review .ft-nav-foot .ft-btn{padding:0 8px;font-size:11px}
.ft-review .ft-review-edit{display:none;margin-top:6px}
.ft-review .ft-review-edit textarea{width:100%;box-sizing:border-box;margin-bottom:4px;padding:5px 8px;font-size:12px;line-height:1.5;resize:vertical}
.ft-review .ft-review-edit.is-open{display:block}
.ft-review .ft-review-superseded{display:flex;flex-direction:column;gap:2px;min-width:0;margin:6px 0;padding:6px 8px;border-left:3px solid var(--xt-warn);border-radius:5px;background:var(--xt-warn-bg);font-size:10.5px;overflow-wrap:anywhere}
.ft-review .ft-review-superseded-label{color:var(--xt-warn);font-weight:600}
.ft-review .ft-review-superseded-text{color:var(--xt-text);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.ft-review .ft-review-superseded-meta{color:var(--xt-muted);font-size:10px;overflow-wrap:anywhere}
.ft-review .ft-op-op{color:var(--xt-accent)}
.ft-review .ft-op-note{color:var(--xt-muted);word-break:break-word}
.ft-nav-mode,.ft-nav-status{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 8px;border-bottom:1px solid var(--xt-border)}
.ft-nav-mode{padding-top:7px}.ft-nav-status{border:0;padding:3px 0 6px}
.ft-nav-browse{display:flex;flex:1 1 auto;min-height:0;flex-direction:column;overflow:hidden}.ft-nav-browse[hidden],.ft-recall-view[hidden]{display:none!important}
.ft-memory-badge{display:inline-flex;padding:0 5px;border-radius:8px;border:1px solid var(--xt-border-hi);color:var(--xt-accent);font-size:9.5px;line-height:1.6}.ft-memory-badge.is-warn{color:var(--xt-warn)}
.ft-memory-badge.is-expired{color:var(--xt-warn);border-color:var(--xt-warn);background:var(--xt-expired-bg)}.ft-memory-badge.is-stale{color:var(--xt-muted);border-color:var(--xt-border)}
.ft-dedup-dialog{box-sizing:border-box;width:min(860px,94vw);max-height:86vh;overflow:auto;padding:20px;border:1px solid var(--xt-border-hi);border-radius:16px;background:var(--xt-panel);color:var(--xt-text);box-shadow:var(--xt-shadow)}
.ft-dedup-dialog::backdrop{background:var(--xt-backdrop)}.ft-dedup-dialog h2{margin:0;font-size:18px}.ft-dedup-dialog .ft-head{flex-wrap:wrap;gap:10px}
.ft-dedup-cluster{margin-top:14px;padding:14px;border:1px solid var(--xt-border);border-radius:12px;background:var(--xt-card)}.ft-dedup-entry{padding:10px 0;overflow-wrap:anywhere}.ft-dedup-entry + .ft-dedup-entry{border-top:1px solid var(--xt-border)}
.ft-dedup-text{white-space:pre-wrap;line-height:1.6;margin:8px 0}.ft-dedup-details{display:flex;flex-wrap:wrap;gap:5px;margin:8px 0}.ft-dedup-note{color:var(--xt-muted);line-height:1.6}
.ft-recall-view{min-height:0;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:9px}.ft-recall-card{min-width:0;padding:9px;background:var(--xt-card);border:1px solid var(--xt-border);border-radius:8px;overflow-wrap:anywhere}
.ft-recall-card h3,.ft-recall-results h4{font-size:12px;margin:0 0 6px}.ft-recall-card>.ft-input{display:block;width:100%;box-sizing:border-box;padding:6px 8px;margin:5px 0}.ft-recall-card>.ft-btn{margin:2px 0 7px;padding:3px 9px}
.ft-recall-meta{display:block;color:var(--xt-muted);font-size:10.5px;line-height:1.5;overflow-wrap:anywhere}.ft-recall-meter{height:6px;background:var(--xt-bg);border-radius:5px;overflow:hidden;margin:6px 0}.ft-recall-meter span{display:block;height:100%;background:linear-gradient(90deg,var(--xt-accent),var(--xt-positive))}
.ft-recall-item,.ft-recall-receipt,.ft-recall-excluded{padding:6px 0;border-top:1px solid var(--xt-border);font-size:11px}.ft-recall-text{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:2px}
.ft-recall-hit{display:grid;grid-template-columns:48px minmax(0,1fr);gap:4px 7px;width:100%;text-align:left;padding:7px;margin:4px 0;background:var(--xt-bg);border:1px solid var(--xt-border);border-radius:6px;color:var(--xt-text);cursor:pointer}.ft-recall-hit small{grid-column:2;color:var(--xt-muted);overflow-wrap:anywhere}
.ft-inspect-linkset{margin:9px 0;padding:7px;border:1px solid var(--xt-border);border-radius:7px}.ft-inspect-linkset summary{cursor:pointer;color:var(--xt-accent);font-size:11px}.ft-inspect-link{display:block;width:100%;margin:4px 0;text-align:left;white-space:normal;overflow-wrap:anywhere;padding:5px 8px;font-size:11px}
.ft-inspect-timeline{display:flex;flex-direction:column;gap:5px}.ft-inspect-version{display:flex;flex-direction:column;gap:3px;text-align:left;padding:7px 9px;background:var(--xt-bg);color:var(--xt-text);border:1px solid var(--xt-border);border-left:2px solid var(--xt-muted);border-radius:5px;cursor:pointer;overflow-wrap:anywhere}.ft-inspect-version.is-current{border-left-color:var(--xt-accent)}
${XT_CSS}
`;

/** 把浅色样式塞进面板根节点（宿主用 shadow root 也照样生效）。 */
function ensurePanelStyle(ctx) {
  const root = ctx && ctx.root;
  if (!root || root.querySelector('style[data-ft-style]')) return;
  const st = document.createElement('style');
  st.setAttribute('data-ft-style', '1');
  st.textContent = FT_CSS;
  root.append(st);
}

/** 小工具：造元素。 */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function readHostColorMode(root) {
  try {
    const doc = root?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const elRoot = doc?.documentElement;
    const mode = elRoot?.getAttribute?.('data-color-mode') || elRoot?.dataset?.colorMode;
    if (mode === 'dark' || mode === 'light') return mode;
    if (elRoot?.style?.colorScheme === 'dark' || elRoot?.style?.colorScheme === 'light') return elRoot.style.colorScheme;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {}
  return 'light';
}

function mountThemeToggle(root, _toolbar) {
  const sync = () => {
    const mode = readHostColorMode(root);
    if (root.getAttribute('data-theme') !== mode) root.setAttribute('data-theme', mode);
  };
  sync();
  let observer = null;
  let mq = null;
  try {
    const doc = root?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const elRoot = doc?.documentElement;
    if (elRoot && typeof MutationObserver === 'function') {
      observer = new MutationObserver(sync);
      observer.observe(elRoot, { attributes: true, attributeFilter: ['data-color-mode', 'style'] });
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener?.('change', sync);
    }
  } catch {}
  return () => {
    try { observer?.disconnect(); } catch {}
    try { mq?.removeEventListener?.('change', sync); } catch {}
  };
}

const feedbackCleanup = new WeakMap();
const pendingConfirmations = new WeakMap();

function clearFeedback(root) {
  for (const node of root.querySelectorAll('.xt-toast, .xt-confirm')) {
    feedbackCleanup.get(node)?.();
  }
}

function showToast(host, msg, kind = 'info', duration = 3200) {
  let stack = host.querySelector('.xt-toast-stack');
  if (!stack) {
    stack = el('div', { class: 'xt-toast-stack' });
    host.append(stack);
  }
  const toast = el('div', {
    class: 'xt-toast is-' + kind,
    role: kind === 'error' ? 'alert' : 'status',
    'aria-live': kind === 'error' ? 'assertive' : 'polite',
    'aria-atomic': 'true',
  }, [el('span', { class: 'xt-toast-message', text: String(msg) })]);
  let timer;
  let leaving = false;
  const remove = () => {
    clearTimeout(timer);
    feedbackCleanup.delete(toast);
    toast.remove();
    if (!stack.children.length) stack.remove();
  };
  const dismiss = () => {
    if (leaving) return;
    leaving = true;
    clearTimeout(timer);
    toast.classList.add('is-leaving');
    timer = setTimeout(remove, 180);
  };
  toast.append(el('button', { type: 'button', text: '×', 'aria-label': '关闭提示', onclick: dismiss }));
  stack.append(toast);
  feedbackCleanup.set(toast, remove);
  timer = setTimeout(dismiss, duration);
  return dismiss;
}

function inlineConfirm(host, msg, { trigger, label = '确认执行', kind = 'warn', duration = 4000 } = {}) {
  if (pendingConfirmations.has(host) || trigger?.disabled) return Promise.resolve(false);
  return new Promise((resolve) => {
    const previousFocus = host.ownerDocument.activeElement;
    const bar = el('div', { class: 'xt-confirm is-' + kind, role: 'group', 'aria-label': String(msg) });
    let timer;
    let settled = false;
    const finish = (accepted) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const restoreFocus = bar.contains(host.ownerDocument.activeElement);
      bar.remove();
      pendingConfirmations.delete(host);
      feedbackCleanup.delete(bar);
      if (trigger) trigger.disabled = false;
      if (restoreFocus && (trigger || previousFocus)?.isConnected) (trigger || previousFocus).focus();
      resolve(accepted && host.isConnected);
    };
    const accept = el('button', { type: 'button', class: 'xt-confirm-yes', text: label, onclick: () => finish(true) });
    const cancel = el('button', { type: 'button', text: '取消', onclick: () => finish(false) });
    bar.append(el('span', { class: 'xt-confirm-message', text: `${msg}\n${Math.max(1, Math.ceil(duration / 1000))} 秒内未确认将自动取消。` }), accept, cancel);
    bar.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
    });
    pendingConfirmations.set(host, bar);
    feedbackCleanup.set(bar, () => finish(false));
    if (trigger) trigger.disabled = true;
    host.append(bar);
    cancel.focus();
    timer = setTimeout(() => finish(false), duration);
  });
}

function createMemoryNavigation(ctx, root, isDisposed) {
    const navState = {
      open: false, loaded: false, loading: false,
      facets: [], tab: 'region', value: '', q: '', sort: 'time',
      rows: [], total: 0, offset: 0, limit: 20,
      mode: 'browse', status: '',
      node: null, alive: 0, all: 0,
      /** 上次拉列表的时间（页头显示「几点更新」） */
      at: 0,
      /** 按天分组要用：10-30 → 条数（来自 nav 的 day 分面） */
      dayCount: new Map(),
    };
    // 类型配色（2026-10-30 晚）：列表左边一条 3px 色带，扫一眼就知道这段是什么类的事
    const REGION_COLOR = {
      fact: '#5aa9ff', relation: '#ff7fb0', episode: '#57d38c', flash: '#b48cff',
      habit: '#4fd1c5', self: '#ffd166', preference: '#ff9f6b',
    };
    const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const dayLabel = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? String(iso).slice(5, 10) : `${String(iso).slice(5, 10)} ${WEEK_CN[d.getDay()]}`;
    };
    const navBox = el('div', { class: 'ft-nav' });
    const navCount = el('span', { class: 'ft-nav-count', text: '' });
    const navReload = el('button', { class: 'ft-btn', style: 'padding:1px 7px;font-size:11px', text: '刷新' });
    const navSearch = el('input', { class: 'ft-nav-search', placeholder: '搜正文 / 人名 / 群名…' });
    const navTabs = el('div', { class: 'ft-nav-tabs' });
    const navChips = el('div', { class: 'ft-nav-chips' });
    const navNodeBar = el('div', { class: 'ft-nav-node' });
    const navList = el('div', { class: 'ft-nav-list' });
    const modeBar = el('div', { class: 'ft-nav-mode' });
    const browseMode = el('button', { class: 'ft-btn is-on', text: '记忆浏览' });
    const recallMode = el('button', { class: 'ft-btn', text: '看看会想起什么' });
    modeBar.append(browseMode, recallMode);
    const statusBar = el('div', { class: 'ft-nav-status' });
    const recallView = el('div', { class: 'ft-recall-view', hidden: true });
    const browseView = el('div', { class: 'ft-nav-browse' });
    const setMode = (mode) => {
      navState.mode = mode;
      browseView.hidden = mode !== 'browse'; recallView.hidden = mode !== 'recall';
      browseMode.classList.toggle('is-on', mode === 'browse'); recallMode.classList.toggle('is-on', mode === 'recall');
      if (mode === 'recall') void loadRecallView();
    };
    browseMode.onclick = () => setMode('browse'); recallMode.onclick = () => setMode('recall');
    const navFootInfo = el('span', { style: 'flex:1' });
    const navSort = el('select', { title: '排序' }, [
      el('option', { value: 'time', text: '最新' }),
      el('option', { value: 'weight', text: '记忆分量' }),
      el('option', { value: 'imp', text: '重要度' }),
      el('option', { value: 'hits', text: '想起次数' }),
      el('option', { value: 'decay', text: '最模糊' }),
    ]);
    const navPrev = el('button', { class: 'ft-btn', style: 'padding:0 7px;font-size:11px', text: '‹' });
    const navNext = el('button', { class: 'ft-btn', style: 'padding:0 7px;font-size:11px', text: '›' });
    browseView.append(
      navSearch, navTabs, navChips, statusBar, navNodeBar, navList,
      el('div', { class: 'ft-nav-foot' }, [navFootInfo, navSort, navPrev, navNext]),
    );
    navBox.append(
      el('div', { class: 'ft-nav-head' }, [
        el('span', { class: 'ft-nav-title', text: '记忆导航' }), navCount, el('span', { style: 'flex:1' }), navReload,
      ]), modeBar, browseView, recallView,
    );
    root.append(navBox);
    const inspector = createMemoryInspector(ctx, root, {
      isDisposed,
      sourceWindow: true,
      onChange: () => loadNavData(),
      onNavigate: (tab, value) => {
        navState.tab = tab; navState.value = value; navState.offset = 0;
        inspector.close(); renderNavTabs(); renderNavChips(); void loadEntryList();
      },
    });

    function renderNavTabs() {
      navTabs.replaceChildren();
      for (const f of navState.facets) {
        const tab = el('button', {
          class: 'ft-nav-tab' + (f.key === navState.tab ? ' is-on' : ''),
          text: f.key === 'chat' ? '聊天' : f.name,
          onclick: () => {
            if (navState.tab === f.key) return;
            navState.tab = f.key;
            navState.value = '';
            navState.offset = 0;
            renderNavTabs(); renderNavChips(); void loadEntryList();
          },
        });
        navTabs.append(tab);
      }
      updateNavCount();
    }

    /** 条数 + 「几点更新的」——不然看不出列表是新拉的还是停在半小时前 */
    function updateNavCount() {
      if (!navState.all) { navCount.textContent = ''; return; }
      const at = navState.at ? new Date(navState.at) : null;
      const stamp = at ? ` · ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')} 更新` : '';
      navCount.textContent = `${navState.alive}/${navState.all} 条${stamp}`;
    }

    function renderNavChips() {
      navChips.replaceChildren();
      const f = navState.facets.find((x) => x.key === navState.tab);
      if (!f) return;
      navChips.append(el('button', {
        class: 'ft-chip' + (navState.value ? '' : ' is-on'),
        text: '全部',
        onclick: () => { navState.value = ''; navState.offset = 0; renderNavChips(); void loadEntryList(); },
      }));
      for (const it of f.items) {
        const label = f.key === 'state' ? ({ pin: '永不忘记', lowConf: '时间不确定', selfMiss: '曾经没想起来', cold: '较远的记忆', pending: '待审核', rejected: '已拒绝', superseded: '已被新版本替代', rolled_back: '已恢复旧版', archived: '已归档', merged: '已合并', hidden: '已隐藏' }[it.key] || '其他状态')
          : f.key === 'region' ? FTS_REGION_NAME[it.key] || it.name : f.key === 'imp' && it.key === 'low' ? '不太重要（低于 20 分）' : it.name;
        navChips.append(el('button', {
          class: 'ft-chip' + (navState.value === it.key ? ' is-on' : ''),
          title: `${f.key === 'chat' ? '聊天' : f.name}：${label}`,
          onclick: () => {
            navState.value = navState.value === it.key ? '' : it.key;
            navState.offset = 0;
            renderNavChips();
            void loadEntryList();
          },
        }, [el('span', { text: label }), el('b', { text: String(it.count) })]));
      }
    }

    function renderStatusBar() {
      statusBar.replaceChildren();
      for (const [key, label] of [['', '全部'], ['active', '生效中'], ['superseded', '已被新版本替代'], ['expired', '已过期'], ['pinned', '永不忘记']]) {
        statusBar.append(el('button', { class: 'ft-chip' + (navState.status === key ? ' is-on' : ''), text: label,
          onclick: () => { navState.status = key; navState.offset = 0; renderStatusBar(); void loadEntryList(); } }));
      }
    }

    async function loadRecallView() {
      if (isDisposed()) return;
      recallView.replaceChildren(el('div', { class: 'ft-nav-empty', text: '正在查看最近想起的记忆…' }));
      try {
        const data = await ctx.invoke('recallInspect', []);
        if (isDisposed() || navState.mode !== 'recall') return;
        const buffer = data?.buffer || {}, items = buffer.items || [], budget = data?.budget || {};
        const max = Number(buffer.maxChars) || 1, used = Number(buffer.totalChars) || 0;
        const meter = el('div', { class: 'ft-recall-meter' }, [el('span', { style: `width:${Math.min(100, used / max * 100)}%` })]);
        const bufferBox = el('section', { class: 'ft-recall-card' }, [el('h3', { text: '最近一小时暂时记住的内容' }),
          el('div', { class: 'ft-recall-meta', text: `${items.length} 条 · 已用 ${used}/${max} 字 · 自动回想已用 ${budget.autoUsed || 0}/${budget.autoLimit || 6000} 字` }), meter]);
        for (const item of items.slice(0, 96)) bufferBox.append(el('article', { class: 'ft-recall-item' }, [
          el('div', { class: 'ft-recall-meta', text: `${item.conv || '未知聊天'} · ${String(item.t || '').replace('T',' ').slice(0,16)} · ${item.chars || 0} 字` }),
          el('div', { class: 'ft-recall-text', text: item.text || '' }),
        ]));
        const query = el('input', { class: 'ft-input', placeholder: '输入一句想问的话…' });
        const conv = el('input', { class: 'ft-input', placeholder: '聊天编号（可选，留空看全部）' });
        const run = el('button', { class: 'ft-btn is-primary', text: '试着回想' });
        const result = el('div', { class: 'ft-recall-results' });
        run.onclick = async () => {
          if (!query.value.trim()) { showToast(root, '先输入一句想问的话吧。', 'warn'); return; }
          run.disabled = true; result.replaceChildren(el('div', { class: 'ft-recall-meta', text: '正在试着回想…' }));
          try {
            const sim = await ctx.invoke('recallSimulate', [{ query: query.value, conv: conv.value }]);
            result.replaceChildren(el('div', { class: 'ft-recall-meta', text: `回想内容已用 ${sim.budget?.totalChars || 0}/${sim.budget?.limit || 6000} 字` }));
            result.append(el('h4', { text: `想起 ${sim.hits?.length || 0} 条` }));
            for (const hit of sim.hits || []) result.append(el('button', { class: 'ft-recall-hit', onclick: () => void inspector.open(hit.id) }, [
              el('span', { class: 'ft-recall-score', text: `相关程度 ${Number(hit.score || 0).toFixed(3)}` }), el('span', { text: hit.text || '' }),
              el('small', { text: `${hit.source || '无出处'} · ${hit.t || ''} · ${hit.chars || 0} 字` }),
            ]));
            if (sim.bufferFallback?.length) { result.append(el('h4', { text: '从最近聊天中补充的内容' })); for (const item of sim.bufferFallback) result.append(el('pre', { text: `${item.conv} · ${item.t}\n${item.text}` })); }
            if (sim.excluded?.length) { result.append(el('details', {}, [el('summary', { text: `这次未用到 ${sim.excluded.length} 条` }), ...sim.excluded.map((item) => el('div', { class: 'ft-recall-excluded' }, [el('b', { text: ({ 'ambiguous-id': '记忆编号重复', 'inactive-state': '这条记忆未生效', scope: '不属于这段聊天', temporal: '不在所选时间内', 'dependency-scope': '引用的记忆不属于这段聊天', 'dependency-temporal': '引用的记忆不在所选时间内', 'derived:missing-source': '找不到引用的记忆', 'derived:ambiguous-source': '无法确定引用的是哪条记忆', 'derived:source-state': '引用的记忆已失效', 'derived:revision-changed': '引用的记忆版本已更新', 'derived:text-changed': '引用的记忆内容已更改', 'derived:scope-changed': '引用的记忆可用范围已改变', gate: '与这次聊天不够相关', quality: '内容暂不适合使用', echo: '刚刚已经说过', coverage: '与问题不够相关', 'rank-limit': '已有更相关的记忆', rerank: '已有更相关的记忆' }[item.reason] || '不符合这次回想的条件') }), ` · ${item.text || item.id || ''}`]))])); }
          } catch (err) { result.replaceChildren(el('div', { class: 'ft-nav-empty', text: `回想失败：${err?.message || err}` })); }
          finally { run.disabled = false; }
        };
        const playground = el('section', { class: 'ft-recall-card' }, [el('h3', { text: '试试她会想起什么' }), query, conv, run, result]);
        const receipts = el('details', { class: 'ft-recall-card' }, [el('summary', { text: `最近带入聊天的记忆 · ${data.receipts?.length || 0} 条记录` })]);
        for (const receipt of data.receipts || []) receipts.append(el('div', { class: 'ft-recall-receipt', text: `${receipt.at || ''} · ${{ tool: '主动回想', auto: '自动回想', evidence: '查找原话', months: '按月份回想', resident: '常用记忆' }[receipt.trigger] || '回想记忆'} · ${receipt.scope ? '指定聊天' : '全部聊天'} · ${{ empty: '没有找到记忆', blocked: '这次未带入聊天', returned: '已提供记忆', pushed: '已带入聊天', failed: '未能带入聊天' }[receipt.delivery] || '结果未知'} · ${receipt.chars || 0} 字 · 选中 ${receipt.selected || 0} 条，实际带入 ${receipt.delivered || 0} 条` }));
        recallView.replaceChildren(bufferBox, playground, receipts);
      } catch (err) { recallView.replaceChildren(el('div', { class: 'ft-nav-empty', text: `回想记录读取失败：${err?.message || err}` })); }
    }

    function renderNavNodeBar() {
      navNodeBar.replaceChildren();
      const nd = navState.node;
      navNodeBar.classList.toggle('is-on', Boolean(nd));
      if (!nd) return;
      const kindName = { person: '人', chat: '聊天', emotion: '情绪', topic: '话题', fact: '事实' }[nd.kind] || '星星';
      navNodeBar.append(
        el('span', { text: `只看${kindName}：${nd.label || nd.id}` }),
        el('button', {
          class: 'ft-btn', style: 'padding:0 6px;font-size:10.5px;margin-left:auto', text: '×',
          title: '取消这颗星的筛选',
          onclick: () => { navState.node = null; navState.offset = 0; renderNavNodeBar(); void loadEntryList(); },
        }),
      );
    }

    function renderNavList() {
      navList.replaceChildren();
      if (!navState.rows.length) {
        navList.append(el('div', { class: 'ft-nav-empty', text: '这个条件下没有记忆。换个分类，或者把搜索清掉。' }));
        return;
      }
      // 2026-10-30 晚：按天分组、每行只留「时间 · 类型 · 谁」+ 异常标记。
      // 原来每行都印「权重 7.50 / imp 34 / 中性 / 清晰 100%」—— 20 行里 18 行是同一串字，
      // 真正要扫的信息（说了什么、哪天、哪类）反而被淹掉。权重/imp/清晰度在「检视」里全有，这里不重复。
      let lastDay = '';
      let lastPerson = '';
      for (const r of navState.rows) {
        const day = String(r.t || '').slice(0, 10);
        if (day && day !== lastDay) {
          lastDay = day;
          lastPerson = '';
          const n = navState.dayCount.get(day) || navState.dayCount.get(day.slice(5)) || 0;
          navList.append(el('div', { class: 'ft-nav-day' }, [
            el('span', { text: dayLabel(r.t) }),
            el('span', { class: 'ft-nav-day-n', text: n ? `${n} 条` : '' }),
          ]));
        }
        const meta = [
          el('span', { class: 'ft-nav-hm', text: String(r.t || '').slice(11, 16) }),
          el('span', { class: 'ft-nav-region', text: r.regionName || r.region }),
        ];
        // 同一个人连着说的时候不重复印（20 行里 18 行都是「主人」，印了就只是噪声）
        const person = r.person && r.person !== '—' ? String(r.person) : '';
        if (person && person !== lastPerson) meta.push(el('span', { text: person }));
        lastPerson = person || lastPerson;
        if (r.level === 'important') meta.push(el('span', { class: 'hi', text: '重要' }));
        if (Number(r.valence) < 0) meta.push(el('span', { class: 'warn', text: '负面' }));
        if (Number(r.recallCount) >= 3) meta.push(el('span', { class: 'hi', text: `常被想起 ${r.recallCount}` }));
        if (r.pin) meta.push(el('span', { class: 'hi', text: '永不忘记' }));
        if (Number(r.atomicCount) > 1) meta.push(el('span', { class: 'ft-memory-badge', text: '已拆成多条' }));
        if (r.state === 'superseded') meta.push(el('span', { class: 'ft-memory-badge is-warn', text: '已被新版本替代' }));
        const validityBadge = memoryValidityBadge(r);
        if (validityBadge) meta.push(validityBadge);
        if (Number(r.tConf) < 0.7) meta.push(el('span', { class: 'warn', text: '时间不确定' }));
        if (r.dead === 'merged') meta.push(el('span', { class: 'warn', text: '已合并' }));
        else if (r.dead === 'hidden') meta.push(el('span', { class: 'warn', text: '已隐藏' }));
        navList.append(el('div', {
          class: 'ft-nav-row' + (r.dead ? ' is-dead' : ''),
          style: `border-left-color:${REGION_COLOR[r.region] || 'transparent'}`,
          title: String(r.text || ''),
          onclick: () => void inspector.open(r.id),
        }, [
          el('div', { class: 'ft-nav-text', text: r.text }),
          el('div', { class: 'ft-nav-meta' }, meta),
          el('div', { class: 'ft-inspect-acts' }, [el('button', {
            class: 'ft-btn', text: isMemoryExpired(r) ? '恢复生效' : '标为已过时',
            onclick: (event) => { event.stopPropagation(); void inspector.toggleValidity(r, event.currentTarget); },
          })]),
        ]));
      }
    }

    function renderNavFoot() {
      const from = navState.total ? navState.offset + 1 : 0;
      const to = Math.min(navState.offset + navState.rows.length, navState.total);
      const page = Math.floor(navState.offset / navState.limit) + 1;
      const pages = Math.max(1, Math.ceil(navState.total / navState.limit));
      navFootInfo.textContent = `${from}–${to} / ${navState.total} · 第 ${page}/${pages} 页`;
      navPrev.disabled = navState.offset <= 0;
      navNext.disabled = navState.offset + navState.limit >= navState.total;
    }

    async function loadNavData() {
      if (isDisposed() || navState.loading) return;
      navState.loading = true;
      try {
        const data = await ctx.invoke('nav', []);
        if (isDisposed()) return;
        navState.facets = (data && data.facets) || [];
        navState.total = Number(data && data.total) || 0;
        navState.alive = Number(data && data.alive) || 0;
        navState.all = Number(data && data.total) || 0;
        // 「日期」分面的条数拿来做按天分组的小标题（10-30 周三 · 30 条）
        const dayFacet = navState.facets.find((f) => f.key === 'day');
        navState.dayCount = new Map();
        for (const it of dayFacet?.items || []) {
          const n = Number(it.count) || 0;
          if (it.key) navState.dayCount.set(String(it.key), n);   // 2026-10-30
          if (it.name) navState.dayCount.set(String(it.name), n); // 10-30
        }
        if (!navState.facets.some((f) => f.key === navState.tab)) navState.tab = navState.facets[0]?.key || 'region';
        navState.loaded = true;
        renderNavTabs(); renderNavChips(); renderNavNodeBar();
      } catch (err) {
        navList.replaceChildren(el('div', { class: 'ft-nav-empty', text: '导航读取失败：' + ((err && err.message) || String(err)) }));
        navState.loading = false;
        return;
      }
      navState.loading = false;
      await loadEntryList();
    }

    async function loadEntryList() {
      if (isDisposed() || navState.loading) return;
      navState.loading = true;
      try {
        const q = {
          facet: navState.tab,
          value: navState.value,
          q: navState.q,
          sort: navState.sort,
          offset: navState.offset,
          limit: navState.limit,
          state: navState.status,
        };
        if (navState.node) {
          q.nodeKind = navState.node.kind;
          q.nodeLabel = navState.node.label;
          q.nodeUid = navState.node.uid;
        }
        const data = await ctx.invoke('entries', [q]);
        if (isDisposed()) return;
        navState.rows = (data && data.rows) || [];
        navState.total = Number(data && data.total) || 0;
        navState.at = Date.now();
        renderNavList(); renderNavFoot(); updateNavCount();
      } catch (err) {
        navList.replaceChildren(el('div', { class: 'ft-nav-empty', text: '列表读取失败：' + ((err && err.message) || String(err)) }));
      }
      navState.loading = false;
    }

    /** 打开/关闭导航。只有「记忆导航」页签会调它（星图面板的抽屉按钮 2026-10-30 22:4x 已撤）。 */
    function openNav(force) {
      navState.open = force === undefined ? !navState.open : Boolean(force);
      navBox.classList.toggle('is-open', navState.open);
      if (!navState.open) return;
      if (!navState.loaded) void loadNavData();
      else void loadEntryList();
    }

    navReload.onclick = () => { navState.loaded = false; void loadNavData(); };
    renderStatusBar();
    navSearch.oninput = () => {
      navState.q = navSearch.value.trim(); navState.offset = 0;
      clearTimeout(navState._qTimer);
      navState._qTimer = setTimeout(() => void loadEntryList(), 260);
    };
    navSort.onchange = () => { navState.sort = navSort.value; navState.offset = 0; void loadEntryList(); };
    navPrev.onclick = () => { navState.offset = Math.max(0, navState.offset - navState.limit); void loadEntryList(); };
    navNext.onclick = () => { navState.offset += navState.limit; void loadEntryList(); };
    try {
      const raw = sessionStorage.getItem('xingtuan.nav.intent');
      sessionStorage.removeItem('xingtuan.nav.intent');
      const intent = raw ? JSON.parse(raw) : null;
      if (intent && ['region', 'person', 'chat', 'day', 'state', 'level', 'tag'].includes(intent.tab) && typeof intent.value === 'string') {
        navState.tab = intent.tab; navState.value = intent.value;
      }
      if (typeof intent?.q === 'string') navSearch.value = navState.q = intent.q;
    } catch {}
    openNav(true);
    return { dispose() { clearTimeout(navState._qTimer); inspector.dispose(); } };
}

function navigateToMemory(root, tab, value, q = '') {
  try {
    sessionStorage.setItem('xingtuan.nav.intent', JSON.stringify({ tab, value: String(value || ''), q }));
    showToast(root, '已准备筛选条件，切换到「记忆导航」即可查看。');
  } catch { showToast(root, '无法保存筛选条件，请在「记忆导航」中搜索。', 'warn'); }
}

function isMemoryExpired(item) {
  return Boolean(item.validity?.validTo && Date.parse(item.validity.validTo) <= Date.now());
}

function memoryValidityBadge(item) {
  if (isMemoryExpired(item)) return el('span', { class: 'ft-memory-badge is-expired', text: '已过期' });
  if (!item.pin && item.level !== 'core' && Date.now() - Date.parse(item.t) > 90 * 86400000) {
    return el('span', { class: 'ft-memory-badge is-stale', text: '最近未核实' });
  }
  return null;
}

function createMemoryInspector(ctx, root, { onChange = async () => {}, onNavigate, isDisposed = () => false, sourceWindow = false } = {}) {
    ensurePanelStyle(ctx);
    let disposed = false;
    let request = 0;
    let sourceRequest = 0;
    let busy = false;
    const LEVEL_CN = { core: '核心', important: '重要', normal: '普通' };
    const STATE_CN = { active: '生效中', pending: '待审核', rejected: '已拒绝', superseded: '已被新版本替代', rolled_back: '已恢复旧版', archived: '已归档' };
    const govNotice = { id: '', text: '', kind: '' };
    const inspect = el('div', { class: 'ft-inspect', role: 'region', 'aria-label': '记忆详情' });
    const inspectId = el('span', { class: 'ft-inspect-id' });
    const inspectClose = el('button', { class: 'ft-btn', style: 'margin-left:auto', text: '×', 'aria-label': '关闭详情' });
    const inspectBody = el('div', { class: 'ft-inspect-body' });
    inspect.append(el('div', { class: 'ft-inspect-head' }, [el('span', { text: '记忆详情' }), inspectId, inspectClose]), inspectBody);
    root.append(inspect);
    const fmtT = (iso) => String(iso || '—').replace('T', ' ').slice(0, 16);
    const fmtPct = (value) => `${Math.round((Number(value) || 0) * 100)}%`;
    const fmtNum = (value, digits = 2) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '—';
    const agoText = (days) => {
      const age = Math.max(0, Math.round(Number(days) || 0));
      return age < 1 ? '今天' : age < 30 ? `${age} 天前` : `${Math.round(age / 30)} 个月前`;
    };
    function param(key, value) {
      return el('div', { class: 'ft-param' }, [el('div', { class: 'k', text: key }),
        el('div', { class: 'v' }, [typeof value === 'string' || typeof value === 'number' ? String(value) : value])]);
    }
    function section(title) { return el('div', { class: 'ft-sec', text: title }); }
    const navigate = (tab, value) => onNavigate ? onNavigate(tab, value) : navigateToMemory(root, tab, value);
    async function invokeGovernance(method, args) {
      if (busy || disposed || isDisposed()) throw new Error('操作进行中或面板已关闭');
      busy = true;
      const controls = [...inspectBody.querySelectorAll('button,input,textarea,select')].map((control) => [control, control.disabled]);
      controls.forEach(([control]) => { control.disabled = true; });
      try { return await ctx.invoke(method, args); }
      finally {
        busy = false;
        controls.forEach(([control, disabled]) => { control.disabled = disabled; });
      }
    }
    async function toggleValidity(item, trigger) {
      if (busy || disposed || isDisposed() || trigger?.disabled) return;
      const expired = isMemoryExpired(item);
      if (trigger) trigger.disabled = true;
      try {
        const result = await invokeGovernance('validity', [{ id: item.id, validTo: expired ? '' : new Date().toISOString(), reason: expired ? '面板恢复生效' : '面板标为已过时' }]);
        if (result?.ok === false) throw new Error(result.error || result.message || '有效期更新失败');
        if (disposed || isDisposed()) return;
        showToast(root, expired ? '已恢复生效' : '已标为已过时');
        if (inspect.classList.contains('is-open') && inspectId.textContent === String(item.id)) await openInspect(item.id);
        if (!disposed && !isDisposed()) await onChange(item.id);
      } catch (error) {
        if (!disposed && !isDisposed()) showToast(root, `有效期更新失败：${error?.message || error}`, 'error');
      } finally {
        if (trigger) trigger.disabled = false;
      }
    }
    function bar(v) {
      const w = Math.max(0, Math.min(1, Number(v) || 0)) * 60;
      return el('span', { class: 'ft-bar', style: `width:${w.toFixed(0)}px` });
    }
    function factorLine(name, key, v) {
      return el('div', { class: 'ft-param' }, [
        el('div', { class: 'k', text: name }),
        el('div', { class: 'v' }, [bar(v), el('span', { text: `${fmtNum(v, 2)}（${fmtPct(v)}）· 占比 ${fmtPct(key)}` })]),
      ]);
    }

    function renderInspect(d) {
      const r = d.row;
      const dv = d.derived || {};
      const head = `${r.text}`;
      inspectId.textContent = r.id;
      inspectBody.replaceChildren(
        el('div', { class: 'ft-inspect-quote', text: head }),
        el('div', { class: 'ft-nav-meta' }, [memoryValidityBadge(r)]),
        el('div', { class: 'ft-inspect-acts' }, [
          el('button', { class: 'ft-btn', text: isMemoryExpired(r) ? '恢复生效' : '标为已过时', onclick: (event) => void toggleValidity(r, event.currentTarget) }),
          r.person ? el('button', {
            class: 'ft-btn', text: `看「${r.person}」的记忆`,
            onclick: () => navigate('person', r.person),
          }) : null,
          r.chat ? el('button', {
            class: 'ft-btn', text: `看「${r.chat}」的记忆`,
            onclick: () => navigate('chat', r.chat),
          }) : null,
        ]),
      );

      const body = inspectBody;
      body.append(section('概览'));
      body.append(param('类型', `${r.regionName || FTS_REGION_NAME[r.region] || '其他'}`));
      body.append(param('等级', `${LEVEL_CN[r.level] || '未分类'}${r.pin ? ' · 永不忘记' : ''}`));
      body.append(param('标签', r.tags?.length ? r.tags.join(' · ') : '（无）'));
      body.append(param('状态', [
        r.state && r.state !== 'active' ? STATE_CN[r.state] || '其他状态' : '',
        r.rev > 1 ? `第 ${r.rev} 版` : '',
        r.pin ? '永不忘记' : '', r.dead === 'merged' ? '已合并（不再单独查找）' : '', r.dead === 'hidden' ? '已隐藏' : '',
        r.hot ? '容易想起' : '已放入较远的记忆', r.tConf < 0.7 ? '时间不确定' : '',
      ].filter(Boolean).join(' · ') || '正常'));

      body.append(section('时间与清晰程度'));
      body.append(param('发生时间', `${fmtT(r.t)} · ${agoText(dv.ageDays)}`));
      body.append(param('时间有多确定', `${fmtPct(r.tConf)}${r.tConf < 0.7 ? '（聊天时会提醒「时间不确定」）' : ''}`));
      body.append(param('遗忘周期', `${dv.tauDays} 天（按重要程度区分：核心 365 天 / 重要 90 天 / 普通 30 天）`));
      body.append(param('清晰程度', `${fmtPct(dv.decay)}（已经过 ${Math.round(dv.ageDays)} 天，遗忘周期为 ${dv.tauDays} 天）`));
      body.append(param('还记得多少', `${{ fresh: '记得清楚', fuzzy: '有些模糊', trace: '只剩印象' }[dv.fidelity] || '暂无记录'} · ${dv.fidelityHint || ''}`));
      body.append(param('反复回想的帮助', `+${fmtNum(dv.reviewBoost, 3)}（想起得越多，忘得越慢）`));
      body.append(param('最近想起', r.lastSeenAt ? `${fmtT(r.lastSeenAt)} · 想起 ${r.recallCount} 次` : `还没有记录最近想起的时间（累计想起 ${r.recallCount} 次）`));
      body.append(param('找到次数', String(r.hits)));

      body.append(section('这条记忆有多容易想起'));
      body.append(param('记忆分量', `${fmtNum(r.weight, 2)}（基础为 ${fmtNum(dv.baseWeight, 2)}，越意外越深刻，最多增至两倍）`));
      body.append(param('主人的话', dv.ownerBonus > 1 ? '更容易记住（按 1.8 倍计算）' : '与其他人的话一样（按 1 倍计算）'));
      body.append(param('回想优先程度', `${fmtNum(dv.retrievalWeight, 3)}（综合重要程度、谁说的和清晰程度）`));

      body.append(section('重要度'));
      const f = dv.impFactors || {};
      body.append(param('已保存的评分', `${r.imp || '未打分'}${r.imp ? `（${{ core: '核心', important: '重要', normal: '普通', low: '不太重要' }[dv.impBand] || '未分类'}）` : ''} · ${r.impStreak > 0 ? `连续 ${r.impStreak} 晚达到升级条件` : r.impStreak < 0 ? `连续 ${Math.abs(r.impStreak)} 晚低于保留当前等级的要求` : '暂不调整等级'}`));
      body.append(param('当前评分', `${f.score ?? '—'} / 100（由下面六项综合计算）`));
      body.append(factorLine('提起次数', '.35', f.freq));
      body.append(factorLine('谁说的', '.20', f.src));
      body.append(factorLine('手动保留', '.15', f.manual));
      body.append(factorLine('记忆有多新', '.15', f.fresh));
      body.append(factorLine('有多意外', '.10', f.surprise));
      body.append(factorLine('被引用的次数', '.05', f.l2));

      body.append(section('情绪'));
      body.append(param('情绪倾向', `${fmtNum(r.valence, 2)}（${r.valence > 0 ? '正面' : r.valence < 0 ? '负面' : '中性'}）`));

      body.append(section('记忆的六个特点'));
      body.append(param('特点组合编号', String(dv.gua ? dv.gua.code : '—')));
      const yao = el('div', { class: 'ft-yao' });
      for (const b of (dv.gua ? dv.gua.bits : [])) {
        yao.append(el('div', {}, [
          el('span', { class: b.on ? 'on' : 'off', text: b.on ? '▮ ' : '▯ ' }),
          el('span', { text: `${{ 1: '情绪中性或正面', 2: '记忆分量较高', 4: '近 30 天想起过或刚发生', 8: '主人说的或关于她自己', 16: '含有具体事实', 32: '近 7 天发生' }[b.bit] || '记忆特点'}：${b.on ? '符合' : '不符合'}` }),
        ]));
      }
      body.append(yao);

      body.append(section('来源与出处'));
      body.append(param('出处', r.file ? `${r.file}:${r.line}` : '（没有出处）'));
      body.append(param('说话人', `${r.speaker || '—'}${r.person && r.person !== r.speaker ? `（归属：${r.person}）` : ''}`));
      body.append(param('聊天', r.chat || '—'));
      const src = d.source || {};
      body.append(param('原文', src.ok
        ? (src.durable ? `↓ 已保存的原文（${(src.lines || []).length} 行，原文件修改后仍可查看）` : '↓ 原文件中的内容（尚未单独保存）')
        : (src.note || '读不到原文')));
      if (src.ok) {
        if (src.durable && Array.isArray(src.lines) && src.lines.length) {
          for (const l of src.lines) {
            body.append(el('pre', { text: `${l.at ? l.at + ' ' : ''}${l.speaker ? l.speaker + '：' : ''}${l.text}` }));
          }
        } else {
          body.append(el('pre', { text: src.raw }));
        }
      }

      if (sourceWindow && r.id) {
        const windowDetails = el('details', { class: 'ft-source-window' }, [
          el('summary', { text: '连续阅读上下文' }),
        ]);
        const windowBody = el('div', { class: 'ft-source-window-body' });
        const windowStatus = el('div', { class: 'ft-source-window-status', role: 'status', 'aria-live': 'polite', text: '展开后读取出处附近的原文行。' });
        const windowLines = el('div', { class: 'ft-source-window-lines', 'aria-label': '原文上下文' });
        const windowNav = el('div', { class: 'ft-source-window-nav' });
        const previous = el('button', { class: 'ft-btn', text: '上一段', disabled: true });
        const range = el('span', { class: 'ft-source-window-range', text: '—' });
        const next = el('button', { class: 'ft-btn', text: '下一段', disabled: true });
        const retry = el('button', { class: 'ft-btn ft-source-window-retry', text: '重试读取', hidden: true });
        windowNav.append(previous, range, next);
        windowBody.append(windowStatus, retry, windowLines, windowNav);
        windowDetails.append(windowBody);
        let attempted = false;
        let currentWindow = null;

        const renderWindow = (data) => {
          currentWindow = data;
          windowLines.replaceChildren(...(Array.isArray(data.lines) ? data.lines : []).map((line) => el('div', {
            class: 'ft-source-line' + (line.isFocus ? ' is-focus' : ''),
            'aria-current': line.isFocus ? 'true' : 'false',
          }, [
            el('span', { class: 'ft-source-line-no', text: String(line.line) }),
            el('span', { class: 'ft-source-line-text', text: String(line.text ?? '') }),
          ])));
          const startLine = Number(data.startLine) || 0;
          const endLine = Number(data.endLine) || 0;
          const totalLines = Number(data.totalLines) || 0;
          range.textContent = totalLines ? `第 ${startLine}–${endLine} / ${totalLines} 行` : '没有可显示的原文行';
          previous.disabled = !data.hasPrev;
          next.disabled = !data.hasNext;
          windowStatus.textContent = [data.file, data.note].filter(Boolean).join(' · ') || '原文上下文已载入。';
          retry.hidden = true;
          const focusLine = windowLines.querySelector('.ft-source-line.is-focus');
          if (focusLine) focusLine.scrollIntoView({ block: 'nearest' });
        };
        const loadWindow = async (offset) => {
          if (disposed || isDisposed() || !windowDetails.isConnected) return;
          const seq = ++sourceRequest;
          attempted = true;
          windowStatus.textContent = '正在读取出处上下文…';
          retry.hidden = true;
          previous.disabled = true;
          next.disabled = true;
          windowLines.replaceChildren();
          range.textContent = '读取中…';
          try {
            const args = { id: r.id, limit: 24 };
            if (Number.isFinite(Number(offset))) args.offset = Number(offset);
            const data = await ctx.invoke('sourceWindow', [args]);
            if (disposed || isDisposed() || seq !== sourceRequest || !windowDetails.isConnected) return;
            if (!data?.ok) {
              currentWindow = null;
              windowStatus.textContent = data?.note || '原文上下文暂不可用。';
              range.textContent = '原文读取不可用';
              retry.hidden = false;
              return;
            }
            renderWindow(data);
          } catch (error) {
            if (disposed || isDisposed() || seq !== sourceRequest || !windowDetails.isConnected) return;
            currentWindow = null;
            windowStatus.textContent = `原文上下文读取失败：${error?.message || error}`;
            range.textContent = '原文读取失败';
            retry.hidden = false;
          }
        };
        windowDetails.addEventListener('toggle', () => {
          if (windowDetails.open && !attempted) void loadWindow();
        });
        previous.onclick = () => {
          if (currentWindow?.hasPrev) void loadWindow(Math.max(1, Number(currentWindow.startLine) - 24));
        };
        next.onclick = () => {
          if (currentWindow?.hasNext) void loadWindow(Number(currentWindow.endLine) + 1);
        };
        retry.onclick = () => { attempted = false; void loadWindow(); };
        body.append(windowDetails);
      }

      const siblings = Array.isArray(d.siblings) ? d.siblings : [];
      if (siblings.length || Number(r.atomicCount) > 1) {
        const atomic = el('details', { class: 'ft-inspect-linkset' }, [el('summary', { text: `同一段话里的记忆与原文 · ${siblings.length + 1} 条` })]);
        atomic.append(el('pre', { text: src.ok ? (src.raw || (src.lines || []).map((line) => line.text).join('\n')) : `出处：${r.file || '—'}:${r.line || '—'}` }));
        for (const sibling of siblings) atomic.append(el('button', { class: 'ft-btn ft-inspect-link', text: `${sibling.state === 'superseded' ? '已被新版本替代 · ' : ''}${sibling.text}`,
          onclick: () => void openInspect(sibling.id) }));
        body.append(atomic);
      }
      const chain = Array.isArray(d.supersedeChain) ? d.supersedeChain : [];
      if (chain.length > 1) {
        body.append(section('这条记忆的变化'));
        const timeline = el('div', { class: 'ft-inspect-timeline' });
        for (const version of chain) timeline.append(el('button', { class: 'ft-inspect-version' + (version.isCurrent ? ' is-current' : ''),
          onclick: () => void openInspect(version.id) }, [
          el('span', { text: `第 ${version.rev || 1} 版 · ${STATE_CN[version.state] || '生效中'} · ${fmtT(version.t)}` }),
          el('span', { text: version.text || '' }),
        ]));
        body.append(timeline);
      }
      if (String(d.state || r.state) === 'superseded') {
        const undo = el('button', { class: 'ft-btn', text: '恢复这条旧记忆' });
        const feedback = el('span', { class: 'ft-recall-meta' });
        undo.onclick = async () => {
          undo.disabled = true; feedback.textContent = '正在恢复…';
          try {
            const res = await invokeGovernance('unsupersede', [{ id: r.id, reason: '面板撤销误覆盖' }]);
            feedback.textContent = res?.message || '这条记忆已重新生效';
            await openInspect(r.id); if (!disposed && !isDisposed()) await onChange(r.id);
          } catch (error) { feedback.textContent = `恢复失败：${error?.message || error}`; undo.disabled = false; }
        };
        body.append(section('替换错了？'), el('div', { class: 'ft-inspect-acts' }, [undo, feedback]));
      }

      // v0.7.1 治理：通过 / 拒绝 / 归档 / 纠正 / 回滚 / 导出。
      // 写操作前都只改 state 或追加新版，不删行 —— 点错了还能回滚。
      // 2026-11-01：每个动作都要有看得见的回执（见 govNotice），做完还要刷新列表；
      // 当前状态对应的那个键直接置灰并写清楚「现在就是它」，省得点了个真 no-op 以为坏了。
      body.append(section('管理这条记忆'));
      const acts = el('div', { class: 'ft-inspect-acts' });
      const govMsg = el('div', { class: 'ft-gov-msg' });
      const paintGov = (text, kind) => {
        govMsg.textContent = text || '';
        govMsg.className = 'ft-gov-msg' + (kind === 'bad' ? ' is-bad' : kind === 'busy' ? ' is-busy' : '');
        govMsg.style.display = text ? 'block' : 'none';
      };
      const setGov = (text, kind) => {
        govNotice.id = String(r.id);
        govNotice.text = text || '';
        govNotice.kind = kind || '';
        paintGov(govNotice.text, govNotice.kind);
      };
      // 重画之后把上一条提示接着显示（openInspect 会换掉整段 DOM）
      if (govNotice.id === String(r.id) && govNotice.text) paintGov(govNotice.text, govNotice.kind);
      const curState = String(r.state || 'active');
      const doReview = async (state) => {
        setGov(`正在改成「${STATE_CN[state] || state}」…`, 'busy');
        try {
          const res = await invokeGovernance('review', [{ id: r.id, state, reason: '面板操作' }]);
          const msg = (res && res.message) || `已改成「${STATE_CN[state] || state}」`;
          // 先把提示挂到闭包上，再重画 —— 重画会换掉 DOM，renderInspect 会把这条提示重新显示出来
          govNotice.id = String(r.id); govNotice.text = msg; govNotice.kind = '';
          await openInspect(r.id);
          if (!disposed && !isDisposed()) await onChange(r.id);
        } catch (e) {
          setGov('操作失败：' + ((e && e.message) || e), 'bad');
        }
      };
      const reviewBtn = (label, state) => {
        // 注意 el() 把不认识的 prop 全走 setAttribute —— 传 disabled:false 也会变成
        // <button disabled="false">，那是**禁用**。所以这里只建元素，属性用 property 设。
        const b = el('button', { class: 'ft-btn' + (curState === state ? ' is-on' : ''), text: label });
        b.disabled = curState === state;
        if (curState === state) b.title = `现在就是「${STATE_CN[state] || state}」，不用再点`;
        b.onclick = () => void doReview(state);
        return b;
      };
      acts.append(
        reviewBtn('通过 / 恢复生效', 'active'),
        reviewBtn('拒绝', 'rejected'),
        reviewBtn('归档', 'archived'),
        el('button', {
          class: 'ft-btn', text: '导出全部记忆',
          onclick: async () => {
            setGov('正在导出…', 'busy');
            try {
              const res = await invokeGovernance('export', [{ format: 'sqlite', approvedOnly: true }]);
              setGov(res && res.ok ? `已导出 ${res.count} 条 → ${res.path}` : '导出失败：文件未能保存，请重试', res && res.ok ? '' : 'bad');
            } catch (e) { setGov('导出失败：' + ((e && e.message) || e), 'bad'); }
          },
        }),
      );
      body.append(acts, govMsg);
      body.append(section('记忆设置'));
      const pinInput = el('input', { type: 'checkbox' }); pinInput.checked = Boolean(d.pin ?? r.pin);
      body.append(el('label', { class: 'ft-review-meta-field' }, [pinInput, '永不忘记']));
      const aliasInput = el('textarea', { class: 'ft-edit', rows: 3, placeholder: '还可以怎样问起这件事？每行一种问法，建议填 1～3 种' });
      aliasInput.value = (d.aliases || []).join('\n');
      body.append(el('div', { class: 'ft-param' }, [el('div', { class: 'k', text: '其他问法' }), aliasInput]));
      const validity = d.validity || r.validity || {};
      const validityFrom = el('input', { class: 'ft-input', type: 'datetime-local' });
      const validityTo = el('input', { class: 'ft-input', type: 'datetime-local' });
      const localTime = (value) => value ? new Date(value).toISOString().slice(0, 16) : '';
      validityFrom.value = localTime(validity.validFrom); validityTo.value = localTime(validity.validTo);
      body.append(el('div', { class: 'ft-review-meta-field' }, ['有效期从', validityFrom]), el('div', { class: 'ft-review-meta-field' }, ['有效期到', validityTo]));
      const saveMeta = el('button', { class: 'ft-btn', text: '保存记忆设置' });
      saveMeta.onclick = async () => {
        try {
          await invokeGovernance('pin', [{ id: r.id, pinned: pinInput.checked, reason: '检视抽屉元数据治理' }]);
          const asks = aliasInput.value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean).slice(0, 3);
          if (asks.length) await invokeGovernance('alias', [{ id: r.id, asks }]);
          await invokeGovernance('validity', [{ id: r.id, validFrom: validityFrom.value ? new Date(validityFrom.value).toISOString() : '', validTo: validityTo.value ? new Date(validityTo.value).toISOString() : '', reason: '检视抽屉元数据治理' }]);
          govNotice.id = String(r.id); govNotice.text = '记忆设置已保存'; govNotice.kind = '';
          await openInspect(r.id); if (!disposed && !isDisposed()) await onChange(r.id);
        } catch (error) { setGov('记忆设置保存失败：' + ((error && error.message) || error), 'bad'); }
      };
      body.append(el('div', { class: 'ft-inspect-acts' }, [saveMeta]));
      const ta = el('textarea', { class: 'ft-edit', rows: 3, placeholder: '写下正确的内容。保存后旧版会标为「已被新版本替代」，也可以恢复旧版。' });
      ta.value = r.text;
      body.append(ta);
      body.append(el('div', { class: 'ft-inspect-acts' }, [
        el('button', {
          class: 'ft-btn', text: '保存为新版',
          onclick: async () => {
            setGov('正在保存新版…', 'busy');
            try {
              const res = await invokeGovernance('correct', [{ id: r.id, text: ta.value, reason: '面板纠正' }]);
              const newId = (res && res.newId) || r.id;
              govNotice.id = String(newId); govNotice.text = (res && res.message) || '已存成新版'; govNotice.kind = '';
              await openInspect(newId);
              if (!disposed && !isDisposed()) await onChange(newId);
            } catch (e) { setGov('纠正失败：' + ((e && e.message) || e), 'bad'); }
          },
        }),
        // 2026-11-01：服务端说了算 —— 没有更早的版本就置灰，不再让人点出「回滚 → 回滚 → …」的循环
        (() => {
          const b = el('button', { class: 'ft-btn', text: '恢复上一版' });
          const can = d.canRollback !== false;   // 老服务端没有这个字段：按可以处理
          b.disabled = !can;
          if (!can) b.title = '已经是最早的一版，没有更早的内容可以恢复';
          b.onclick = async () => {
            setGov('正在恢复上一版…', 'busy');
            try {
              const res = await invokeGovernance('rollback', [{ id: r.id, reason: '面板回滚' }]);
              const newId = (res && res.newId) || r.id;
              govNotice.id = String(newId); govNotice.text = (res && res.message) || '已恢复上一版'; govNotice.kind = '';
              await openInspect(newId);
              if (!disposed && !isDisposed()) await onChange(newId);
            } catch (e) { setGov('恢复失败：' + ((e && e.message) || e), 'bad'); }
          };
          return b;
        })(),
      ]));
      if (Array.isArray(d.history) && d.history.length) {
        body.append(section('历史版本'));
        for (const h of d.history.slice(0, 5)) {
          body.append(el('pre', { text: `第 ${h.rev} 版 · ${String(h.at || '').slice(0, 16)}${h.note ? ' · ' + h.note : ''}\n${h.text}` }));
        }
      }

      body.append(section('关系与状态'));
      body.append(param('关联的星星', (d.nodes && d.nodes.length) ? `共 ${d.nodes.length} 颗` : '（暂无关联的星星）'));
      const ed = d.edges || {};
      body.append(param('关联线索', `时间接近 ${ed.temporal || 0} · 一起出现 ${ed.co || 0} · 相同标签 ${ed.tag || 0} · 同一聊天 ${ed.ground || 0}`));
      body.append(param('查找方式', '目前按文字查找，尚未开启按意思查找'));

      body.append(el('details', {}, [
        el('summary', { text: '已保存的记忆原文' }),
        el('pre', { text: d.raw?.text || r.text || '暂无原文' }),
      ]));
    }

    async function openInspect(id) {
      const seq = ++request;
      sourceRequest += 1;
      try {
        const d = await ctx.invoke('entry', [id]);
        if (disposed || isDisposed() || seq !== request) return;
        if (!d?.row) throw new Error('这条记忆已不存在');
        renderInspect(d);
        inspect.classList.add('is-open');
        return true;
      } catch (err) {
        if (disposed || isDisposed() || seq !== request) return;
        showToast(root, '详情读取失败：' + ((err && err.message) || String(err)), 'error');
        return false;
      }
    }
    function closeInspect() {
      request += 1;
      sourceRequest += 1;
      inspect.classList.remove('is-open');
    }
    inspectClose.onclick = () => closeInspect();
    inspect.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); closeInspect(); }
    });
    inspect.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button || button === inspectClose || !inspectBody.contains(button)) return;
      if (busy) { event.stopImmediatePropagation(); event.preventDefault(); return; }
    }, true);
    return {
      open: openInspect, close: closeInspect, toggleValidity,
      preview(memory) {
        if (disposed || isDisposed()) return;
        request += 1; sourceRequest += 1;
        inspect.classList.add('is-open');
        inspectId.textContent = String(memory.id || '');
        inspectBody.replaceChildren(
          section('关联记忆'),
          el('div', { class: 'ft-inspect-text', text: memory.text || '暂无摘要' }),
          param('时间', fmtT(memory.t)), param('人物', memory.speaker || '—'),
          param('分区', FTS_REGION_NAME[memory.region] || memory.region || '—'),
          el('div', { class: 'ft-mood-meta', text: '这里先展示记忆摘要，完整内容和出处可到「记忆导航」查看。' }),
          el('button', { class: 'ft-btn', text: '在记忆导航中查看', onclick: () => navigate('region', memory.region, memory.text) }),
        );
        inspectClose.focus();
      },
      dispose() { disposed = true; request += 1; inspect.remove(); },
    };
}

const navPanel = {
  async mount(ctx) {
    ensurePanelStyle(ctx);
    let disposed = false;
    const root = el('div', { class: 'ft-brain ft-navigation' });
    ctx.root.append(root);
    const navigation = createMemoryNavigation(ctx, root, () => disposed);
    const disposeTheme = mountThemeToggle(root, root.querySelector('.ft-nav-head'));
    return { dispose() { disposed = true; disposeTheme(); navigation.dispose(); clearFeedback(root); root.remove(); } };
  },
};

const STAR_CSS = `
.fts{display:flex;height:clamp(500px,calc(100vh - 240px),1100px);min-height:460px;max-width:none!important;width:100%;position:relative;background:var(--xt-bg);color:var(--xt-text);overflow:hidden;border-radius:10px;box-shadow:var(--xt-shadow),0 0 0 1px var(--xt-border)}
.fts *{box-sizing:border-box}
.fts-stage{position:relative;flex:1;min-width:0;overflow:hidden;background:var(--xt-space-bg);isolation:isolate}
.fts-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none}
.fts-canvas.is-drag{cursor:grabbing}
.fts-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.fts-region{position:absolute;pointer-events:auto;transform:translate(-50%,-50%);display:flex;align-items:center;gap:5px;padding:4px 10px 4px 8px;border-radius:999px;white-space:nowrap;font-size:11.5px;letter-spacing:.02em;color:var(--xt-text);background:var(--xt-panel);border:1px solid var(--xt-border);box-shadow:var(--xt-region-shadow);backdrop-filter:blur(2px);cursor:pointer;user-select:none;transition:border-color .2s,box-shadow .2s,background .2s}
.fts-region:hover{background:var(--xt-region-hover);border-color:var(--xt-border-hi);box-shadow:var(--xt-region-hover-shadow)}
.fts-region.is-on{border-color:var(--xt-region-border);box-shadow:var(--xt-region-selected-shadow)}
.fts-region i{width:6px;height:6px;border-radius:50%;background:var(--c,var(--xt-accent));box-shadow:0 0 8px var(--c,var(--xt-accent))}
.fts-region b{font-weight:400;color:var(--xt-muted);margin-left:2px}
.fts-node-tip{position:absolute;pointer-events:none;z-index:4;transform:translate(-50%,-140%);padding:5px 9px;border-radius:8px;background:var(--xt-panel);border:1px solid var(--xt-border);box-shadow:var(--xt-tip-shadow);font-size:11.5px;line-height:1.45;color:var(--xt-text);white-space:nowrap;opacity:0;transition:opacity .12s}
.fts-node-tip.is-on{opacity:1}
.fts-node-tip em{font-style:normal;color:var(--xt-muted);margin-left:5px}
.fts-top{position:absolute;top:12px;left:14px;right:14px;display:flex;align-items:flex-start;gap:10px;pointer-events:none;z-index:3}
.fts-top>*{pointer-events:auto}
.fts-time{display:flex;gap:5px;padding:3px;border-radius:9px;background:var(--xt-panel);border:1px solid var(--xt-border);backdrop-filter:blur(4px)}
.fts-time button{border:0;background:transparent;color:var(--xt-muted);font:inherit;font-size:11.5px;padding:3px 9px;border-radius:6px;cursor:pointer}
.fts-time button:hover{background:var(--xt-hover);color:var(--xt-text)}
.fts-time button.is-on{background:var(--xt-selected);color:var(--xt-text);box-shadow:var(--xt-time-shadow)}
.fts-spacer{flex:1}
.fts-ghost{padding:5px 10px;font-size:11.5px;backdrop-filter:blur(4px)}
.fts-status{position:absolute;left:16px;bottom:12px;z-index:3;display:flex;align-items:center;gap:8px;max-width:calc(100% - 32px);padding:6px 12px;border-radius:9px;background:var(--xt-panel);border:1px solid var(--xt-border);color:var(--xt-muted);font-size:11.5px;backdrop-filter:blur(5px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fts-status .dot{width:6px;height:6px;border-radius:50%;background:var(--xt-status-dot);box-shadow:0 0 10px var(--xt-status-dot);flex:none}
.fts-status .sep{color:var(--xt-muted)}
.fts-loading{position:absolute;inset:0;display:grid;place-items:center;color:var(--xt-space-text);font-size:12.5px;letter-spacing:.08em;z-index:2;background:var(--xt-space-loading)}
.fts-side{position:relative;flex:0 0 clamp(352px,25.5vw,470px);height:100%;padding:12px 14px 16px;background:linear-gradient(180deg,var(--xt-panel),var(--xt-bg));border-left:1px solid var(--xt-border);overflow-y:auto;overflow-x:hidden}
.fts-head{display:flex;align-items:center;gap:8px;padding-bottom:6px}
.fts-title{font-size:15px;font-weight:600;letter-spacing:.02em;color:var(--xt-text)}
.fts-title span{color:var(--xt-muted);font-weight:400;margin:0 2px}
.fts-data{font-size:11px;color:var(--xt-muted);white-space:nowrap}
.fts-refresh{margin-left:auto;padding:3px 11px;font-size:11.5px}
.fts-crumb{display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--xt-muted);padding:2px 0 6px;border-bottom:1px solid var(--xt-border);min-height:26px}
.fts-crumb b{font-weight:500;color:var(--xt-text);max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fts-crumb .back{margin-left:auto;padding:1px 8px;font-size:11px;display:none}
.fts-crumb .back.is-on{display:block}
.fts-cards{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:7px 0 5px}
.fts-card{padding:5px 10px 4px}
.fts-card .n{font-size:19px;font-weight:600;line-height:1.15;color:var(--xt-text);font-variant-numeric:tabular-nums;letter-spacing:.01em}
.fts-card .n small{font-size:12px;font-weight:400;color:var(--xt-muted);margin-left:2px}
.fts-card .k{font-size:10.5px;color:var(--xt-muted);margin-top:2px}
.fts-scope{font-size:10.5px;color:var(--xt-muted);line-height:1.55;margin:2px 0 10px}
.fts-sec{margin:9px 0 5px;display:flex;align-items:baseline;gap:7px}
.fts-sec h4{font-size:12px;font-weight:600;color:var(--xt-text);margin:0}
.fts-sec span{font-size:10.5px;color:var(--xt-muted)}
.fts-bars{display:flex;flex-direction:column;gap:2px;margin-bottom:3px}
.fts-bar{display:grid;grid-template-columns:52px 1fr 46px;align-items:center;gap:8px;height:17px;font-size:11px;color:var(--xt-muted);cursor:pointer;border-radius:4px;padding:0 3px}
.fts-bar:hover{background:var(--xt-hover);color:var(--xt-text)}
.fts-bar.is-on{background:var(--xt-hover);color:var(--xt-text)}
.fts-bar .t{display:flex;align-items:center;gap:5px;white-space:nowrap}
.fts-bar .t i{width:6px;height:6px;border-radius:50%;background:var(--c);box-shadow:0 0 6px var(--c);flex:none}
.fts-bar .track{height:4px;border-radius:3px;background:var(--xt-track);overflow:hidden}
.fts-bar .fill{height:100%;border-radius:3px;background:linear-gradient(90deg,var(--c),color-mix(in srgb,var(--c) 55%,var(--xt-bar-end)));box-shadow:0 0 8px color-mix(in srgb,var(--c) 60%,transparent);min-width:2px}
.fts-bar .v{text-align:right;font-variant-numeric:tabular-nums;color:var(--xt-muted);font-size:10.5px}
.fts-emos{display:flex;flex-wrap:wrap;gap:3px 4px;margin:1px 0 2px}
.fts-emo{display:inline-flex;align-items:center;gap:3px;padding:0 6px;font-size:10.5px;white-space:nowrap}
.fts-emo i{width:5px;height:5px;border-radius:50%;background:var(--c,var(--xt-muted));box-shadow:0 0 6px var(--c,var(--xt-muted))}
.fts-emo b{font-weight:400;color:var(--xt-muted);font-variant-numeric:tabular-nums}
.fts-emo.more{color:var(--xt-muted);cursor:default}
.fts-src{font-size:10.5px;color:var(--xt-muted);margin:4px 0 1px;display:flex;gap:8px;flex-wrap:wrap}
.fts-src b{font-weight:500;color:var(--xt-muted)}
.fts-ctrl{display:flex;gap:6px;margin:7px 0 0;flex-wrap:wrap}
.fts-ctrl button{padding:4px 9px;font-size:11px}
.fts-slice{display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin:7px 0 0}
.fts-slice button{padding:3px 8px;font-size:11px;background:var(--xt-card);border:1px solid var(--xt-border);color:var(--xt-muted);border-radius:6px;cursor:pointer;font:inherit}
.fts-slice button:hover{background:var(--xt-hover);border-color:var(--xt-border-hi);color:var(--xt-text)}
.fts-slice button.is-on{background:var(--xt-selected);border-color:var(--xt-border-hi);color:var(--xt-text)}
.fts-hint{font-size:10.5px;color:var(--xt-muted);line-height:1.5;margin:5px 0 0}
.fts-detail{display:none;margin:11px 0 2px;padding:9px 11px 10px}
.fts-detail.is-on{display:block}
.fts-detail-h{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--xt-text)}
.fts-detail-h .dot{width:7px;height:7px;border-radius:50%;background:var(--c,var(--xt-muted));box-shadow:0 0 9px var(--c,var(--xt-muted));flex:none}
.fts-detail-h .tag{color:var(--xt-muted);font-size:10.5px}
.fts-detail-h .nm{color:var(--xt-text);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fts-detail-h .x{margin-left:auto;flex:none;padding:0 7px;font-size:10.5px}
.fts-detail .q{font-size:13px;line-height:1.6;color:var(--xt-text);margin:6px 0 5px;word-break:break-word}
.fts-detail .q mark{background:none;color:var(--xt-warn)}
.fts-detail .meta{font-size:10.5px;color:var(--xt-muted);line-height:1.65;display:flex;flex-wrap:wrap;gap:2px 10px}
.fts-detail .meta b{font-weight:400;color:var(--xt-text)}
.fts-detail .path{font-size:10.5px;color:var(--xt-muted);word-break:break-all;margin-top:5px;line-height:1.55}
.fts-detail .path b{color:var(--xt-muted);font-weight:400}
.fts-detail .acts{display:flex;gap:6px;margin-top:7px;flex-wrap:wrap}
.fts-detail .acts button{padding:2px 9px;font-size:10.5px}
.fts-chip{padding:1px 8px;font:inherit;font-size:10.5px;cursor:pointer;white-space:nowrap;text-decoration:none}
.fts-chip b{font-weight:400;color:var(--xt-muted);margin-left:4px}
.fts-songs{position:absolute;top:10px;right:10px;width:308px;max-width:calc(100% - 20px);max-height:calc(100% - 20px);display:none;flex-direction:column;z-index:6;overflow:hidden;border-radius:10px}
.fts-songs.is-open{display:flex}
.fts-songs-h{display:flex;align-items:center;gap:6px;padding:6px 9px;flex:none;border-bottom:1px solid var(--xt-border);font-size:12px;font-weight:600}
.fts-songs-h .c{font-size:10.5px;color:var(--xt-muted);font-weight:400}
.fts-songs-b{flex:1 1 auto;overflow:auto;padding:4px 9px 6px}
.fts-songs-f{flex:none;min-height:16px;padding:4px 9px 6px;font-size:10px;color:var(--xt-muted);border-top:1px solid var(--xt-border);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fts-song{padding:6px 1px;border-bottom:1px dashed var(--xt-border)}
.fts-song:last-child{border-bottom:0}
.fts-song.is-playing{background:var(--xt-hover);border-radius:6px}
.fts-song .nm{font-size:12px;font-weight:600;display:flex;gap:6px;align-items:center}
.fts-song .nm span{font-size:9.5px;font-weight:400;padding:0 5px;border-radius:8px;background:var(--xt-selected);color:var(--xt-accent)}
.fts-song .mt{font-size:10.5px;color:var(--xt-muted);margin-top:2px}
.fts-song .ac{display:flex;gap:6px;margin-top:4px}
.fts-song .ac button{padding:0 8px;font-size:10.5px;line-height:1.7}
.fts-song .ac button.is-del{color:var(--xt-danger);border-color:var(--xt-danger-border)}
.fts-song .ac button.is-del:hover{background:var(--xt-danger-bg)}
@media (max-width:900px){.fts{height:auto;min-height:0;flex-direction:column}.fts-stage{height:62vh;min-height:420px}.fts-side{flex:none;width:100%;height:auto;max-height:none;border-left:0;border-top:1px solid var(--xt-border);overflow:visible}}
${XT_CSS}
`;

/* ── 小工具 ─────────────────────────────────────────────── */
function ftsEl(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}
const ftsClamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ftsHash = (s) => {
  let h = 2166136261 >>> 0;
  const str = String(s);
  for (let i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
};
const ftsRng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const FTS_REGION_COLOR = {
  fact: '#5aa9ff', episode: '#9b8cff', relation: '#4fd1c5', flash: '#ffb86b',
  preference: '#ff7fb0', game: '#f5c542', habit: '#b6e36b', self: '#ff6b6b', language: '#7fb4ff', unknown: '#8fa8cf',
};
/** 面板里只改叫法（跟视频一致）：episode=经历、flash=闪现；导航页签仍用原来的名字。 */
const FTS_REGION_NAME = { fact: '事实', episode: '经历', relation: '关系', flash: '情绪片段', preference: '喜好', game: '游戏', habit: '习惯', self: '她自己', language: '聊天', unknown: '未分类' };
const FTS_REGION_ORDER = ['fact', 'episode', 'relation', 'flash', 'preference', 'game', 'habit', 'self', 'language', 'unknown'];
/** 两个十六进制颜色按 w（0..1）混合。 */
function mixHex(a, b, w) {
  const na = parseInt(a.replace('#', ''), 16), nb = parseInt(b.replace('#', ''), 16);
  const r = Math.round(((na >> 16) & 255) * (1 - w) + ((nb >> 16) & 255) * w);
  const g = Math.round(((na >> 8) & 255) * (1 - w) + ((nb >> 8) & 255) * w);
  const bl = Math.round((na & 255) * (1 - w) + (nb & 255) * w);
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}
const FTS_KIND_META = {
  chat: { name: '聊天', color: '#ffd27a' },
  person: { name: '人', color: '#7fb4ff' },
  topic: { name: '话题', color: '#6fe3d1' },
  emotion: { name: '情绪', color: '#ff9f8a' },
  fact: { name: '事实', color: '#c79bff' },
};
const FTS_EMO_COLOR = ['#ffd166', '#ff7fb0', '#5aa9ff', '#57d38c', '#b48cff', '#ff9f6b', '#4fd1c5', '#ff8a8a'];

function matchStarSearch(stars, dust, query) {
  const term = String(query || '').trim().toLocaleLowerCase();
  const matches = (values) => values.some((value) => String(value ?? '').toLocaleLowerCase().includes(term));
  return {
    active: Boolean(term),
    stars: new Set(stars.filter((star) => !term || matches([star.label])).map((star) => star.id)),
    dust: new Set(dust.filter((item) => {
      const row = item.row || item;
      return !term || matches([row.text, row.person, row.chat, row.regionName]);
    }).map((item) => item.entryId || item.id)),
  };
}

function createSongDrawer(ctx, songs, { confirm, notify, clear }, isDisposed) {
  const songState = { open: false, loaded: false, items: [], dir: '', error: '', audio: null, url: null };
  let playbackRequest = 0;
  let loading = null;
  const songBody = ftsEl('div', { class: 'fts-songs-b' });
  const songFoot = ftsEl('div', { class: 'fts-songs-f' });
  const songCnt = ftsEl('span', { class: 'c', text: '' });
  const songClose = ftsEl('button', { class: 'fts-refresh', style: 'padding:1px 8px;font-size:11px', text: '×', onclick: close });
  songs.append(
    ftsEl('div', { class: 'fts-songs-h' }, [ftsEl('span', { text: '歌曲库' }), songCnt, ftsEl('span', { style: 'flex:1' }), songClose]),
    songBody, songFoot,
  );

  function stopSong() {
    playbackRequest += 1;
    if (songState.audio) {
      songState.audio.parentElement?.classList.remove('is-playing');
      try { songState.audio.pause(); } catch {}
      songState.audio.remove();
    }
    if (songState.url) URL.revokeObjectURL(songState.url);
    songState.audio = null;
    songState.url = null;
  }
  function close() {
    songState.open = false;
    clear(songs);
    songs.classList.remove('is-open');
    stopSong();
  }
  function songDur(value) {
    const seconds = Math.max(0, Math.round(Number(value) || 0));
    return seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${seconds}s`;
  }
  async function playSong(item, raw, row) {
    if (!songState.open || isDisposed()) return;
    stopSong();
    const request = playbackRequest;
    const isCurrent = () => request === playbackRequest && songState.open && !isDisposed();
    songFoot.textContent = raw ? '正在读取纯人声…' : '正在读取完整歌曲…';
    try {
      const res = await ctx.invokeBinary('songaudio', [Number(item.i) || 0, raw ? 1 : 0]);
      if (!isCurrent()) return;
      const blob = res instanceof Blob ? res : new Blob([res], { type: 'audio/mpeg' });
      songState.url = URL.createObjectURL(blob);
      const player = ftsEl('audio', { controls: 'controls', autoplay: 'autoplay', style: 'width:100%;margin-top:6px;height:30px' });
      songState.audio = player;
      player.src = songState.url;
      row.append(player);
      row.classList.add('is-playing');
      songFoot.textContent = `播放：${item.title}${raw ? '（纯人声）' : ''}`;
      player.play()?.catch(() => {
        if (isCurrent()) songFoot.textContent = '浏览器挡了自动播放，点播放键就行';
      });
      player.addEventListener('ended', () => {
        if (!isCurrent()) return;
        row.classList.remove('is-playing');
        songFoot.textContent = '放完了';
      });
    } catch (error) {
      if (!isCurrent()) return;
      songFoot.textContent = '取不到：' + (error?.message || error);
      stopSong();
    }
  }
  async function loadSongs() {
    clear(songBody);
    songBody.replaceChildren(ftsEl('div', { class: 'fts-empty', text: '读歌曲库…' }));
    try {
      const data = await ctx.invoke('songbook', []);
      if (isDisposed()) return;
      songState.items = data?.songs || [];
      songState.dir = data?.dir || '';
      songState.error = data?.error || '';
      songState.loaded = true;
      songCnt.textContent = songState.items.length ? `${songState.items.length} 首` : '';
      if (songState.open) renderSongs();
    } catch (error) {
      if (isDisposed()) return;
      songBody.replaceChildren(ftsEl('div', { class: 'fts-empty', text: '读不到歌曲库：' + (error?.message || error) }));
    }
  }
  function reload() {
    if (!loading) loading = loadSongs().finally(() => { loading = null; });
    return loading;
  }
  function toggle() {
    if (isDisposed()) return;
    if (songState.open) { close(); return; }
    songState.open = true;
    songs.classList.add('is-open');
    if (songState.loaded) renderSongs();
    else void reload();
  }
  /** 删一首：确认后调服务端（删条目 + 删文件），成功就重新拉列表。 */
  async function deleteSong(item, row, trigger) {
    if (trigger.disabled) return;
    const mb = item.sizeKB ? Math.max(1, Math.round(item.sizeKB / 1024)) : 0;
    const what = [item.hasVocal ? '完整歌曲和纯人声' : '完整歌曲', mb ? `约 ${mb} 兆` : ''].filter(Boolean).join('，');
    const ok = await confirm(row, `删除《${item.title}》？\n会删掉${what}文件，无法恢复。\n以后再点这首歌，会重新从哔哩哔哩获取并制作。`, { trigger, label: '确认删除', kind: 'danger' });
    if (!ok || isDisposed() || !songState.open) return;
    trigger.disabled = true;
    songFoot.textContent = `正在删除《${item.title}》…`;
    try {
      const result = await ctx.invoke('songdelete', [Number(item.i) || 0]);
      if (isDisposed()) return;
      if (result?.ok !== true) throw new Error(result?.error || result?.message || '暂时没有收到结果，请稍后重试');
      stopSong();
      songState.loaded = false;
      await reload();
      if (isDisposed()) return;
      songFoot.textContent = result.message || '删掉了';
      notify(result.message || '歌曲已删除');
    } catch (error) {
      if (isDisposed()) return;
      songFoot.textContent = '删除失败：' + (error?.message || error);
      notify(songFoot.textContent, 'error');
    } finally {
      trigger.disabled = false;
    }
  }
  function renderSongs() {
    clear(songBody);
    songBody.replaceChildren();
    if (songState.error) songBody.append(ftsEl('div', { class: 'fts-empty', text: songState.error }));
    if (!songState.items.length) {
      songBody.append(ftsEl('div', { class: 'fts-empty', text: '还没有歌。对她说「唱两句」，带上歌名，做好后就会出现在这里。' }));
      return;
    }
    for (const item of songState.items) {
      const row = ftsEl('div', { class: 'fts-song' }, [
        ftsEl('div', { class: 'nm' }, [
          ftsEl('span', { text: String(item.title || '未命名') }),
          item.hasVocal ? ftsEl('span', { text: '纯人声' }) : null,
          item.needsPreview ? ftsEl('span', { text: '轻量试听版' }) : null,
          item.missing ? ftsEl('span', { text: '缺文件' }) : null,
        ].filter(Boolean)),
        ftsEl('div', { class: 'mt', text: [songDur(item.duration), item.addedAt ? String(item.addedAt).slice(0, 10) : ''].filter(Boolean).join(' · ') }),
        ftsEl('div', { class: 'ac' }, [
          ftsEl('button', { text: '完整歌曲', onclick: () => void playSong(item, false, row) }),
          item.hasVocal ? ftsEl('button', { text: '纯人声', onclick: () => void playSong(item, true, row) }) : null,
          item.source ? ftsEl('a', { class: 'fts-chip', href: item.source, target: '_blank', rel: 'noopener', text: '来源', style: 'text-decoration:none' }) : null,
          ftsEl('button', { class: 'is-del', text: '删除', onclick: (event) => void deleteSong(item, row, event.currentTarget) }),
        ].filter(Boolean)),
      ]);
      songBody.append(row);
    }
    if (songState.dir) songFoot.textContent = `保存位置：${songState.dir}`;
  }

  return { toggle, dispose: close };
}

/* ── 面板 ───────────────────────────────────────────────── */
const starPanel = {
  async mount(ctx) {
    const root = ftsEl('div', { class: 'fts' });
    const style = document.createElement('style');
    style.setAttribute('data-ft-star-style', '1');
    style.textContent = STAR_CSS;
    root.append(style);

    // ── 左：星海 ─────────────────────────────────────────
    const stage = ftsEl('div', { class: 'fts-stage' });
    const canvas = ftsEl('canvas', { class: 'fts-canvas' });
    const layer = ftsEl('div', { class: 'fts-layer' });
    const tip = ftsEl('div', { class: 'fts-node-tip' });
    const loading = ftsEl('div', { class: 'fts-loading', text: '正在整理星图…' });
    const top = ftsEl('div', { class: 'fts-top' });
    const timeBar = ftsEl('div', { class: 'fts-time' });
    const asOf = { value: '' };
    const timeBtns = [];
    for (const [label, offset] of [['现在', 0], ['30 天后', 30], ['90 天后', 90], ['200 天后', 200]]) {
      const b = ftsEl('button', { text: label, onclick: () => void pickTime(offset, b) });
      if (offset === 0) b.classList.add('is-on');
      timeBtns.push({ b, offset });
      timeBar.append(b);
    }
    const btnSongs = ftsEl('button', { class: 'fts-ghost', text: '歌曲库' });
    const searchInput = el('input', { class: 'ft-input', type: 'search', placeholder: '搜关键词 / 人名', 'aria-label': '搜索星图' });
    const searchClear = el('button', { class: 'ft-btn', text: '×', 'aria-label': '清空星图搜索' });
    const searchCount = el('span', { class: 'fts-search-count', role: 'status', 'aria-live': 'polite' });
    const searchBox = el('div', { class: 'fts-search' }, [searchInput, searchClear, searchCount]);
    const empty = el('div', { class: 'fts-empty', hidden: 'hidden' }, [
      el('div', { text: '星海还很安静' }),
      el('div', { text: '聊聊值得记住的事，或前往「记忆审核」导入记忆，再点击刷新。' }),
    ]);
    top.append(timeBar, searchBox, ftsEl('span', { class: 'fts-spacer' }), btnSongs);
    const disposeTheme = mountThemeToggle(root, top);
    const status = ftsEl('div', { class: 'fts-status' }, [
      ftsEl('span', { class: 'dot' }),
      ftsEl('span', { class: 'st', text: '安静待机' }),
      ftsEl('span', { class: 'sep', text: '·' }),
      ftsEl('span', { class: 'sm', text: '记忆 — 条' }),
    ]);
    const songs = ftsEl('div', { class: 'fts-songs' });
    stage.append(canvas, layer, empty, top, status, songs, loading);
    tip; stage.append(tip);

    // ── 右：侧栏 ─────────────────────────────────────────
    const side = ftsEl('div', { class: 'fts-side' });
    const title = ftsEl('div', { class: 'fts-title' }, ['记忆星团 ', ftsEl('span', { text: '·' }), ' 星图']);
    const dataAt = ftsEl('div', { class: 'fts-data', text: '数据 —' });
    const btnRefresh = ftsEl('button', { class: 'fts-refresh', text: '刷新' });
    const head = ftsEl('div', { class: 'fts-head' }, [title, dataAt, btnRefresh]);
    const crumb = ftsEl('div', { class: 'fts-crumb' }, [ftsEl('span', { text: '全景' }), ftsEl('span', { text: '/' }), ftsEl('b', { class: 'at', text: '记忆星星' })]);
    const crumbBack = ftsEl('button', { class: 'back', text: '返回' });
    crumb.append(crumbBack);
    const cards = ftsEl('div', { class: 'fts-cards' });
    const scope = ftsEl('div', { class: 'fts-scope' });
    const regionBox = ftsEl('div', { class: 'fts-bars' });
    const emoBox = ftsEl('div', { class: 'fts-emos' });
    const emoHead = ftsEl('span', { class: 'eh', text: '' });
    const emoSec = ftsEl('div', { class: 'fts-sec' }, [ftsEl('h4', { text: '情绪' }), emoHead]);
    const srcLine = ftsEl('div', { class: 'fts-src' });
    const ctrl = ftsEl('div', { class: 'fts-ctrl' });
    const btnRotate = ftsEl('button', { class: 'is-on', text: '自转：开' });
    const btnReset = ftsEl('button', { text: '回到初始视角' });
    const btnLabels = ftsEl('button', { text: '标注：近处' });
    // 0.8.7：星环 / 星团两种布局。默认星环（每个分区一条环），看腻了能切回原来的旋臂星团。
    const btnLayout = ftsEl('button', { class: 'is-on', text: '布局：星环' });
    btnLayout.onclick = () => {
      const m = scene.toggleLayout();
      btnLayout.textContent = m === 'ring' ? '布局：星环' : '布局：星团';
      btnLayout.classList.toggle('is-on', m === 'ring');
    };
    ctrl.append(btnRotate, btnReset, btnLabels, btnLayout);
    const slices = el('div', { class: 'fts-slices', role: 'group', 'aria-label': '按时间查看星图' });
    const sliceButtons = [0, 30, 7].map((days) => {
      const button = el('button', { type: 'button', text: days ? `近 ${days} 天` : '全部', onclick: () => {
        scene.setSlice(days, fadeCovered.checked); syncSlice(); updateSearch();
      } });
      slices.append(button);
      return { days, button };
    });
    const fadeCovered = el('input', { type: 'checkbox', onchange: () => {
      scene.setSlice(scene.slice().days, fadeCovered.checked); updateSearch();
    } });
    const sliceNote = el('div', { class: 'fts-slice-note', role: 'status', 'aria-live': 'polite' });
    slices.append(el('label', {}, [fadeCovered, '淡化已被替代或过期的记忆']), sliceNote);
    ctrl.append(slices);
    const hint = ftsEl('div', { class: 'fts-hint', text: '点一颗星飞过去看它；点中心光团看最近一条记忆；点空白或按 Esc 退回。完整的记忆浏览与搜索在「记忆导航」页签。' });
    const detail = ftsEl('div', { class: 'fts-detail' });
    side.append(head, crumb, cards, scope, regionBox, emoSec, emoBox, srcLine, ctrl, hint, detail);
    root.append(stage, side);
    ctx.root.append(root);

    // ── 状态 ─────────────────────────────────────────────
    const S = {
      disposed: false, asOf: '', brain: null, nav: null,
      regions: [], regionOf: new Map(), total: 0, alive: 0, merged: 0, hidden: 0,
      // 记忆明细不在这里列（有「记忆导航」页签）；这里只留分区筛选态，给星海高亮用
      listRegion: '',
      selection: null, detailData: null,
      activity: null, retrieve: [],
      dustTotal: 0, dustSeq: 0, dustLoading: false, query: '', searchTimer: 0,
    };
    const inspector = createMemoryInspector(ctx, root, {
      isDisposed: () => S.disposed,
      sourceWindow: true,
      onChange: async (id) => { await loadAll('governance'); if (!S.disposed) await selectEntry(id); },
    });

    const songDrawer = createSongDrawer(ctx, songs, {
      confirm: inlineConfirm,
      notify: (message, kind) => showToast(root, message, kind),
      clear: clearFeedback,
    }, () => S.disposed);
    btnSongs.onclick = songDrawer.toggle;

    // ── 星海 ─────────────────────────────────────────────
    const scene = createStarScene(canvas, layer, tip, {
      onPickNode(node) { void selectNode(node); },
      onPickDust(dust) { void selectEntry(dust.entryId, dust); },
      onPickRegion(region) { void pickRegion(region.key); },
      onPickCore() { void selectCoreMemory(); },
      onBlank() { void back(); },
      onHover(node) { /* 提示由 scene 自己画 */ },
    });
    function updateSearch() {
      if (S.disposed) return;
      const counts = scene.setSearch(S.query);
      searchCount.textContent = S.query ? `找到 ${counts.stars.size + counts.dust.size} 个` : '';
      searchCount.title = `星星 ${counts.stars.size} 颗 · 记忆星尘 ${counts.dust.size} 条（当前已显示）`;
      empty.hidden = S.dustLoading || scene.stars().length > 0 || scene.dust().length > 0;
      syncSlice();
    }
    function syncSlice() {
      const slice = scene.slice();
      for (const { days, button } of sliceButtons) {
        button.classList.toggle('is-on', slice.days === days);
        button.setAttribute('aria-pressed', String(slice.days === days));
      }
      fadeCovered.checked = slice.fade;
      sliceNote.textContent = `记忆星尘 ${slice.visible} / ${slice.total} 条 · 保留显示 ${slice.unknown} 条时间不明的记忆 · 鼠标移上去可看相关的人和事、前后版本及出处`;
    }
    searchInput.oninput = () => {
      clearTimeout(S.searchTimer);
      S.searchTimer = setTimeout(() => { S.query = searchInput.value.trim(); updateSearch(); }, 120);
    };
    searchClear.onclick = () => {
      clearTimeout(S.searchTimer); searchInput.value = ''; S.query = ''; updateSearch(); searchInput.focus();
    };
    // 离屏预览调试用（生产环境没有这个开关）
    if (typeof window !== 'undefined' && window.__FTS_DEBUG__) {
      window.__ftsCtl = {
        scene,
        selectDustId: (id) => scene.selectDust(id),
        selectEntry: (id) => { void selectEntry(id, null, null); },
        selectStarIndex: (i) => { const s = scene.stars()[i]; if (s) void selectNode(s); },
        dustIds: () => scene.dust().map((d) => d.entryId),
        starIds: () => scene.stars().map((s) => s.id),
      };
    }

    // ── 侧栏渲染 ─────────────────────────────────────────
    function fmtAt(iso) {
      const s = String(iso || '');
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return s.slice(5, 16).replace('T', ' ');
      const p = (n) => String(n).padStart(2, '0');
      return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
    function setDataAt() {
      const at = S.brain && S.brain.now ? S.brain.now : new Date().toISOString();
      dataAt.textContent = `数据 ${fmtAt(at)}${S.asOf ? ` · 视角 ${S.asOf}` : ''}`;
    }
    function renderCards() {
      const nodes = (S.brain && S.brain.nodes || []).filter((n) => n && !n.gone);
      const edges = (S.brain && S.brain.edges || []).filter((e) => e && e.source !== e.target);
      const deg = new Map();
      for (const e of edges) { deg.set(e.source, (deg.get(e.source) || 0) + 1); deg.set(e.target, (deg.get(e.target) || 0) + 1); }
      const linked = nodes.filter((n) => (deg.get(n.id) || 0) > 0).length;
      const card = (n, k, sub) => ftsEl('div', { class: 'fts-card' }, [
        ftsEl('div', { class: 'n' }, [String(n), sub ? ftsEl('small', { text: sub }) : null]),
        ftsEl('div', { class: 'k', text: k }),
      ]);
      cards.replaceChildren(
        card(nodes.length, '记忆星星'),
        card(linked, '有连接', `/${nodes.length}`),
        card(edges.length, '连线'),
        card(S.alive || S.total || 0, '记忆条数'),
      );
      scope.textContent = `显示 ${S.alive} 条（不含已合并的 ${S.merged} 条和已隐藏的 ${S.hidden} 条），共保存 ${S.total} 条。`;
    }
    function regionItems() {
      const f = (S.nav && S.nav.facets || []).find((x) => x.key === 'region');
      const items = (f && f.items) || [];
      return items
        .map((it) => ({ ...it, name: FTS_REGION_NAME[it.key] || it.name, regionName: FTS_REGION_NAME[it.key] || it.regionName || it.name }))
        .sort((a, b) => FTS_REGION_ORDER.indexOf(a.key) - FTS_REGION_ORDER.indexOf(b.key));
    }
    function renderRegions() {
      const items = regionItems();
      const max = Math.max(1, ...items.map((x) => Number(x.count) || 0));
      regionBox.replaceChildren();
      for (const it of items) {
        const c = FTS_REGION_COLOR[it.key] || '#8fa8cf';
        const row = ftsEl('div', {
          class: 'fts-bar' + (S.listRegion === it.key ? ' is-on' : ''),
          style: `--c:${c}`, title: `${it.name}：${it.count} 条`,
          onclick: () => void pickRegion(S.listRegion === it.key ? '' : it.key),
        }, [
          ftsEl('div', { class: 't' }, [ftsEl('i'), ftsEl('span', { text: it.name })]),
          ftsEl('div', { class: 'track' }, [ftsEl('div', { class: 'fill', style: `width:${Math.max(2, (Number(it.count) || 0) / max * 100)}%` })]),
          ftsEl('div', { class: 'v', text: String(it.count) }),
        ]);
        regionBox.append(row);
      }
    }
    function renderEmotions() {
      const em = (S.brain && S.brain.emotions) || {};
      const labels = (em.labels || []).slice(0, 10);
      const records = Number(em.records) || 0;
      emoHead.textContent = `${labels.length} 种${records ? ` · 记录 ${records} 条` : ''}`;
      emoBox.replaceChildren();
      labels.forEach((x, i) => {
        emoBox.append(ftsEl('span', { class: 'fts-emo', style: `--c:${FTS_EMO_COLOR[i % FTS_EMO_COLOR.length]}` }, [
          ftsEl('i'), ftsEl('span', { text: x.label }), ftsEl('b', { text: String(x.count) }),
        ]));
      });
      const md = S.brain && S.brain.mood;
      if (md && (md.tone || md.label)) {
        emoBox.append(ftsEl('span', { class: 'fts-emo', style: '--c:#ffd166' }, [
          ftsEl('i'), ftsEl('span', { text: `心情 ${md.tone || ''}${md.label ? '（' + md.label + '）' : ''}` }),
        ]));
      }
      if (!labels.length) emoBox.append(ftsEl('span', { class: 'fts-emo more', text: '还没有情绪记录' }));
    }
    function renderSourceLine() {
      const nodes = (S.brain && S.brain.nodes || []).filter((n) => n && !n.gone);
      const kn = nodes.filter((n) => String(n.id).startsWith('kn:')).length;
      const st = (S.brain && S.brain.stats) || {};
      srcLine.replaceChildren(
        ftsEl('span', {}, [ftsEl('b', { text: '亲身经历 ' }), document.createTextNode(String(nodes.length - kn))]),
        ftsEl('span', {}, [ftsEl('b', { text: '听来的事 ' }), document.createTextNode('0')]),
        ftsEl('span', {}, [ftsEl('b', { text: '知识 ' }), document.createTextNode(String(st.knowledgeIndexed ?? kn))]),
        ftsEl('span', { style: 'color:var(--xt-muted)', text: '（实心是亲身经历，空心是听来的事或知识）' }),
      );
    }
    function setLoading(on, text) {
      loading.style.display = on ? 'grid' : 'none';
      if (text) loading.textContent = text;
    }

    // ── 详情卡 ───────────────────────────────────────────
    function hideDetail() {
      S.selection = null;
      S.detailData = null;
      detail.className = 'fts-detail';
      detail.replaceChildren();
      crumbBack.classList.remove('is-on');
      crumb.querySelector('.at').textContent = '记忆星星';
      scene.clearSelection();
    }
    function showCrumb(text) {
      crumb.querySelector('.at').textContent = text || '记忆星星';
      crumbBack.classList.add('is-on');
    }
    function detailHead(color, tag, name, onX) {
      return ftsEl('div', { class: 'fts-detail-h', style: `--c:${color}` }, [
        ftsEl('span', { class: 'dot' }),
        ftsEl('span', { class: 'tag', text: tag }),
        ftsEl('span', { class: 'nm', text: name }),
        ftsEl('button', { class: 'x', text: '×', onclick: onX || (() => void back()) }),
      ]);
    }
    function showNodeDetail(node) {
      const meta = FTS_KIND_META[node.kind] || { name: '星星', color: '#8fa8cf' };
      const deg = scene.degreeOf(node.id);
      const badges = (S.brain && S.brain.memBadges) || {};
      const b = badges[node.label] || null;
      S.selection = { type: 'node', id: node.id, node };
      detail.replaceChildren(detailHead(meta.color, meta.name, node.label, () => void back()));
      detail.append(ftsEl('div', { class: 'meta' }, [
        ftsEl('span', {}, [ftsEl('b', { text: '提及 ' }), document.createTextNode(String(node.mentions || 0))]),
        ftsEl('span', {}, [ftsEl('b', { text: '连线 ' }), document.createTextNode(String(deg))]),
        ftsEl('span', {}, [ftsEl('b', { text: '最近 ' }), document.createTextNode(fmtAt(node.lastSeen))]),
        ftsEl('span', {}, [ftsEl('b', { text: '位置 ' }), document.createTextNode(node.ring === 'core' ? '核心' : node.ring === 'mid' ? '中圈' : '边缘')]),
      ]));
      if (b && b.sample) {
        detail.append(ftsEl('div', { class: 'path' }, [ftsEl('b', { text: '样例出处' }), `：${b.sample.file ?? ''}:${b.sample.line}${b.sample.speaker ? ' · ' + b.sample.speaker : ''}`]));
      }
      detail.append(ftsEl('div', { class: 'acts' }, [
        ftsEl('button', { text: '在记忆导航中查看', onclick: () => navigateToMemory(root,
          node.kind === 'person' || node.kind === 'chat' ? node.kind : 'region',
          node.kind === 'person' || node.kind === 'chat' ? node.label : '',
          node.kind === 'person' || node.kind === 'chat' ? '' : node.label) }),
        ftsEl('button', { text: '回到全景', onclick: () => void back() }),
      ]));
      detail.classList.add('is-on');
      showCrumb(node.label);
      scene.selectNode(node);
      detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    function showEntryDetail(row, d) {
      const c = FTS_REGION_COLOR[row.region] || '#8fa8cf';
      const rgName = FTS_REGION_NAME[row.region] || row.regionName || (d && d.row && d.row.regionName) || '记忆';
      S.selection = { type: 'entry', id: row.id, row, detail: d || null };
      detail.replaceChildren(detailHead(c, rgName, `#${String(row.id || '').slice(-6)}`, () => void back()));
      const text = String((d && d.row && d.row.text) || row.text || '');
      detail.append(ftsEl('div', { class: 'q', text: text }));
      const dv = (d && d.derived) || {};
      const edges = (d && d.edges) || null;
      const edgeN = edges ? Object.values(edges).reduce((a, b) => a + Number(b || 0), 0) : (row.edges ? Number(row.edges) : null);
      const meta = [
        ['类型', rgName],
        ['清晰程度', `${Math.round((Number(dv.decay ?? row.decay) || 0) * 100)}%`],
        ['情绪强度', `${Math.abs(Number(row.valence) || 0).toFixed(2)}`],
        ['想起', `${Number(row.recallCount) || 0} 次`],
      ];
      if (row.person) meta.push(['谁说的', String(row.person)]);
      detail.append(ftsEl('div', { class: 'meta' }, meta.map(([k, v]) => ftsEl('span', {}, [ftsEl('b', { text: k + ' ' }), document.createTextNode(v)]))));
      if (edgeN !== null) detail.append(ftsEl('div', { class: 'meta' }, [ftsEl('span', {}, [ftsEl('b', { text: '连接 ' }), document.createTextNode(`${edgeN} 条`)])]));
      const file = (d && d.row && d.row.file) || row.file || '';
      const line = (d && d.row && d.row.line) || row.line || 0;
      if (file) detail.append(ftsEl('div', { class: 'path' }, [ftsEl('b', { text: '指向原话' }), `：${file}:${line}`]));
      detail.append(ftsEl('div', { class: 'acts' }, [
        ftsEl('button', { text: '查看和管理记忆', onclick: () => void inspector.open(row.id) }),
        ftsEl('button', { text: '在记忆导航中查看', onclick: () => navigateToMemory(root, 'region', row.region, text) }),
        ftsEl('button', { text: '回到全景', onclick: () => void back() }),
        row.chat ? ftsEl('button', { text: '查看这段聊天', onclick: () => void focusChat(row.chat) }) : null,
      ].filter(Boolean)));
      detail.classList.add('is-on');
      showCrumb(`记忆 · ${rgName}`);
      detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    // ── 选星 ─────────────────────────────────────────────
    async function selectNode(node) {
      if (S.disposed) return;
      showNodeDetail(node);
    }
    async function selectEntry(id, dust, row) {
      if (!id) return;
      const d0 = scene.findDust(id);
      const base = row || (d0 && d0.row) || { id, text: '', region: '', regionName: '', t: '' };
      showEntryDetail(base, null);
      scene.selectDust(id);
      try {
        const d = await ctx.invoke('entry', [id]);
        if (S.disposed) return;
        if (S.selection && S.selection.type === 'entry' && S.selection.id === id) {
          S.detailData = d;
          showEntryDetail((d && d.row) || base, d);
        }
      } catch { /* 详情拿不到就只显示已有的一行 */ }
    }
    async function selectCoreMemory() {
      // 点中心光团 = 看最近的一条记忆（星海细尘按时间倒序，取第一颗）
      const dust = scene.dust().find((d) => d && d.row) || null;
      if (!dust) return;
      await selectEntry(dust.entryId, dust, dust.row);
      scene.selectDust(dust.entryId);
    }
    function focusChat(chat) {
      const mini = scene.starByChat(chat);
      if (!mini) return;
      const full = ((S.brain && S.brain.nodes) || []).find((x) => x.id === mini.id) || mini;
      void selectNode(full);
    }
    function back() {
      if (!S.selection) return;
      // 记忆 → 它所属的分区（如果正在按分区看）→ 全景
      if (S.selection.type === 'entry' && S.listRegion) {
        const it = regionItems().find((x) => x.key === S.listRegion);
        if (it) { showRegionDetail(it); scene.selectRegion(S.listRegion); return; }
      }
      hideDetail();
      scene.overview();
    }
    crumbBack.onclick = () => void back();

    async function pickRegion(key) {
      S.listRegion = key || '';
      if (key) {
        const it = regionItems().find((x) => x.key === key);
        showRegionDetail(it || { key, name: key, count: 0 });
        scene.selectRegion(key);
      } else {
        hideDetail();
        scene.selectRegion('');
        scene.overview();
      }
      renderRegions();
    }
    function showRegionDetail(it) {
      const c = FTS_REGION_COLOR[it.key] || '#8fa8cf';
      S.selection = { type: 'region', key: it.key };
      detail.replaceChildren(detailHead(c, '分区', it.name || it.key, () => void back()));
      detail.append(ftsEl('div', { class: 'q', text: `${it.name || it.key} · ${it.count} 条记忆` }));
      detail.append(ftsEl('div', { class: 'meta' }, [ftsEl('span', { text: '星海里其他分区会变暗；要看这个分区的完整列表，去「记忆导航」页签。' })]));
      detail.append(ftsEl('div', { class: 'acts' }, [ftsEl('button', {
        text: '在记忆导航中查看', onclick: () => navigateToMemory(root, 'region', it.key),
      })]));
      detail.classList.add('is-on');
      showCrumb(it.name || it.key);
      detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    // ── 数据 ─────────────────────────────────────────────
    async function loadBrain(force = false, seq = S.dustSeq) {
      const args = { reawakenDays: 200, force, ...(S.asOf ? { asOf: S.asOf } : {}) };
      const d = await ctx.invoke('brain', [args]);
      if (S.disposed || seq !== S.dustSeq) return;
      S.brain = d || null;
      const nodes = ((d && d.nodes) || []).filter((n) => n && !n.gone);
      const edges = ((d && d.edges) || []).filter((e) => e && e.source !== e.target);
      scene.setGraph(nodes, edges);
      if (Array.isArray(d?.dust)) scene.addDust(d.dust);
      updateSearch();
      setDataAt();
      renderCards();
      renderEmotions();
      renderSourceLine();
      renderRegions();
      scene.setRegionCounts(regionItems());
    }
    async function loadNav(seq = S.dustSeq) {
      const d = await ctx.invoke('nav', []);
      if (S.disposed || seq !== S.dustSeq) return;
      S.nav = d || null;
      S.total = Number(d && d.total) || 0;
      S.alive = Number(d && d.alive) || 0;
      S.merged = Number(d && d.merged) || 0;
      S.hidden = Number(d && d.hidden) || 0;
      renderRegions();
      renderCards();
      scene.setRegionCounts(regionItems());
    }
    async function loadDust(seq = S.dustSeq) {
      if (Array.isArray(S.brain?.dust)) return;
      // 细尘：一条条记忆。最多取 600 条，分页取，边取边往星海上撒。
      const page = 100;
      const max = 600;
      let offset = 0;
      while (offset < max && !S.disposed) {
        if (seq !== S.dustSeq) return;
        try {
          const q = { sort: 'time', offset, limit: page };
          const d = await ctx.invoke('entries', [q]);
          const rows = (d && d.rows) || [];
          if (!rows.length) break;
          if (S.disposed || seq !== S.dustSeq) return;
          scene.addDust(rows);
          updateSearch();
          S.dustTotal += rows.length;
          offset += rows.length;
          if (rows.length < page) break;
        } catch { break; }
        await new Promise((r) => setTimeout(r, 60));
      }
    }
    async function loadAll(reason) {
      if (S.disposed) return;
      S.dustTotal = 0;
      S.dustSeq += 1;
      const seq = S.dustSeq;
      S.dustLoading = true;
      empty.hidden = true;
      setLoading(true, reason === 'time' ? '正在预览那时的星图…' : '正在整理星图…');
      try {
        await Promise.all([loadNav(seq), loadBrain(reason === 'manual' || reason === 'governance', seq)]);
        if (S.disposed || seq !== S.dustSeq) return;
        setLoading(false);
        void loadDust(seq).finally(() => {
          if (seq !== S.dustSeq || S.disposed) return;
          S.dustLoading = false; updateSearch();
        });
      } catch (e) {
        if (S.disposed || seq !== S.dustSeq) return;
        setLoading(true, '星图暂时打不开：' + ((e && e.message) || e));
      }
    }
    async function pickTime(offset, btn) {
      for (const x of timeBtns) x.b.classList.toggle('is-on', x.offset === offset);
      const d = new Date();
      d.setDate(d.getDate() + offset);
      const p2 = (n) => String(n).padStart(2, '0');
      S.asOf = offset === 0 ? '' : `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
      S.listRegion = '';
      renderRegions();
      S.selection = null;
      detail.className = 'fts-detail';
      detail.replaceChildren();
      crumbBack.classList.remove('is-on');
      crumb.querySelector('.at').textContent = '记忆星星';
      scene.clearSelection();
      await loadAll('time');
    }
    btnRefresh.onclick = () => {
      S.selection = null;
      hideDetail();
      void loadAll('manual');
    };
    btnRotate.onclick = () => {
      const on = scene.toggleAuto();
      btnRotate.textContent = `自转：${on ? '开' : '关'}`;
      btnRotate.classList.toggle('is-on', on);
    };
    btnReset.onclick = () => {
      scene.overview();
      btnRotate.textContent = `自转：${scene.autoOn() ? '开' : '关'}`;
      btnRotate.classList.toggle('is-on', scene.autoOn());
    };
    const LABEL_MODES = [{ k: 'near', t: '标注：近处' }, { k: 'all', t: '标注：全部' }, { k: 'off', t: '标注：关闭' }];
    const syncLabels = () => {
      btnLabels.textContent = LABEL_MODES.find((mode) => mode.k === scene.labelMode()).t;
      btnLabels.classList.toggle('is-on', scene.labelMode() !== 'off');
    };
    btnLabels.onclick = () => {
      const i = LABEL_MODES.findIndex((x) => x.k === scene.labelMode());
      const nx = LABEL_MODES[(i + 1) % LABEL_MODES.length];
      scene.setLabelMode(nx.k);
      syncLabels();
    };
    btnLayout.textContent = scene.layoutMode() === 'ring' ? '布局：星环' : '布局：星团';
    btnLayout.classList.toggle('is-on', scene.layoutMode() === 'ring');
    btnRotate.textContent = `自转：${scene.autoOn() ? '开' : '关'}`;
    btnRotate.classList.toggle('is-on', scene.autoOn());
    syncLabels();
    stage.addEventListener('keydown', (e) => { if (e.key === 'Escape') void back(); });
    root.tabIndex = -1;
    const onEsc = (e) => {
      if (e.key !== 'Escape') return;
      if (!document.contains(root)) return;
      const tag = String(e.target && e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      void back();
    };
    document.addEventListener('keydown', onEsc);

    // ── 状态条（沿用旧面板的 activity 轮询）────────────────
    let actTimer = 0;
    const stEl = status.querySelector('.st');
    const smEl = status.querySelector('.sm');
    const actText = (a) => {
      if (!a || !a.kind) return '安静待机';
      if (a.kind === 'read') return '她在看' + (a.where || '消息') + (a.text ? '：' + a.text : '');
      if (a.kind === 'send') return '她正在回话…';
      if (a.kind === 'image') return '她在看图…';
      if (a.kind === 'retry') return '网有点慢，她在重试…';
      if (a.kind === 'recall') return '她刚想起一条记忆' + (a.text ? '：' + a.text : '');
      if (a.kind === 'record') return '她刚记下' + (a.where ? ' ' + a.where : '') + (a.text ? '：' + a.text : '');
      return '安静待机';
    };
    async function pollActivity() {
      if (S.disposed) return;
      try {
        const a = await ctx.invoke('activity', []);
        if (S.disposed) return;
        S.activity = a || null;
        stEl.textContent = actText(a);
        const m = (a && a.mem) || {};
        const rl = Array.isArray(a && a.latest) ? a.latest : [];
        smEl.textContent = `记忆 ${m.total ?? S.alive} 条 · 今日 +${m.today ?? 0}${rl.length ? ` · 刚想起 ${rl.length} 条` : ''}`;
      } catch { /* 静默 */ }
      if (!S.disposed) actTimer = setTimeout(pollActivity, 2500);
    }

    // ── 起来 ─────────────────────────────────────────────
    await loadAll('initial');
    actTimer = setTimeout(pollActivity, 900);

    return {
      dispose() {
        S.disposed = true;
        disposeTheme();
        clearTimeout(S.searchTimer);
        inspector.dispose();
        clearFeedback(root);
        if (actTimer) clearTimeout(actTimer);
        actTimer = 0;
        document.removeEventListener('keydown', onEsc);
        songDrawer.dispose();
        scene.dispose();
        if (root.parentElement) root.remove();
      },
    };
  },
};

/* ── 3D 星海 ─────────────────────────────────────────────── */
const TAU = Math.PI * 2;

function createStarHighlight(D, relationKeys, { clearSelection, savePrefs, wake }) {
  function dustVisible(d) {
    return !D.sliceDays || !d.time || d.time >= Date.now() - D.sliceDays * 86400000;
  }
  function dustCovered(d) {
    return D.fadeCovered && (d.row.state === 'superseded' || d.row.expired === true);
  }
  function setHover(star = null, dust = null) {
    if (D.hover === star && D.hoverDust === dust) return;
    D.hover = star; D.hoverDust = dust;
    D.related.clear();
    const seeds = new Set();
    if (dust) {
      seeds.add(dust.entryId);
      for (const key of relationKeys(dust.row)) {
        for (const id of D.relationRows.get(key) || []) seeds.add(id);
      }
    } else if (star) {
      for (const d of D.dust) {
        if (d.hostId === star.id || (star.kind === 'person' && d.row.person
          && [star.id, star.label, star.uid].includes(d.row.person))) seeds.add(d.entryId);
      }
    }
    const pending = [...seeds];
    for (let index = 0; index < pending.length; index += 1) {
      const id = pending[index];
      for (const next of D.relations.get(id) || []) {
        if (!seeds.has(next)) { seeds.add(next); pending.push(next); }
      }
    }
    for (const id of seeds) {
      const related = D.dustById.get(id);
      if (related && dustVisible(related)) D.related.add(id);
    }
  }
  function setSearch(query) {
    D.searchQuery = query;
    D.search = matchStarSearch(D.stars, D.dust.filter(dustVisible), query);
    return D.search;
  }
  function setSlice(days, fade = D.fadeCovered) {
    if ([0, 30, 7].includes(days)) D.sliceDays = days;
    D.fadeCovered = Boolean(fade);
    setHover();
    for (const d of D.dust) if (!dustVisible(d)) d.p = null;
    if (D.selDust && !dustVisible(D.selDust)) clearSelection();
    setSearch(D.searchQuery);
    savePrefs();
    wake();
  }
  function slice() {
    return { days: D.sliceDays, fade: D.fadeCovered, total: D.dust.length,
      visible: D.dust.filter(dustVisible).length, unknown: D.dust.filter((d) => !d.time).length };
  }
  return { dustVisible, dustCovered, setHover, setSearch, setSlice, slice };
}

function createStarLayout(D, rand, { buildRegionEls, savePrefs }) {
  // 星团核心的星尘：纯装饰（不冒充记忆条数），只为让中心像视频里那样"密"
  const coreRng = ftsRng(0xc0ffee);
  D.coreDust = [];
  for (let i = 0; i < 900; i += 1) {
    const a = coreRng() * TAU;
    const rad = Math.pow(coreRng(), 2.0) * 0.95 + 0.02;
    D.coreDust.push({
      x: Math.cos(a) * rad,
      z: Math.sin(a) * rad * 0.92,
      y: (coreRng() - 0.5) * (0.05 + 0.32 * rad),
      r: 0.35 + coreRng() * 1.1,
      a: 0.10 + coreRng() * 0.32,
      ph: coreRng() * TAU,
      c: coreRng() < 0.76 ? '#e9f3ff' : ['#ffd8a8', '#a9d4ff', '#ffc0d8', '#b9ffe9'][Math.floor(coreRng() * 4)],
    });
  }
  // 旋臂上的浮尘：也是装饰，把星团"填满"（视频里那种细碎的星沙）
  const armRng = ftsRng(0xbeef);
  D.armDust = [];
  for (let i = 0; i < 780; i += 1) {
    const arm = (i % 2) * Math.PI + 0.42;
    const t = 0.18 + armRng() * 1.12;
    const ang = arm + t * 2.7 + (armRng() - 0.5) * 0.55;
    const rad = t * (0.88 + armRng() * 0.22);
    D.armDust.push({
      x: Math.cos(ang) * rad * 1.18,
      z: Math.sin(ang) * rad,
      y: (armRng() - 0.5) * (0.06 + 0.30 * t),
      r: 0.3 + armRng() * 0.95,
      a: 0.05 + armRng() * 0.17,
      ph: armRng() * TAU,
      c: armRng() < 0.72 ? '#dfeaff' : ['#ffd2a6', '#9fc8ff', '#ffb8cc'][Math.floor(armRng() * 3)],
    });
  }
  // 星环模式的中心星尘：整团缩小到内环以内（环在外面，核心只当"核"）
  D.coreDustRing = D.coreDust.map((d) => ({ ...d, x: d.x * 0.62, y: d.y * 0.62, z: d.z * 0.62 }));

  // ── 布局：两条旋臂的星系（位置稳定、像视频里的旋涡）──────
  function ringR(ring) { return ring === 'core' ? 0.26 : ring === 'mid' ? 0.62 : 1.0; }

  // ── 星环（0.8.7，2026-11-01）────────────────────────────
  // 主人原话：「把杂乱的星做成星环一样，一个个星环套住，关系是一个，事实是一个」。
  // 做法：记忆细尘不再围着会话星乱撒，按 region 落到各自的同心环上；星（会话/人/情绪/语义）
  // 缩进中心当"核"。每个分区一条环，环数 = 有记忆的分区数。
  const RING_BASE = 0.98;   // 最内环半径
  const RING_STEP = 0.17;   // 相邻两环的间距
  const RING_GOLD = 2.399963229728653; // 黄金角：任意条数都撒得匀，新增点不挪旧点
  function ringInfo() {
    const defs = (D.regionDefs || []).filter((x) => Number(x.count) > 0);
    defs.sort((a, b) => FTS_REGION_ORDER.indexOf(a.key) - FTS_REGION_ORDER.indexOf(b.key));
    const map = new Map();
    defs.forEach((it, i) => {
      map.set(it.key, { R: RING_BASE + i * RING_STEP, i, color: FTS_REGION_COLOR[it.key] || '#8fa8cf' });
    });
    return map;
  }
  function outerRing() {
    let m = 0;
    for (const v of D.ringMap.values()) m = Math.max(m, v.R);
    return m || 1.2;
  }
  function ringOverviewDist() { return 3.35 + outerRing() * 1.05; }
  function updateRings() { D.ringMap = ringInfo(); }

  function layout() {
    const stars = D.stars;
    const N = stars.length;
    if (!N) return;
    const r = ftsRng(0x9e3779b9);
    for (const s of stars) {
      const h = (ftsHash(s.id) % 100000) / 100000;
      const base = ringR(s.ring);
      const arm = (h < 0.5 ? 0 : Math.PI) + 0.42;
      const t = base * (0.76 + 0.5 * r());
      const ang = arm + t * 3.05 + (r() - 0.5) * 0.42;
      s.x = Math.cos(ang) * t * 1.34;
      s.z = Math.sin(ang) * t * 1.16;
      s.y = (r() - 0.5) * (0.07 + 0.24 * base);
    }
    // 轻微散开：只做斥力，不拉弹簧，旋臂不会被揉成球
    for (let it = 0; it < 34; it += 1) {
      const cool = 1 - it / 34;
      for (let i = 0; i < N; i += 1) {
        const a = stars[i];
        for (let j = i + 1; j < N; j += 1) {
          const b = stars[j];
          let dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
          let d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 1e-5) { dx = (r() - 0.5) * 0.02; dy = 0.01; dz = (r() - 0.5) * 0.02; d2 = 1e-3; }
          const f = Math.min(0.03, 0.0055 / d2) * cool;
          const d = Math.sqrt(d2);
          a.x += (dx / d) * f; a.y += (dy / d) * f; a.z += (dz / d) * f;
          b.x -= (dx / d) * f; b.y -= (dy / d) * f; b.z -= (dz / d) * f;
        }
      }
    }
    // 归一化：星团模式 ~1.3；星环模式把星收进中心当核心（环在外面）
    let maxR = 0.001;
    for (const s of stars) maxR = Math.max(maxR, Math.hypot(s.x, s.y, s.z));
    const k = (D.layoutMode === 'ring' ? 0.72 : 1.3) / maxR;
    for (const s of stars) {
      s.x *= k; s.y *= k; s.z *= k;
      s.r = (s.kind === 'chat' ? 1.55 : s.kind === 'person' ? 1.15 : s.kind === 'emotion' ? 1.0 : 0.85)
        * (0.72 + 0.45 * Math.min(2.2, Math.log2(1 + (s.mentions || 1)) * 0.55));
      s.color = mixHex((FTS_KIND_META[s.kind] || { color: '#a9c7ff' }).color, '#ffffff', 0.20);
      s.ph = rand() * TAU;
      s.sp = 0.5 + rand() * 0.9;
    }
    // 分区标签：围着星团摆一圈（星环模式下挂在各自的环上）
    updateRings();
    const defs = (D.regionDefs || []).filter((x) => Number(x.count) > 0);
    defs.sort((a, b) => FTS_REGION_ORDER.indexOf(a.key) - FTS_REGION_ORDER.indexOf(b.key));
    D.regionSprites = defs.map((it, i) => {
      const ring = D.ringMap.get(it.key);
      const ang = ring ? -Math.PI / 2 + i * 0.22 : -Math.PI * 0.82 + (i / Math.max(1, defs.length)) * TAU * 0.96;
      const rad = ring ? ring.R : 1.55 + (i % 2) * 0.14;
      return {
        key: it.key, name: FTS_REGION_NAME[it.key] || it.regionName || it.name, count: Number(it.count) || 0,
        color: FTS_REGION_COLOR[it.key] || '#8fa8cf',
        x: Math.cos(ang) * rad, y: 0.06, z: Math.sin(ang) * rad,
        el: null, sx: 0, sy: 0, vis: false,
      };
    });
    buildRegionEls();
    // 星环模式：开局就把镜头拉到能看全最外环的位置
    if (D.layoutMode === 'ring' && !D.sel && !D.selDust && D.cam.focus < 0.2) {
      D.cam.gpitch = -0.72;
      D.cam.gdist = Math.max(D.cam.gdist, ringOverviewDist());
    }
  }

  function positionDust(row, host, rand) {
    // 星团模式的位置：挂到宿主星旁边就存「相对宿主的偏移」，宿主缩放/移动时不会走散；
    // 找不到宿主就存一个以圆心为原点的壳层坐标。
    let off = null, shell = null;
    if (host) {
      const rad = 0.09 + rand() * 0.22;
      const th = rand() * TAU, ph = Math.acos(1 - 2 * rand());
      off = {
        x: Math.cos(th) * Math.sin(ph) * rad,
        y: Math.cos(ph) * rad * 0.8,
        z: Math.sin(th) * Math.sin(ph) * rad,
      };
    } else {
      const th = rand() * TAU, ph = Math.acos(1 - 2 * rand());
      const rad = 0.55 + rand() * 0.65;
      shell = {
        x: Math.cos(th) * Math.sin(ph) * rad,
        y: Math.cos(ph) * rad * 0.7,
        z: Math.sin(th) * Math.sin(ph) * rad,
      };
    }
    const cx = host ? host.x + off.x : shell.x;
    const cy = host ? host.y + off.y : shell.y;
    const cz = host ? host.z + off.z : shell.z;
    const key = String(row.region || 'unknown');
    const ring = D.ringMap.get(key);
    const kk = (D.ringK[key] = (D.ringK[key] || 0) + 1);
    const h1 = (ftsHash(row.id) % 1000) / 1000;
    const h2 = (ftsHash(key + '#' + row.id) % 1000) / 1000;
    const ang = kk * RING_GOLD + (ring ? ring.i * 0.61 : 5.7);
    const jitR = (h1 - 0.5) * 0.055;
    const jitY = (h2 - 0.5) * 0.07;
    const R0 = ring ? ring.R : outerRing() + RING_STEP;
    const useRing = D.layoutMode === 'ring';
    return {
      x: useRing ? Math.cos(ang) * (R0 + jitR) : cx,
      y: useRing ? jitY : cy,
      z: useRing ? Math.sin(ang) * (R0 + jitR) * 0.96 : cz,
      hostId: host ? host.id : '', off, shell, ang, jitR, jitY, ringKey: key,
    };
  }

  /** 切布局 / 分区变化后，把已有的细尘重新摆一遍（不新增、不丢）。 */
  function layoutDust() {
    for (const d of D.dust) {
      if (D.layoutMode === 'ring') {
        const ring = D.ringMap.get(String(d.ringKey || d.region || 'unknown'));
        const R = (ring ? ring.R : outerRing() + RING_STEP) + (d.jitR || 0);
        const ang = Number(d.ang) || 0;
        d.x = Math.cos(ang) * R;
        d.y = d.jitY || 0;
        d.z = Math.sin(ang) * R * 0.96;
      } else {
        const host = d.hostId ? D.byId.get(d.hostId) : null;
        if (host && d.off) {
          d.x = host.x + d.off.x; d.y = host.y + d.off.y; d.z = host.z + d.off.z;
        } else if (d.shell) {
          d.x = d.shell.x; d.y = d.shell.y; d.z = d.shell.z;
        }
      }
    }
  }
  function toggleLayout() {
    D.layoutMode = D.layoutMode === 'ring' ? 'cloud' : 'ring';
    savePrefs();
    layout();
    layoutDust();
    if (D.layoutMode === 'ring') { D.cam.gpitch = -0.72; D.cam.gdist = ringOverviewDist(); }
    else { D.cam.gpitch = -0.56; D.cam.gdist = 2.70; }
    return D.layoutMode;
  }
  return { layout, layoutDust, positionDust, ringOverviewDist, toggleLayout, updateRings };
}

function createStarRenderer(D, canvas, layerEl, tipEl, cb, rand, { dustVisible, dustCovered }) {
  const c2d = canvas.getContext('2d', { alpha: false });
  let hoverAt = null;

  function starSprite(color) {
    if (D.glows.has(color)) return D.glows.get(color);
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    rg.addColorStop(0, hexA(color, 1));
    rg.addColorStop(0.12, hexA(color, 0.85));
    rg.addColorStop(0.35, hexA(color, 0.32));
    rg.addColorStop(0.62, hexA(color, 0.08));
    rg.addColorStop(1, hexA(color, 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, 128, 128);
    D.glows.set(color, cv);
    return cv;
  }
  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // ── 尺寸 ──────────────────────────────────────────────
  function resize() {
    if (D.disposed) return;
    const parent = canvas.parentElement;
    const w = Math.max(0, Math.round(parent.clientWidth));
    const h = Math.max(0, Math.round(parent.clientHeight));
    const dpr = Math.min(1.6, window.devicePixelRatio || 1);
    D.W = w; D.H = h; D.dpr = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    D.bgSpecks = [];
    for (let i = 0; i < 260; i += 1) {
      D.bgSpecks.push({ x: rand() * w, y: rand() * h, r: 0.3 + rand() * 1.1, a: 0.10 + rand() * 0.45, ph: rand() * TAU, sp: 0.3 + rand() * 1.2 });
    }
    wake();
  }

  // ── 分区标签 DOM ──────────────────────────────────────
  function buildRegionEls() {
    for (const el of layerEl.querySelectorAll('.fts-region')) el.remove();
    for (const sp of D.regionSprites) {
      const el = ftsEl('div', {
        class: 'fts-region', style: `--c:${sp.color}`, title: `${sp.name}：${sp.count} 条`,
        onclick: (ev) => { ev.stopPropagation(); cb.onPickRegion(sp); },
      }, [
        ftsEl('i'),
        ftsEl('span', { text: sp.name }),
        ftsEl('b', { text: `· ${sp.count}` }),
      ]);
      layerEl.append(el);
      sp.el = el;
    }
  }
  function updateRegionCounts() {
    for (const sp of D.regionSprites) {
      const it = D.regionDefs.find((x) => x.key === sp.key);
      if (!it) continue;
      sp.count = it.count;
      if (sp.el) {
        const count = sp.el.querySelector('b');
        if (count) count.textContent = `· ${it.count}`;
        sp.el.title = `${sp.name}：${it.count} 条`;
      }
    }
  }

  // ── 相机 ──────────────────────────────────────────────
  function project(p) {
    const cam = D.cam;
    let x = p.x - cam.tx, y = p.y - cam.ty, z = p.z - cam.tz;
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    let x1 = x * cy - z * sy;
    let z1 = x * sy + z * cy;
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    let y1 = y * cp - z1 * sp;
    let z2 = y * sp + z1 * cp;
    const depth = z2 + cam.dist;
    if (depth < 0.12) return null;
    const focal = Math.min(D.W, D.H) * 1.22;
    const sc = focal / depth;
    return {
      x: D.W / 2 + x1 * sc,
      y: D.H / 2 - y1 * sc,
      z: depth,
      s: sc,
      a: ftsClamp(1.25 - depth / 8, 0.06, 1),
    };
  }

  // ── 每帧 ──────────────────────────────────────────────
  function wake() {
    if (D.disposed || document.hidden || D.W <= 0 || D.H <= 0 || canvas.offsetParent === null || D.raf) return;
    D.last = 0;
    D.raf = requestAnimationFrame(frame);
  }
  function onVisibilityChange() {
    if (document.hidden) {
      if (D.raf) cancelAnimationFrame(D.raf);
      D.raf = 0;
      D.last = 0;
    } else {
      resize();
    }
  }
  function frame(ts) {
    D.raf = 0;
    if (D.disposed) return;
    if (document.hidden || D.W <= 0 || D.H <= 0 || canvas.offsetParent === null) {
      D.last = 0;
      return;
    }
    D.raf = requestAnimationFrame(frame);
    const now = ts || performance.now();
    const dt = D.last ? Math.min(0.05, (now - D.last) / 1000) : 0.016;
    D.last = now;
    D.t += dt;
    const cam = D.cam;
    // 相机缓动
    if (!D.pointer.down) {
      if (cam.auto && !D.sel && D.dragPause <= 0) cam.gyaw += dt * 0.055;
      cam.yaw += (cam.gyaw - cam.yaw) * Math.min(1, dt * 3.2);
      cam.pitch += (cam.gpitch - cam.pitch) * Math.min(1, dt * 3.2);
    }
    cam.dist += (cam.gdist - cam.dist) * Math.min(1, dt * 2.6);
    cam.tx += (cam.gtx - cam.tx) * Math.min(1, dt * 2.4);
    cam.ty += (cam.gty - cam.ty) * Math.min(1, dt * 2.4);
    cam.tz += (cam.gtz - cam.tz) * Math.min(1, dt * 2.4);
    cam.focus += (cam.gfocus - cam.focus) * Math.min(1, dt * 2.8);
    D.dragPause = Math.max(0, D.dragPause - dt);
    draw();
  }

  function draw() {
    const W = D.W, H = D.H, t = D.t;
    c2d.setTransform(D.dpr, 0, 0, D.dpr, 0, 0);
    c2d.globalCompositeOperation = 'source-over';
    // 深空底
    const bg = c2d.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#04050a');
    bg.addColorStop(0.55, '#05070f');
    bg.addColorStop(1, '#04060b');
    c2d.fillStyle = bg;
    c2d.fillRect(0, 0, W, H);
    // 紫色星云
    c2d.globalCompositeOperation = 'lighter';
    nebula(W * (0.24 + 0.05 * Math.sin(t * 0.05)), H * 0.20, Math.max(W, H) * 0.62, 'rgba(72,40,120,0.26)');
    nebula(W * (0.74 + 0.04 * Math.cos(t * 0.04)), H * 0.80, Math.max(W, H) * 0.55, 'rgba(30,60,120,0.18)');
    // 背景微星
    c2d.globalCompositeOperation = 'lighter';
    for (const s of D.bgSpecks) {
      const tw = 0.55 + 0.45 * Math.sin(t * s.sp + s.ph);
      c2d.globalAlpha = s.a * tw;
      c2d.fillStyle = '#cfe0ff';
      c2d.beginPath();
      c2d.arc(s.x, s.y, s.r, 0, TAU);
      c2d.fill();
    }
    c2d.globalAlpha = 1;

    // 计算投影
    const proj = new Map();
    for (const s of D.stars) proj.set(s, project(s));
    for (const d of D.dust) d.p = dustVisible(d) ? project(d) : null;
    D.proj = proj;
    if (D.pointer.inside && !D.pointer.down) hoverAt?.(D.pointer.lx, D.pointer.ly);

    // 连线（先画，压在星下面）
    c2d.globalCompositeOperation = 'lighter';
    const sel = D.sel;
    for (const e of D.edges) {
      const a = e.a, b = e.b;
      const pa = proj.get(a), pb = proj.get(b);
      if (!pa || !pb) continue;
      if ((pa.x < -80 && pb.x < -80) || (pa.x > W + 80 && pb.x > W + 80)) continue;
      const hot = sel && (sel === a || sel === b);
      const alpha = hot ? 0.55 : ftsClamp(0.16 * Math.min(pa.a, pb.a) + 0.05, 0.03, 0.3);
      const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
      const dx = pb.x - pa.x, dy = pb.y - pa.y;
      const len = Math.hypot(dx, dy) || 1;
      const bow = (e.bow || 0) * Math.min(1.4, len / 220) * 210;
      const cx = mx + (-dy / len) * bow;
      const cy = my + (dx / len) * bow;
      if (e.c1 === e.c2) {
        c2d.strokeStyle = hexA(e.c1, alpha);
      } else {
        const grad = c2d.createLinearGradient(pa.x, pa.y, pb.x, pb.y);
        grad.addColorStop(0, hexA(e.c1 || '#8ab6ff', alpha));
        grad.addColorStop(0.5, hexA(e.c2 || '#8ab6ff', alpha * 0.85));
        grad.addColorStop(1, hexA(e.c1 || '#8ab6ff', alpha * 0.4));
        c2d.strokeStyle = grad;
      }
      c2d.lineWidth = hot ? 1.5 : 0.8;
      c2d.beginPath();
      c2d.moveTo(pa.x, pa.y);
      c2d.quadraticCurveTo(cx, cy, pb.x, pb.y);
      c2d.stroke();
    }

    // 星环导引线（0.8.7）：每个分区一条淡淡的椭圆，让「环」看得出来；选中分区时点亮它
    if (D.layoutMode === 'ring' && D.ringMap.size) {
      c2d.globalCompositeOperation = 'lighter';
      for (const [key, ring] of D.ringMap) {
        const on = D.selRegion === key;
        const alpha = D.selRegion ? (on ? 0.34 : 0.05) : 0.16;
        c2d.strokeStyle = hexA(ring.color, alpha);
        c2d.lineWidth = on ? 1.5 : 0.8;
        c2d.beginPath();
        let started = false;
        for (let i = 0; i <= 96; i += 1) {
          const a = (i / 96) * TAU;
          const p = project({ x: Math.cos(a) * ring.R, y: 0, z: Math.sin(a) * ring.R * 0.96 });
          if (!p) { started = false; continue; }
          if (!started) { c2d.moveTo(p.x, p.y); started = true; } else c2d.lineTo(p.x, p.y);
        }
        c2d.stroke();
      }
    }

    // 核心星尘（装饰）
    c2d.globalCompositeOperation = 'lighter';
    const coreDust = D.layoutMode === 'ring' ? D.coreDustRing : D.coreDust;
    for (const d of coreDust) {
      const p = project(d);
      if (!p) continue;
      const tw = 0.6 + 0.4 * Math.sin(t * 0.7 + d.ph);
      c2d.globalAlpha = d.a * p.a * tw;
      c2d.fillStyle = d.c;
      c2d.beginPath();
      c2d.arc(p.x, p.y, Math.max(0.4, d.r * p.s * 0.0035), 0, TAU);
      c2d.fill();
    }
    for (const d of D.armDust) {
      if (D.layoutMode === 'ring') break; // 星环模式不要旋臂浮尘，否则又乱了
      const p = project(d);
      if (!p) continue;
      const tw = 0.55 + 0.45 * Math.sin(t * 0.55 + d.ph);
      c2d.globalAlpha = d.a * p.a * tw;
      c2d.fillStyle = d.c;
      c2d.beginPath();
      c2d.arc(p.x, p.y, Math.max(0.35, d.r * p.s * 0.003), 0, TAU);
      c2d.fill();
    }
    c2d.globalAlpha = 1;

    // 细尘（记忆）—— 先远后近
    const hoverOrigin = D.hover ? proj.get(D.hover) : D.hoverDust?.p;
    if (hoverOrigin) {
      c2d.lineWidth = 0.7;
      for (const id of D.related) {
        const d = D.dustById.get(id);
        if (!d?.p || d === D.hoverDust) continue;
        c2d.strokeStyle = hexA(d.color, (dustCovered(d) ? 0.05 : 0.16) * Math.min(hoverOrigin.a, d.p.a));
        c2d.beginPath();
        c2d.moveTo(hoverOrigin.x, hoverOrigin.y);
        c2d.lineTo(d.p.x, d.p.y);
        c2d.stroke();
      }
    }
    const dustSorted = D.dust.slice().sort((a, b) => (b.p ? b.p.z : 0) - (a.p ? a.p.z : 0));
    for (const d of dustSorted) {
      const p = d.p;
      if (!p) continue;
      if (p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > H + 20) continue;
      const tw = 0.75 + 0.25 * Math.sin(t * 0.9 + d.ph);
      const dim = D.selRegion && d.region !== D.selRegion;
      const match = D.search.active && D.search.dust.has(d.entryId);
      const related = D.related.has(d.entryId);
      const covered = dustCovered(d);
      const searchFade = D.search.active ? (match || related ? 1.8 : 0.12) : related ? 1.8 : 1;
      c2d.globalAlpha = ftsClamp(ftsClamp(d.alpha * p.a * tw * (dim && !match && !related ? 0.22 : D.selRegion ? 1.6 : 1), 0.03, 0.95) * searchFade, 0, 1) * (covered ? 0.22 : 1);
      c2d.fillStyle = related ? '#bff8ff' : match ? '#ffe6a6' : d.color;
      const r = ftsClamp(d.r * p.s * 0.005, 0.5, 3.0) * (match || related ? 2 : 1) * (covered ? 0.65 : 1);
      c2d.beginPath();
      c2d.arc(p.x, p.y, r, 0, TAU);
      c2d.fill();
      if (related) {
        c2d.strokeStyle = '#bff8ff';
        c2d.lineWidth = 0.8;
        c2d.beginPath();
        c2d.arc(p.x, p.y, r + 2, 0, TAU);
        c2d.stroke();
      }
    }
    c2d.globalAlpha = 1;

    // 星（远→近）
    const starsSorted = D.stars.slice().sort((a, b) => {
      const pa = proj.get(a), pb = proj.get(b);
      return (pb ? pb.z : 0) - (pa ? pa.z : 0);
    });
    for (const s of starsSorted) {
      const p = proj.get(s);
      if (!p) continue;
      if (p.x < -90 || p.x > W + 90 || p.y < -90 || p.y > H + 90) continue;
      const tw = 0.82 + 0.18 * Math.sin(t * s.sp + s.ph);
      const isSel = sel === s;
      const isHover = D.hover === s;
      const match = D.search.active && D.search.stars.has(s.id);
      const searchFade = D.search.active && !match ? 0.12 : 1;
      const scale = p.s;
      const base = s.r * scale * 0.0105 * tw * (match ? 1.65 : 1);
      const glow = starSprite(s.color);
      const gsize = Math.min(72, base * (isSel ? 28 : 10));
      c2d.globalAlpha = ftsClamp(0.30 + p.a * 0.45, 0.12, 0.85) * (isSel ? 1.3 : 1) * searchFade;
      c2d.drawImage(glow, p.x - gsize / 2, p.y - gsize / 2, gsize, gsize);
      // 核心
      c2d.globalAlpha = ftsClamp(0.62 + p.a * 0.38, 0.25, 1) * searchFade;
      c2d.fillStyle = '#f7fbff';
      c2d.beginPath();
      c2d.arc(p.x, p.y, Math.max(0.65, base * 0.5), 0, TAU);
      c2d.fill();
      if (isHover || isSel || match) {
        c2d.globalAlpha = (isSel || match ? 0.75 : 0.35) * searchFade;
        c2d.strokeStyle = hexA(s.color, 0.8);
        c2d.lineWidth = 1;
        c2d.beginPath();
        c2d.arc(p.x, p.y, base * 2.4 + 2, 0, TAU);
        c2d.stroke();
      }
    }

    // 选中：强光 + 星芒 + 散景（视频里飞进去那一下）
    if (sel) drawFocus(sel, t);
    if (D.selDust && dustVisible(D.selDust) && !dustCovered(D.selDust)) drawDustFocus(D.selDust, t);

    // 「标注：全部」：把主要亮星的名字直接写在画布上
    if (D.labelMode === 'all' && D.cam.focus < 0.5) {
      const named = D.stars.filter((s) => (s.mentions || 0) >= 3).slice(0, 40);
      c2d.font = '10px system-ui,"Microsoft YaHei",sans-serif';
      c2d.globalAlpha = 0.62;
      c2d.fillStyle = 'rgba(214,232,255,.78)';
      for (const s of named) {
        const p = proj.get(s);
        if (!p || p.x < 4 || p.x > W - 60 || p.y < 4 || p.y > H - 4) continue;
        const label = String(s.label || '').length > 9 ? String(s.label).slice(0, 9) + '…' : String(s.label || '');
        c2d.fillText(label, p.x + 7, p.y + 3);
      }
      c2d.globalAlpha = 1;
    }

    // 星团核心（现在）
    drawCore(W, H, t);
    // 粒子/细线光晕
    c2d.globalCompositeOperation = 'source-over';
    drawVignette(W, H);

    // 更新分区标签位置 + 悬浮提示
    updateRegionEls();
    updateHoverLabel();
  }

  function nebula(x, y, r, color) {
    const g = c2d.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(0.45, color.replace(/0\.(\d+)\)/, '0.06)'));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c2d.fillStyle = g;
    c2d.fillRect(0, 0, D.W, D.H);
  }

  function drawCore(W, H, t) {
    const p = project({ x: 0, y: 0, z: 0 });
    if (!p) return;
    const pulse = 1 + 0.06 * Math.sin(t * 1.1);
    const r = Math.min(W, H) * 0.055 * pulse * (1 - D.cam.focus * 0.4);
    const g = starSprite('#9fc8ff');
    c2d.globalCompositeOperation = 'lighter';
    c2d.globalAlpha = 0.36;
    c2d.drawImage(g, p.x - r * 3, p.y - r * 3, r * 6, r * 6);
    c2d.globalAlpha = 0.8;
    c2d.drawImage(g, p.x - r, p.y - r, r * 2, r * 2);
    c2d.globalAlpha = 0.9;
    c2d.fillStyle = '#eef6ff';
    c2d.beginPath();
    c2d.arc(p.x, p.y, Math.max(1, r * 0.16), 0, TAU);
    c2d.fill();
    c2d.globalAlpha = 1;
  }

  function drawDustFocus(d, t) {
    const p = project(d);
    if (!p) return;
    const f = Math.max(0.55, D.cam.focus);
    const W = D.W, H = D.H;
    const big = Math.min(W, H) * (0.12 + 0.30 * f);
    const g = starSprite(d.color);
    c2d.globalCompositeOperation = 'lighter';
    c2d.globalAlpha = 0.42 * f + 0.12;
    c2d.drawImage(g, p.x - big * 1.7, p.y - big * 1.7, big * 3.4, big * 3.4);
    // 被点亮的星本身也要跟着放大：一团白热的核心（视频里飞进去就是这一下）
    const coreR = Math.min(W, H) * (0.016 + 0.062 * f);
    const cg = c2d.createRadialGradient(p.x, p.y, 0, p.x, p.y, coreR * 3.2);
    cg.addColorStop(0, 'rgba(255,255,255,1)');
    cg.addColorStop(0.16, 'rgba(246,251,255,0.92)');
    cg.addColorStop(0.42, hexA(d.color, 0.45));
    cg.addColorStop(1, hexA(d.color, 0));
    c2d.globalAlpha = 0.95;
    c2d.fillStyle = cg;
    c2d.beginPath(); c2d.arc(p.x, p.y, coreR * 3.2, 0, TAU); c2d.fill();
    c2d.globalAlpha = 0.9;
    c2d.fillStyle = '#ffffff';
    c2d.beginPath(); c2d.arc(p.x, p.y, 1.2 + 9 * f, 0, TAU); c2d.fill();
    // 十字星芒
    const L = Math.max(W, H) * (0.16 + 0.5 * f);
    c2d.globalAlpha = 0.42 * f;
    const hg = c2d.createLinearGradient(p.x - L, p.y, p.x + L, p.y);
    hg.addColorStop(0, 'rgba(200,230,255,0)');
    hg.addColorStop(0.5, 'rgba(245,250,255,0.95)');
    hg.addColorStop(1, 'rgba(200,230,255,0)');
    c2d.strokeStyle = hg;
    c2d.lineWidth = 1 + f * 1.6;
    c2d.beginPath(); c2d.moveTo(p.x - L, p.y); c2d.lineTo(p.x + L, p.y); c2d.stroke();
    const vg = c2d.createLinearGradient(p.x, p.y - L * 0.62, p.x, p.y + L * 0.62);
    vg.addColorStop(0, 'rgba(200,230,255,0)');
    vg.addColorStop(0.5, 'rgba(245,250,255,0.8)');
    vg.addColorStop(1, 'rgba(200,230,255,0)');
    c2d.strokeStyle = vg;
    c2d.lineWidth = 0.8 + f;
    c2d.beginPath(); c2d.moveTo(p.x, p.y - L * 0.62); c2d.lineTo(p.x, p.y + L * 0.62); c2d.stroke();
    // 散景
    for (let i = 0; i < 12; i += 1) {
      const ang = i * 2.1 + t * 0.1;
      const rad = (30 + (i % 5) * 30) * (0.6 + f);
      const bx = p.x + Math.cos(ang) * rad;
      const by = p.y + Math.sin(ang) * rad * 0.6;
      const br = (4 + (i % 4) * 6) * (0.7 + f * 0.7);
      c2d.globalAlpha = (0.08 + 0.10 * Math.sin(t * 0.9 + i)) * f;
      c2d.fillStyle = hexA(d.color, 0.4);
      c2d.beginPath(); c2d.arc(bx, by, br, 0, TAU); c2d.fill();
      c2d.globalAlpha = 0.14 * f;
      c2d.strokeStyle = hexA('#eaf4ff', 0.4);
      c2d.lineWidth = 0.7;
      c2d.beginPath(); c2d.arc(bx, by, br, 0, TAU); c2d.stroke();
    }
    c2d.globalAlpha = 1;
  }

  function drawFocus(star, t) {
    const p = project(star);
    if (!p) return;
    const f = D.cam.focus;
    const W = D.W, H = D.H;
    const big = Math.min(W, H) * (0.10 + 0.32 * f);
    const g = starSprite(star.color);
    c2d.globalCompositeOperation = 'lighter';
    // 大光晕
    c2d.globalAlpha = 0.55 * f + 0.12;
    c2d.drawImage(g, p.x - big * 1.6, p.y - big * 1.6, big * 3.2, big * 3.2);
    // 十字星芒
    const L = Math.max(W, H) * (0.18 + 0.55 * f);
    c2d.globalAlpha = 0.5 * f;
    const hg = c2d.createLinearGradient(p.x - L, p.y, p.x + L, p.y);
    hg.addColorStop(0, 'rgba(180,220,255,0)');
    hg.addColorStop(0.5, 'rgba(235,247,255,0.9)');
    hg.addColorStop(1, 'rgba(180,220,255,0)');
    c2d.strokeStyle = hg;
    c2d.lineWidth = 1.1 + f * 1.4;
    c2d.beginPath(); c2d.moveTo(p.x - L, p.y); c2d.lineTo(p.x + L, p.y); c2d.stroke();
    const vg = c2d.createLinearGradient(p.x, p.y - L * 0.7, p.x, p.y + L * 0.7);
    vg.addColorStop(0, 'rgba(180,220,255,0)');
    vg.addColorStop(0.5, 'rgba(235,247,255,0.75)');
    vg.addColorStop(1, 'rgba(180,220,255,0)');
    c2d.strokeStyle = vg;
    c2d.lineWidth = 0.8 + f * 0.8;
    c2d.beginPath(); c2d.moveTo(p.x, p.y - L * 0.7); c2d.lineTo(p.x, p.y + L * 0.7); c2d.stroke();
    // 斜向星芒
    for (const ang of [-0.6, 0.6]) {
      const dd = Math.cos(ang) * L * 0.7, dy = Math.sin(ang) * L * 0.7;
      c2d.globalAlpha = 0.28 * f;
      c2d.strokeStyle = hexA(star.color, 0.5);
      c2d.lineWidth = 0.7;
      c2d.beginPath(); c2d.moveTo(p.x - dd, p.y - dy); c2d.lineTo(p.x + dd, p.y + dy); c2d.stroke();
    }
    // 散景
    for (let i = 0; i < 9; i += 1) {
      const ang = i * 2.4 + t * 0.12;
      const rad = (34 + (i % 4) * 26) * (0.6 + f);
      const bx = p.x + Math.cos(ang) * rad;
      const by = p.y + Math.sin(ang) * rad * 0.62;
      const br = (5 + (i % 3) * 5) * (0.7 + f * 0.6);
      c2d.globalAlpha = (0.10 + 0.10 * Math.sin(t + i)) * f;
      c2d.fillStyle = hexA(star.color, 0.35);
      c2d.beginPath(); c2d.arc(bx, by, br, 0, TAU); c2d.fill();
      c2d.globalAlpha = 0.16 * f;
      c2d.strokeStyle = hexA('#dbeaff', 0.4);
      c2d.lineWidth = 0.8;
      c2d.beginPath(); c2d.arc(bx, by, br, 0, TAU); c2d.stroke();
    }
    c2d.globalAlpha = 1;
  }

  function drawVignette(W, H) {
    const g = c2d.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.30, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.16)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    c2d.fillStyle = g;
    c2d.fillRect(0, 0, W, H);
  }

  function updateRegionEls() {
    if (D.cam.focus > 0.5 || D.labelMode === 'off') {
      for (const sp of D.regionSprites) if (sp.el) sp.el.style.display = 'none';
      return;
    }
    // 标签不跟着 3D 坐标转（俯视角下会跑到星团里面去）；按星团的屏幕包围盒摆在四周，
    // 像视频那样当"注记"用。
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const s of D.stars) {
      const p = D.proj.get(s);
      if (!p) continue;
      if (p.x < minx) minx = p.x;
      if (p.x > maxx) maxx = p.x;
      if (p.y < miny) miny = p.y;
      if (p.y > maxy) maxy = p.y;
    }
    // 星环模式：标签要围着整圈「环」摆，只按中心那几颗星算包围盒会把标签挤在正中
    if (D.layoutMode === 'ring') {
      for (const d of D.dust) {
        const p = d.p;
        if (!p) continue;
        if (p.x < minx) minx = p.x;
        if (p.x > maxx) maxx = p.x;
        if (p.y < miny) miny = p.y;
        if (p.y > maxy) maxy = p.y;
      }
    }
    let cx = D.W / 2, cy = D.H / 2, rx = D.W * 0.36, ry = D.H * 0.34;
    if (Number.isFinite(minx) && maxx > minx) {
      cx = (minx + maxx) / 2; cy = (miny + maxy) / 2;
      rx = (maxx - minx) / 2 + 80; ry = (maxy - miny) / 2 + 64;
    }
    const slots = { fact: 0, relation: -90, episode: 180, flash: 135, preference: 58, game: 22, habit: -136, self: 98, language: -42 };
    const vis = [];
    for (const sp of D.regionSprites) {
      if (!sp.el) continue;
      const ang = ((slots[sp.key] ?? 0) * Math.PI) / 180;
      sp._x = ftsClamp(cx + Math.cos(ang) * rx, 70, D.W - 70);
      sp._y = ftsClamp(cy + Math.sin(ang) * ry, 78, D.H - 56);
      sp._a = 0.92;
      vis.push(sp);
    }
    // 7 个标签在屏幕上互相避让：不避让的话会叠成一坨
    for (let pass = 0; pass < 4; pass += 1) {
      for (let i = 0; i < vis.length; i += 1) {
        for (let j = i + 1; j < vis.length; j += 1) {
          const a = vis[i], b = vis[j];
          const aw = a.el.offsetWidth || 78, bw = b.el.offsetWidth || 78;
          const ah = a.el.offsetHeight || 22, bh = b.el.offsetHeight || 22;
          const dx = b._x - a._x, dy = b._y - a._y;
          const ox = (aw + bw) / 2 + 8 - Math.abs(dx);
          const oy = (ah + bh) / 2 + 4 - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            const push = Math.min(10, oy / 2 + 1);
            const sgn = dy >= 0 ? 1 : -1;
            a._y = ftsClamp(a._y - sgn * push, 78, D.H - 56);
            b._y = ftsClamp(b._y + sgn * push, 78, D.H - 56);
          }
        }
      }
    }
    for (const sp of vis) {
      sp.el.style.display = '';
      sp.el.style.left = `${sp._x.toFixed(1)}px`;
      sp.el.style.top = `${sp._y.toFixed(1)}px`;
      sp.el.style.opacity = String(sp._a);
      sp.el.style.zIndex = '2';
      sp.el.classList.toggle('is-on', D.selRegion === sp.key);
    }
  }

  function updateHoverLabel() {
    const node = D.hover || D.hoverDust || (D.sel && D.sel.kind ? D.sel : null);
    if (!node) { tipEl.classList.remove('is-on'); return; }
    const p = project(node);
    if (!p) { tipEl.classList.remove('is-on'); return; }
    if (D.labelMode === 'off' || (D.labelMode === 'near' && !D.hover && !D.hoverDust && D.cam.focus < 0.4)) { tipEl.classList.remove('is-on'); return; }
    const meta = FTS_KIND_META[node.kind] || { name: '星星' };
    tipEl.replaceChildren(
      document.createTextNode(node.entryId ? String(node.text || node.entryId).slice(0, 80) : String(node.label ?? '')),
      el('em', { text: node.entryId ? `关联记忆 ${Math.max(0, D.related.size - 1)} 条` : `${meta.name} · ${node.mentions || 0}` }),
    );
    tipEl.style.left = `${p.x}px`;
    tipEl.style.top = `${p.y - 10}px`;
    tipEl.classList.add('is-on');
  }

  return {
    buildRegionEls, updateRegionCounts, project, resize, wake, onVisibilityChange,
    setHoverHandler(handler) { hoverAt = handler; },
  };
}

function bindStarInteractions(D, canvas, tipEl, cb, { setHover, dustVisible, dustCovered }, renderer) {
  function hitStar(x, y) {
    let best = null, bd = 15;
    for (const s of D.stars) {
      const p = D.proj.get(s);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      const r = Math.max(10, Math.min(22, s.r * p.s * 0.0135 * 7));
      if (d < Math.max(bd, r) && d < r + 6) { best = s; bd = d; }
    }
    return best;
  }
  function hitDust(x, y) {
    let best = null, bd = 8;
    for (const d of D.dust) {
      if (!d.p || !dustVisible(d)) continue;
      const dd = Math.hypot(d.p.x - x, d.p.y - y);
      if (dd < Math.min(bd, dustCovered(d) ? 5 : 8)) { best = d; bd = dd; }
    }
    return best;
  }
  function localXY(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }
  function hoverAt(x, y) {
    const star = hitStar(x, y);
    const dust = star ? null : hitDust(x, y);
    setHover(star, dust);
    canvas.style.cursor = star || dust ? 'pointer' : 'grab';
  }
  function onPointerDown(ev) {
    if (ev.button !== 0) return;
    const p = localXY(ev);
    D.pointer.down = true; D.pointer.moved = 0;
    setHover();
    D.pointer.x = p.x; D.pointer.y = p.y; D.pointer.lx = p.x; D.pointer.ly = p.y;
    canvas.classList.add('is-drag');
    try { canvas.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  }
  function onPointerMove(ev) {
    const p = localXY(ev);
    D.pointer.inside = true;
    if (D.pointer.down) {
      const dx = p.x - D.pointer.lx, dy = p.y - D.pointer.ly;
      D.pointer.moved += Math.abs(dx) + Math.abs(dy);
      D.cam.gyaw -= dx * 0.005;
      D.cam.gpitch = ftsClamp(D.cam.gpitch + dy * 0.004, -1.15, 1.15);
      D.cam.yaw = D.cam.gyaw;
      D.cam.pitch = D.cam.gpitch;
      D.dragPause = 2.2;
      D.pointer.lx = p.x; D.pointer.ly = p.y;
      return;
    }
    D.pointer.lx = p.x; D.pointer.ly = p.y;
    hoverAt(p.x, p.y);
  }
  function onPointerLeave() {
    D.pointer.inside = false; setHover(); tipEl.classList.remove('is-on');
  }
  function onPointerUp(ev) {
    if (!D.pointer.down) return;
    D.pointer.down = false;
    canvas.classList.remove('is-drag');
    if (D.pointer.moved > 7) return;
    const p = localXY(ev);
    const st = hitStar(p.x, p.y);
    if (st) { cb.onPickNode(st); return; }
    const du = hitDust(p.x, p.y);
    if (du) { cb.onPickDust(du); return; }
    // 点中心光团 → 看一条记忆
    const core = renderer.project({ x: 0, y: 0, z: 0 });
    if (core && Math.hypot(core.x - p.x, core.y - p.y) < Math.min(D.W, D.H) * 0.09) { cb.onPickCore(); return; }
    cb.onBlank();
  }
  function onPointerCancel() {
    D.pointer.down = false; D.pointer.inside = false; setHover(); canvas.classList.remove('is-drag');
  }
  function onWheel(ev) {
    ev.preventDefault();
    const k = Math.exp(ev.deltaY * 0.0011);
    D.cam.gdist = ftsClamp(D.cam.gdist * k, 0.55, 7.5);
  }
  const listeners = [
    ['pointerdown', onPointerDown], ['pointermove', onPointerMove], ['pointerleave', onPointerLeave],
    ['pointerup', onPointerUp], ['pointercancel', onPointerCancel],
    ['wheel', onWheel, { passive: false }], ['dblclick', () => cb.onBlank()],
  ];
  for (const [type, handler, options] of listeners) canvas.addEventListener(type, handler, options);
  renderer.setHoverHandler(hoverAt);
  return () => {
    for (const [type, handler, options] of listeners) canvas.removeEventListener(type, handler, options);
    renderer.setHoverHandler(null);
  };
}

function createStarModel(D, positionDust) {
  function relationKeys(row) {
    const keys = [];
    if (row.person) keys.push(JSON.stringify(['person', row.person]));
    const file = row.file || row.src?.file;
    const line = row.line ?? row.src?.line;
    if (file && line !== undefined && line !== null && line !== '') keys.push(JSON.stringify(['source', file, String(line)]));
    return keys;
  }
  function addRelation(map, key, id) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(id);
  }
  function setGraph(nodes, edges) {
    D.stars = nodes.map((n) => ({ ...n }));
    D.byId = new Map(D.stars.map((s) => [s.id, s]));
    D.chatMap = new Map();
    for (const s of D.stars) {
      if (s.kind === 'chat') {
        D.chatMap.set(String(s.label), s);
        const d = /(\d{5,})/.exec(String(s.label));
        if (d) D.chatMap.set(d[1], s);
        const base = String(s.label).replace(/[（(].*$/, '').trim();
        if (base) D.chatMap.set(base, s);
      }
    }
    D.deg = new Map();
    for (const e of edges) { D.deg.set(e.source, (D.deg.get(e.source) || 0) + 1); D.deg.set(e.target, (D.deg.get(e.target) || 0) + 1); }
    D.edges = edges.map((e, i) => ({
      a: D.byId.get(e.source), b: D.byId.get(e.target),
      c1: edgeColor(e.kind), c2: edgeColor(e.kind),
      bow: ((ftsHash(e.source + e.target) % 200) / 100 - 1) * (1.0 + (i % 4) * 0.5),
    })).filter((e) => e.a && e.b);
    D.dust = [];
    D.dustById = new Map();
    D.relations.clear(); D.relationRows.clear();
    D.ringK = {};
    D.sel = null; D.selDust = null; D.selRegion = '';
  }
  function edgeColor(kind) {
    switch (kind) {
      case 'in-chat': return '#ffbf7a';
      case 'about': return '#66e0c8';
      case 'co': return '#b08cff';
      case 'temporal': return '#ff7fb0';
      case 'tag': return '#57d38c';
      case 'ground': return '#7fb4ff';
      default: return '#8ab6ff';
    }
  }
  function setRegionCounts(items) {
    D.regionDefs = items.map((it) => ({ key: it.key, name: it.name, regionName: it.regionName, count: Number(it.count) || 0 }));
  }
  function addDust(rows) {
    // 记忆细尘。两种摆法同时算好，切布局时直接换坐标：
    //  · cloud（星团）：挂在会话/人旁边，找不到就撒在星团外圈（原来的样子）
    //  · ring（星环）：按 region 落到自己的环上（黄金角撒点，新增不挪旧点）
    for (const row of rows) {
      if (!row || !row.id || D.dustById.has(row.id)) continue;
      const r = ftsRng(ftsHash(row.id));
      let host = D.chatMap.get(String(row.chat || '')) || null;
      if (!host) {
        const cn = /(\d{5,})/.exec(String(row.chat || ''));
        if (cn) host = D.chatMap.get(cn[1]) || null;
      }
      if (!host && row.person) host = D.byId.get('person:' + row.person) || null;
      const d = {
        entryId: row.id, region: row.region, color: mixHex(FTS_REGION_COLOR[row.region] || '#9fb7d8', '#e8f2ff', 0.50),
        time: row.t ? (typeof row.t === 'number' ? row.t : Date.parse(row.t)) || 0 : 0,
        ...positionDust(row, host, r),
        r: 0.9 + r() * 1.5, alpha: 0.24 + r() * 0.38, ph: r() * TAU,
        text: row.text, row,
      };
      D.dust.push(d);
      D.dustById.set(row.id, d);
      for (const key of relationKeys(row)) addRelation(D.relationRows, key, row.id);
      const previous = Array.isArray(row.supersedes) ? row.supersedes : [row.supersedes];
      const next = Array.isArray(row.supersededBy) ? row.supersededBy : [row.supersededBy];
      for (const id of [...previous, ...next]) {
        if (!id) continue;
        addRelation(D.relations, row.id, id);
        addRelation(D.relations, id, row.id);
      }
    }
  }
  function degreeOf(id) { return D.deg.get(id) || 0; }
  function starByChat(chat) {
    const s = D.chatMap.get(String(chat || ''));
    return s ? { id: s.id, kind: s.kind, label: s.label, uid: s.uid } : null;
  }
  function findDust(id) { return D.dustById.get(id) || null; }
  return { setGraph, setRegionCounts, addDust, degreeOf, starByChat, findDust, relationKeys };
}

function createStarScene(canvas, layerEl, tipEl, cb) {
  const D = {
    W: 0, H: 0, dpr: 1, t: 0, raf: 0, disposed: false,
    stars: [], dust: [], edges: [], regionDefs: [], regionSprites: [],
    search: { active: false, stars: new Set(), dust: new Set() },
    byId: new Map(), dustById: new Map(), chatMap: new Map(), deg: new Map(),
    cam: {
      yaw: 0.86, pitch: -0.56, dist: 2.70, tx: 0, ty: 0, tz: 0,
      gyaw: 0.86, gpitch: -0.56, gdist: 2.70, gtx: 0, gty: 0, gtz: 0,
      auto: true, focus: 0, gfocus: 0,
    },
    sel: null, hover: null, hoverDust: null, labelMode: 'near', hoverLabel: null,
    sliceDays: 0, fadeCovered: true, related: new Set(), relations: new Map(), relationRows: new Map(),
    // 0.8.7：星环布局（2026-11-01 主人要的「一个个星环套住」）。cloud = 原来两条旋臂的星团。
    layoutMode: 'ring', ringMap: new Map(), ringK: {},
    pointer: { down: false, inside: false, moved: 0, x: 0, y: 0, lx: 0, ly: 0 },
    dragPause: 0,
    proj: new Map(),
    bgSpecks: [],
    glows: new Map(),
  };
  const prefsKey = 'xingtuan.star.prefs';
  try {
    const prefs = JSON.parse(localStorage.getItem(prefsKey));
    if (prefs && typeof prefs === 'object') {
      if (prefs.layout === 'ring' || prefs.layout === 'cloud') D.layoutMode = prefs.layout;
      if (typeof prefs.auto === 'boolean') D.cam.auto = prefs.auto;
      if (['near', 'all', 'off'].includes(prefs.labelMode)) D.labelMode = prefs.labelMode;
      if ([0, 30, 7].includes(prefs.sliceDays)) D.sliceDays = prefs.sliceDays;
      if (typeof prefs.fadeCovered === 'boolean') D.fadeCovered = prefs.fadeCovered;
    }
  } catch {}
  function savePrefs() {
    try {
      localStorage.setItem(prefsKey, JSON.stringify({ layout: D.layoutMode, auto: D.cam.auto, labelMode: D.labelMode, sliceDays: D.sliceDays, fadeCovered: D.fadeCovered }));
    } catch {}
  }

  const rand = ftsRng(0x51a7);
  const layout = createStarLayout(D, rand, { buildRegionEls: () => renderer.buildRegionEls(), savePrefs });
  const model = createStarModel(D, layout.positionDust);
  const highlight = createStarHighlight(D, model.relationKeys, { clearSelection, savePrefs, wake: () => renderer.wake() });
  const renderer = createStarRenderer(D, canvas, layerEl, tipEl, cb, rand, highlight);
  const unbind = bindStarInteractions(D, canvas, tipEl, cb, highlight, renderer);
  const { setHover, dustVisible } = highlight;
  const { resize, onVisibilityChange } = renderer;

  function setGraph(nodes, edges) {
    model.setGraph(nodes, edges);
    setHover();
    layout.updateRings();
    layout.layout();
    renderer.wake();
  }
  function setRegionCounts(items) {
    model.setRegionCounts(items);
    layout.updateRings();
    if (!D.stars.length) return;
    const current = D.regionSprites.map((s) => s.key).join(',');
    const next = D.regionDefs.map((s) => s.key).join(',');
    if (current !== next) { layout.layout(); layout.layoutDust(); return; }
    // 同一批分区、只是条数变了：环半径没变，细尘重摆一次（幂等），标签就地改，不重排
    layout.layoutDust();
    renderer.updateRegionCounts();
  }
  function addDust(rows) {
    model.addDust(rows);
    const star = D.hover, dust = D.hoverDust;
    setHover(); setHover(star, dust);
  }
  function selectNode(node) {
    const s = D.byId.get(node.id);
    if (!s) return;
    D.sel = s; D.selDust = null; D.selRegion = '';
    D.cam.gfocus = 1;
    D.cam.gtx = s.x; D.cam.gty = s.y; D.cam.gtz = s.z;
    D.cam.gdist = 0.78;
    D.cam.gpitch = -0.16;
    D.cam.gyaw = D.cam.yaw;
    setHover(s);
  }
  function selectDust(id) {
    const d = D.dustById.get(id);
    if (!d || !dustVisible(d)) { D.selDust = null; D.cam.gfocus = 0; return; }
    D.sel = null;
    D.cam.gfocus = 1;
    D.cam.gtx = d.x; D.cam.gty = d.y; D.cam.gtz = d.z;
    D.cam.gdist = 0.62;
    D.cam.gpitch = -0.12;
    D.cam.gyaw = D.cam.yaw;
    D.selDust = d;
  }
  function focusDust(d) { selectDust(d.entryId); }
  function clearSelection() {
    D.sel = null; D.selDust = null; D.selRegion = '';
    D.cam.gfocus = 0;
    overview();
  }
  function overview() {
    D.cam.gfocus = 0;
    D.cam.gtx = 0; D.cam.gty = 0; D.cam.gtz = 0;
    D.cam.gdist = D.layoutMode === 'ring' ? layout.ringOverviewDist() : 2.70;
    D.cam.gpitch = D.layoutMode === 'ring' ? -0.72 : -0.56;
    D.cam.gyaw = D.cam.yaw;
  }
  function selectRegion(key) {
    D.selRegion = key || '';
    if (!key) return;
    D.sel = null; D.selDust = null;
    // 星环模式：一圈点的质心就是圆心，不能按质心推镜头；直接把这一环放大到画面里
    if (D.layoutMode === 'ring') {
      const ring = D.ringMap.get(key);
      D.cam.gfocus = 0.12;
      D.cam.gtx = 0; D.cam.gty = 0; D.cam.gtz = 0;
      D.cam.gdist = ring ? ring.R * 2.75 + 1.2 : layout.ringOverviewDist();
      D.cam.gpitch = -0.72;
      D.cam.gyaw = D.cam.yaw;
      return;
    }
    // 别把镜头推到标签本身（标签在星团外围，会看到一片空）；朝这个分区的记忆质心推
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (const d of D.dust) {
      if (d.region !== key || !dustVisible(d)) continue;
      cx += d.x; cy += d.y; cz += d.z; n += 1;
    }
    if (n) { cx /= n; cy /= n; cz /= n; }
    D.cam.gfocus = 0.15;
    D.cam.gtx = cx * 0.55; D.cam.gty = cy * 0.55; D.cam.gtz = cz * 0.55;
    D.cam.gdist = 2.45;
    D.cam.gpitch = D.cam.pitch;
    D.cam.gyaw = D.cam.yaw;
  }
  function toggleAuto() { D.cam.auto = !D.cam.auto; savePrefs(); return D.cam.auto; }
  function autoOn() { return D.cam.auto; }
  function labelMode() { return D.labelMode; }
  function setLabelMode(m) { D.labelMode = m; savePrefs(); }

  resize();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  if (ro) {
    ro.observe(canvas.parentElement);
    ro.observe(canvas);
  }
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    setGraph, addDust, setRegionCounts, setSlice: highlight.setSlice, slice: highlight.slice,
    setSearch: highlight.setSearch,
    selectNode, selectDust, focusDust, clearSelection, overview, selectRegion,
    degreeOf: model.degreeOf, toggleAuto, autoOn, labelMode, setLabelMode,
    toggleLayout: layout.toggleLayout, layoutMode: () => D.layoutMode, starByChat: model.starByChat, findDust: model.findDust,
    stars: () => D.stars,
    dust: () => D.dust,
    regionSprites: () => D.regionSprites,
    dispose() {
      D.disposed = true;
      if (D.raf) cancelAnimationFrame(D.raf);
      D.raf = 0;
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (ro) ro.disconnect();
      unbind();
    },
  };
}



/** 「星图」页签。 */
const brainPanel = starPanel;

/**
 * 独立页签「情绪」（2026-10-30 晚）。
 *
 * 和「记忆导航 → 情绪价」分面的区别：那个分面是**记忆条目**的正负号（0 = 没判出情绪），
 * 这里是**情绪台账**——谁在什么时候、因为哪句话、什么情绪、多重。上半是两条心情线
 * （她自己的 / 周围的气氛），下面是按天分组的台账。
 */
const moodPanel = {
  async mount(ctx) {
    ensurePanelStyle(ctx);
    const root = el('div', { class: 'ft-mood' });
    let disposed = false;
    let moodData = null;
    let liveSource = null;
    let resetPending = false;
    const selectedPeople = new Set();
    const pendingKeys = new Set();
    let loadVersion = 0;
    let drillVersion = 0;
    const notify = (message, kind = 'info') => { if (!disposed) showToast(root, message, kind); };
    const inspector = createMemoryInspector(ctx, root, { sourceWindow: true, isDisposed: () => disposed, onChange: () => load() });
    async function openMemory(memory) {
      const id = memory.id || memory.entryId;
      if (disposed) return;
      const opened = id ? await inspector.open(id) : false;
      if (opened === false && !disposed) {
        inspector.close();
        navigateToMemory(root, 'region', memory.region || '', memory.text || memory.title || id || '');
      }
    }
    async function loadDrilldown(day, speaker = '') {
      const version = ++drillVersion;
      drillBox.replaceChildren(el('div', { class: 'ft-mood-section-title', text: `${day} 的情绪详情` }), el('div', { class: 'ft-mood-empty', text: '正在读取相关情绪和记忆…' }));
      try {
        const result = await ctx.invoke('moodDrilldown', [{ day, speaker, limit: 12 }]);
        if (disposed || version !== drillVersion) return;
        const rows = result?.emotions || result?.rows || result?.items || result?.records || [];
        const memories = result?.memories || [];
        drillBox.replaceChildren(el('div', { class: 'ft-mood-section-title', text: `${day} 关联情绪原话` }),
          ...(rows.length ? rows.map((row) => el('div', { class: 'ft-nav-record' }, [el('div', { class: 'ft-nav-meta', text: `${row.t || ''} · ${row.who || row.speaker || ''} · ${row.label || ''}` }), el('div', { class: 'ft-nav-text', text: row.fullText || row.text || row.quote || '' })])) : [el('div', { class: 'ft-mood-empty', text: '暂无关联情绪原话' })]),
          el('div', { class: 'ft-mood-section-title', text: '关联记忆' }),
          ...(memories.length ? memories.map((memory) => el('button', { type: 'button', class: 'ft-mood-memory ft-mood-drill-item ft-mood-drill-mem', text: memory.text || memory.title || memory.id || '打开关联记忆', onclick: () => void openMemory(memory) })) : [el('div', { class: 'ft-mood-empty', text: '暂无关联记忆' })]));
      } catch (error) { if (!disposed && version === drillVersion) drillBox.replaceChildren(el('div', { class: 'ft-mood-empty', text: `情绪详情读取失败：${error?.message || error}` })); }
    }
    const head = el('div', { class: 'ft-head' });
    const cnt = el('span', { class: 'ft-count', text: '正在读取情绪记录…' });
    const reload = el('button', { class: 'ft-btn', text: '刷新' });
    const calmButton = el('button', { class: 'ft-btn', type: 'button', text: '恢复平稳', title: '让当前心情回到平常状态，过去的记录仍会保留', onclick: () => void resetMood(true) });
    const historyButton = el('button', { class: 'ft-btn', type: 'button', text: '重新计入过去的情绪', onclick: () => void resetMood(false) });
    historyButton.hidden = true;
    head.append(el('span', { class: 'ft-mood-title', text: '情绪' }), cnt, el('span', { style: 'flex:1' }), reload, calmButton, historyButton);
    const disposeTheme = mountThemeToggle(root, head);
    const liveBox = el('div', { class: 'ft-mood-live' });
    const cards = el('div', { class: 'ft-mood-cards' });
    const chartBox = el('div', { class: 'ft-mood-chart' });
    const drillBox = el('div', { class: 'ft-mood-drilldown', 'aria-live': 'polite' });
    const influencesBox = el('div', { class: 'ft-mood-influences' });
    const peopleBox = el('div', { class: 'ft-mood-people' });
    const sourceFilter = el('select', { class: 'ft-input', 'aria-label': '情绪来源' }, [
      el('option', { value: '', text: '来源：全部' }),
      el('option', { value: 'self', text: '她自己' }),
      el('option', { value: 'other', text: '周围气氛' }),
    ]);
    const polarityFilter = el('select', { class: 'ft-input', 'aria-label': '情绪倾向' }, [
      el('option', { value: '', text: '情绪：全部' }),
      el('option', { value: 'positive', text: '正面 (+)' }),
      el('option', { value: 'negative', text: '负面 (-)' }),
    ]);
    const showIgnored = el('input', { type: 'checkbox' });
    const search = el('input', { class: 'ft-input ft-mood-search', type: 'search', placeholder: '搜索原句关键词…', 'aria-label': '搜索情绪原句' });
    const clearSearch = el('button', { class: 'ft-btn', type: 'button', text: '清空搜索', onclick: () => {
      search.value = '';
      if (moodData) render(moodData);
      search.focus();
    } });
    const clearPeople = el('button', { class: 'ft-btn', type: 'button', text: '全部人', onclick: () => {
      selectedPeople.clear();
      if (moodData) render(moodData);
    } });
    const toolbar = el('div', { class: 'ft-mood-filters' }, [sourceFilter, polarityFilter,
      el('label', {}, [showIgnored, '显示已标误判']), search, clearSearch, clearPeople]);
    for (const control of [sourceFilter, polarityFilter, showIgnored]) {
      control.onchange = () => { if (moodData) render(moodData); };
    }
    search.oninput = () => { if (moodData) render(moodData); };
    const list = el('div', { class: 'ft-nav-list', style: 'max-height:none;overflow:visible' });
    root.append(head, liveBox, cards, chartBox, drillBox, influencesBox, peopleBox, toolbar, list);
    ctx.root.append(root);

    const signed = (v) => (Number(v) > 0 ? `+${Number(v).toFixed(2)}` : Number(v).toFixed(2));
    // 台账里一行只给一位小数：词典算出来的价本来就粗（单条常常 ±1.0），两位小数是假精度
    const signed1 = (v) => (Number(v) > 0 ? `+${Number(v).toFixed(1)}` : Number(v).toFixed(1));

    async function resetMood(reset) {
      if (disposed || resetPending) return;
      resetPending = true;
      calmButton.disabled = historyButton.disabled = true;
      try {
        const result = await ctx.invoke('moodReset', [{ reset }]);
        if (!result?.ok) throw new Error(result?.error || '操作未完成');
        if (disposed) return;
        notify(reset ? '当前心情已恢复平稳，过去的记录仍会保留' : '已重新计入过去的情绪');
        await load();
      } catch (error) {
        notify('更新失败：' + (error?.message || String(error)), 'error');
      } finally {
        resetPending = false;
        calmButton.disabled = historyButton.disabled = false;
      }
    }

    function renderLive(d) {
      if (liveSource === null) liveSource = !d.self?.count && d.ambient?.count > 0 ? 'ambient' : 'self';
      const current = d[liveSource] || {};
      const percent = (value, fallback = 0) => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : fallback;
      const axesCard = el('div', { class: 'ft-mood-card' }, [
        el('div', { class: 'ft-mood-section-title', text: '现在的心情' }),
        el('div', { class: 'ft-mood-legend' }, [['self', '她自己'], ['ambient', '周围气氛']].map(([key, label]) => el('button', {
          class: 'ft-btn' + (liveSource === key ? ' is-on' : ''), type: 'button', text: label,
          'aria-pressed': String(liveSource === key), onclick: () => { liveSource = key; if (moodData) renderLive(moodData); },
        }))),
        el('div', { class: 'ft-mood-meta', text: '虚线是平常的状态，光点是现在的状态 · 分数范围 0–100' }),
      ]);
      const axes = Array.isArray(current.axes) ? current.axes : [];
      for (const axis of axes) {
        const baseP = percent(axis.baseline);
        const curP = percent(axis.value, baseP);
        const start = axis.kind === 'bipolar' ? Math.min(baseP, curP) : 0;
        const width = axis.kind === 'bipolar' ? Math.abs(curP - baseP) : curP;
        axesCard.append(el('div', { class: 'ft-mood-axis' }, [
          el('div', { class: 'ft-mood-axis-head' }, [
            el('span', { text: { joy: '开心程度', calm: '放松程度', hurt: '委屈程度', anger: '生气程度', valence: '情绪倾向', arousal: '情绪起伏' }[axis.key] || axis.label || '心情' }),
            el('span', { text: `${Math.round(curP)} / 100 · 平常 ${Math.round(baseP)}` }),
          ]),
          el('div', { class: 'ft-mood-track', role: 'meter', 'aria-label': { joy: '开心程度', calm: '放松程度', hurt: '委屈程度', anger: '生气程度', valence: '情绪倾向', arousal: '情绪起伏' }[axis.key] || axis.label || '心情',
            'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(curP) }, [
            el('span', { class: 'ft-mood-fill', style: `left:${start}%;width:${width}%` }),
            el('span', { class: 'ft-mood-base', style: `left:${baseP}%` }),
            el('span', { class: 'ft-mood-dot', style: `left:${curP}%` }),
          ]),
          el('div', { class: 'ft-mood-axis-ends' }, [el('span', { text: axis.lowLabel || '低' }), el('span', { text: axis.highLabel || '高' })]),
        ]));
      }
      if (!axes.length) axesCard.append(el('div', { class: 'ft-mood-empty', text: '还没有当前心情的记录，刷新后再看看。' }));
      const preview = d.injectedPreview;
      historyButton.hidden = !(preview?.calmSince > 0);
      const previewText = preview?.enabled && String(preview.text || '').trim()
        ? preview.text : !preview ? '还没有可预览的心情描述。' : !preview.enabled ? '尚未开启心情描述，聊天时暂时不会带上这些感受。' : '现在没有需要带入聊天的特别感受，心情平稳。';
      liveBox.replaceChildren(axesCard, el('div', { class: 'ft-mood-card' }, [
        el('div', { class: 'ft-mood-section-title', text: '聊天时会带上的心情' }),
        el('div', { class: 'ft-mood-legend' }, [
          el('span', { class: 'ft-chip', text: current.quadrant || '平静' }),
          el('span', { text: `${liveSource === 'self' ? '她自己' : '周围气氛'} · 情绪起伏 ${Math.round(percent(Number(current.arousal) * 100))}%` }),
        ]),
        el('div', { class: 'ft-mood-label', text: current.toneHint || '语气自然，心情平稳。' }),
        el('div', { class: 'ft-mood-preview', text: previewText }),
        el('div', { class: 'ft-mood-meta', text: `${preview?.chars ?? 0} / ${preview?.maxChars ?? 180} 字 · 预览包含她自己与周围气氛` }),
        preview?.calmSince > 0 ? el('div', { class: 'ft-mood-meta', text: '已恢复平稳：现在只计入恢复后的情绪，过去的记录仍然保留。' }) : null,
      ]));
    }

    function togglePerson(who) {
      if (selectedPeople.has(who)) selectedPeople.delete(who); else selectedPeople.add(who);
      render(moodData);
    }

    function renderTimeline(timeline) {
      chartBox.replaceChildren(el('div', { class: 'ft-mood-section-title', text: '近 14 天情绪走势' }),
        el('div', { class: 'ft-mood-legend' }, [
          el('span', { class: 'ft-mood-line-self', text: '━ 她自己的心情' }),
          el('span', { class: 'ft-mood-line-ambient', text: '┄ 周围气氛' }),
          el('span', { text: '每天的平均心情 · 空白日期没有记录' }),
        ]));
      if (!timeline.some((day) => day.selfCount || day.ambientCount)) {
        chartBox.append(el('div', { class: 'ft-mood-empty', text: '这两周还没有计入的情绪，等积累一些记录再来看看。' }));
        return;
      }
      const svgNode = (tag, attrs, text) => {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, String(value));
        if (text !== undefined) node.textContent = text;
        return node;
      };
      const svg = svgNode('svg', { viewBox: '0 0 700 210', role: 'group', 'aria-label': '每天的平均心情，负数偏消极，正数偏积极；选中日期可查看详情' });
      const tooltip = el('div', { class: 'ft-mood-chart-tip', role: 'tooltip' });
      tooltip.hidden = true;
      const xAt = (index) => 40 + index * 630 / Math.max(1, timeline.length - 1);
      const yAt = (value) => 95 - Math.max(-1, Math.min(1, Number(value))) * 70;
      for (const value of [-1, 0, 1]) {
        svg.append(svgNode('line', { x1: 40, x2: 670, y1: yAt(value), y2: yAt(value), class: value === 0 ? 'ft-mood-zero' : 'ft-mood-grid' }),
          svgNode('text', { x: 30, y: yAt(value) + 4, 'text-anchor': 'end' }, value > 0 ? '+1' : String(value)));
      }
      for (const [field, className] of [['selfValence', 'ft-mood-line-self'], ['ambientValence', 'ft-mood-line-ambient']]) {
        let path = '';
        let connected = false;
        timeline.forEach((day, index) => {
          if (day[field] === null || day[field] === undefined) { connected = false; return; }
          path += `${connected ? 'L' : 'M'}${xAt(index)},${yAt(day[field])} `;
          connected = true;
          svg.append(svgNode('circle', { cx: xAt(index), cy: yAt(day[field]), r: 3, class: className }));
        });
        svg.append(svgNode('path', { d: path, class: className, fill: 'none', 'stroke-width': 2 }));
      }
      timeline.forEach((day, index) => {
        const position = xAt(index);
        if (index % 2 === 0 || index === timeline.length - 1) {
          svg.append(svgNode('text', { x: position, y: 194, 'text-anchor': 'middle' }, day.day.slice(5)));
        }
        const description = `${day.day} · 她自己：${day.selfCount ? signed(day.selfValence) : '无数据'} / ${day.selfCount} 条`
          + ` · 周围气氛：${day.ambientCount ? signed(day.ambientValence) : '无数据'} / ${day.ambientCount} 条 · 最常出现的情绪：${day.topLabel || '—'}`;
        const target = svgNode('rect', { x: position - 20, y: 16, width: 40, height: 157,
          fill: 'transparent', tabindex: 0, role: 'button', 'aria-label': description, class: 'ft-mood-chart-target' });
        target.append(svgNode('title', {}, description));
        const reveal = () => { tooltip.textContent = description; tooltip.hidden = false; };
        const hide = () => { tooltip.hidden = true; };
        target.addEventListener('pointerenter', reveal);
        target.addEventListener('focus', reveal);
        const drill = () => { reveal(); void loadDrilldown(day.day, ''); };
        target.addEventListener('click', drill);
        target.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); drill(); } });
        target.addEventListener('pointerleave', hide);
        target.addEventListener('blur', hide);
        svg.append(target);
      });
      chartBox.append(svg, tooltip);
    }

    function renderInfluences(influences) {
      const people = influences?.people || [];
      const labels = influences?.labels || [];
      influencesBox.replaceChildren(el('div', { class: 'ft-mood-section-title', text: '最近情绪里常出现的人和词' }),
        el('div', { class: 'ft-mood-meta', text: '按近 14 天出现的次数排序，只根据话里的词判断，不一定是心情变化的原因' }));
      influencesBox.append(el('div', { class: 'ft-mood-influence-row' }, [
        el('span', { text: '人物' }),
        ...people.map((person) => el('button', {
          type: 'button', class: 'ft-chip' + (selectedPeople.has(person.who) ? ' is-on' : ''),
          'aria-pressed': String(selectedPeople.has(person.who)),
          text: `${person.who} · ${person.count} 次 · ${signed(person.avgValence)}`,
          title: `正面 ${person.posCount} 次 / 负面 ${person.negCount} 次 · 最常出现「${person.topLabel || '—'}」`,
          onclick: () => { togglePerson(person.who); void loadDrilldown(new Date().toISOString().slice(0, 10), person.who); },
        })),
        people.length ? null : el('span', { class: 'ft-mood-empty', text: '暂无人物记录' }),
      ]));
      influencesBox.append(el('div', { class: 'ft-mood-influence-row' }, [
        el('span', { text: '情绪词' }),
        ...labels.map((label) => el('span', { class: 'ft-chip',
          text: `${label.label} · ${label.owner === 'self' ? '她自己' : '周围'} · ${label.count} 次 · ${signed(label.avgValence)}` })),
        labels.length ? null : el('span', { class: 'ft-mood-empty', text: '暂无情绪词记录' }),
      ]));
    }

    function card(title, m, note) {
      return el('div', { class: 'ft-mood-card' }, [
        el('div', { class: 'ft-mood-card-h', text: title }),
        m.count
          ? el('div', { class: 'ft-mood-card-v' }, [
            el('span', {
              class: 'ft-mood-tone' + (m.valence > 0.15 ? ' is-pos' : m.valence < -0.15 ? ' is-neg' : ''),
              text: m.tone,
            }),
            m.label ? el('span', { class: 'ft-mood-label', text: m.label }) : null,
          ])
          : el('div', { class: 'ft-mood-empty', text: note }),
        m.count
          ? el('div', { class: 'ft-mood-meta', text: `近 48 小时 ${m.count} 次 · 今天 ${m.todayCount} 次 · 平均心情 ${signed(m.valence)}` })
          : null,
      ]);
    }

    function render(d) {
      if (disposed) return;
      moodData = d;
      renderLive(d);
      const keyword = search.value.trim().toLocaleLowerCase();
      const days = d.days.map((day) => ({ ...day, items: day.items.filter((row) =>
        (!selectedPeople.size || selectedPeople.has(row.who))
        && (!sourceFilter.value || row.owner === sourceFilter.value)
        && (!polarityFilter.value || (polarityFilter.value === 'positive' ? row.valence > 0 : row.valence < 0))
        && (showIgnored.checked || !row.ignored)
        && (!keyword || String(row.fullText || row.text || '').toLocaleLowerCase().includes(keyword))) }))
        .filter((day) => day.items.length);
      const visibleRows = days.flatMap((day) => day.items);
      const visiblePeople = new Set(visibleRows.map((row) => row.who));
      cnt.textContent = `计入 ${d.totals.records} 条（她自己的 ${d.totals.self} 条）· 统计近 ${d.windowHours} 小时 · 情绪影响每 ${d.halfLifeHours} 小时减半`;
      cnt.textContent += ` · ${selectedPeople.size ? `已选 ${selectedPeople.size} 人` : '全部人'} · 显示 ${visiblePeople.size} 人 / ${visibleRows.length} 条`;
      cards.replaceChildren(
        card('她自己的心情', d.self, '还没有她的情绪记录。桌宠说话时带上表情或情绪词，就会记下来。'),
        card('周围的气氛', d.ambient, '最近没人在对话里带情绪'),
      );
      clearSearch.disabled = !search.value;
      clearPeople.disabled = !selectedPeople.size;
      renderTimeline(d.timeline || []);
      renderInfluences(d.influences);
      peopleBox.replaceChildren(...(d.people.length
        ? [
          el('span', { class: 'ft-mood-people-h', text: '这 7 天谁最起伏：' }),
          ...d.people.map((p) => el('button', {
            type: 'button', class: 'ft-chip' + (selectedPeople.has(p.who) ? ' is-on' : ''),
            'aria-pressed': String(selectedPeople.has(p.who)),
            title: `正面 ${p.pos} 次 / 负面 ${p.neg} 次 · 最常出现「${p.topLabel || '—'}」 · 起伏 ${p.swing}`,
            text: `${p.who} ${p.count}`,
            onclick: () => togglePerson(p.who),
          })),
        ]
        : [el('span', { class: 'ft-nav-empty', text: '还没有按人统计（要有人带着情绪说话）' })]));
      list.replaceChildren();
      if (!days.length) {
        list.append(el('div', { class: 'ft-nav-empty', text: '没有符合条件的记录。试试换个人、情绪来源、情绪倾向或关键词，也可以勾选「显示已标误判」。' }));
        return;
      }
      for (const day of days) {
        list.append(el('div', { class: 'ft-nav-day' }, [
          el('span', { text: day.day }),
          el('span', { class: 'ft-nav-day-n', text: `${day.items.length} 条 · 她自己 ${day.items.filter((row) => row.owner === 'self').length}` }),
        ]));
        for (const r of day.items) {
          const meta = [
            el('span', { class: 'ft-nav-hm', text: r.t }),
            r.label ? el('span', { class: 'ft-nav-region', text: r.label }) : null,
            el('span', { class: r.owner === 'self' ? 'ft-mood-self' : '', text: r.who }),
            el('span', { class: r.valence > 0 ? 'ft-mood-pos' : r.valence < 0 ? 'ft-mood-neg' : '', text: signed1(r.valence) }),
            r.ignored ? el('span', { class: 'ft-mood-ignored-label', text: '已标误判 · 不计入统计' }) : null,
          ].filter(Boolean);
          const quote = el('blockquote', { class: 'ft-mood-quote', text: r.text });
          const ignoreButton = el('button', { class: 'ft-btn', type: 'button', text: r.ignored ? '恢复计入' : '标为误判' });
          ignoreButton.disabled = pendingKeys.has(r.key) || !r.key;
          ignoreButton.onclick = async () => {
            if (pendingKeys.has(r.key)) return;
            pendingKeys.add(r.key);
            ignoreButton.disabled = true;
            let refreshed = false;
            try {
              const result = await ctx.invoke('moodIgnore', [{ key: r.key, ignored: !r.ignored }]);
              if (!result?.ok) throw new Error(result?.error || '操作未完成');
              notify(r.ignored ? '已恢复计入情绪统计' : '已标为误判，原始记录仍保留');
              refreshed = await load();
            } catch (error) {
              notify('更新失败：' + (error?.message || String(error)), 'error');
            } finally {
              pendingKeys.delete(r.key);
              ignoreButton.disabled = false;
              if (!disposed && refreshed && moodData) render(moodData);
            }
          };
          const record = el('details', {
            class: 'ft-mood-record' + (r.owner === 'self' ? ' is-self' : '') + (r.ignored ? ' is-ignored' : ''),
            title: r.file ? `${r.file}:${r.line}` : '',
          }, [
            el('summary', {}, [quote, el('div', { class: 'ft-nav-meta' }, meta)]),
            el('div', { class: 'ft-mood-source', text: r.file ? `出处：${r.file}:${r.line}` : '出处：未提供归档位置' }),
            el('div', { class: 'ft-mood-record-actions' }, [ignoreButton]),
          ]);
          record.addEventListener('toggle', () => { quote.textContent = record.open ? r.fullText || r.text : r.text; });
          list.append(record);
        }
      }
    }

    async function load() {
      const version = ++loadVersion;
      cnt.textContent = '正在读取情绪记录…';
      try {
        const data = await ctx.invoke('mood', []);
        if (disposed || version !== loadVersion) return false;
        render(data);
        return true;
      } catch (err) {
        if (disposed || version !== loadVersion) return;
        notify('情绪记录读取失败：' + (err?.message || String(err)), 'error');
        list.replaceChildren(el('div', { class: 'ft-nav-empty', text: '情绪记录读取失败：' + ((err && err.message) || String(err)) }));
        return false;
      }
    }

    reload.onclick = () => void load();
    await load();
    return { dispose() { disposed = true; disposeTheme(); inspector.dispose(); clearFeedback(root); root.remove(); } };
  },
};

/** 审核页签的状态列表：顺序就是人处理的顺序（待审 → 各类「不作数了」）。 */
const REVIEW_TABS = [
  { key: 'pending', name: '待审核' },
  { key: 'rejected', name: '已拒绝' },
  { key: 'superseded', name: '已被新版本替代' },
  { key: 'rolled_back', name: '已恢复旧版' },
  { key: 'archived', name: '已归档' },
  { key: 'batches', name: '导入批次' },
  { key: 'ops', name: '操作记录' },
];

/** 审计日志里的 op 名 → 人话。不认识的照原样显示，别假装懂。 */
const REVIEW_OP_CN = {
  'state:active': '通过 / 恢复生效',
  'state:pending': '改为待审核',
  'state:rejected': '拒绝',
  'state:archived': '归档',
  correct: '纠正（生成新版）',
  'corrected-into': '纠正产生的新版',
  rollback: '恢复旧版',
  'rolled-back-into': '从旧版恢复的记忆',
  import: '导入（待审核）',
  'approve-all': '批量通过',
  'import-undo': '撤销导入批次',
  'unsupersede': '恢复被替代的记忆',
};

/**
 * 独立页签「记忆审核」（v0.7.2，v0.7.3 加导入批次 / 翻页）。
 *
 * 为什么单独一页：治理按钮以前只藏在「单条检视」里 —— 待审条目在 strict 模式下根本不进检索，
 * 想处理它得先知道 id。这一页把「待审队列 / 各类不作数的 / 导入批次 / 操作记录 / 导入」放在一处，
 * 打开就能看见「她为什么什么都不记得」。
 *
 * 写操作全部复用服务端的 review / correct / rollback / import / approveAll / undoImport，
 * 和 xingtuan_review 工具是同一套实现，不会两边逻辑漂移。
 */
const reviewPanel = {
  async mount(ctx) {
    ensurePanelStyle(ctx);
    const root = el('div', { class: 'ft-mood ft-review' });
    let disposed = false;
    const notify = (message, kind = 'info') => { if (!disposed) showToast(root, message, kind); };
    const cnt = el('span', { class: 'ft-count', text: '读取…' });
    const reload = el('button', { class: 'ft-btn', text: '刷新' });
    const importBtn = el('button', { class: 'ft-btn', text: '导入…' });
    const dedupBtn = el('button', { class: 'ft-btn', text: '检查重复记忆' });
    const head = el('div', { class: 'ft-head' }, [
      el('span', { class: 'ft-mood-title', text: '记忆审核' }), cnt, el('span', { style: 'flex:1' }), dedupBtn, importBtn, reload,
    ]);
    const disposeTheme = mountThemeToggle(root, head);

    // 导入框（默认收起）：导入的条目一律「待审」，所以先预览、再真导
    const importBox = el('div', { class: 'ft-import', style: 'display:none' });
    const importPath = el('input', { class: 'ft-input', placeholder: '填写记忆备份文件的完整位置；留空使用导出文件夹里最新的备份' });
    const previewBox = el('input', { type: 'checkbox' });
    previewBox.checked = true;
    const importGo = el('button', { class: 'ft-btn is-primary', text: '开始' });
    const importStatus = el('div', { class: 'ft-status', style: 'white-space:pre-wrap;line-height:1.55;margin-top:6px' });
    importBox.append(
      el('div', { class: 'ft-mood-card-h', text: '可导入旧版导出的记忆备份。导入后都在「待审核」里，点击通过后才会在回想时用到。' }),
      el('div', { style: 'display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center' }, [
        importPath,
        el('label', { style: 'font-size:11px;color:var(--xt-muted);display:flex;align-items:center;gap:4px' }, [previewBox, '先预览，不保存']),
        importGo,
      ]),
      importStatus,
    );

    const tabs = el('div', { class: 'ft-nav-tabs' });
    const filterBar = el('div', { class: 'ft-review-filters' });
    const searchInput = el('input', { class: 'ft-input', placeholder: '搜索关键词…' });
    const regionSelect = el('select', { class: 'ft-input' });
    const chatSelect = el('select', { class: 'ft-input' });
    const speakerSelect = el('select', { class: 'ft-input' });
    const clearFilters = el('button', { class: 'ft-btn', text: '清空筛选' });
    filterBar.append(searchInput, regionSelect, chatSelect, speakerSelect, clearFilters);
    const bulk = el('div', { class: 'ft-inspect-acts' });
    const shortcutHint = el('span', { class: 'ft-review-shortcuts', text: '快捷键：J/K 或 ↑/↓ 选择 · A 通过 · X 拒绝 · E 纠正' });
    head.insertBefore(shortcutHint, importBtn);
    const list = el('div', { class: 'ft-nav-list', style: 'max-height:none;overflow:visible' });
    const pager = el('div', { class: 'ft-nav-foot', style: 'min-height:22px' });
    root.append(head, importBox, tabs, filterBar, bulk, list, pager);
    ctx.root.append(root);

    const st = { tab: 'pending', counts: {}, loading: false, offset: 0, limit: 100, total: 0, q: '', region: '', chat: '', speaker: '', facets: {}, selected: new Set(), focus: -1 };
    const inspector = createMemoryInspector(ctx, root, { isDisposed: () => disposed, sourceWindow: true, onChange: () => load() });

    const fmtTime = (iso) => {
      const s = String(iso || '');
      return s ? s.replace('T', ' ').slice(0, 16) : '—';
    };
    const fmtW = (w) => (Number.isFinite(Number(w)) ? Number(w).toFixed(2) : '—');

    const dedupBody = el('div', { 'aria-live': 'polite' });
    const dedupClose = el('button', { class: 'ft-btn', text: '关闭', 'aria-label': '关闭重复记忆检查' });
    const dedupRetry = el('button', { class: 'ft-btn', text: '重新检查' });
    const dedupSelectAll = el('button', { class: 'ft-btn', text: '全选' });
    const dedupSelectNone = el('button', { class: 'ft-btn', text: '取消全选' });
    const dedupMerge = el('button', { class: 'ft-btn is-primary', text: '合并选中的重复记忆（0 组）', disabled: true });
    const dedupUndo = el('button', { class: 'ft-btn', text: '撤销上次合并' });
    const dedupActions = el('div', { class: 'ft-inspect-acts' }, [dedupSelectAll, dedupSelectNone, dedupMerge, dedupUndo]);
    const dedupDialog = el('dialog', { class: 'ft-dedup-dialog', 'aria-label': '检查重复记忆' }, [
      el('div', { class: 'ft-head' }, [el('h2', { text: '检查重复记忆' }), el('span', { style: 'flex:1' }), dedupRetry, dedupClose]),
      dedupBody,
      dedupActions,
    ]);
    root.append(dedupDialog);
    let dedupRequest = 0;
    let dedupPreview = null;
    let dedupLoading = false;
    let dedupBusy = false;
    let lastBatchId = null;
    const selectedClusterIds = new Set();
    const dedupNotify = (message, kind = 'info') => { if (!disposed) showToast(dedupDialog.open ? dedupDialog : root, message, kind); };
    function updateDedupActions() {
      const locked = dedupBusy || dedupLoading;
      dedupMerge.textContent = `合并选中的重复记忆（${selectedClusterIds.size} 组）`;
      dedupMerge.disabled = locked || !dedupPreview || !selectedClusterIds.size;
      dedupUndo.textContent = lastBatchId ? '撤销本次合并' : '撤销上次合并';
      dedupUndo.disabled = locked;
      dedupRetry.disabled = locked;
      dedupSelectAll.disabled = locked || !dedupPreview?.clusters.length;
      dedupSelectNone.disabled = locked || !selectedClusterIds.size;
      dedupBody.querySelectorAll('input, button').forEach((control) => { control.disabled = locked; });
    }
    const resetDedup = () => {
      dedupRequest += 1;
      dedupLoading = false;
      clearFeedback(dedupDialog);
      updateDedupActions();
    };
    const closeDedup = () => { resetDedup(); dedupDialog.close(); };
    dedupClose.onclick = closeDedup;
    dedupDialog.addEventListener('cancel', resetDedup);
    dedupDialog.addEventListener('keydown', (event) => event.stopPropagation());
    dedupDialog.addEventListener('close', () => { if (!disposed) dedupBtn.focus(); });
    function previewEntry(item, primary = false) {
      const details = Array.isArray(item.uniqueDetails) ? item.uniqueDetails : [];
      return el('div', { class: 'ft-dedup-entry' }, [
        el('strong', { text: primary ? '建议保留这一条' : `可能重复的记忆 · 相似程度 ${Math.round(Number(item.similarity || 0) * 100)}%` }),
        el('div', { class: 'ft-recall-meta', text: `编号 ${item.id} · ${fmtTime(item.t)} · 找到 ${Number(item.hits) || 0} 次${primary ? ` · 永不忘记：${item.pin ? '是' : '否'}` : ''}` }),
        el('div', { class: 'ft-dedup-text', text: item.text || '（无原文）' }),
        primary ? null : el('div', { class: 'ft-dedup-details' }, [
          el('span', { class: 'ft-dedup-note', text: details.length ? '这些细节只在这一条里，请核对：' : '暂未发现独有的细节，合并前请再核对原文。' }),
          ...details.map((detail) => el('span', { class: 'ft-memory-badge is-warn', text: String(detail) })),
        ]),
        el('button', { class: 'ft-btn', text: '打开详情', onclick: async () => {
          closeDedup();
          if (await inspector.open(item.id)) root.querySelector('.ft-inspect-head button')?.focus();
        } }),
      ]);
    }
    async function loadDedupPreview() {
      if (disposed) return;
      const request = ++dedupRequest;
      dedupLoading = true;
      dedupPreview = null;
      selectedClusterIds.clear();
      updateDedupActions();
      dedupBody.replaceChildren(el('p', { class: 'ft-dedup-note', text: '正在查找重复记忆…' }));
      try {
        const result = await ctx.invoke('dedupPreview', [{ limit: 30 }]);
        if (disposed || request !== dedupRequest || !dedupDialog.open) return;
        if (!result || result.ok === false || !Array.isArray(result.clusters)) throw new Error(result?.error || result?.message || '暂时无法读取预览结果');
        dedupPreview = result;
        dedupBody.replaceChildren(el('p', { text: `发现 ${result.totalClusters} 组重复记忆，共 ${result.totalDuplicates} 条 · 这次显示 ${result.clusters.length} 组（最多 30 组）` }));
        if (!result.clusters.length) dedupBody.append(el('div', { class: 'ft-nav-empty', text: '没有发现重复记忆，暂时不用整理。' }));
        for (const cluster of result.clusters) {
          selectedClusterIds.add(cluster.clusterId);
          const check = el('input', { type: 'checkbox', 'data-dedup-select': '1', 'aria-label': `选择这组重复记忆 ${cluster.clusterId}` });
          check.checked = true;
          check.onchange = () => {
            if (check.checked) selectedClusterIds.add(cluster.clusterId);
            else selectedClusterIds.delete(cluster.clusterId);
            updateDedupActions();
          };
          dedupBody.append(el('section', { class: 'ft-dedup-cluster', 'aria-label': `重复记忆组 ${cluster.clusterId}` }, [
            el('label', { class: 'ft-recall-meta' }, [check, `这一组的编号：${cluster.clusterId}`]),
            previewEntry(cluster.primary, true),
            ...(cluster.duplicates || []).map((item) => previewEntry(item)),
          ]));
        }
      } catch (error) {
        if (disposed || request !== dedupRequest || !dedupDialog.open) return;
        dedupBody.replaceChildren(el('div', { class: 'ft-nav-empty', role: 'alert', text: `检查暂时失败：${error?.message || error}。请点击「重新检查」再试一次。` }));
      } finally {
        if (!disposed && request === dedupRequest) { dedupLoading = false; updateDedupActions(); }
      }
    }
    dedupBtn.onclick = () => { if (!dedupDialog.open) dedupDialog.showModal(); if (!dedupBusy) void loadDedupPreview(); };
    dedupRetry.onclick = () => { if (!dedupBusy && !dedupLoading) void loadDedupPreview(); };
    function selectDedupClusters(checked) {
      if (dedupBusy || dedupLoading || !dedupPreview) return;
      selectedClusterIds.clear();
      if (checked) dedupPreview.clusters.forEach((cluster) => selectedClusterIds.add(cluster.clusterId));
      dedupBody.querySelectorAll('input[data-dedup-select]').forEach((check) => { check.checked = checked; });
      updateDedupActions();
    }
    dedupSelectAll.onclick = () => selectDedupClusters(true);
    dedupSelectNone.onclick = () => selectDedupClusters(false);
    dedupMerge.onclick = async () => {
      if (dedupBusy || dedupLoading || !dedupPreview || !selectedClusterIds.size) return;
      const preview = dedupPreview;
      const clusterIds = [...selectedClusterIds];
      const confirmation = inlineConfirm(dedupActions, `合并选中的 ${clusterIds.length} 组重复记忆？请先核对原文，确认没有漏掉重要细节。合并后可以撤销。`, { trigger: dedupMerge, label: '确认合并' });
      dedupBusy = true;
      updateDedupActions();
      try {
        if (!await confirmation || disposed || !dedupDialog.open) return;
        updateDedupActions();
        const result = await ctx.invoke('dedupMerge', [{ version: preview.version, clusterIds }]);
        if (disposed) return;
        if (result?.ok === false && result.conflict) {
          dedupNotify('记忆有了变化，正在重新检查，请核对后再试一次。', 'warn');
          await loadDedupPreview();
          return;
        }
        if (!result || result.ok !== true) throw new Error(result?.message || result?.error || '暂时无法确认合并结果');
        if (result.mergedEntries > 0) lastBatchId = result.batchId;
        dedupNotify(`已合并 ${result.mergedClusters} 组重复记忆（共 ${result.mergedEntries} 条），可以撤销`);
        st.selected.clear();
        await Promise.all([loadDedupPreview(), load()]);
      } catch (error) {
        dedupNotify(`合并失败：${error?.message || error}`, 'error');
      } finally {
        dedupBusy = false;
        if (!disposed) updateDedupActions();
      }
    };
    dedupUndo.onclick = async () => {
      if (dedupBusy || dedupLoading) return;
      dedupBusy = true;
      updateDedupActions();
      try {
        const result = await ctx.invoke('dedupUndo', [lastBatchId ? { batchId: lastBatchId } : {}]);
        if (disposed) return;
        if (!result || result.ok !== true) throw new Error(result?.message || result?.error || '暂时无法确认撤销结果');
        lastBatchId = null;
        dedupNotify(`已撤销合并，恢复 ${Number(result.restored) || 0} 条记忆`);
        st.selected.clear();
        await Promise.all([loadDedupPreview(), load()]);
      } catch (error) {
        dedupNotify(`撤销失败：${error?.message || error}`, 'error');
      } finally {
        dedupBusy = false;
        if (!disposed) updateDedupActions();
      }
    };
    updateDedupActions();

    const optionize = (select, values, current) => { select.replaceChildren(el('option', { value: '', text: '全部' }), ...(values || []).map((value) => el('option', { value, text: value }))); select.value = current || ''; };
    function renderFilters(facets = st.facets) {
      optionize(regionSelect, facets.regions, st.region); optionize(chatSelect, facets.chats, st.chat); optionize(speakerSelect, facets.speakers, st.speaker);
      searchInput.value = st.q;
    }
    async function batchReview(state) {
      const ids = [...st.selected]; if (!ids.length) { notify('请先选择审核条目', 'warn'); return; }
      const trigger = bulk.querySelector(`[data-batch="${state}"]`);
      if (!await inlineConfirm(bulk, `确认批量${state === 'active' ? '通过' : state === 'rejected' ? '拒绝' : '归档'} ${ids.length} 条？`, { trigger, label: '确认执行', kind: state === 'rejected' ? 'danger' : 'warn' })) return;
      try { const result = await ctx.invoke('reviewBatch', [{ ids, state, reason: '面板批量审核' }]); notify((result && result.message) || '批量操作完成'); st.selected.clear(); await load(); }
      catch (err) { notify(`批量操作失败：${(err && err.message) || err}`, 'error'); }
    }
    function renderCounts() {
      const c = st.counts || {};
      cnt.textContent = `待审核 ${c.pending || 0} · 已拒绝 ${c.rejected || 0} · 已被替代 ${c.superseded || 0}`
        + ` · 已恢复旧版 ${c.rolled_back || 0} · 已归档 ${c.archived || 0} · 生效中 ${c.active || 0}`;
    }

    function renderTabs() {
      tabs.replaceChildren(...REVIEW_TABS.map((t) => {
        const n = (t.key === 'ops' || t.key === 'batches') ? '' : ` ${st.counts[t.key] || 0}`;
        return el('button', {
          class: 'ft-nav-tab' + (t.key === st.tab ? ' is-on' : ''),
          text: t.name + n,
          onclick: () => {
            if (st.tab === t.key) return;
            st.tab = t.key;
            st.offset = 0;
            renderTabs();
            void load();
          },
        });
      }));
    }

    function renderBulk() {
      const n = Number(st.counts.pending) || 0; const selected = st.selected.size;
      clearFeedback(bulk);
      bulk.replaceChildren();
      if (!['pending', 'active', 'rejected', 'archived'].includes(st.tab) && selected <= 0) return;
      bulk.append(btn('全选本页', () => { list.querySelectorAll('input[data-review-select]').forEach((input) => { input.checked = true; st.selected.add(input.value); }); renderBulk(); }), btn('取消全选', () => { st.selected.clear(); list.querySelectorAll('input[data-review-select]').forEach((input) => { input.checked = false; }); renderBulk(); }));
      if (selected) for (const [label, state] of [['批量通过', 'active'], ['批量拒绝', 'rejected'], ['批量归档', 'archived']]) { const action = btn(label, () => void batchReview(state), state === 'active'); action.dataset.batch = state; bulk.append(action); }
      if (st.tab !== 'pending' || n <= 0) return;
      bulk.append(el('button', {
        class: 'ft-btn is-primary',
        text: `全部通过（${n} 条）`,
        onclick: async (event) => {
          const trigger = event.currentTarget;
          if (!await inlineConfirm(bulk, `让这 ${n} 条待审核的记忆全部生效？\n之后仍可以逐条拒绝或归档，不会删除记忆。`, { trigger, label: '确认全部通过' })) return;
          bulk.replaceChildren(el('span', { class: 'ft-status', text: '正在通过…' }));
          try {
            const r = await ctx.invoke('approveAll', [{ reason: '面板批量通过' }]);
            st.offset = 0;
            await load();
            notify(`已通过 ${(r && r.count) || 0} 条。`);
          } catch (err) {
            notify('批量通过失败：' + ((err && err.message) || err), 'error');
            if (!disposed) renderBulk();
          }
        },
      }));
    }

    function btn(text, fn, primary = false) {
      return el('button', { class: 'ft-btn' + (primary ? ' is-primary' : ''), text, onclick: fn });
    }

    async function reviewTo(it, state, acts) {
      const buttons = [...acts.querySelectorAll('button')];
      if (buttons.some((button) => button.disabled)) return;
      buttons.forEach((button) => { button.disabled = true; });
      try {
        await ctx.invoke('review', [{ id: it.id, state, reason: '面板审核' }]);
        await load();
      } catch (err) {
        notify('操作失败：' + ((err && err.message) || err), 'error');
      } finally {
        buttons.forEach((button) => { button.disabled = false; });
      }
    }

    function renderItem(it) {
      const meta = [
        memoryValidityBadge(it),
        el('span', { class: 'ft-nav-hm', text: fmtTime(it.t) }),
        it.chat ? el('span', { text: it.chat }) : null,
        it.speaker ? el('span', { text: it.speaker }) : null,
        el('span', { text: `记忆分量 ${fmtW(it.weight)}` }),
        Number(it.rev) > 1 ? el('span', { class: 'hi', text: `第 ${it.rev} 版` }) : null,
        it.hits ? el('span', { text: `想起 ${it.hits} 次` }) : null,
        it.state === 'superseded' ? el('span', { class: 'warn', text: `替代原因：${it.reviewNote || '已自动更新为新的记忆'}` }) : (it.reviewNote ? el('span', { class: 'warn', text: it.reviewNote }) : null),
        it.supersededBy || it.replacedBy ? el('span', { text: `→ 新版 ${it.supersededBy || it.replacedBy}` }) : null,
      ].filter(Boolean);

      const check = el('input', { type: 'checkbox', 'data-review-select': '1', value: it.id, checked: st.selected.has(it.id), 'aria-label': '选择审核条目' });
      check.onchange = () => { if (check.checked) st.selected.add(it.id); else st.selected.delete(it.id); renderBulk(); };
      const row = el('div', { class: 'ft-nav-row' + (it.state === 'pending' ? '' : ' is-dead'), title: it.file ? `${it.file}:${it.line}` : '', tabindex: '0' }, [
        el('div', { class: 'ft-review-select' }, [check]),
        el('div', { class: 'ft-nav-text', style: '-webkit-line-clamp:4', text: it.text }),
        el('div', { class: 'ft-nav-meta' }, meta),
      ]);
      row.addEventListener('focus', () => { st.focus = [...list.querySelectorAll('.ft-nav-row')].indexOf(row); row.classList.add('is-keyboard-focus'); });
      row.addEventListener('blur', () => row.classList.remove('is-keyboard-focus'));
      if (it.similar) row.append(el('div', { class: 'ft-review-similar', text: `疑似重复：库中已有相似记忆（相似度 ${Math.round(Number(it.similar.score || 0) * 100)}%）· ${fmtTime(it.similar.t)} · ${String(it.similar.text || '').slice(0, 100)}` }));
      if (it.state === 'superseded') {
        const replacement = it.supersededSource || null;
        const successorId = replacement?.id || it.supersededBy || it.replacedBy || '';
        row.append(el('div', { class: 'ft-review-superseded' }, [
          el('span', { class: 'ft-review-superseded-label', text: '新版提示' }),
          el('span', { class: 'ft-review-superseded-text', text: replacement?.text || (successorId ? `新版条目 ${successorId}` : '没有找到对应的新版本记录。') }),
          successorId ? el('small', { class: 'ft-review-superseded-meta', text: `新版 ${successorId}${replacement?.t ? ` · ${fmtTime(replacement.t)}` : ''}${replacement?.file ? ` · ${replacement.file}:${replacement.line || '—'}` : ''}` }) : null,
        ]));
      }

      const acts = el('div', { class: 'ft-review-acts' });
      acts.append(btn('查看和管理记忆', () => void inspector.open(it.id)));
      if (it.state !== 'superseded') {
        acts.append(
          btn('通过', () => void reviewTo(it, 'active', acts), true),
          btn('拒绝', () => void reviewTo(it, 'rejected', acts)),
          btn('归档', () => void reviewTo(it, 'archived', acts)),
        );
      } else {
        acts.append(btn('归档', () => void reviewTo(it, 'archived', acts)));
        const undo = btn('恢复这条旧记忆', async () => {
          if (undo.disabled) return;
          undo.disabled = true;
          try {
            const result = await ctx.invoke('unsupersede', [{ id: it.id, reason: '审核面板撤销覆盖' }]);
            st.selected.delete(it.id);
            notify(result?.message || '这条旧记忆已重新生效');
            await load();
          } catch (err) {
            notify('恢复旧记忆失败：' + ((err && err.message) || err), 'error');
          } finally { undo.disabled = false; }
        });
        acts.append(undo);
      }

      acts.append(btn(isMemoryExpired(it) ? '恢复生效' : '标为已过时', (event) => void inspector.toggleValidity(it, event.currentTarget)));

      // 纠正：点开才出现输入框（不是 prompt，长句改起来费劲）
      const edit = el('div', { class: 'ft-review-edit' });
      if (it.state !== 'superseded') {
        const ta = el('textarea', { rows: 3 });
        ta.value = it.text;
        const save = btn('保存为新版', async () => {
          if (save.disabled) return;
          const text = String(ta.value || '').trim();
          if (!text) { notify('先写下修改后的内容吧', 'warn'); ta.focus(); return; }
          ta.disabled = true;
          try {
            if (!await inlineConfirm(edit, '保存后新版本会立即生效，旧版会标为「已被新版本替代」，之后也可以恢复旧版。继续保存？', { trigger: save, label: '确认保存' })) return;
            save.disabled = true;
            await ctx.invoke('correct', [{ id: it.id, text, reason: '面板纠正' }]);
            await load();
            notify('已保存为新版');
          } catch (err) {
            notify('纠正失败：' + ((err && err.message) || err), 'error');
          } finally {
            save.disabled = false;
            ta.disabled = false;
          }
        });
        edit.append(ta, el('div', { class: 'ft-review-acts' }, [save]));
        acts.append(btn('纠正…', () => { clearFeedback(edit); edit.classList.toggle('is-open'); }));
      }

      const more = el('details', { class: 'ft-review-more' });
      more.append(el('summary', { text: '更多…' }));
      const pinToggle = el('input', { type: 'checkbox' }); pinToggle.checked = Boolean(it.pin);
      more.append(el('label', { class: 'ft-review-meta-field' }, [pinToggle, '永不忘记']));
      const aliasInput = el('input', { class: 'ft-input', placeholder: '还可以怎样问起这件事？' }); aliasInput.value = (it.aliases || []).join('\n');
      const fromInput = el('input', { class: 'ft-input', type: 'datetime-local' });
      const toInput = el('input', { class: 'ft-input', type: 'datetime-local' });
      const asLocal = (v) => v ? new Date(v).toISOString().slice(0, 16) : '';
      fromInput.value = asLocal(it.validity?.validFrom); toInput.value = asLocal(it.validity?.validTo);
      more.append(el('label', { class: 'ft-review-meta-field' }, ['有效期从', fromInput]), el('label', { class: 'ft-review-meta-field' }, ['有效期到', toInput]), aliasInput);
      more.append(btn('保存记忆设置', async () => {
        const saveMeta = more.querySelector('button'); saveMeta.disabled = true;
        try {
          await ctx.invoke('pin', [{ id: it.id, pinned: pinToggle.checked, reason: '面板元数据治理' }]);
          const asks = aliasInput.value.split(/\r?\n/).map((v) => v.trim()).filter(Boolean).slice(0, 3);
          if (asks.length) await ctx.invoke('alias', [{ id: it.id, asks }]);
          await ctx.invoke('validity', [{ id: it.id, validFrom: fromInput.value ? new Date(fromInput.value).toISOString() : '', validTo: toInput.value ? new Date(toInput.value).toISOString() : '', reason: '面板元数据治理' }]);
          notify('记忆设置已保存'); await load();
        } catch (err) { notify('记忆设置保存失败：' + ((err && err.message) || err), 'error'); }
        finally { saveMeta.disabled = false; }
      }));
      row.append(more);

      row.append(acts, edit);
      return row;
    }

    function renderQueue(d) {
      list.replaceChildren();
      const items = Array.isArray(d.items) ? d.items : [];
      st.facets = d.facets || st.facets; renderFilters(st.facets);
      if (!items.length) {
        const hint = st.tab === 'pending'
          ? '暂时没有待审核的记忆。默认会直接记住新内容；导入的记忆，或开启「先审核再记住」后新增的记忆，会在这里等待审核。'
          : `没有「${(REVIEW_TABS.find((t) => t.key === st.tab) || {}).name || st.tab}」的条目。`;
        list.append(el('div', { class: 'ft-nav-empty', text: hint }));
        renderPager({ total: 0 });
        return;
      }
      for (const it of items) list.append(renderItem(it));
      st.focus = Math.min(st.focus, items.length - 1);
      renderPager(d);
    }

    /** 翻页条（v0.7.3）：一页 100 条，够点完一批导入，又不至于一次渲染几千个 DOM。 */
    function renderPager(d) {
      pager.replaceChildren();
      if (st.tab === 'ops' || st.tab === 'batches') return;
      const total = Number(d && d.total) || 0;
      if (!total) return;
      const from = total ? st.offset + 1 : 0;
      const to = Math.min(total, st.offset + st.limit);
      const prev = btn('‹ 上一页', () => {
        st.offset = Math.max(0, st.offset - st.limit);
        void load();
      });
      const next = btn('下一页 ›', () => {
        st.offset += st.limit;
        void load();
      });
      prev.disabled = st.offset <= 0;
      next.disabled = st.offset + st.limit >= total;
      pager.append(
        el('span', { class: 'ft-nav-count', text: `${from}–${to} / ${total}` }),
        el('span', { style: 'flex:1' }),
        prev,
        next,
      );
    }

    /** 导入批次（v0.7.3）：一批一张卡，能整批撤回。 */
    function renderBatches(batches) {
      list.replaceChildren();
      pager.replaceChildren();
      const rows = Array.isArray(batches) ? batches : [];
      if (!rows.length) {
        list.append(el('div', { class: 'ft-nav-empty', text: '还没有导入过记忆。点击上方「导入…」，导入后每批记忆都会列在这里。' }));
        return;
      }
      for (const b of rows) {
        const live = Number(b.pending) + Number(b.active) + Number(b.rejected) + Number(b.other);
        const row = el('div', { class: 'ft-nav-row' }, [
          el('div', { class: 'ft-nav-text', style: '-webkit-line-clamp:2', text: b.source ? `导入自 ${b.source}` : b.batch }),
          el('div', { class: 'ft-nav-meta' }, [
            el('span', { class: 'ft-nav-hm', text: fmtTime(b.firstT) + (b.lastT && b.lastT !== b.firstT ? ` → ${fmtTime(b.lastT)}` : '') }),
            el('span', { text: `共 ${b.count} 条` }),
            Number(b.pending) ? el('span', { class: 'hi', text: `待审 ${b.pending}` }) : null,
            Number(b.active) ? el('span', { class: 'hi', text: `生效 ${b.active}` }) : null,
            Number(b.rejected) ? el('span', { text: `已拒绝 ${b.rejected}` }) : null,
            Number(b.archived) ? el('span', { text: `已归档 ${b.archived}` }) : null,
            el('span', { class: 'ft-op-note', text: b.batch }),
          ].filter(Boolean)),
        ]);
        if (live > 0) {
          row.append(el('div', { class: 'ft-review-acts' }, [
            btn('撤销这一批', async (event) => {
              const trigger = event.currentTarget;
              if (!await inlineConfirm(row, `将这批中尚未归档的 ${live} 条记忆移到「已归档」？\n记忆不会删除，之后可在「已归档」中逐条恢复。`, { trigger, label: '确认撤销' })) return;
              trigger.disabled = true;
              try {
                const r = await ctx.invoke('undoImport', [{ batch: b.batch, reason: '面板撤销导入批次' }]);
                if (!r || r.ok !== true) throw new Error((r && (r.error || r.message)) || '暂时没有收到结果，请稍后重试');
                await load();
                notify((r && r.message) || '已撤销');
              } catch (err) {
                notify('撤销失败：' + ((err && err.message) || err), 'error');
              } finally {
                trigger.disabled = false;
              }
            }),
          ]));
        }
        list.append(row);
      }
    }

    function renderOps(rows) {
      list.replaceChildren();
      if (!rows.length) {
        list.append(el('div', { class: 'ft-nav-empty', text: '还没有操作记录。通过、拒绝、纠正、恢复旧版或导入记忆后，都会在这里留下一条记录。' }));
        return;
      }
      for (const r of rows) {
        list.append(el('button', { type: 'button', class: 'ft-nav-row ft-op-row', onclick: () => {
          if (!r.entryId || r.entryId === '-') { notify('这条记录是批量操作，没有对应的单条记忆。'); return; }
          void inspector.open(r.entryId);
        } }, [
          el('div', { class: 'ft-nav-meta' }, [
            el('span', { class: 'ft-nav-hm', text: fmtTime(r.at) }),
            el('span', { class: 'ft-op-op', text: REVIEW_OP_CN[r.op] || '更新记忆' }),
            Number(r.rev) ? el('span', { text: `第 ${r.rev} 版` }) : null,
          ].filter(Boolean)),
          el('div', { class: 'ft-nav-text', style: '-webkit-line-clamp:2', text: r.textPreview || r.entryId || '—' }),
          el('div', { class: 'ft-nav-meta', title: r.entryId || '', text: r.entryId ? `#${String(r.entryId).slice(-12)}` : '—' }),
          r.note ? el('div', { class: 'ft-nav-meta' }, [el('span', { class: 'ft-op-note', text: r.note })]) : null,
        ]));
      }
    }

    async function load() {
      if (st.loading || disposed) return;
      st.loading = true;
      clearFeedback(list);
      clearFeedback(bulk);
      bulk.replaceChildren();
      list.replaceChildren(el('div', { class: 'ft-nav-empty', text: '读取…' }));
      pager.replaceChildren();
      try {
        if (st.tab === 'ops') {
          const rows = await ctx.invoke('ops', [{ limit: 100 }]);
          if (disposed) return;
          renderOps(Array.isArray(rows) ? rows : []);
        } else if (st.tab === 'batches') {
          const r = await ctx.invoke('batches', []);
          if (disposed) return;
          renderBatches(r && r.batches);
        } else {
          const d = await ctx.invoke('queue', [{ state: st.tab, limit: st.limit, offset: st.offset, q: st.q, region: st.region, chat: st.chat, speaker: st.speaker }]);
          if (disposed) return;
          st.counts = (d && d.counts) || {};
          st.total = Number(d && d.total) || 0;
          renderCounts();
          renderTabs();
          renderBulk();
          renderQueue(d || {});
        }
      } catch (err) {
        list.replaceChildren(el('div', { class: 'ft-nav-empty', text: '读取失败：' + ((err && err.message) || String(err)) }));
      } finally {
        st.loading = false;
      }
    }

    importBtn.onclick = () => {
      clearFeedback(importBox);
      importBox.style.display = importBox.style.display === 'none' ? 'block' : 'none';
    };
    importGo.onclick = async () => {
      if (importGo.disabled) return;
      const preview = previewBox.checked === true;
      const path = String(importPath.value || '').trim();
      importPath.disabled = true;
      previewBox.disabled = true;
      try {
        if (!preview && !await inlineConfirm(importBox, '导入的记忆会全部放进「待审核」，通过审核后才会在回想时用到。继续导入？', { trigger: importGo, label: '确认导入' })) return;
        importGo.disabled = true;
        importStatus.textContent = preview ? '预览中…' : '导入中…';
        const r = await ctx.invoke('import', [{ path, preview }]);
        importStatus.textContent = String((r && r.message) || (r && r.ok ? '完成' : '失败'));
        notify(importStatus.textContent, r && r.ok ? 'info' : 'error');
        if (r && r.ok && !preview) {
          st.tab = 'pending';
          st.offset = 0;
          renderTabs();
          await load();
        }
      } catch (err) {
        importStatus.textContent = '导入失败：' + ((err && err.message) || err);
        notify(importStatus.textContent, 'error');
      } finally {
        importGo.disabled = false;
        importPath.disabled = false;
        previewBox.disabled = false;
      }
    };
    reload.onclick = () => void load();
    const applyFilter = () => { st.q = String(searchInput.value || '').trim(); st.region = regionSelect.value; st.chat = chatSelect.value; st.speaker = speakerSelect.value; st.offset = 0; st.selected.clear(); void load(); };
    searchInput.oninput = () => { clearTimeout(st.filterTimer); st.filterTimer = setTimeout(applyFilter, 180); };
    [regionSelect, chatSelect, speakerSelect].forEach((select) => { select.onchange = applyFilter; });
    clearFilters.onclick = () => { searchInput.value = ''; regionSelect.value = ''; chatSelect.value = ''; speakerSelect.value = ''; applyFilter(); };
    root.addEventListener('keydown', (event) => {
      if (event.target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName) || event.target.isContentEditable)) return;
      if (!['pending', 'active', 'rejected', 'archived'].includes(st.tab)) return;
      const rows = [...list.querySelectorAll('.ft-nav-row')]; if (!rows.length) return;
      if (event.key === 'j' || event.key === 'J' || event.key === 'ArrowDown') st.focus = Math.min(rows.length - 1, st.focus < 0 ? 0 : st.focus + 1);
      else if (event.key === 'k' || event.key === 'K' || event.key === 'ArrowUp') st.focus = Math.max(0, st.focus < 0 ? 0 : st.focus - 1);
      else if (event.key === 'a' || event.key === 'A') { const row = rows[st.focus < 0 ? 0 : st.focus]; row?.querySelectorAll('button')?.[1]?.click(); return; }
      else if (event.key === 'e' || event.key === 'E') { rows[st.focus < 0 ? 0 : st.focus]?.querySelector('.ft-review-edit')?.classList.toggle('is-open'); return; }
      else if (event.key === 'x' || event.key === 'X') { const row = rows[st.focus < 0 ? 0 : st.focus]; row?.querySelectorAll('button')?.[2]?.click(); return; }
      else return;
      event.preventDefault(); rows[st.focus]?.focus(); rows[st.focus]?.scrollIntoView?.({ block: 'nearest' });
    });

    renderTabs();
    await load();
    return { dispose() { disposed = true; disposeTheme(); inspector.dispose(); clearFeedback(root); root.remove(); } };
  },
};

export default { panels: { brain: brainPanel, nav: navPanel, emotion: moodPanel, review: reviewPanel } };
