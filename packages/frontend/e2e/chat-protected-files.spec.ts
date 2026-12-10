import { createChatState, mockChatApi } from "./app-fixtures";
import { expect, test } from "./fixtures";

test("aligns protected files with long ordinary filenames", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockChatApi(page, createChatState());
  const longName = "A very long ordinary filename that needs truncation in the sidebar.md";
  await page.route("**/api/specialists/*/workspace/file*", (route) =>
    route.fulfill({
      json: [
        {
          name: longName,
          path: longName,
          absolute: "/workspace/" + longName,
          ignored: false,
          type: "file",
          isCritical: false,
        },
        {
          name: "AGENTS.md",
          path: "AGENTS.md",
          absolute: "/workspace/AGENTS.md",
          ignored: false,
          type: "file",
          isCritical: true,
        },
      ],
    }),
  );
  await page.goto("/chat/planner");
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  const toggle = page.getByTestId("chat-show-protected-files");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("AGENTS.md", { exact: true })).toBeHidden();
  await toggle.click();
  const normal = page.getByText(longName, { exact: true });
  const protectedFile = page.getByText("AGENTS.md", { exact: true });
  await expect(protectedFile).toBeVisible();
  const normalBox = await normal.boundingBox();
  const protectedBox = await protectedFile.boundingBox();
  expect(normalBox).not.toBeNull();
  expect(protectedBox).not.toBeNull();
  expect(Math.abs(normalBox!.x - protectedBox!.x)).toBeLessThan(1);
  await expect(page.getByLabel("Protected", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete AGENTS.md" })).toBeDisabled();
  await toggle.click();
  await expect(protectedFile).toBeHidden();
});
