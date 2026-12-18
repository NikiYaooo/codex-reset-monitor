import { codexresetLiveSource } from "./codexreset-live.js";
import { codexResetsSource } from "./codex-resets.js";
import { whenAiResetSource } from "./whenaireset.js";

export const SOURCES = {
  "codexreset-live": codexresetLiveSource,
  "codex-resets": codexResetsSource,
  whenaireset: whenAiResetSource,
};

export function getSource(id) {
  return SOURCES[id] || null;
}
