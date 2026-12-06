import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// homedir() reads HOME on POSIX and USERPROFILE on Windows; sandbox both so no test can reach a real home.
const home = mkdtempSync(join(tmpdir(), "dotagents-test-home-"));
process.env["HOME"] = home;
process.env["USERPROFILE"] = home;
if (homedir() !== home) {
  throw new Error(`homedir() is ${homedir()}, not the test sandbox ${home}`);
}

afterAll(() => rmSync(home, { recursive: true, force: true }));
