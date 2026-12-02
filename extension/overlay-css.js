// Styles for the Shuā overlay. Injected into a shadow root so they never
// collide with YouTube's or Bilibili's own CSS.
globalThis.SHUA_CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }
button { font: inherit; color: inherit; cursor: pointer; }
[hidden] { display: none !important; }
.zh { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }

.frame { position: fixed; pointer-events: none; z-index: 2147483000; }
.pill {
  position: absolute; left: 10px; top: 10px; pointer-events: auto;
  background: rgba(11,11,15,.82); color: #f4f4f6; border: 1px solid rgba(255,255,255,.16);
  border-radius: 999px; padding: 5px 11px; font-size: 13px; font-weight: 600;
  display: flex; gap: 6px; align-items: center; transition: opacity .4s;
}
.pill .logo { color: #ff5a4e; font-size: 16px; }
.pill.dim { opacity: .35; }
.pill:hover { opacity: 1; }

.subs {
  position: absolute; left: 4%; right: 4%; bottom: max(12%, 58px);
  display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-end; gap: 2px 1px;
  pointer-events: none;
}
.tok {
  pointer-events: auto; border: 0; border-radius: 6px; padding: 2px 3px;
  background: rgba(0,0,0,.66); color: #fff; font-weight: 600; line-height: 1.12;
  display: inline-flex; flex-direction: column; align-items: center;
  text-shadow: 0 1px 2px #000;
}
.tok .py { font-size: .46em; font-weight: 500; color: #ffe08a; font-family: -apple-system, "Segoe UI", sans-serif; }
.tok.punct { background: rgba(0,0,0,.66); padding: 2px 0; pointer-events: none; }
.tok.known { color: #c4c4cc; }
.tok.target { color: #ffc53d; }
.tok:hover { background: #ff5a4e; }
.hide-py .tok .py { display: none; }

/* Word card */
.wordcard {
  position: absolute; left: 50%; bottom: 30%; transform: translateX(-50%);
  width: min(380px, 90%); pointer-events: auto;
  background: #16161d; color: #f4f4f6; border: 1px solid #2e2e3a; border-radius: 16px;
  padding: 16px 18px; box-shadow: 0 10px 40px rgba(0,0,0,.5);
}
.wc-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.wc-zh { font-size: 40px; font-weight: 700; }
.wc-py { font-size: 20px; color: #ffe08a; }
.wc-en { font-size: 16px; margin-top: 4px; line-height: 1.4; }
.wc-meta { font-size: 13px; color: #a3a3b2; margin-top: 6px; line-height: 1.4; }
.wc-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.x { position: absolute; right: 10px; top: 8px; border: 0; background: none; color: #a3a3b2; font-size: 18px; }

.btn { border: 1px solid #2e2e3a; background: #20202a; border-radius: 10px; padding: 8px 14px; font-size: 14px; font-weight: 600; color: #f4f4f6; }
.btn.primary { background: #ff5a4e; border-color: #ff5a4e; color: #fff; }
.btn.playing { background: #ff5a4e; border-color: #ff5a4e; }

/* Quiz */
.quiz {
  position: absolute; inset: 0; pointer-events: auto;
  background: rgba(8,8,12,.9); color: #f4f4f6;
  display: flex; align-items: flex-start; justify-content: center; overflow-y: auto;
  padding: 3% 14px;
}
.q-inner { width: 100%; max-width: 480px; display: flex; flex-direction: column; gap: 12px; }
.q-top { display: flex; justify-content: space-between; align-items: center; }
.q-kind { font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #ff5a4e; }
.q-count { font-size: 12px; color: #a3a3b2; }
.q-prompt { font-size: 16px; color: #a3a3b2; }
.q-big { font-size: 54px; font-weight: 700; text-align: center; line-height: 1.1; }
.q-emoji { font-size: 76px; text-align: center; line-height: 1.1; }
.q-en { font-size: 26px; font-weight: 700; text-align: center; }
.q-line { font-size: 21px; line-height: 1.6; text-align: center; background: #16161d; border: 1px solid #2e2e3a; border-radius: 12px; padding: 10px 12px; }
.blank { display: inline-block; min-width: 2.2em; border-bottom: 3px solid #ffc53d; margin: 0 3px; }
.hl { color: #ffc53d; }
.row { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
.opts { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.opt {
  position: relative; min-height: 64px; border-radius: 14px; border: 2px solid #2e2e3a; background: #16161d;
  padding: 8px; font-size: 16px; font-weight: 600; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 2px;
}
.opt:hover:not(:disabled) { border-color: #555566; }
.opt .k { position: absolute; left: 8px; top: 6px; font-size: 11px; color: #6b6b7a; }
.opt .o-zh { font-size: 26px; }
.opt .o-py { font-size: 12px; color: #a3a3b2; font-weight: 500; }
.opt .o-emoji { font-size: 40px; line-height: 1; }
.opt .o-tone { font-size: 22px; }
.opt.correct { border-color: #2fbf71; background: rgba(47,191,113,.18); }
.opt.wrong { border-color: #ff4d4f; background: rgba(255,77,79,.18); }
.opt:disabled { cursor: default; }
.reveal { background: #16161d; border: 1px solid #2e2e3a; border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 3px; }
.verdict { font-weight: 800; font-size: 16px; }
.verdict.good { color: #2fbf71; } .verdict.bad { color: #ff4d4f; }
.r-zh { font-size: 26px; font-weight: 700; }
.r-py { font-size: 17px; color: #ffe08a; }
.r-en { font-size: 15px; }
.r-line { font-size: 17px; color: #a3a3b2; margin-top: 4px; }
.r-meta { font-size: 12px; color: #a3a3b2; }
.q-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.link { background: none; border: 0; color: #a3a3b2; text-decoration: underline; font-size: 13px; }
.hint { font-size: 12px; color: #6b6b7a; }
`;
