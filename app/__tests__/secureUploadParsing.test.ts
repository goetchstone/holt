// /app/__tests__/secureUploadParsing.test.ts
//
// formidable reads a part's filename and inflates a compressed body before any limit a preset
// sets, on whatever the caller sends: the public ticket page takes uploads from anyone with the
// link. So a filename must parse in time linear in its length, and createSecureForm's form
// refuses a compressed body unread (lib/secureUpload.ts). Real formidable, real multipart bodies.

import type { IncomingMessage } from "node:http";
import { rmSync } from "node:fs";
import { Readable } from "node:stream";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import type { File } from "formidable";
import { createSecureForm, uploadRefusal } from "@/lib/secureUpload";

const BOUNDARY = "holt-parse-test-boundary";

function formBody(disposition: string, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: ${disposition}\r\nContent-Type: application/pdf\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

function request(body: Buffer, headers: Record<string, string> = {}): IncomingMessage {
  return Object.assign(Readable.from([body]), {
    method: "POST",
    headers: {
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
      "content-length": String(body.length),
      ...headers,
    },
  }) as unknown as IncomingMessage;
}

/** A form whose written files are removed after the test. */
const written: string[] = [];
function watchedForm(preset: Parameters<typeof createSecureForm>[0]) {
  const form = createSecureForm(preset);
  form.on("fileBegin", (_name: string, file: File) => written.push(file.filepath));
  return form;
}
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const path of written.splice(0)) rmSync(path, { force: true });
});

const PDF_PART = 'form-data; name="file"; filename="order.pdf"';
const PDF = Buffer.from("%PDF-1.4 a test order");
const COMPRESSED = { status: 415, error: "Send the file without compressing it." };

describe("a part's filename", () => {
  it("is read in time linear in its length", async () => {
    // About 1 MB of filename attributes whose quotes never close: a backtracking parser restarts
    // at each one and rescans the rest, so it takes seconds where a linear one takes milliseconds.
    const disposition = `form-data; name="file"; filename="a${' filename="a'.repeat(80_000)}`;
    const started = Date.now();
    await watchedForm("PDF")
      .parse(request(formBody(disposition, PDF)))
      .catch(() => undefined);
    expect(Date.now() - started).toBeLessThan(2000);
  }, 60_000);
});

describe("a compressed upload", () => {
  const compressions = [
    ["gzip", gzipSync],
    ["deflate", deflateSync],
    ["br", brotliCompressSync],
    ["compress", gzipSync],
    ["GZIP", gzipSync],
    ["gzip, identity", gzipSync],
  ] as const;

  it.each(compressions)("sent as %s is refused before it is read", async (encoding, compress) => {
    const req = request(compress(formBody(PDF_PART, PDF)), { "content-encoding": encoding });
    const form = watchedForm("PDF");
    const err = await form.parse(req).then(
      () => null,
      (e: unknown) => e,
    );
    expect(uploadRefusal(err, "PDF")).toEqual(COMPRESSED);
    expect(written).toEqual([]);
    expect(req.readableEnded).toBe(false);
  });

  it("is refused through parse's callback too, as the public ticket page parses", async () => {
    const req = request(gzipSync(formBody(PDF_PART, PDF)), { "content-encoding": "gzip" });
    const form = watchedForm("TICKET_ATTACHMENT");
    const err = await new Promise((resolve) => form.parse(req, (e: unknown) => resolve(e)));
    expect(uploadRefusal(err, "TICKET_ATTACHMENT")).toEqual(COMPRESSED);
    expect(err).toHaveProperty("message", COMPRESSED.error);
    expect(written).toEqual([]);
  });

  it.each([[undefined], ["identity"], [" Identity "]])(
    "is not what a body sent as it is (content-encoding %p) is",
    async (encoding) => {
      const req = request(
        formBody(PDF_PART, PDF),
        encoding ? { "content-encoding": encoding } : {},
      );
      const [, files] = await watchedForm("PDF").parse(req);
      const file = files.file?.[0];
      expect(file?.originalFilename).toBe("order.pdf");
      expect(file?.size).toBe(PDF.length);
    },
  );
});
