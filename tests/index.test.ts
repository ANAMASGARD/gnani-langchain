import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "../src/index.js";

describe("gnani-langchain", () => {
  it("exports the correct package name", () => {
    expect(PACKAGE_NAME).toBe("gnani-langchain");
  });
});
