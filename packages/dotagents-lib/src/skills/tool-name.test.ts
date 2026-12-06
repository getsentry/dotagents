import { describe, it, expect } from "vitest";
import { isToolName } from "./tool-name.js";

describe("isToolName", () => {
  it("rejects unknown names", () => {
    expect(isToolName("Magic")).toBe(false);
    expect(isToolName("read")).toBe(false); // case-sensitive
    expect(isToolName("")).toBe(false);
  });

});
