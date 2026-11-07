import { describe, expect, it } from "vitest";
import { bytesEqual, fromUtf8, utf8 } from "../src/bytes.ts";
import { crc32 } from "../src/crc32.ts";
import { OpzProtocolError, OpzRefusedError, OpzTimeoutError } from "../src/errors.ts";
import { demoState } from "../src/fake/demo.ts";
import { FakeOpz } from "../src/fake/opz.ts";
import { PROJECT_SIZE } from "../src/formats/project.ts";
import {
  checkUploadPath,
  downloadFileId,
  FileSession,
  fileId,
  PLUGS_PATH,
  SLOT_CONFIGURATION_PATH,
  UploadState,
} from "../src/session.ts";
import { VirtualClock } from "../src/transport.ts";
import { rejection } from "./helpers.ts";

function setup(options: { keepPatch?: boolean } = {}) {
  const clock = new VirtualClock();
  const fake = new FakeOpz(demoState(), { clock, ...options });
  const session = new FileSession(fake.transport(), { clock });
  return { clock, fake, session };
}

describe("file ids and paths", () => {
  it("maps the served ids", () => {
    expect(downloadFileId("settings/slotConfiguration.json")).toBe(0);
    expect(downloadFileId("settings/plugs.json")).toBe(1);
    expect(downloadFileId("syncjob.json")).toBe(2);
    expect(downloadFileId("projects/project01.opz")).toBe(3);
    expect(downloadFileId("projects/project10.opz")).toBe(12);
    expect(downloadFileId("Engines/X.engine")).toBe(crc32(utf8("engines/x.engine")));
    expect(fileId("settings/slotConfiguration.json")).toBe(crc32(utf8("settings/slotconfiguration.json")));
  });

  it("refuses paths the file service would drop or misplace", () => {
    for (const p of ["a/b/c.aif", "samplepacks/user/x.aif", "/x", "a//b", "../x", "a\\b", "projects/project11.opz"]) {
      expect(() => checkUploadPath(p)).toThrow(OpzRefusedError);
    }
    for (const p of ["settings/patch.json", "engines/x.engine", "projects/project07.opz", "top.json"]) {
      expect(() => checkUploadPath(p)).not.toThrow();
    }
  });

  it("builds the sync job with sorted keys, compact and ASCII", () => {
    const s = new UploadState([{ path: "engines/é.engine", data: Uint8Array.of(1) }], [62001]);
    const text = fromUtf8(s.syncJob);
    expect(text).toMatch(/^\{"files":\[\{"crc":\d+,"fileId":\d+,"path":"engines\/\\u00e9.engine","size":1\},/);
    expect(text.endsWith('{"operation":"remove","plugId":62001}]}')).toBe(true);
    expect(() => new UploadState([{ path: "a.json", data: new Uint8Array() }])).toThrow(OpzRefusedError);
    expect(
      () =>
        new UploadState([
          { path: "a.json", data: Uint8Array.of(1) },
          { path: "A.json", data: Uint8Array.of(2) },
        ]),
    ).toThrow(OpzRefusedError);
  });
});

describe("FileSession against the fake OP-Z", () => {
  it("opens, pulls both settings files and closes", async () => {
    const { fake, session } = setup();
    await session.open();
    expect(session.clientId).toBe(21899);
    expect(session.stateCrc).toBe(fake.stateCrc());
    const plugs = await session.pull(PLUGS_PATH);
    const slots = await session.pull(SLOT_CONFIGURATION_PATH);
    expect(bytesEqual(plugs, fake.files.get(PLUGS_PATH)!)).toBe(true);
    expect(bytesEqual(slots, fake.files.get(SLOT_CONFIGURATION_PATH)!)).toBe(true);
    expect(session.playState).not.toBeNull();
    await session.close();
  });

  it("asks again when a part is lost, and when the first advert goes unanswered", async () => {
    const { fake, session } = setup();
    fake.inject({ kind: "ignore-advert" });
    fake.inject({ kind: "drop-part", path: PLUGS_PATH, part: 1 });
    await session.open();
    const plugs = await session.pull(PLUGS_PATH);
    expect(bytesEqual(plugs, fake.files.get(PLUGS_PATH)!)).toBe(true);
    expect(fake.log).toContain("advert ignored");
    expect(fake.log).toContain(`dropped part 1 of ${PLUGS_PATH}`);
  });

  it("pulls a 343 KB project with progress", async () => {
    const { fake, session } = setup();
    await session.open();
    const seen: number[] = [];
    const data = await session.pull("projects/project02.opz", {
      expectedSize: PROJECT_SIZE,
      onProgress: (p) => seen.push(p.done),
    });
    expect(bytesEqual(data, fake.project(2))).toBe(true);
    expect(seen.at(-1)).toBe(PROJECT_SIZE);
    expect(seen.length).toBeGreaterThan(100);
  });

  it("says when a file is not served", async () => {
    const { session } = setup();
    await session.open();
    const e = await rejection(session.pull("engines/crush.engine"));
    expect(e).toBeInstanceOf(OpzProtocolError);
    expect(e.message).toMatch(/does not share/);
  });

  it("times out on a silent OP-Z with a plain message", async () => {
    const { fake, session } = setup();
    fake.inject({ kind: "silent" });
    const e = await rejection(session.open(3));
    expect(e).toBeInstanceOf(OpzTimeoutError);
    expect(e.message).toMatch(/did not answer.*Nothing was changed/s);
  });

  it("pushes a sync job, skips unchanged files by CRC, and re-sends a lost part", async () => {
    const { fake, session } = setup();
    const big = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) & 0xff);
    fake.inject({ kind: "drop-upload-part", path: "engines/test.engine", part: 10 });
    await session.open();
    const progress: number[] = [];
    const slots = fake.files.get(SLOT_CONFIGURATION_PATH)!;
    const result = await session.push(
      [
        { path: "engines/test.engine", data: big },
        { path: SLOT_CONFIGURATION_PATH, data: slots },
      ],
      { onProgress: (p) => progress.push(p.done) },
    );
    expect(result).toEqual({ requested: ["engines/test.engine"], skipped: [SLOT_CONFIGURATION_PATH] });
    expect(bytesEqual(fake.files.get("engines/test.engine")!, big)).toBe(true);
    expect(fake.log.some((l) => l.startsWith("lost upload part 10"))).toBe(true);
    expect(fake.log.some((l) => l.startsWith("asking again"))).toBe(true);
    expect(progress.at(-1)).toBe(5000 + slots.length);
    expect(fake.syncCount).toBe(1);
  });

  it("refuses a deep path before sending anything", async () => {
    const { fake, session } = setup();
    await session.open();
    await expect(session.push([{ path: "samplepacks/user/x.aif", data: Uint8Array.of(1) }])).rejects.toThrow(
      OpzRefusedError,
    );
    expect(fake.syncCount).toBe(0);
  });

  it("removes plugs in the same sync job", async () => {
    const { fake, session } = setup();
    const before = fake.plugs().plugs.length;
    await session.open();
    await session.push([], { remove: [31] });
    expect(fake.plugs().plugs.length).toBe(before - 1);
    expect(fake.plugs().plugs.some((p) => p.id === 31)).toBe(false);
  });
});
