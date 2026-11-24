import { afterAll, vi } from "vitest";

// The interface's calls to the backend go to the test bridge instead of a window.
vi.mock("@tauri-apps/api/core", async () => {
  const { invoke } = await import("./bridge");
  return { invoke };
});

afterAll(async () => {
  const { stopBridge } = await import("./bridge");
  await stopBridge();
});
