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

import { campusLocalDictation } from "../../src/components/campus/campus-speech";

test("Arabic dictation never creates a recognizer without verified local support", async () => {
  let constructions = 0;
  class NotAvailable {
    static async available() { return "downloadable"; }
    lang = "";
    processLocally = false;
    constructor() { constructions++; }
  }
  expect(await campusLocalDictation(NotAvailable)).toBeUndefined();
  expect(constructions).toBe(0);
  expect(await campusLocalDictation(class { lang = ""; processLocally = false; })).toBeUndefined();
  expect(await campusLocalDictation(class {
    lang = "";
    static async available() { return "available"; }
  })).toBeUndefined();
  expect(await campusLocalDictation(class {
    lang = "";
    processLocally = false;
    static async available(): Promise<never> { throw new Error("browser policy"); }
  })).toBeUndefined();
});

test("only the on-device Arabic recognizer is configured, never started automatically", async () => {
  let options: unknown;
  let started = 0;
  class Local {
    static async available(input: unknown) { options = input; return "available"; }
    lang = "";
    processLocally = false;
    start() { started++; }
  }
  const mic = await campusLocalDictation(Local);
  expect(options).toEqual({ langs: ["ar-SA"], processLocally: true });
  expect(mic?.lang).toBe("ar-SA");
  expect(mic?.processLocally).toBe(true);
  expect(started).toBe(0);
});
