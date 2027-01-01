import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { Provider } from "@/app/provider";
import { LoadingDots } from "@/components/loading-dots";
import { env } from "@/lib/env";
import { captureAttributionFromWindow } from "@/lib/attribution";
import useAuthStore from "@/stores/auth";
import useChatStore from "@/stores/chat";
import { DEFAULT_CHAT_MODEL } from "@/lib/default-models";
import useLlmSetupStore from "@/stores/llm-setup";
import useWorkspacesStore from "@/stores/workspaces";
import frontendExtension from "@cloud";

const Home = lazy(() => import("@/app/page"));
const DesktopAuthScreen = lazy(() => import("@/components/desktop/desktop-auth-screen"));
const ChatWorkspace = lazy(() => import("@/components/chat/chat-workspace"));
const Project = lazy(() => import("@/app/projects/[slug]/page"));
const WorkspaceInvitations = lazy(() => import("@/app/workspaces/invitations/page"));
const Docs = lazy(() => import("@/app/docs/page"));
const Issues = lazy(() => import("@/app/issues/page"));
const PullRequests = lazy(() => import("@/app/pull-requests/page"));
const MCPOAuthCallback = lazy(() => import("@/app/integrations/oauth/callback"));
const Integrations = lazy(() => import("@/app/integrations/page"));
const ChangelogPage = lazy(() => import("@/app/changelog/page"));
const DownloadPage = lazy(() => import("@/app/download/page"));
import Terms from "@/app/terms-of-service/page";
import Privacy from "@/app/privacy-policy/page";
const NotFound = lazy(() => import("@/app/not-found"));

function LegacyWorkspaceRedirect() {
  const location = useLocation();
  return <Navigate replace to={`${location.pathname.replace(/^\/workspaces/, "/projects")}${location.search}${location.hash}`} />;
}

function LegacyConnectorsRedirect({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate replace to={`${to}${location.search}${location.hash}`} />;
}

function NavigationEffects() {
  const { pathname } = useLocation();
  useEffect(() => { captureAttributionFromWindow(); }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.nrDesktop?.isDesktop);
}

function HomeRoute() {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const location = useLocation();
  if (user && token) {
    return <Navigate replace to={`/new${location.search}${location.hash}`} />;
  }
  if (isDesktopRuntime()) {
    return <DesktopAuthScreen />;
  }
  return <Home />;
}

/**
 * Keeps the selected model on one the current workspace can actually run. Every workspace has OpenCode's
 * free models (no key or sign-in), so there is always one: the default when it is usable, else the first.
 */
function useKeepUsableModel(enabled: boolean): void {
  const workspaceUuid = useWorkspacesStore((s) => s.currentWorkspaceUuid);
  const hasLoadedWorkspaces = useWorkspacesStore((s) => s.hasLoaded);
  const status = useLlmSetupStore((s) => s.status);
  const statusWorkspace = useLlmSetupStore((s) => s.workspaceUuid);
  const fetchStatus = useLlmSetupStore((s) => s.fetchStatus);

  useEffect(() => {
    if (enabled && !hasLoadedWorkspaces) void useWorkspacesStore.getState().fetchWorkspaces();
  }, [enabled, hasLoadedWorkspaces]);

  useEffect(() => {
    if (enabled && workspaceUuid) void fetchStatus(workspaceUuid);
  }, [enabled, workspaceUuid, fetchStatus]);

  const current = enabled && statusWorkspace === workspaceUuid ? status : null;

  useEffect(() => {
    if (!current || current.usable_models.length === 0) return;
    // usable_models is capped; only correct the selection when it is the full list.
    if (current.usable_model_count > current.usable_models.length) return;
    const chat = useChatStore.getState();
    if (!current.usable_models.some((m) => m.name === chat.selectedModel)) {
      const preferred = current.usable_models.find((m) => m.name === DEFAULT_CHAT_MODEL);
      chat.setSelectedModel((preferred ?? current.usable_models[0]).name);
    }
  }, [current]);
}

/** Workspace-only pages; signed-out visitors go back to the landing page. */
function RequireSignedIn({ children }: { children: ReactNode }) {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  if (!user || !token) return <Navigate replace to="/" />;
  return <>{children}</>;
}

function ChatWorkspaceRoute() {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const location = useLocation();
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  const signedIn = Boolean(user && token);
  useKeepUsableModel(signedIn);
  if (normalizedPath === "/new" && !signedIn) {
    return <Navigate replace to={`/${location.search}${location.hash}`} />;
  }
  return <ChatWorkspace />;
}

function LegacyEnvironmentRedirect() {
  const { slug = "" } = useParams<{ slug: string }>();
  return <Navigate to={slug ? `/projects/${encodeURIComponent(slug)}` : "/new"} replace />;
}

export default function App() {
  const { t } = useTranslation("workspace");
  const ExtensionNavigationEffects = frontendExtension.NavigationEffects;
  return <>
    <NavigationEffects />
    <ExtensionNavigationEffects />
    <Provider>
      <Suspense fallback={<div role="status" aria-label={t("browserView.loadingPage")} className="flex min-h-64 items-center justify-center"><LoadingDots /></div>}>
        <Routes>
          <Route path="/" element={<HomeRoute />} />
          <Route element={<ChatWorkspaceRoute />}>
            <Route path="/new" element={null} />
            <Route path="/chat/:uuid" element={null} />
          </Route>
          <Route path="/chat" element={<Navigate to="/new" replace />} />
          <Route path="/projects" element={<Navigate to="/new" replace />} />
          <Route path="/projects/:slug" element={<Project />} />
          <Route path="/environments" element={<Navigate to="/new" replace />} />
          <Route path="/environments/:slug" element={<LegacyEnvironmentRedirect />} />
          <Route path="/workspaces/invitations" element={<WorkspaceInvitations />} />
          <Route path="/hello" element={<Navigate to="/new" replace />} />
          <Route path="/workspaces/*" element={<LegacyWorkspaceRedirect />} />
          <Route path="/inference" element={<Navigate to="/" replace />} />
          {env.ENABLE_DOCS ? (
            <>
              <Route path="/docs" element={<Docs />} />
              <Route path="/docs/:slug" element={<Docs />} />
            </>
          ) : (
            <Route path="/docs/*" element={<Navigate to="/" replace />} />
          )}
          <Route path="/issues" element={<RequireSignedIn><Issues /></RequireSignedIn>} />
          <Route path="/pull-requests" element={<RequireSignedIn><PullRequests /></RequireSignedIn>} />
          <Route path="/integrations/oauth/callback" element={<MCPOAuthCallback />} />
          <Route path="/connectors/oauth/callback" element={<LegacyConnectorsRedirect to="/integrations/oauth/callback" />} />
          <Route path="/integrations" element={<Integrations />} />
          <Route path="/changelog" element={<ChangelogPage />} />
          <Route path="/download" element={<DownloadPage />} />
          <Route path="/connectors" element={<LegacyConnectorsRedirect to="/integrations" />} />
          <Route path="/terms-of-service" element={<Terms />} />
          <Route path="/privacy-policy" element={<Privacy />} />
          {frontendExtension.routes.map((route) => (
            <Route key={route.path} path={route.path} element={route.element} />
          ))}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </Provider>
  </>;
}
