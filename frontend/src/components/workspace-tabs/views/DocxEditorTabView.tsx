"use client";

import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "next-themes";
import { LuFileText, LuRefreshCw } from "react-icons/lu";
import { ReactDocxViewer } from "@extend-ai/react-docx";
import useWorkspaceTabsStore, { IWorkspaceTab } from "@/stores/workspace-tabs";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { toaster } from "@/components/ui/toaster";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binaryString = window.atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

function stringToArrayBuffer(str: string): ArrayBuffer {
  return new TextEncoder().encode(str).buffer;
}

interface Props {
  tab: IWorkspaceTab;
}

export const DocxEditorTabView: React.FC<Props> = ({ tab }) => {
  const { t } = useTranslation("workspace");
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  const { setTabContentLoaded } = useWorkspaceTabsStore();
  const { workspaceSandbox: currentSandbox, fetchFileFullContent } = useSandboxProjectsStore();

  const [isLoading, setIsLoading] = useState(!tab.isContentLoaded);
  const [arrayBuffer, setArrayBuffer] = useState<ArrayBuffer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = async () => {
    const effectiveUuid = tab.fileUuid?.startsWith("local:") ? currentSandbox?.uuid || "__local__" : currentSandbox?.uuid;
    if (!effectiveUuid || !tab.fileUuid) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetchFileFullContent(effectiveUuid, tab.fileUuid);
      if (res) {
        setTabContentLoaded(tab.id, res.content, res.isBinary);
        const buf = res.isBinary
          ? base64ToArrayBuffer(res.content)
          : stringToArrayBuffer(res.content);
        setArrayBuffer(buf);
      } else {
        setLoadError(t("docxView.fetchFailed"));
      }
    } catch (err: any) {
      console.error("Failed to load docx content:", err);
      setLoadError(err?.message || t("docxView.loadFailed"));
      toaster.create({
        title: t("docxView.loadErrorToast"),
        description: tab.title,
        type: "error",
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (tab.isContentLoaded && tab.content) {
      try {
        const buf = tab.isBinary
          ? base64ToArrayBuffer(tab.content)
          : stringToArrayBuffer(tab.content);
        setArrayBuffer(buf);
        setIsLoading(false);
      } catch {
        loadData();
      }
    } else {
      loadData();
    }
  }, [tab.id, tab.fileUuid, currentSandbox?.uuid]);

  if (isLoading) {
    return (
      <div className={cn("flex flex-1 h-full min-h-[300px] items-center justify-center flex-col gap-3 bg-background")}>
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
        <span className="text-sm text-muted-foreground">{t("docxView.loading")}</span>
      </div>
    );
  }

  if (loadError || !arrayBuffer) {
    return (
      <div className={cn("flex flex-1 h-full min-h-[300px] items-center justify-center flex-col gap-3 bg-background")}>
        <LuFileText className="h-8 w-8 text-blue-500" />
        <span className="text-sm text-muted-foreground">
          {loadError || t("docxView.noContent")}
        </span>
        <Button size="xs" variant="outline" onClick={loadData} className="gap-1.5">
          <LuRefreshCw className="h-3 w-3" />
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col w-full h-full min-h-0 bg-background")}>
      {/* Subheader */}
      <div
        className={cn(
          "flex h-[34px] px-3 items-center justify-between text-xs border-b shrink-0 bg-background border-border/50"
        )}
      >
        <div className="flex items-center gap-2">
          <LuFileText className="h-3.5 w-3.5 text-blue-500" />
          <span className="font-medium text-foreground">
            {tab.filePath || tab.title}
          </span>
          <Badge variant="subtle" className="text-[10px] text-blue-500 bg-blue-500/10">
            {t("docxView.badge")}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="ghost"
            onClick={loadData}
            title={t("docxView.reloadTitle")}
            className="h-6 px-2 text-xs gap-1"
          >
            <LuRefreshCw className="h-3 w-3" />
            {t("common.reload")}
          </Button>
        </div>
      </div>

      {/* Extend AI ReactDocxViewer container */}
      <div className="flex-1 w-full min-h-0 overflow-auto p-6 flex justify-center">
        <div
          className={cn(
            "w-full max-w-[900px] rounded-lg p-6 min-h-[500px] shadow-md border",
            isLight ? "bg-white border-gray-200" : "bg-[#16161f] border-white/10"
          )}
        >
          <ReactDocxViewer file={arrayBuffer} />
        </div>
      </div>
    </div>
  );
};

export default DocxEditorTabView;
