import { directory } from "./campus-data";

export function campusDeskFromHash(hash: string) {
  const id = /^#desk=([a-z-]{1,40})(?![\s\S])/.exec(hash)?.[1];
  return id ? directory.find(desk => desk.id === id) : undefined;
}

export function campusDeskLink(id: string) {
  return directory.some(desk => desk.id === id) ? `/campus#desk=${id}` : null;
}
