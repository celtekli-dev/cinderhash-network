import { setTimeout as sleep } from "node:timers/promises";
import type { Writable } from "node:stream";
import type { FlightPlan } from "./first-flight";

export function writeAsync(stream: Writable, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Writes each segment on its own and waits until the previous one has been
 * accepted, so the kernel cannot coalesce them into one TCP segment.
 */
export async function writePlan(stream: Writable, plan: FlightPlan): Promise<void> {
  for (const [index, segment] of plan.segments.entries()) {
    if (index > 0 && plan.delayMs > 0) await sleep(plan.delayMs);
    if (stream.destroyed) throw new Error("Stream destroyed during first flight");
    await writeAsync(stream, segment);
  }
}
