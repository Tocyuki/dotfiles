// Fixed synthetic inputs only. No project context, tools, skills, MCP, or saved sessions.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile, rename, readFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { tiers } from "../ansible/files/pi/workspace/routing.mjs";

const cases = {
  transform: [
    ["延期前は月曜、変更後は金曜、再変更で水曜。最終曜日を漢字1字で", "水"],
    ["Extract only the error ID: INFO Z23, ERROR G04, WARN G40", "G04"],
    ["Sort unique integers 10,2,-1,2 ascending, join with /", "-1/2/10"],
    ["東京 5月1日 06:20 (UTC+9) をUTCに変換。MM-DD HH:mm", "04-30 21:20"],
  ],
  reasoning: [
    ["A precedes B, C follows B, D precedes A. Concatenate in order.", "DABC"],
    ["A fair coin is tossed four times. Probability of exactly 2 heads as reduced fraction", "3/8"],
    ["1200円を25%値上げして20%値下げした結果。数字のみ", "1200"],
    ["Smallest integer >100 with remainders 1 mod 5, 2 mod 7 and 3 mod 9", "156"],
  ],
  coding: [
    ["Python: sum(i*i for i in range(10) if i%3==1)", "66"],
    ["JavaScript: [1,2,3].map(parseInt).join('/')", "1/NaN/NaN"],
    ["Python: a=[[0]]*3; a[1][0]+=2; print(sum(x[0] for x in a))", "6"],
    ["JS: let x=0; for(let i=0;i<7;i++) x=(x<<1)^i; String(x)", "4"],
  ],
};
const items = Object.values(cases).flat();
const prompt = "Solve each independent item. Reply ONLY with a JSON array of 12 strings in order. No explanations.\n" +
  items.map(([q],i) => (i+1)+". "+q).join("\n");
const dir = await mkdtemp(join(tmpdir(),"pi-benchmark-"));
const file = join(homedir(), ".pi/agent/benchmarks.json");
const scores = {};
try {
  for (const [level, groups] of Object.entries(tiers)) {
    await Promise.all(groups.map(async ([id]) => {
      if (process.argv.length > 2 && !process.argv.slice(2).includes(id)) return;
      const start = performance.now();
      try {
        const args = ["--no-session","--no-extensions","-e",fileURLToPath(new URL("../ansible/files/pi/pi-cli.js",import.meta.url)),
          "--system-prompt","Answer the supplied questions directly without tools. Follow the requested JSON format.","--no-skills","--no-context-files","--no-tools","--no-mcp","--model","local-cli/"+id,
          "--thinking", {light:"low",standard:"medium",advanced:"high"}[level],"-p",prompt];
        const child = promisify(execFile)("pi",args,{cwd:dir,env:{...process.env,PI_OFFLINE:"1"}, timeout:90000});
        child.child.stdin.end();
        const {stdout} = await child;
        const answers = JSON.parse(stdout.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g,""));
        if (!Array.isArray(answers) || answers.length !== items.length) throw Error();
        const row = { measured: Date.now(), ms: Math.round(performance.now()-start) };
        let i = 0;
        for (const [key, tests] of Object.entries(cases))
          row[key] = tests.filter(([, expected]) => String(answers[i++]).trim() === expected).length;
        scores[id] = row;
        console.log(id, row);
      } catch { console.error(id,"unavailable or invalid response"); }
    }));
  }
  if (!Object.keys(scores).length) throw Error("No results");
  const prev = process.argv.length > 2 ? JSON.parse(await readFile(file,"utf8").catch(()=>"{}")) : {};
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, JSON.stringify({version:1, measured:Date.now(), scores:{...Object.fromEntries(Object.entries(prev.scores ?? {}).map(([id,row]) => [id,{measured:prev.measured,...row}])),...scores}},null,2),{mode:0o600});
  await rename(temp,file);
} finally { await rm(dir,{recursive:true,force:true}); }
