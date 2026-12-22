import { expect, type Locator, type Page } from "@playwright/test";

export const uiViewports = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];
export const uiThemes = ["light", "dark"] as const;

export async function waitForInteractive(control: Locator) {
  await expect.poll(
    () => control.evaluate((element) => Object.getOwnPropertyNames(element).some((key) => key.startsWith("__reactProps$"))),
    { message: "Control did not become interactive" },
  ).toBe(true);
}

export async function capturePage(
  page: Page, path: string, name: string, viewport: { width: number; height: number }, theme: typeof uiThemes[number], heading: string,
) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && [...document.querySelectorAll<HTMLElement>(".dashboard [class*='overflow-y-auto']")]
      .every((element) => element.scrollWidth <= element.clientWidth + 1));
  await expect.poll(noOverflow, { message: name + " fits the " + viewport.width + "px viewport" }).toBe(true);
  if (name === "tickets" && viewport.width === 390 && theme === "light") {
    for (const width of [360, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: viewport.height });
      await expect.poll(noOverflow, { message: "Ticket list fits " + width + "px" }).toBe(true);
      await expect(page.getByRole("region", { name: "Email list" }).getByRole("list", { name: "Tickets" }).first()).toBeVisible();
    }
    await page.setViewportSize(viewport);
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  if (name === "account") await expect(page.getByTestId("account-email")).not.toHaveText("…");
  for (const time of await page.locator("time[datetime]").filter({ visible: true }).all()) {
    await expect(time).not.toHaveText("…");
  }
  await page.screenshot({
    path: "test-results/ui/" + name + "-" + viewport.width + "x" + viewport.height + "-" + theme + ".png",
    animations: "disabled",
    caret: "initial",
  });
}
