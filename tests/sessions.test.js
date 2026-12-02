import { expect, test } from "bun:test";
import { isSessionFile, sessionDirs, sessionOf } from "../mods/omp-native/sessions.js";

const root = "/h/.omp/agent/sessions";

test("the session transcript in a cwd folder is the session; a subagent's beside it is not", () => {
  expect(isSessionFile(root, `${root}/-tmp/2026-12-02T16-58-13-767Z_01a2.jsonl`)).toBe(true);
  expect(isSessionFile(root, `${root}/-tmp/2026-12-02T16-58-13-767Z_01a2/HostProtocolReview.jsonl`)).toBe(false);
  expect(isSessionFile(root, `${root}/-tmp/2026-12-02T16-58-13-767Z_01a2/changes.jsonl`)).toBe(false);
});

test("files outside the sessions root or not transcripts are not sessions", () => {
  expect(isSessionFile(root, "/h/.omp/agent/other/-tmp/a.jsonl")).toBe(false);
  expect(isSessionFile(root, `${root}/-tmp/a.md`)).toBe(false);
  expect(isSessionFile(root, `${root}/a.jsonl`)).toBe(false);
  expect(isSessionFile(`${root}/`, `${root}/-tmp/a.jsonl`)).toBe(true);
});

test("resuming a saved subagent transcript continues its session instead", () => {
  expect(sessionOf(root, `${root}/-tmp/2026-12-02T16-58_01a2/HostProtocolReview.jsonl`)).toBe(`${root}/-tmp/2026-12-02T16-58_01a2.jsonl`);
  expect(sessionOf(root, `${root}/-tmp/2026-12-02T16-58_01a2.jsonl`)).toBe(`${root}/-tmp/2026-12-02T16-58_01a2.jsonl`);
  expect(sessionOf(root, "/elsewhere/a/b/c.jsonl")).toBe("/elsewhere/a/b/c.jsonl");
});

test("a cwd's session folders: below home as -<path>, and from /", () => {
  expect(sessionDirs(root, "/h/Developer/x/", "/h")).toEqual([`${root}/-Developer-x`, `${root}/-h-Developer-x`]);
  expect(sessionDirs(root, "/h", "/h")).toEqual([`${root}/-`, `${root}/-h`]);
  expect(sessionDirs(root, "/tmp", "/h")).toEqual([`${root}/-tmp`]);
});
