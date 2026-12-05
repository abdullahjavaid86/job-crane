import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  liveInstance,
  readInstance,
  removeInstance,
  writeInstance,
} from "../src/dashboard/instance.ts";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-instance-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const alive = () => true;
const dead = () => false;
const answers = async () => true;
const silent = async () => false;

describe("instance file", () => {
  it("is missing before any server started", async () => {
    expect(readInstance(dir)).toBeNull();
    expect(await liveInstance(dir, { alive, probe: answers })).toBeNull();
  });
  it("names the running server's port", async () => {
    writeInstance(dir, { pid: 123, port: 4311, id: "abc" });
    expect(readInstance(dir)).toEqual({ pid: 123, port: 4311, id: "abc" });
    expect(await liveInstance(dir, { alive, probe: answers })).toBe(4311);
  });
  it("ignores a file left by a server that died (crash, power loss)", async () => {
    writeInstance(dir, { pid: 123, port: 4311, id: "abc" });
    expect(await liveInstance(dir, { alive: dead, probe: answers })).toBeNull();
  });
  it("ignores a reused pid whose program is not a dashboard", async () => {
    writeInstance(dir, { pid: 123, port: 4311, id: "abc" });
    expect(await liveInstance(dir, { alive, probe: silent })).toBeNull();
  });
  it("treats a corrupt file as missing", async () => {
    fs.writeFileSync(path.join(dir, "dashboard.json"), "{not json");
    expect(readInstance(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, "dashboard.json"), JSON.stringify({ pid: "x", port: 1 }));
    expect(readInstance(dir)).toBeNull();
  });
  it("is removed only by the server that wrote it", () => {
    writeInstance(dir, { pid: 123, port: 4311, id: "abc" });
    removeInstance(dir, 999);
    expect(readInstance(dir)).not.toBeNull();
    removeInstance(dir, 123);
    expect(readInstance(dir)).toBeNull();
    removeInstance(dir, 123);
  });
  it("probes a real dashboard over HTTP and checks it is the one that wrote the file", async () => {
    let answering = "abc";
    const server = http.createServer((req, res) => {
      res.writeHead(req.url === "/api/auth" ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify({ enabled: false, instanceId: answering }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    writeInstance(dir, { pid: process.pid, port, id: "abc" });
    try {
      expect(await liveInstance(dir)).toBe(port);
      // The pid was reused and the port now belongs to another data folder's dashboard.
      answering = "someone-else";
      expect(await liveInstance(dir)).toBeNull();
    } finally {
      server.close();
    }
    expect(await liveInstance(dir)).toBeNull();
  });
  it("hands the probe the id it must see", async () => {
    writeInstance(dir, { pid: 123, port: 4311, id: "abc" });
    const asked: Array<[number, string]> = [];
    await liveInstance(dir, {
      alive,
      probe: async (port, id) => {
        asked.push([port, id]);
        return true;
      },
    });
    expect(asked).toEqual([[4311, "abc"]]);
  });
});
