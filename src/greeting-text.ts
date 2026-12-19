import { randomInt } from "node:crypto";
import type { GreetingContextKey, GreetingMessage } from "./behavior.ts";

type GreetingMember = {
  username: string;
  nickname?: string;
  globalName?: string;
  communityName?: string;
};
type GreetingContext = Partial<Record<GreetingContextKey, string>>;
type GreetingOptions = {
  timeZone?: string;
  now: Date;
  nextIndex: (size: number) => number;
  generate: (prompt: string, context: GreetingContext) => Promise<string>;
};

function required(value: string | undefined, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing greeting ${field}`);
  return value;
}

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function poolText(message: GreetingMessage, time: string, nextIndex: GreetingOptions["nextIndex"]): string {
  const { items, selection = "random" } = message;
  if (!Array.isArray(items) || !items.length) throw new Error("Missing greeting pool items");
  for (const item of items) required(item.text, "pool text");
  switch (selection) {
    case "random": return items[randomInt(items.length)].text;
    case "roundRobin": return required(items[nextIndex(items.length)]?.text, "rotation entry");
    case "timeOfDay": {
      let match: string | undefined;
      for (const { from, until, text } of items) {
        if (!from || !until || !clock.test(from) || !clock.test(until) || from === until) {
          throw new Error("Invalid greeting time window");
        }
        // Zero-padded HH:mm compares chronologically. Overnight windows wrap at midnight.
        const active = from < until ? from <= time && time < until : from <= time || time < until;
        if (active) match ??= text;
      }
      if (!match) throw new Error("No matching greeting time window");
      return match;
    }
    default: throw new Error("Invalid greeting pool selection");
  }
}

export async function renderGreeting(
  message: GreetingMessage,
  member: GreetingMember,
  options: GreetingOptions,
): Promise<string> {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: options.timeZone ?? "UTC", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  }).format(options.now);

  function field(key: string): string {
    switch (key) {
      case "username": return required(member.username, "username");
      case "displayName":
        return member.nickname?.trim() || member.globalName?.trim() || required(member.username, "username");
      case "communityName": return required(member.communityName, "communityName");
      case "time": return time;
      case "salutation":
        if (time < "05:00" || time >= "18:00") return "Good evening";
        return time < "12:00" ? "Good morning" : "Good afternoon";
      default: throw new Error("Invalid greeting context field");
    }
  }

  const { mode = "template" } = message;
  if (mode === "agent") {
    const prompt = required(message.prompt, "prompt");
    const context: GreetingContext = {};
    for (const key of message.context ?? []) context[key] = field(key);
    return required(await options.generate(prompt, context), "agent output");
  }
  if (mode !== "template" && mode !== "pool") throw new Error("Invalid greeting mode");
  const text = mode === "pool" ? poolText(message, time, options.nextIndex) : required(message.text, "text");
  // One pass only: member-supplied values are not templates.
  return text.replace(/\{(\w+)\}/g, (_, key) => field(key));
}
