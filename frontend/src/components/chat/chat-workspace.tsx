"use client";

import { env } from "@/lib/env";
import { useEffect, useRef, useMemo, useCallback, useState, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation } from "react-router-dom";
import { useParams, usePathname, useRouter } from "@/lib/navigation";
import { LuLoader as LuLoader2 } from "react-icons/lu";
import { cn, formatModelIdentifier } from "@/lib/utils";
import { toaster } from "@/components/ui/toaster";
import useChatStore, { type Message } from "@/stores/chat";
import useAuthStore from "@/stores/auth";
import useRecentModelsStore from "@/stores/recent-models";
import PromptInput from "@/components/prompt-input";
import { ChatLoadingDots } from "@/components/loading-dots";
import ChatMessage from "@/components/chat/chat-message";
import { collectChatPullRequestSummaries } from "@/components/chat/chat-pr-summaries";
import { useWorkspaceRepoSlugs } from "@/hooks/use-workspace-repo-slugs";
import { extractGitHubRepoSlug } from "@/lib/pr-links";
import { applyRequestStreamDelta, mergeRequestUpdateMessage } from "@/components/chat/normalize-tool-calls";
import {
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  getActiveLocalAgentTarget,
  subscribeToRequest,
} from "@/lib/request-stream";
import { workspaceHeaders } from "@/lib/axios";
import {
  animatePromptPosition,
  clearPromptTransition,
  promptPosition,
  promptAnimationTime,
  takePromptTransition,
  NEW_CHAT_TRANSITION_ID,
  PROMPT_TRANSITION_DURATION,
  type PromptPosition,
} from "@/lib/prompt-transition";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import useSidebarStore from "@/stores/sidebar";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import useNewChatSendStore from "@/stores/new-chat-send";
import ChatProjectSelector from "@/components/projects/chat-project-selector";
import CloudAgentSelector from "@/components/chat/cloud-agent-selector";
import AmbientGlow from "@/components/chat/ambient-glow";
import { SEO } from "@/components/seo";
import frontendExtension from "@cloud";

/**
 * Unified chat workspace shared across `/new` and `/chat/:uuid`.
 *
 * Keeping one mounted composer and message viewport across the `/new` -> `/chat/:uuid`
 * handoff prevents prompt focus loss, Suspense flashes, and user-message remounts.
 */
