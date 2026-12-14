import test from "node:test";
import assert from "node:assert/strict";
import { redact, modelJSON } from "../ansible/files/pi/workspace/redact.mjs";
import { judge } from "../ansible/files/pi/workspace/jev.mjs";
import { clean } from "../ansible/files/pi/workspace/jev-tasks.mjs";
import { judgeUI } from "../ansible/files/pi/workspace/jev-ui.mjs";
import { verifyExecution } from "../ansible/files/pi/workspace/execution-check.mjs";
import { excerpt } from "../ansible/files/pi/workspace/semantic-review.mjs";

const samples = [
  "DATABASE_URL=postgres://user:url-sentinel@host.invalid/db",
  "mongodb+srv://user:db-sentinel@host.invalid",
  "https%3A%2F%2Fuser%3Aencoded-sentinel%40host.invalid",
  "Cookie: sid=cookie-sentinel; another=value",
  "set-cookie: sid=set-sentinel; Secure; HttpOnly",
  "AWS_SESSION_TOKEN=aws-sentinel",
  "aws_secret_access_key = cloud-sentinel",
  "X-Amz-Security-Token: session-sentinel",
  "https://example.invalid/download?X-Amz-Signature=query-sentinel",
  "Authorization: Bearer auth-sentinel",
  "Basic basic-sentinel",
  "-----BEGIN PRIVATE KEY-----\nkey-sentinel\n-----END PRIVATE KEY-----",
  '   "refreshToken": "oauth-sentinel"',
];
const message = ["safe-start", ...samples, "safe-end"].join("\n");
const safe = text => assert.equal(text.includes("sentinel"), false, "sensitive marker in model input");

test("redact before clipping, keeping clean text and removing multiline material", () => {
  for (const sample of samples) {
    safe(redact(sample));
    safe(clean(sample));
    safe(excerpt(sample, 20));
    safe(modelJSON({ history: [{content:[sample]}] }, { strict: false }));
  }
  assert.equal(clean(message), "safe-start\n[redacted]\nsafe-end");
  safe(excerpt("-----BEGIN RSA PRIVATE KEY-----\n" + "a".repeat(4000) + "tail-sentinel", 200));
  safe(redact("Cookie:\r\n sid=continuation-sentinel"));
  const plain = "Explain token usage and cookie settings. Read /tmp/demo.txt";
  assert.equal(JSON.parse(modelJSON({ history: [plain] }, { strict: false })).history[0], plain);
});

test("nested secret fields, raw environment values and untrusted tool arguments are not serialized", t => {
  const key = "PI_TEST_SESSION_TOKEN";
  const previous = process.env[key];
  process.env[key] = "raw-sentinel-fixture";
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  const payload = { request: "public " + process.env[key], arguments: {
    headers: { Cookie: "nested-sentinel", "Set-Cookie": ["a-sentinel","b-sentinel"] },
    awsSessionToken: "aws-sentinel", apiKey: "key-sentinel", data: "keep",
  } };
  const json = modelJSON(payload);
  safe(json);
  assert.equal(JSON.parse(json).arguments.data, "keep");
  assert.equal(payload.arguments.apiKey, "key-sentinel");
});

test("UI, routing and execution requests are checked on the wire without making network calls", async t => {
  const previous = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "transport-sentinel";
  t.after(() => { if (previous === undefined) delete process.env.TYPESAFE_API_KEY; else process.env.TYPESAFE_API_KEY = previous; });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, {headers, body}) => {
    requests.push({headers,body});
    const answers = Object.fromEntries(Object.keys(JSON.parse(body).questions).map(key =>
      [key, {type:"choice",choice:({ui:"internal",model:"ok",execution:"valid",evidence:"supported"})[key]}]));
    return {ok:true, json:async () => ({answers})};
  });
  const patch = samples.filter(s => !s.includes("PRIVATE KEY")).map(s => "+" + s).join("\n");
  await judgeUI([{filename:"server.ts",patch:"+safe-start\n" + patch}], undefined, judge);
  assert.equal(await judgeUI([{filename:"server.ts",patch:"+-----BEGIN PRIVATE KEY-----\n+key-sentinel"}], undefined, judge),true);
  await judge({state:{request:message,values:[{Cookie:"other-sentinel"}]},questions:{model:{type:"choice",criteria:{ok:"safe"}}}});
  const rows = [{ name:"A", output:message, state:"done", completedTools:["read"] }];
  await verifyExecution({request:message, operational:true, results:[
    {name:"read",content:[message]}, {name:"task",content:[JSON.stringify(rows)]},
  ]}, message, judge);
  assert.equal(requests.length,3);
  for (const {headers,body} of requests) {
    safe(body);
    assert.ok(body.includes("safe-start"));
    assert.equal(headers.Authorization, "Bearer transport-sentinel");
  }
});
