import https from "node:https";
import { listen } from "./net-helpers";

export interface FakeRecord {
  type: number;
  ttl: number;
  data: Buffer;
}

function encodeName(name: string): Buffer {
  const parts = name.split(".").flatMap((label) => [Buffer.from([label.length]), Buffer.from(label)]);
  return Buffer.concat([...parts, Buffer.from([0])]);
}

/** Reads the first question of a query: name and type. */
export function readQuestion(query: Buffer): { name: string; type: number; end: number } {
  let p = 12;
  const labels: string[] = [];
  for (;;) {
    const length = query.readUInt8(p);
    if (length === 0) {
      p += 1;
      break;
    }
    labels.push(query.toString("ascii", p + 1, p + 1 + length));
    p += 1 + length;
  }
  return { name: labels.join("."), type: query.readUInt16BE(p), end: p + 4 };
}

/** Builds a response whose answers use a compression pointer back to the question name. */
export function buildResponse(query: Buffer, rcode: number, records: FakeRecord[]): Buffer {
  const question = readQuestion(query);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(query.readUInt16BE(0), 0);
  header.writeUInt16BE(0x8180 | rcode, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  const questionBytes = Buffer.concat([encodeName(question.name), query.subarray(question.end - 4, question.end)]);
  const answers = records.map((record) => {
    const fixed = Buffer.alloc(12);
    fixed.writeUInt16BE(0xc00c, 0); // pointer to offset 12 (question name)
    fixed.writeUInt16BE(record.type, 2);
    fixed.writeUInt16BE(1, 4);
    fixed.writeUInt32BE(record.ttl, 6);
    fixed.writeUInt16BE(record.data.length, 10);
    return Buffer.concat([fixed, record.data]);
  });
  return Buffer.concat([header, questionBytes, ...answers]);
}

export type Zone = (name: string, type: number) => { rcode: number; records: FakeRecord[] } | "hang" | "http-error";

export async function startDohServer(
  cert: string,
  key: string,
  zone: Zone,
): Promise<{
  port: number;
  queries: Array<{ name: string; type: number; servername: string | undefined }>;
  close(): Promise<void>;
}> {
  const queries: Array<{ name: string; type: number; servername: string | undefined }> = [];
  const server = https.createServer({ cert, key }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const query = Buffer.concat(chunks);
      if (req.method !== "POST" || req.headers["content-type"] !== "application/dns-message") {
        res.statusCode = 415;
        res.end();
        return;
      }
      const question = readQuestion(query);
      const { servername } = req.socket as { servername?: string };
      queries.push({ name: question.name, type: question.type, servername });
      const answer = zone(question.name, question.type);
      if (answer === "hang") return;
      if (answer === "http-error") {
        res.statusCode = 503;
        res.end();
        return;
      }
      res.setHeader("content-type", "application/dns-message");
      res.end(buildResponse(query, answer.rcode, answer.records));
    });
  });
  const port = await listen(server);
  return {
    port,
    queries,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
