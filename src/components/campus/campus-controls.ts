type KeyGesture = Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "isComposing" | "defaultPrevented">;

const motion = new Set(["w", "a", "s", "d", "q", "e", "arrowup", "arrowdown", "arrowleft", "arrowright"]);
const physical: Record<string, string> = {
  KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d", KeyQ: "q", KeyE: "e",
};

export function hasNativeKeyChord(event: KeyGesture): boolean {
  return event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented;
}

export function campusMotionKey(event: Pick<KeyGesture, "key" | "code">): string | undefined {
  const key = event.key.toLowerCase();
  return motion.has(key) ? key : Object.hasOwn(physical, event.code) ? physical[event.code] : undefined;
}

export function isCampusTalkKey(event: KeyGesture): boolean {
  return !hasNativeKeyChord(event) && (event.key === "Enter" || event.key.toLowerCase() === "f" || event.code === "KeyF");
}
