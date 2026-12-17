import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CampusVoice from "../../src/components/campus/CampusVoice";

function render(answer: string, disabled = false) {
  return renderToStaticMarkup(createElement(CampusVoice, {
    answer, disabled, onText: () => { throw new Error("No automatic transcription"); },
  }));
}

describe("campus optional speech controls", () => {
  test("works before hydration, without microphone access or an empty playback button", () => {
    const markup = render("  ");
    expect(markup).toContain("إملاء السؤال");
    expect(markup).not.toContain("استمع للرد");
    expect(markup).not.toContain('type="submit"');
  });

  test("never repeats private answer text in control markup and blocks playback during refresh", () => {
    const markup = render("فاتورتي الشخصية", true);
    expect(markup).toContain("استمع للرد");
    expect(markup).not.toContain("فاتورتي الشخصية");
    expect(markup.match(/<button [^>]*disabled/g)?.length).toBe(2);
    expect(markup.match(/<button type="button"/g)?.length).toBe(2);
  });
});
