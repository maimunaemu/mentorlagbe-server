import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { createInitializationGate, createVercelHandler } from "../src/utils/vercelHandler.js";

test("initialization gate shares one promise and retries after failure", async () => {
  let calls = 0;
  let shouldFail = true;
  const getInitialization = createInitializationGate(async () => {
    calls += 1;
    if (shouldFail) throw new Error("temporary startup failure");
    return "ready";
  });

  await assert.rejects(getInitialization, /temporary startup failure/);
  shouldFail = false;
  const [first, second] = await Promise.all([getInitialization(), getInitialization()]);

  assert.equal(first, "ready");
  assert.equal(second, "ready");
  assert.equal(calls, 2);
});

test("Vercel handler returns safe 503 when initialization fails", async () => {
  const app = express();
  app.get("/api/health", (_req, res) => res.json({ success: true }));
  const handler = createVercelHandler({
    app,
    initialize: async () => {
      throw new Error("database unavailable");
    },
    logFailure: () => {},
  });

  const server = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/tuitions`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      success: false,
      message: "Server is starting or the database is unreachable.",
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Vercel health route bypasses initialization", async () => {
  const app = express();
  app.get("/api/health", (_req, res) => res.json({ success: true }));
  const handler = createVercelHandler({
    app,
    initialize: async () => {
      throw new Error("should not run for health");
    },
    logFailure: () => {},
  });

  const server = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
