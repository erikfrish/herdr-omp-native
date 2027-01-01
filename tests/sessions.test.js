import { expect, test } from "bun:test";
import { cleanTitle, isSessionFile, sessionDirs } from "../mods/omp-native/sessions.js";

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

test("titles lose Nerd Font glyphs and runs of spaces, and are cut to the length asked", () => {
  expect(cleanTitle("\u{f0135} E2E:  Append\n check ")).toBe("E2E: Append check");
  expect(cleanTitle("abcdef", 3)).toBe("abc");
  expect(cleanTitle(null)).toBe("");
});

test("a cwd's session folders: below home as -<path>, and from /", () => {
  expect(sessionDirs(root, "/h/Developer/x/", "/h")).toEqual([`${root}/-Developer-x`, `${root}/-h-Developer-x`]);
  expect(sessionDirs(root, "/h", "/h")).toEqual([`${root}/-`, `${root}/-h`]);
  expect(sessionDirs(root, "/tmp", "/h")).toEqual([`${root}/-tmp`]);
});

test("a cwd's session folder on Windows, with either slash and any letter case", () => {
  const win = "C:\\Users\\lab\\.omp\\agent\\sessions";
  const base = "C:/Users/lab/.omp/agent/sessions";
  expect(sessionDirs(win, "C:\\Users\\lab\\work dir", "C:\\Users\\lab")).toEqual([`${base}/-work dir`]);
  expect(sessionDirs(win, "c:/users/lab/a/b/", "C:\\Users\\lab")).toEqual([`${base}/-a-b`]);
  expect(sessionDirs(win, "C:\\Users\\lab", "C:\\Users\\lab")).toEqual([`${base}/-`]);
  expect(sessionDirs(win, "C:\\Users\\lab2", "C:\\Users\\lab")).toEqual([`${base}/--C--Users-lab2--`]);
  expect(sessionDirs(win, "D:\\", "C:\\Users\\lab")).toEqual([`${base}/--D---`]);
});
