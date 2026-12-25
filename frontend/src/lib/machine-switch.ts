import { prepareNewChatTransition } from "@/lib/prompt-transition";
import useChatStore from "@/stores/chat";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";

export interface ResetChatForMachineSwitchOptions {
  pathname: string;
  push: (path: string) => void;
  chatMode?: "chat" | "code";
}

/**
 * Starts a fresh empty chat session when switching between machines
 * (Cloud VM, This Computer, Local Docker, or named runtimes) so turns
 * from different machines never mix inside the same conversation.
 */
export function resetChatForMachineSwitch({
  pathname,
  push,
  chatMode = "chat",
}: ResetChatForMachineSwitchOptions): void {
  const isChatRoute = pathname.startsWith("/chat");
  const isProjectRoute =
    pathname.startsWith("/projects") || pathname.startsWith("/environments");

  if (isChatRoute && typeof document !== "undefined") {
    document.body.classList.remove("nav-from-chat", "nav-from-home");
    prepareNewChatTransition();
  }

  const chatState = useChatStore.getState();
  chatState.setChatMode(chatMode);
  if (
    !isChatRoute &&
    (chatState.conversationId ||
      chatState.messages.length > 0 ||
      chatState.isStreaming)
  ) {
    chatState.reset();
  }

  const tabStore = useWorkspaceTabsStore.getState();
  const existingEmpty = tabStore.tabs.find(
    (t) => t.type === "chat" && !t.conversationUuid,
  );
  if (existingEmpty) {
    tabStore.setActiveTab(existingEmpty.id);
  } else {
    tabStore.openChatTab();
  }

  if (isChatRoute || isProjectRoute) {
    push("/new");
  }
}
