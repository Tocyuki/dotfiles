import { request } from "node:http";
import { join } from "node:path";
import { root } from "./runtime.mjs";

export function automation(args, dir = join(root, "automation")) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: join(dir, "control.sock"), method: "POST", timeout: 5000 }, res => {
      let body = "";
      res.setEncoding("utf8").on("data", chunk => { body += chunk; });
      res.on("end", () => res.statusCode === 200 ? resolve(body) : reject(Error(body)));
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(Error("Automation timed out")));
    req.end(args || "list");
  });
}
