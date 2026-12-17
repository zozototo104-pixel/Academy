const language = "ar-SA";
type LocalOptions = { langs: string[]; processLocally: true };
type OnDeviceRecognizer = { lang: string; processLocally?: boolean };
type OnDeviceConstructor<T extends OnDeviceRecognizer> = {
  new(): T;
  available?(options: LocalOptions): Promise<string>;
};

/** The campus doesn't install language packs or use browser/cloud fallbacks. */
export async function campusLocalDictation<T extends OnDeviceRecognizer>(Recognizer?: OnDeviceConstructor<T>): Promise<T | undefined> {
  if (!Recognizer?.available) return undefined;
  try {
    if (await Recognizer.available({ langs: [language], processLocally: true }) !== "available") return undefined;
    const recognizer = new Recognizer();
    if (!("processLocally" in recognizer)) return undefined;
    recognizer.processLocally = true;
    if (recognizer.processLocally !== true) return undefined;
    recognizer.lang = language;
    return recognizer;
  } catch {
    return undefined;
  }
}
