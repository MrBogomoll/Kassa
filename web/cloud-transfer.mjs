import { uid } from "./model.mjs";

export function getWriter(storage, key) {
  const saved = storage.getItem(key);
  if (/^[a-f0-9]{32}$/.test(saved)) return saved;
  const writer = uid("writer").slice(7);
  storage.setItem(key, writer);
  return writer;
}

export async function digest(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export async function boundedText(response, limit) {
  if (Number(response.headers.get("Content-Length")) > limit) throw new Error("Файл в облаке превышает допустимый размер.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let bytes = 0, text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new Error("Файл в облаке превышает допустимый размер.");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
