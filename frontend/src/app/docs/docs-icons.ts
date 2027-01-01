import type React from "react";
import {
  LuBookOpen,
  LuBot,
  LuServer,
  LuSmartphone,
  LuZap,
  LuPlug,
  LuGitPullRequest,
  LuTerminal,
  LuShieldCheck,
  LuLayers,
  LuWrench,
} from "react-icons/lu";

/** Icons usable in a docs folder's `_category.json` (`"icon": "server"`). */
const CATEGORY_ICONS: Record<string, React.ElementType> = {
  book: LuBookOpen,
  bot: LuBot,
  server: LuServer,
  smartphone: LuSmartphone,
  zap: LuZap,
  plug: LuPlug,
  git: LuGitPullRequest,
  terminal: LuTerminal,
  shield: LuShieldCheck,
  layers: LuLayers,
  wrench: LuWrench,
};

export function categoryIcon(name: string): React.ElementType {
  return CATEGORY_ICONS[name] ?? LuBookOpen;
}
