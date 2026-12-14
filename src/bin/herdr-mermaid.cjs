// Render with the desktop browser so Korean labels use installed system fonts.
const fs = require("node:fs");
const path = require("node:path");
const [driver, bundle, folder, id] = process.argv.slice(2);
const { chromium } = require(driver);

function browserPath() {
  const choices = [process.env.HERDR_MERMAID_BROWSER];
  if (process.platform === "win32") {
    for (const base of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
      if (base) choices.push(path.join(base, "Microsoft/Edge/Application/msedge.exe"),
                             path.join(base, "Google/Chrome/Application/chrome.exe"));
    }
  } else {
    for (const base of ["/Applications", path.join(require("node:os").homedir(), "Applications")]) {
      for (const name of ["Google Chrome", "Microsoft Edge", "Chromium"]) {
        choices.push(path.join(base, name + ".app/Contents/MacOS", name));
      }
    }
  }
  const exe = choices.find(file => file && fs.existsSync(file));
  if (!exe) throw Error("Chrome 또는 Edge를 설치하거나 HERDR_MERMAID_BROWSER에 실행 파일 경로를 지정하세요.");
  return exe;
}

async function render() {
  const charts = JSON.parse(fs.readFileSync(0, "utf8"));
  const browser = await chromium.launch({executablePath: browserPath(), headless: true, chromiumSandbox: true});
  const result = [];
  try {
    const page = await browser.newPage({deviceScaleFactor: 2, viewport: {width: 1440, height: 900},
      offline: true, serviceWorkers: "block", acceptDownloads: false});
    await page.route("**/*", route => route.abort());
    await page.setContent('<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">' +
      '<style>body{margin:0;background:#171a20;color:#eef2f5}main{display:flow-root;padding:16px;width:max-content}main svg{display:block}</style><main></main>');
    // Run the verified browser bundle as a global script, outside the diagram markup.
    const session = await page.context().newCDPSession(page);
    const loaded = await session.send("Runtime.evaluate", {expression: fs.readFileSync(bundle, "utf8")});
    if (loaded.exceptionDetails) throw Error("Mermaid 라이브러리를 불러오지 못했습니다.");
    for (const [index, source] of charts.entries()) {
      try {
        const size = await page.evaluate(async ({index, source}) => {
          const area = document.querySelector("main");
          area.replaceChildren();
          mermaid.initialize({startOnLoad: false, securityLevel: "strict", theme: "dark",
            fontFamily: 'system-ui, "Malgun Gothic", "Apple SD Gothic Neo", sans-serif',
            themeVariables: {background: "#171a20"}, suppressErrorRendering: true,
            themeCSS: ".node > * {filter:none!important} .node rect,.node polygon{fill:#243040!important;stroke:#859eb9!important} .edgeLabel p{background:#171a20!important}"});
          const {svg} = await mermaid.render("diagram" + index, source);
          area.innerHTML = svg;
          const graph = area.querySelector("svg");
          const box = graph.viewBox.baseVal;
          const w = Math.ceil(box.width || graph.getBoundingClientRect().width);
          const h = Math.ceil(box.height || graph.getBoundingClientRect().height);
          if (!w || !h || w > 8000 || h > 8000 || w*h > 12000000)
            throw Error("차트 크기를 확인하거나 작은 차트로 나눠 주세요.");
          graph.style.maxWidth = "none";
          graph.style.width = w + "px";
          graph.style.height = h + "px";
          await document.fonts.ready;
          return {w: w+32, h: h+32};
        }, {index, source});
        const image = id + "-" + index + ".png";
        await page.locator("main").screenshot({path: path.join(folder, image), timeout: 10000});
        result.push({...size, image});
      } catch (err) {
        throw Error("차트 " + (index+1) + " · " + err.message.split("\n    at ")[0]);
      }
    }
    process.stdout.write(JSON.stringify(result));
  } finally {
    await browser.close();
  }
}
render().catch(error => { console.error(error.message); process.exitCode = 1; });
