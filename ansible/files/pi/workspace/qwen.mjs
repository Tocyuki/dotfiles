import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { modelJSON } from "./redact.mjs";

export const qwenId = "qwen-3.8-flash-next-iq4-xs";
export const qwenKey = join(homedir(), ".local/share/llama.cpp/api-key");

// Text-only route. Pi's native llama-local provider remains available for tools and vision.
export async function localText(request, append, signal) {
  const timeout = AbortSignal.timeout(90000);
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const key = (await readFile(qwenKey, "utf8")).trim();
    if (!key) throw Error();
    const messages = [{ role: "system", content: request.system || "Answer the user's request." }];
    for (const m of request.history) {
      if (!["user", "assistant"].includes(m.role)) continue;
      const content = Array.isArray(m.content) ? m.content.filter(t => typeof t === "string").join("\n") : m.content;
      if (content) messages.push({ role:m.role, content });
    }
    messages[0].content += "\nThis is a text-only turn. No tools are available. Never output tool calls. Answer directly in the requested format.";
    const response = await fetch("http://127.0.0.1:55130/v1/chat/completions", {
      method:"POST", redirect:"error", signal:abort,
      headers: { "Content-Type":"application/json", Authorization:"Bearer " + key },
      body:JSON.stringify({ model:"Qwen3.8-Flash-Next-UD-IQ4_XS", stream:true, stream_options:{include_usage:true},
        temperature:0, max_tokens:4096, chat_template_kwargs:{enable_thinking:false},
        messages:JSON.parse(modelJSON(messages,{strict:false})) }),
    });
    if (!response.ok) throw Error();
    let buffer = "", usage, finished = false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        const event = JSON.parse(data);
        const choice = event.choices?.[0];
        if (choice?.delta?.content) append(choice.delta.content);
        if (choice?.finish_reason === "stop") finished = true;
        if (event.usage) usage = {input_tokens:event.usage.prompt_tokens, output_tokens:event.usage.completion_tokens};
      }
    }
    if (!finished) throw Error();
    return { usage };
  } catch {
    signal?.throwIfAborted();
    throw Error("Local Qwen temporarily unavailable or incomplete");
  }
}
