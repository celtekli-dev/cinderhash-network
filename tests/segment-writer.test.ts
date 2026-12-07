import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { writePlan } from "../src/main/engine/segment-writer";

function recordingStream(delayMs = 0): { stream: Writable; writes: Array<{ data: string; at: number }> } {
  const writes: Array<{ data: string; at: number }> = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      writes.push({ data: chunk.toString(), at: performance.now() });
      setTimeout(callback, delayMs);
    },
  });
  return { stream, writes };
}

describe("writePlan", () => {
  it("issues one write per segment, never merged, in order", async () => {
    const { stream, writes } = recordingStream(5);
    await writePlan(stream, { segments: [Buffer.from("ab"), Buffer.from("cd"), Buffer.from("ef")], delayMs: 0 });
    expect(writes.map((w) => w.data)).toEqual(["ab", "cd", "ef"]);
  });

  it("waits the configured delay between segments", async () => {
    const { stream, writes } = recordingStream();
    await writePlan(stream, { segments: [Buffer.from("a"), Buffer.from("b")], delayMs: 20 });
    const [first, second] = writes;
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(15);
  });

  it("rejects when the stream is destroyed mid-flight", async () => {
    const { stream } = recordingStream();
    const pending = writePlan(stream, { segments: [Buffer.from("a"), Buffer.from("b")], delayMs: 30 });
    setTimeout(() => stream.destroy(), 5);
    await expect(pending).rejects.toThrow();
  });
});
