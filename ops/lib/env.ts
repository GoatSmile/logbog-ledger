import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** Loads .env.local into process.env without overriding what the shell set. */
export function loadEnvLocal(): void {
  if (!existsSync(".env.local")) return;
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export function setEnvLocal(key: string, value: string): void {
  const lines = existsSync(".env.local") ? readFileSync(".env.local", "utf8").split("\n") : [];
  const kept = lines.filter((l) => !l.startsWith(`${key}=`) && !l.startsWith(`# ${key}=`));
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  writeFileSync(".env.local", [...kept, `${key}=${value}`, ""].join("\n"));
}
