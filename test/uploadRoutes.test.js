import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { createUploadRoutes } from "../src/routes/uploadRoutes.js";

async function createHarness() {
  const authenticate = (req, res, next) => {
    if (req.get("authorization") !== "Bearer valid-test-token") {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }
    req.auth = { userId: "test-user", role: "student" };
    return next();
  };
  const app = express();
  app.use("/api/uploads", createUploadRoutes(authenticate));
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/api/uploads`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

function makeForm(type = "image/png", data = Buffer.from("test-image-bytes")) {
  const form = new FormData();
  form.append("image", new Blob([data], { type }), "profile.png");
  return form;
}

async function postImage(harness, form, token = "valid-test-token") {
  return fetch(`${harness.baseUrl}/image`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  });
}

function mockExternalFetch(t, handler) {
  const nativeFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith("http://127.0.0.1:")) {
      return nativeFetch(input, init);
    }
    calls.push({ input, init });
    return handler(input, init);
  };
  t.after(() => {
    globalThis.fetch = nativeFetch;
  });
  return calls;
}

function preserveImgBBKey(t) {
  const original = process.env.IMGBB_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.IMGBB_API_KEY;
    else process.env.IMGBB_API_KEY = original;
  });
}

test("authenticated image uploads accept supported media and safely return ImgBB URLs", async (t) => {
  preserveImgBBKey(t);
  process.env.IMGBB_API_KEY = "test-only-imgbb-key";
  const calls = mockExternalFetch(t, async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://api.imgbb.com");
    assert.equal(url.pathname, "/1/upload");
    assert.equal(url.searchParams.get("key"), "test-only-imgbb-key");
    assert.equal(init.method, "POST");
    const form = new URLSearchParams(init.body);
    assert.equal(
      Buffer.from(form.get("image"), "base64").toString(),
      "test-image-bytes",
    );
    return {
      ok: true,
      json: async () => ({
        success: true,
        data: { display_url: "https://i.example.invalid/uploaded.png" },
      }),
    };
  });
  const harness = await createHarness();
  t.after(() => harness.close());

  const unauthorized = await postImage(harness, makeForm(), "");
  assert.equal(unauthorized.status, 401);

  const response = await postImage(harness, makeForm());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    success: true,
    url: "https://i.example.invalid/uploaded.png",
  });
  assert.equal(JSON.stringify(body).includes("test-only-imgbb-key"), false);
  assert.equal(calls.length, 1);
});

test("image upload rejects unsupported and oversized files without calling ImgBB", async (t) => {
  preserveImgBBKey(t);
  process.env.IMGBB_API_KEY = "test-only-imgbb-key";
  const calls = mockExternalFetch(t, async () => {
    throw new Error("ImgBB should not be called for invalid files.");
  });
  const harness = await createHarness();
  t.after(() => harness.close());

  const wrongType = await postImage(harness, makeForm("application/pdf"));
  assert.equal(wrongType.status, 400);
  assert.match((await wrongType.json()).message, /Only JPEG, PNG, WebP, or GIF/);

  const tooLarge = await postImage(
    harness,
    makeForm("image/png", Buffer.alloc(5 * 1024 * 1024 + 1)),
  );
  assert.equal(tooLarge.status, 413);
  assert.match((await tooLarge.json()).message, /5 MB or smaller/);
  assert.equal(calls.length, 0);
});

test("image uploads report missing configuration and upstream failures safely", async (t) => {
  preserveImgBBKey(t);
  const harness = await createHarness();
  t.after(() => harness.close());

  delete process.env.IMGBB_API_KEY;
  const missingKeyResponse = await postImage(harness, makeForm());
  assert.equal(missingKeyResponse.status, 503);
  const missingKeyBody = await missingKeyResponse.json();
  assert.match(missingKeyBody.message, /temporarily unavailable/);

  process.env.IMGBB_API_KEY = "test-only-imgbb-key";
  mockExternalFetch(t, async () => ({
    ok: false,
    json: async () => ({ success: false, error: { message: "upstream internal detail" } }),
  }));
  const upstreamFailure = await postImage(harness, makeForm());
  assert.equal(upstreamFailure.status, 502);
  const failureBody = await upstreamFailure.json();
  assert.deepEqual(failureBody, {
    success: false,
    message: "Image upload failed: upstream internal detail",
  });
  assert.equal(JSON.stringify(failureBody).includes("test-only-imgbb-key"), false);
});
