import React, { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Eye, FileText, FolderOpen, Image as ImageIcon } from "lucide-react";
import type { ToolCallItem } from "../types";
import { useI18n } from "../lib/i18n";
import { extractCandidateArtifactPaths } from "../lib/nativeBridge";

export interface ArtifactScope {
  profileId: string;
  workingDir?: string;
}

interface VerifiedArtifact {
  path: string;
  fileName: string;
  sizeBytes: number;
}

interface ArtifactBarProps {
  scope: ArtifactScope;
  content: string;
  toolCalls?: ToolCallItem[];
  /** 核验是异步的，胶囊出现时消息会变高，由列表保持阅读位置 */
  onResize?: () => void;
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|heic|tiff?|bmp)$/i;
const NONE: VerifiedArtifact[] = [];

/** 回答里提到的本地文件。只在回答完成后挂载，一个都没核验通过时什么也不渲染 */
export const ArtifactBar: React.FC<ArtifactBarProps> = ({ scope, content, toolCalls, onResize }) => {
  const { t } = useI18n();
  const { profileId, workingDir } = scope;
  // 拼成字符串：消息对象换了、候选没变时不重复核验
  const request = useMemo(() => {
    const candidates = extractCandidateArtifactPaths(content, toolCalls);
    return candidates.length ? JSON.stringify({ profileId, workingDir, candidates }) : null;
  }, [content, toolCalls, profileId, workingDir]);
  const [verified, setVerified] = useState<{ request: string; files: VerifiedArtifact[] } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!request) return;
    let stale = false;
    invoke<VerifiedArtifact[]>("probe_local_artifacts", JSON.parse(request))
      .then((files) => { if (!stale) setVerified({ request, files }); })
      .catch(() => {});
    return () => { stale = true; };
  }, [request]);

  const files = verified && verified.request === request ? verified.files : NONE;
  useLayoutEffect(() => {
    if (files.length) onResize?.();
  }, [files, failed, onResize]);

  if (!files.length) return null;

  const open = (path: string, revealInFinder: boolean) => {
    setFailed(false);
    invoke("preview_local_artifact", { profileId, workingDir, path, revealInFinder })
      .catch(() => setFailed(true));
  };
  const button = "inline-flex items-center gap-1 py-1 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors";

  return (
    <div data-artifacts className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 select-none">
      {files.map(({ path, fileName }) => {
        const Icon = IMAGE.test(fileName) ? ImageIcon : FileText;
        return (
          <div key={path} className="inline-flex max-w-full rounded-full border border-black/[0.08] dark:border-white/[0.12]">
            <button type="button" title={path} aria-label={`${t("artifact.preview")} ${fileName}`}
              onClick={() => open(path, false)} className={`${button} min-w-0 rounded-l-full pl-2.5 pr-1.5`}>
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate max-w-[16rem]">{fileName}</span>
              <Eye className="w-3.5 h-3.5 shrink-0 ml-1 text-zinc-400" />
              <span className="shrink-0">{t("artifact.preview")}</span>
            </button>
            <button type="button" title={t("artifact.reveal")} aria-label={`${t("artifact.reveal")} ${fileName}`}
              onClick={() => open(path, true)} className={`${button} shrink-0 rounded-r-full pl-1.5 pr-2.5`}>
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
      {failed && <span role="alert" className="text-rose-600 dark:text-rose-400">{t("artifact.failed")}</span>}
    </div>
  );
};