const ChatWorkspace = () => {
  const { t } = useTranslation("chat");
  const { t: tLanding } = useTranslation("landing");
  const { items: cloudRuntimes, selectedUuid: selectedCloudRuntimeUuid } = frontendExtension.runtimeBridge.useRuntimeList();
  const [hasLocalDesktopTarget, setHasLocalDesktopTarget] = useState(() =>
    typeof getActiveLocalAgentTarget === "function" ? Boolean(getActiveLocalAgentTarget()) : false,
  );
  useEffect(() => {
    const onTargetChanged = () =>
      setHasLocalDesktopTarget(
        typeof getActiveLocalAgentTarget === "function" ? Boolean(getActiveLocalAgentTarget()) : false,
      );
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    return () => window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
  }, []);
  const activeCloudRuntime = useMemo(() => {
    if (frontendExtension.edition !== "cloud") return null;
    return (
      cloudRuntimes.find((r) => r.uuid === selectedCloudRuntimeUuid && r.status !== "terminated") ||
      cloudRuntimes.find((r) => r.status === "running") ||
      cloudRuntimes.find((r) => r.status !== "terminated") ||
      null
    );
  }, [cloudRuntimes, selectedCloudRuntimeUuid]);
  const params = useParams();
  const pathname = usePathname();
  const location = useLocation();
  const router = useRouter();
  const uuid = pathname === "/new" ? undefined : (params?.uuid as string | undefined);
  const isNewRoute = pathname === "/new" || uuid === "new";
  const onNewRouteRef = useRef(isNewRoute);
  onNewRouteRef.current = isNewRoute;
  const newSendControllerRef = useRef<AbortController | null>(null);
  const navigatedConversationRef = useRef<string | null>(null);

  const {
    messages,
    isLoading,
    isStreaming,
    isActivelyGenerating,
    sendMessage,
    fetchConversation,
    selectedModel,
    selectedModelType,
    selectedModelIsReasoning,
    selectedModelReasoningMode,
    selectedModelReasoningTiers,
    selectedModelDefaultReasoningEffort,
    useModelStartingLoading,
    setSelectedModel,
    setSelectedModelType,
    setCurrentMessage,
    setConversationId,
    currentMessage,
    conversationId,
    activeRequestId,
    abortController,
    cancelGeneration,
    reset,
    reasoningLevel,
    reasoningLevelByModel,
    setReasoningLevel,
    fetchModelDetails,
    chatMode,
    setChatMode,
    draftPrompt,
    setDraftPrompt,
  } = useChatStore();
  const { sandboxes, sandboxConversations, currentSandbox, linkConversationToSandbox, ensureSandboxes, pickSandbox } =
    useSandboxProjectsStore();
  const { token, user } = useAuthStore();
  const { recentModels, loadRecentModels } = useRecentModelsStore();

  const [isSendingFromNew, setIsSendingFromNew] = useState(false);
  const [newSendNonce, setNewSendNonce] = useState(0);
  const [createdFromNewUuid, setCreatedFromNewUuid] = useState<string | null>(null);
  const [sentMessageText, setSentMessageText] = useState("");
  const [trackedRouteKey, setTrackedRouteKey] = useState(() => (isNewRoute ? "__new__" : uuid || "__new__"));

  const currentRouteKey = isNewRoute ? "__new__" : (uuid || "__new__");
  if (trackedRouteKey !== currentRouteKey) {
    setTrackedRouteKey(currentRouteKey);
    if (isNewRoute || (uuid && createdFromNewUuid !== uuid)) {
      navigatedConversationRef.current = null;
      newSendControllerRef.current = null;
      setIsSendingFromNew(false);
      setSentMessageText("");
      setCreatedFromNewUuid(null);
    }
  }

  const isCreatedFromNewSession =
    (isNewRoute && isSendingFromNew) ||
    (Boolean(uuid) && createdFromNewUuid === uuid);
  const isLandingMode = isNewRoute && !isSendingFromNew;

  // Hydrate contextual prompt prefill from `?prompt=...` links (e.g., from Docs).
  useEffect(() => {
    if (!isNewRoute || !location.search) return;
    const prefill = new URLSearchParams(location.search).get("prompt");
    if (prefill && prefill.trim()) {
      setDraftPrompt(prefill);
    }
  }, [isNewRoute, location.search, setDraftPrompt]);

  // Let the workspace shell reserve its header as soon as the first message is sent,
  // not only after the route moves to /chat/<id> (that late switch shifted the content).
  const isSendingFromNewRoute = isNewRoute && isSendingFromNew;
  useLayoutEffect(() => {
    useNewChatSendStore.getState().setIsSendingFromNew(isSendingFromNewRoute);
  }, [isSendingFromNewRoute]);
  useLayoutEffect(
    () => () => useNewChatSendStore.getState().setIsSendingFromNew(false),
    []
  );

  const activeSessionKey = isCreatedFromNewSession
    ? `new-sending-${newSendNonce}`
    : isNewRoute
      ? "new-landing"
      : `chat-${uuid || ""}`;

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentContainerRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const latestTurnAnchorRef = useRef<HTMLDivElement>(null);
  const latestTurnSpacerRef = useRef<HTMLDivElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);
  const streamAnchorRef = useRef<HTMLDivElement | null>(null);
  const promptWrapperRef = useRef<HTMLDivElement>(null);
  const bottomGradientRef = useRef<HTMLDivElement>(null);
  const lastComposerPaddingRef = useRef<number>(144);

  const sendingPositionRef = useRef<PromptPosition | null>(null);
  const transitionEndsAtRef = useRef(0);
  const mountedRef = useRef(false);

  const programmaticScrollRef = useRef(false);
  const shouldAutoScrollRef = useRef(true);
  const suppressAutoScrollUntilRef = useRef(0);
  const lastUserScrollTimeRef = useRef(0);
  const isUserScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollTopRef = useRef(0);

  const fetchRef = useRef<string | null>(null);
  const previousMessageCountRef = useRef(0);
  const lastFetchedModelRef = useRef<string | null>(null);
  const streamedMessageIdsRef = useRef(new Set<string>());
  const streamedReplyParentsRef = useRef(new Set<string>());
  const localMessageKeysRef = useRef(new Set<string>());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    streamedMessageIdsRef.current.clear();
    streamedReplyParentsRef.current.clear();
    localMessageKeysRef.current.clear();
  }, [activeSessionKey]);

  useEffect(() => {
    if (!isStreaming) return;
    if (currentMessage?.uuid) streamedMessageIdsRef.current.add(currentMessage.uuid);
    // Live replies often have no UUID until completion. Their prompt remains
    // identifiable when the completed reply moves into the persisted list.
    const parent = currentMessage?.parent || messages.findLast((message) => message.role === "user")?.uuid;
    if (parent) streamedReplyParentsRef.current.add(parent);
  }, [activeSessionKey, isStreaming, currentMessage?.uuid, currentMessage?.parent, messages]);

  const updateLatestTurnSpace = useCallback(() => {
    const container = scrollContainerRef.current;
    const content = contentContainerRef.current;
    const anchor = latestTurnAnchorRef.current;
    const spacer = latestTurnSpacerRef.current;
    if (!container || !content || !spacer) return;

    const padding = getComputedStyle(content);
    // Reserve a viewport for the latest prompt and answer, even while loading.
    // Layout offsets stay stable during message entrance animations.
    // Measure with fractional rects (offsetTop rounds to integers) and floor the result:
    // rounding up here left the content 1px taller than the viewport, which showed a
    // scrollbar on a conversation that fits. Rects stay correct inside the handoff
    // transform because both elements share it.
    const turnHeight = anchor
      ? spacer.getBoundingClientRect().top - anchor.getBoundingClientRect().top
      : 0;
    const height = anchor
      ? Math.max(
          0,
          Math.floor(
            container.clientHeight -
              turnHeight -
              parseFloat(padding.paddingTop) -
              parseFloat(padding.paddingBottom) -
              1
          )
        )
      : 0;
    const nextHeight = `${height}px`;
    if (spacer.style.height !== nextHeight) spacer.style.height = nextHeight;
  }, []);

  useLayoutEffect(() => {
    if (!isLandingMode) {
      updateLatestTurnSpace();
    }
  });

  useLayoutEffect(() => {
    if (isLandingMode) return;
    const promptEl = promptWrapperRef.current;
    const content = contentContainerRef.current;
    if (!promptEl || !content) return;

    const syncComposerInset = () => {
      const composerHeight = Math.ceil(promptEl.offsetHeight);
      if (composerHeight <= 0) return;

      const container = scrollContainerRef.current;
      const nextPadding = Math.max(128, composerHeight + 40);
      const nextGradientHeight = Math.max(140, composerHeight + 44);
      const prevPadding = lastComposerPaddingRef.current;
      const distanceFromBottom = container
        ? container.scrollHeight - container.clientHeight - container.scrollTop
        : Infinity;
      const keepAtBottom =
        nextPadding > prevPadding &&
        (distanceFromBottom <= 48 || shouldAutoScrollRef.current) &&
        Date.now() >= suppressAutoScrollUntilRef.current;

      content.style.paddingBottom = `${nextPadding}px`;
      if (bottomGradientRef.current) {
        bottomGradientRef.current.style.height = `${nextGradientHeight}px`;
      }
      lastComposerPaddingRef.current = nextPadding;
      updateLatestTurnSpace();

      if (keepAtBottom && container) {
        programmaticScrollRef.current = true;
        container.scrollTop = container.scrollHeight;
        requestAnimationFrame(() => {
          programmaticScrollRef.current = false;
        });
      }
    };

    syncComposerInset();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncComposerInset);
    observer.observe(promptEl);
    return () => {
      observer.disconnect();
    };
  }, [isLandingMode, activeSessionKey, updateLatestTurnSpace]);

  useLayoutEffect(() => {
    if (activeSessionKey === "new-landing") {
      navigatedConversationRef.current = null;
      sendingPositionRef.current = null;
      fetchRef.current = null;
      previousMessageCountRef.current = 0;
      reset();
    }
  }, [activeSessionKey, reset]);

  useLayoutEffect(() => {
    const element = promptWrapperRef.current;
    if (!element) return;

    if (activeSessionKey === "new-landing") {
      const transition = takePromptTransition(NEW_CHAT_TRANSITION_ID);
      if (!transition) {
        delete element.dataset.composerHandoff;
        return;
      }
      element.dataset.composerHandoff = "true";
      const elapsed = promptAnimationTime() - (transition.endsAt - PROMPT_TRANSITION_DURATION);
      const promptAnimation = animatePromptPosition(element, transition.position, PROMPT_TRANSITION_DURATION, elapsed);
      return () => {
        promptAnimation?.cancel();
      };
    }

    if (activeSessionKey.startsWith("new-sending-")) {
      const position = sendingPositionRef.current;
      if (!position) return;
      element.dataset.composerHandoff = "true";
      const elapsed = promptAnimationTime() - (transitionEndsAtRef.current - PROMPT_TRANSITION_DURATION);
      const promptAnimation = animatePromptPosition(element, position, PROMPT_TRANSITION_DURATION, elapsed);
      const messageAnimation = contentContainerRef.current
        ? animatePromptPosition(contentContainerRef.current, position, PROMPT_TRANSITION_DURATION, elapsed)
        : null;
      // The handoff transform pushes the messages below the viewport for a moment; without
      // this the scroller briefly shows a scrollbar for overflow that is only visual.
      const scroller = scrollContainerRef.current;
      const restoreOverflow = () => {
        if (scroller) scroller.style.overflowY = "";
      };
      if (scroller && messageAnimation) {
        scroller.style.overflowY = "hidden";
        messageAnimation.addEventListener("finish", restoreOverflow);
        messageAnimation.addEventListener("cancel", restoreOverflow);
      }
      return () => {
        promptAnimation?.cancel();
        messageAnimation?.cancel();
        restoreOverflow();
      };
    }

    if (uuid && uuid !== "new") {
      const transition = takePromptTransition(uuid);
      if (!transition) {
        delete element.dataset.composerHandoff;
        return;
      }
      element.dataset.composerHandoff = "true";
      const elapsed = promptAnimationTime() - (transition.endsAt - PROMPT_TRANSITION_DURATION);
      const promptAnimation = animatePromptPosition(element, transition.position, PROMPT_TRANSITION_DURATION, elapsed);
      return () => {
        promptAnimation?.cancel();
      };
    }
  }, [activeSessionKey, uuid]);

  const navigateToConversation = useCallback(
    (id: string, message = sentMessageText) => {
      if (!mountedRef.current || navigatedConversationRef.current || !id || id.startsWith("temp-")) return;
      navigatedConversationRef.current = id;
      setCreatedFromNewUuid(id);
      document.body.classList.remove("nav-from-home");
      const previewTitle = message.replace(/[\r\n\t]+/g, " ").trim().slice(0, 35) || tLanding("home.newConversation");
      useWorkspaceTabsStore.getState().openChatTab(id, previewTitle);
      router.push(`/chat/${id}`);
    },
    [router, sentMessageText, tLanding]
  );

  useEffect(() => {
    if (isNewRoute && isSendingFromNew && conversationId && abortController &&
      abortController === newSendControllerRef.current) {
      navigateToConversation(conversationId);
    }
  }, [isNewRoute, isSendingFromNew, conversationId, abortController, navigateToConversation]);

  // Auto-detect if conversation belongs to a workspace sandbox and activate Code mode
  useEffect(() => {
    if (!uuid || uuid === "new") return;
    const store = useSandboxProjectsStore.getState();
    const matchingSandbox = store.sandboxes.find(
      (s) => s.conversation === uuid || (store.sandboxConversations[s.uuid] || []).includes(uuid)
    );
    if (matchingSandbox) {
      if (chatMode !== "code") {
        setChatMode("code");
      }
      if (store.currentSandbox?.uuid !== matchingSandbox.uuid) {
        void pickSandbox(matchingSandbox.uuid);
      }
    }
  }, [uuid, sandboxes, sandboxConversations, chatMode, setChatMode, pickSandbox]);

  useEffect(() => {
    if (uuid && uuid !== "new") {
      if (createdFromNewUuid === uuid) {
        if (useChatStore.getState().skipFetchConversationId === uuid) {
          useChatStore.setState({ skipFetchConversationId: null });
        }
        fetchRef.current = uuid;
        return;
      }

      const skipFetchId = useChatStore.getState().skipFetchConversationId;
      if (skipFetchId === uuid) {
        useChatStore.setState({ skipFetchConversationId: null });
        fetchRef.current = uuid;
        return;
      }
      if (fetchRef.current === uuid) return;

      const currentStore = useChatStore.getState();
      const isAlreadyActive =
        currentStore.conversationId === uuid && (currentStore.messages.length > 0 || currentStore.isStreaming);
      if (isAlreadyActive) {
        fetchRef.current = uuid;
        return;
      }

      previousMessageCountRef.current = 0;
      shouldAutoScrollRef.current = true;
      lastUserScrollTimeRef.current = 0;
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: "auto" });

      useChatStore.getState().switchConversation(uuid);
      fetchRef.current = uuid;

      const hasCachedMessages = (useChatStore.getState().conversationCache[uuid]?.messages?.length ?? 0) > 0;
      fetchConversation(uuid, { silent: hasCachedMessages });
    } else if (isNewRoute && !navigatedConversationRef.current) {
      setConversationId(null);
      fetchRef.current = "new";
    }

    return () => {
      const currentStoreState = useChatStore.getState();
      if (currentStoreState.isStreaming) {
        return;
      }
      if (isNewRoute) fetchRef.current = null;
    };
  }, [uuid, isNewRoute, createdFromNewUuid, setConversationId, fetchConversation]);

  useEffect(() => {
    if (uuid && uuid !== "new") {
      const sidebarConv = useSidebarStore.getState().conversations.find((c) => c.uuid === uuid);
      useWorkspaceTabsStore.getState().openChatTab(uuid, sidebarConv?.title);
    }
  }, [uuid]);

  useEffect(() => {
    if (uuid && uuid !== "new" && conversationId === uuid && messages.length > 0) {
      const { tabs, splitTabs, updateChatTabTitle } = useWorkspaceTabsStore.getState();
      const currentTab = [...tabs, ...splitTabs].find(
        (tab) => tab.type === "chat" && tab.conversationUuid === uuid
      );
      if (currentTab) {
        const isGeneric =
          !currentTab.title ||
          currentTab.title === "Conversation" ||
          currentTab.title === "New Chat" ||
          currentTab.title === "New Conversation" ||
          currentTab.title.startsWith("New Conversation");

        if (isGeneric) {
          const sidebarConv = useSidebarStore.getState().conversations.find((c) => c.uuid === uuid);
          if (
            sidebarConv?.title &&
            sidebarConv.title !== "New Conversation" &&
            sidebarConv.title !== "Conversation" &&
            sidebarConv.title !== "Untitled Conversation"
          ) {
            updateChatTabTitle(uuid, sidebarConv.title);
          } else {
            const firstUserMsg = messages.find((m) => m.role === "user");
            if (firstUserMsg?.content) {
              const clean = firstUserMsg.content
                .replace(/^[\s#>*_`~-]+/, "")
                .replace(/[\r\n\t]+/g, " ")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 35);
              if (clean) {
                updateChatTabTitle(uuid, clean);
              }
            }
          }
        }
      }
    }
  }, [uuid, messages, conversationId]);

  useEffect(() => {
    if (token) {
      void loadRecentModels(token);
      if (isNewRoute) {
        void ensureSandboxes();
      }
    }
  }, [token, isNewRoute, loadRecentModels, ensureSandboxes]);

  useEffect(() => {
    if (!selectedModel) {
      useChatStore.getState().setSelectedModelIsReasoning(false);
      return;
    }
    if (lastFetchedModelRef.current === selectedModel) return;
    lastFetchedModelRef.current = selectedModel;
    void useChatStore.getState().fetchModelDetails(selectedModel);
  }, [selectedModel]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || isLandingMode) return;

    const handleScroll = () => {
      const currentScrollTop = container.scrollTop;
      const distanceFromBottom = container.scrollHeight - container.clientHeight - currentScrollTop;

      if (distanceFromBottom <= 80 && Date.now() >= suppressAutoScrollUntilRef.current) {
        shouldAutoScrollRef.current = true;
        isUserScrollingRef.current = false;
      } else if (!programmaticScrollRef.current) {
        if (currentScrollTop < lastScrollTopRef.current - 15) {
          shouldAutoScrollRef.current = false;
          isUserScrollingRef.current = true;
        }
      }
      lastScrollTopRef.current = currentScrollTop;
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < -10) {
        const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
        if (distanceFromBottom > 30) {
          shouldAutoScrollRef.current = false;
          isUserScrollingRef.current = true;
        }
      } else if (e.deltaY > 10) {
        const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
        if (distanceFromBottom <= 120) {
          shouldAutoScrollRef.current = true;
          isUserScrollingRef.current = false;
        }
      }
    };

    let touchStartY = 0;
    const handleTouchStart = (e: TouchEvent) => {
      touchStartY = e.touches[0]?.clientY ?? 0;
    };
    const handleTouchMove = (e: TouchEvent) => {
      const currentY = e.touches[0]?.clientY ?? 0;
      const deltaY = currentY - touchStartY;
      if (deltaY > 20) {
        const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
        if (distanceFromBottom > 30) {
          shouldAutoScrollRef.current = false;
          isUserScrollingRef.current = true;
        }
      } else if (deltaY < -20) {
        const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
        if (distanceFromBottom <= 120) {
          shouldAutoScrollRef.current = true;
          isUserScrollingRef.current = false;
        }
      }
    };

    const handleActivityInteraction = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest("[data-execution-group]")) return;
      shouldAutoScrollRef.current = false;
      isUserScrollingRef.current = true;
      suppressAutoScrollUntilRef.current = Date.now() + 500;
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    container.addEventListener("wheel", handleWheel, { passive: true });
    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    container.addEventListener("touchmove", handleTouchMove, { passive: true });
    container.addEventListener("pointerdown", handleActivityInteraction, { passive: true });
    container.addEventListener("click", handleActivityInteraction);
    return () => {
      container.removeEventListener("scroll", handleScroll);
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("pointerdown", handleActivityInteraction);
      container.removeEventListener("click", handleActivityInteraction);
    };
  }, [isLandingMode]);

  useEffect(() => {
    if (isLandingMode) return;
    const prev = previousMessageCountRef.current;
    const hasNewMessages = messages.length > prev;
    previousMessageCountRef.current = messages.length;

    if (!hasNewMessages) return;
    if (!shouldAutoScrollRef.current || Date.now() < suppressAutoScrollUntilRef.current) return;

    const container = scrollContainerRef.current;
    if (container) {
      programmaticScrollRef.current = true;
      container.scrollTop = container.scrollHeight;
      requestAnimationFrame(() => {
        if (container && shouldAutoScrollRef.current) {
          container.scrollTop = container.scrollHeight;
        }
        programmaticScrollRef.current = false;
      });
    }
  }, [messages.length, isLandingMode]);

  useEffect(() => {
    if (isLandingMode || !isStreaming) return;
    if (shouldAutoScrollRef.current && Date.now() >= suppressAutoScrollUntilRef.current && scrollContainerRef.current) {
      programmaticScrollRef.current = true;
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
  }, [isLandingMode, isStreaming, currentMessage]);

  useEffect(() => {
    if (isLandingMode) return;
    const el = contentContainerRef.current;
    const container = scrollContainerRef.current;
    if (!el || !container || typeof ResizeObserver === "undefined") return;

    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      updateLatestTurnSpace();
      if (shouldAutoScrollRef.current && isStreaming && Date.now() >= suppressAutoScrollUntilRef.current) {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (shouldAutoScrollRef.current && isStreaming && Date.now() >= suppressAutoScrollUntilRef.current && container) {
            programmaticScrollRef.current = true;
            container.scrollTop = container.scrollHeight;
            requestAnimationFrame(() => {
              programmaticScrollRef.current = false;
            });
          }
        });
      }
    });

    observer.observe(el);
    observer.observe(container);
    if (messagesContainerRef.current) observer.observe(messagesContainerRef.current);
    return () => {
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [updateLatestTurnSpace, activeSessionKey, isLandingMode, isLoading, isStreaming]);

  useEffect(() => {
    const timerRef = scrollTimeoutRef;
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!conversationId || !activeRequestId || !isStreaming || isActivelyGenerating || abortController) return;

    const authToken = token || (typeof window !== "undefined" ? localStorage.getItem("token") : null);
    if (!authToken) return;

    const subscription = subscribeToRequest({
      requestId: activeRequestId,
      token: authToken,
      apiUrl: env.API_URL,
      headers: workspaceHeaders(),
      onSnapshot: (requestData) => {
        const modelType = requestData.model_type === "image" ? "image" : "text";
        if (modelType !== "text") return;
        useChatStore.getState().setConversationGenerating(conversationId, true);
        const store = useChatStore.getState();
        if (store.conversationId === conversationId && !(store.generatingConversations?.[conversationId] && (store.isActivelyGenerating || store.abortController))) {
          const partialContent = requestData.partial_content ?? "";
          const partialThinking = requestData.partial_thinking ?? "";
          const phases = requestData.phases || [];
          const toolCalls = requestData.tool_calls || [];
          if (partialContent || partialThinking || phases.length || toolCalls.length) {
            useChatStore.setState((state) => ({
              isStreaming: true,
              useModelStartingLoading: false,
              currentMessage: mergeRequestUpdateMessage(state.currentMessage, requestData),
            }));
          }
        }
      },
      onDelta: (streamData) => {
        const modelType = streamData.model_type === "image" ? "image" : "text";
        if (modelType !== "text") return false;
        useChatStore.getState().setConversationGenerating(conversationId, true);
        const store = useChatStore.getState();
        if (store.conversationId === conversationId && !(store.generatingConversations?.[conversationId] && (store.isActivelyGenerating || store.abortController))) {
          let needsSync = false;
          useChatStore.setState((state) => {
            const res = applyRequestStreamDelta(state.currentMessage, streamData);
            needsSync = res.needsSync;
            return {
              isStreaming: true,
              useModelStartingLoading: false,
              currentMessage: res.message,
            };
          });
          return needsSync;
        }
        return false;
      },
      onTitle: (title, convId) => {
        useSidebarStore.getState().setConversationTitle(convId || conversationId, title);
      },
      onTerminal: () => {
        useChatStore.getState().setConversationGenerating(conversationId, false);
        void fetchConversation(conversationId, { silent: true });
      },
    });

    return () => {
      subscription.close();
    };
  }, [conversationId, activeRequestId, isStreaming, isActivelyGenerating, abortController, fetchConversation, setCurrentMessage, token]);

  const currentMessageUuid = currentMessage?.uuid;

  const hasCurrentMessageContent = Boolean(
    currentMessage &&
      (currentMessage.content ||
        currentMessage.thinking ||
        currentMessage.tool_calls?.length ||
        currentMessage.phases?.length ||
        currentMessage.images?.length ||
        currentMessage.content_blocks?.length),
  );

  // Cold start: the environment's machine is being reserved/booted, or its setup script is running.
  const isRuntimeStarting =
    frontendExtension.edition === "cloud" &&
    !hasLocalDesktopTarget &&
    ((Boolean(activeCloudRuntime) &&
      ["pending", "provisioning", "starting"].includes(activeCloudRuntime?.status || "")) ||
      (isStreaming &&
        !hasCurrentMessageContent &&
        (chatMode === "code" || Boolean(currentSandbox)) &&
        (!activeCloudRuntime || activeCloudRuntime.status === "stopped")));
  const isEnvSettingUp = currentSandbox?.setup_status === "running";
  const isEnvCreating = isEnvSettingUp || isRuntimeStarting;

  const conversationChain = useMemo<Message[]>(() => {
    if (!messages.length) return [];
    const sorted = [...messages].sort(
      (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    );

    const chain: Message[] = [];
    for (const msg of sorted) {
      const prev = chain[chain.length - 1];
      if (
        prev &&
        msg.role === "assistant" &&
        prev.role === "assistant" &&
        Boolean(msg.parent) &&
        msg.parent === prev.parent
      ) {
        const prevTools = prev.tool_calls?.length || 0;
        const currTools = msg.tool_calls?.length || 0;
        const prevLen = (prev.content?.length || 0) + (prev.thinking?.length || 0);
        const currLen = (msg.content?.length || 0) + (msg.thinking?.length || 0);
        if (currTools > prevTools || (currTools === prevTools && currLen >= prevLen)) {
          chain[chain.length - 1] = msg;
        }
      } else {
        chain.push(msg);
      }
    }

    if (isStreaming && currentMessageUuid && chain[chain.length - 1]?.uuid === currentMessageUuid) {
      chain.pop();
    }

    return chain;
  }, [messages, isStreaming, currentMessageUuid]);

  const lastChainUuidRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    lastChainUuidRef.current = conversationChain[conversationChain.length - 1]?.uuid;
  }, [conversationChain]);

  const onSendNew = useCallback(
    async (message: string, files?: File[]) => {
      const trimmed = message.trim();
      if (isSendingFromNew || (!trimmed && (!files || files.length === 0))) return;
      if (!user || !token) return;

      if (promptWrapperRef.current) {
        sendingPositionRef.current = promptPosition(promptWrapperRef.current);
      }
      clearPromptTransition();
      transitionEndsAtRef.current = promptAnimationTime() + PROMPT_TRANSITION_DURATION;
      navigatedConversationRef.current = null;
      setCreatedFromNewUuid(null);
      setSentMessageText(trimmed);
      if (draftPrompt) setDraftPrompt(null);
      setNewSendNonce((n) => n + 1);
      // Same batch as the local state so the shell mounts its header in the same commit.
      useNewChatSendStore.getState().setIsSendingFromNew(true);
      setIsSendingFromNew(true);

      try {
        const currentSandboxUuid = currentSandbox?.uuid;
        const sending = sendMessage(message, undefined, undefined, null, files);
        const controller = useChatStore.getState().abortController;
        newSendControllerRef.current = controller;
        const newUuid = await sending;
        if (currentSandboxUuid && newUuid && !newUuid.startsWith("temp-")) {
          linkConversationToSandbox(currentSandboxUuid, newUuid);
        }
        if (!mountedRef.current || !onNewRouteRef.current || navigatedConversationRef.current ||
          newSendControllerRef.current !== controller) return;
        if (controller?.signal.aborted) {
          setIsSendingFromNew(false);
          clearPromptTransition();
          if (!useChatStore.getState().conversationId) reset();
          return;
        }
        if (!newUuid || newUuid.startsWith("temp-")) {
          throw new Error(useChatStore.getState().error || tLanding("home.errors.createConversationFailed"));
        }
        if (useChatStore.getState().conversationId === newUuid) navigateToConversation(newUuid, trimmed);
      } catch (err: any) {
        if (!mountedRef.current || !onNewRouteRef.current || navigatedConversationRef.current) return;
        setIsSendingFromNew(false);
        setSentMessageText("");
        clearPromptTransition();
        if (!useChatStore.getState().conversationId) {
          reset();
        }
        toaster.create({
          title: tLanding("home.errors.messageFailedTitle"),
          description: err?.message || tLanding("home.errors.messageFailedDescription"),
          type: "error",
        });
      }
    },
    [
      isSendingFromNew,
      user,
      token,
      draftPrompt,
      setDraftPrompt,
      currentSandbox?.uuid,
      sendMessage,
      linkConversationToSandbox,
      navigateToConversation,
      reset,
      tLanding,
    ]
  );

  const onSendConversation = useCallback(
    async (content: string, files?: File[]) => {
      if (!uuid || uuid === "new") return;
      const parentId = conversationId === uuid ? lastChainUuidRef.current : undefined;
      shouldAutoScrollRef.current = true;
      isUserScrollingRef.current = false;
      lastUserScrollTimeRef.current = 0;
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
        scrollTimeoutRef.current = null;
      }

      const container = scrollContainerRef.current;
      if (container) {
        programmaticScrollRef.current = true;
        container.scrollTop = container.scrollHeight;
        requestAnimationFrame(() => {
          programmaticScrollRef.current = false;
        });
      }

      if (draftPrompt) setDraftPrompt(null);
      await sendMessage(content, parentId, undefined, uuid, files);
    },
    [sendMessage, draftPrompt, setDraftPrompt, uuid, conversationId]
  );

  const onSend = useCallback(
    (content: string, files?: File[]) => {
      if (isLandingMode) {
        return onSendNew(content, files);
      }
      return onSendConversation(content, files);
    },
    [isLandingMode, onSendNew, onSendConversation]
  );

  const filteredChain = useMemo(
    () =>
      conversationChain.filter(
        (msg) =>
          msg.content ||
          msg.thinking ||
          msg.thinkingSegments?.length ||
          (msg.type === "image" && msg.images?.length) ||
          (msg.images && msg.images.length > 0) ||
          (msg.content_blocks && msg.content_blocks.length > 0) ||
          msg.tool_calls?.length ||
          msg.phases?.length ||
          msg.error
      ),
    [conversationChain]
  );

  useEffect(() => {
    for (const msg of filteredChain) {
      if (msg.clientKey || (msg.uuid && msg.uuid.startsWith("temp-"))) {
        localMessageKeysRef.current.add(msg.clientKey || msg.uuid || "");
      }
    }
  }, [filteredChain]);

  const showInitialLoading = !isNewRoute && isLoading && filteredChain.length === 0;
  const latestTurnIndex = useMemo(() => {
    const lastUserIndex = filteredChain.findLastIndex((message) => message.role === "user");
    return lastUserIndex >= 0 ? lastUserIndex : filteredChain.length - 1;
  }, [filteredChain]);

  const isLiveTextStream =
    isStreaming &&
    currentMessage?.type === "text" &&
    (currentMessage.content ||
      currentMessage.thinking ||
      currentMessage.tool_calls?.length ||
      currentMessage.phases?.length ||
      currentMessage.images?.length ||
      currentMessage.content_blocks?.length ||
      false);

  const workspaceRepoSlugs = useWorkspaceRepoSlugs();
  const defaultRepo = extractGitHubRepoSlug(currentSandbox?.repo_full_name) ||
    extractGitHubRepoSlug(currentSandbox?.repo_url) || undefined;
  const prSummaries = useMemo(
    () => collectChatPullRequestSummaries(filteredChain, workspaceRepoSlugs, defaultRepo),
    [filteredChain, workspaceRepoSlugs, defaultRepo],
  );
  const livePrSummaries = useMemo(
    () => isLiveTextStream && currentMessage
      ? collectChatPullRequestSummaries([currentMessage], workspaceRepoSlugs, defaultRepo, prSummaries.seen)
          .linksByMessage.get(currentMessage)
      : undefined,
    [isLiveTextStream, currentMessage, workspaceRepoSlugs, defaultRepo, prSummaries.seen],
  );

  const showLivePlaceholder =
    isStreaming &&
    !isLiveTextStream &&
    (!currentMessage ||
      (!currentMessage.content &&
        !currentMessage.thinking &&
        !currentMessage.tool_calls?.length &&
        !currentMessage.phases?.length));

  if (isNewRoute && (!user || !token)) {
    return <Navigate replace to={`/${location.search}${location.hash}`} />;
  }

  return (
    <div className="isolate relative flex flex-col flex-1 h-full min-h-0 overflow-hidden">
      {isNewRoute && <SEO title={tLanding("home.newConversation")} noindex={true} />}
      {(isNewRoute || isCreatedFromNewSession) && <AmbientGlow isSending={!isLandingMode} />}

      {!isLandingMode && (
        <div
          id="chat-scroll-container"
          className="flex-1 overflow-y-auto overflow-x-hidden"
          ref={scrollContainerRef}
          // Reserve the scrollbar width on both edges so the content width never changes when
          // the scrollbar appears or disappears (the latest-turn spacer keeps the content right at
          // the viewport height, so it can toggle for a frame and shift the centered messages
          // sideways). both-edges keeps the column centered under the composer.
          style={{
            willChange: "scroll-position",
            WebkitOverflowScrolling: "touch",
            overflowAnchor: "none",
          }}
        >
          <div
            ref={contentContainerRef}
            className="relative mx-auto flex w-full max-w-4xl min-w-0 flex-1 flex-col px-5 pb-28 pt-6 md:px-6 md:pb-36"
          >
            {showInitialLoading ? (
              <div className="chat-enter flex items-center justify-center flex-1 h-full py-20" style={{ animationDelay: "180ms" }}>
                <LuLoader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <div
                key={activeSessionKey}
                ref={messagesContainerRef}
                className="min-w-0 flex flex-col"
              >
                {filteredChain.map((msg, index) => {
                  const renderKey = msg.clientKey || msg.uuid || `msg-${msg.created_at}-${msg.role}`;
                  const isLocallyCreated =
                    isCreatedFromNewSession ||
                    Boolean(msg.clientKey) ||
                    Boolean(msg.uuid && msg.uuid.startsWith("temp-")) ||
                    localMessageKeysRef.current.has(renderKey) ||
                    streamedMessageIdsRef.current.has(msg.uuid || "") ||
                    (msg.role === "assistant" && streamedReplyParentsRef.current.has(msg.parent || ""));

                  return (
                    <div
                      key={renderKey}
                      className={cn(
                        "mb-2 w-full min-w-0",
                        !isLocallyCreated && "chat-enter"
                      )}
                      style={isLocallyCreated ? undefined : { animationDelay: `${180 + Math.min(index, 5) * 100}ms` }}
                      ref={index === latestTurnIndex ? latestTurnAnchorRef : undefined}
                    >
                      <ChatMessage message={msg} pullRequestSummaries={prSummaries.linksByMessage.get(msg)} />
                    </div>
                  );
                })}

                {isStreaming && (
                  <div
                    className={cn(
                      "flex flex-col self-stretch w-full min-w-0 overflow-hidden",
                      !isCreatedFromNewSession && "chat-enter"
                    )}
                    style={
                      isCreatedFromNewSession
                        ? undefined
                        : { animationDelay: `${180 + Math.min(filteredChain.length, 5) * 100}ms` }
                    }
                  >
                    {isLiveTextStream && currentMessage ? (
                      <div className="mb-2 w-full min-w-0" ref={streamAnchorRef}>
                        <ChatMessage
                          key="live-stream-message"
                          message={currentMessage}
                          pullRequestSummaries={livePrSummaries}
                          isLive
                        />
                      </div>
                    ) : showLivePlaceholder || useModelStartingLoading ? (
                      <div ref={streamAnchorRef} className="inline-flex items-center gap-2.5 px-1 py-2">
                        <ChatLoadingDots />
                        {isEnvCreating && (
                          <span className="text-xs font-medium text-muted-foreground animate-pulse">
                            {isRuntimeStarting
                              ? t("composer.reservingEnvironment", { defaultValue: "Reserving environment..." })
                              : t("composer.settingUpEnvironment", { defaultValue: "Setting up environment..." })}
                          </span>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            )}
            <div ref={latestTurnSpacerRef} aria-hidden="true" className="w-full shrink-0 pointer-events-none" />
            <div ref={bottomAnchorRef} className="h-px w-full pointer-events-none opacity-0" />
          </div>
        </div>
      )}

      {!isLandingMode && (
        <div
          ref={bottomGradientRef}
          className="absolute bottom-0 left-0 right-0 h-[140px] pointer-events-none z-10 bg-gradient-to-t from-background via-background/40 to-transparent"
        />
      )}

      <div
        className={cn(
          isLandingMode
            ? "relative z-10 flex-1 flex flex-col items-center justify-center w-full max-w-4xl mx-auto min-h-0 gap-3.5"
            : "contents"
        )}
      >
        {isLandingMode && (
          <div
            className="chat-enter flex w-full max-w-2xl items-center justify-between gap-2 px-3 sm:max-w-[700px] sm:px-4"
            style={{ animationDelay: "100ms" }}
          >
            <ChatProjectSelector />
            <CloudAgentSelector vmAttached={Boolean(currentSandbox)} />
          </div>
        )}

        <div
          ref={promptWrapperRef}
          data-chat-composer={isLandingMode ? "home" : "conversation"}
          className={cn(
            "w-full prompt-input-transition",
            isLandingMode && "mx-auto max-w-2xl sm:max-w-[700px] px-3 sm:px-4"
          )}
          style={
            isLandingMode
              ? undefined
              : {
                  maxWidth: "56rem",
                  position: "absolute",
                  paddingLeft: "1rem",
                  paddingRight: "1rem",
                  bottom: "1rem",
                  left: 0,
                  right: 0,
                  margin: "auto",
                  zIndex: 20,
                }
          }
        >
          <PromptInput
            compact={isLandingMode}
            className={cn("prompt-input-transition w-full", isLandingMode && "chat-enter chat-enter--composer")}
            style={isLandingMode ? { animationDelay: "340ms" } : undefined}
            initialValue={draftPrompt || undefined}
            onSend={onSend}
            loading={isLandingMode ? false : (isSendingFromNew && !conversationId) || isStreaming || isActivelyGenerating}
            onCancel={() => {
              if (isNewRoute && !useChatStore.getState().conversationId) {
                setIsSendingFromNew(false);
                setSentMessageText("");
                void cancelGeneration().finally(() => {
                  if (!useChatStore.getState().conversationId) {
                    reset();
                  }
                });
                return;
              }
              void cancelGeneration();
            }}
            placeholder={
              isLandingMode
                ? chatMode === "code"
                  ? tLanding("home.prompt.codePlaceholder")
                  : tLanding("home.prompt.chatPlaceholder")
                : chatMode === "code"
                  ? t("composer.codePlaceholder")
                  : t("composer.chatPlaceholder")
            }
            mobilePlaceholder={
              isLandingMode
                ? chatMode === "code"
                  ? tLanding("home.prompt.codeMobilePlaceholder")
                  : tLanding("home.prompt.chatMobilePlaceholder")
                : chatMode === "code"
                  ? t("composer.codeMobilePlaceholder")
                  : t("composer.chatMobilePlaceholder")
            }
            currentModel={selectedModel}
            modelType={selectedModelType === "image" ? "image" : "text"}
            recentModels={recentModels}
            onSelectModel={(model) => {
              setSelectedModel(model);
              const recent = recentModels.find((m) => {
                const identifier = m?.name
                  ? formatModelIdentifier(m.name)
                  : formatModelIdentifier(m?.model, m?.tag);
                return identifier === model;
              });
              const resolvedType = recent?.model_type ?? recent?.modelType ?? recent?.type;
              if (resolvedType === "text" || resolvedType === "image") setSelectedModelType(resolvedType);
              void fetchModelDetails(model);
            }}
            reasoningLevel={reasoningLevel}
            reasoningLevelByModel={reasoningLevelByModel}
            setReasoningLevel={setReasoningLevel}
            showReasoningOptions={selectedModelIsReasoning}
            reasoningMode={selectedModelReasoningMode}
            reasoningTiers={selectedModelReasoningTiers}
            defaultReasoningEffort={selectedModelDefaultReasoningEffort}
          />
        </div>
      </div>
    </div>
  );
};

export default ChatWorkspace;
