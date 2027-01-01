import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LuArrowUpRight, LuBookOpen, LuDownload, LuGitCommitHorizontal } from "react-icons/lu";
import { GITHUB_REPO, GITHUB_REPO_URL } from "@/components/github-stars";
import { SEO } from "@/components/seo";
import { env } from "@/lib/env";

const releasesUrl = GITHUB_REPO_URL + "/releases";

interface Entry {
  tag: string;
  date: string;
  title: string;
  summary: string;
  docSlug?: string;
  docLabel?: string;
}

// Keep the timeline readable during prerendering and when GitHub rate limits requests.
function releaseHistory(tr: boolean): Entry[] {
  return [
    {
      tag: "desktop-v0.2.6",
      date: "2026-12-28",
      title: tr ? "Yerel projeler için tek başlangıç noktası" : "One place to start a local project",
      summary: tr
        ? "Aynı pencereden proje oluşturun, depo klonlayın veya mevcut klasörü açın. Durdurulmuş Docker konteynerleri seçildiğinde başlar. Desteklenen sistemlerde GPU erişimini etkinleştirebilirsiniz."
        : "Create a project, clone a repository or open a folder from one dialog. Selecting a stopped Docker container starts it. Supported machines can also share their GPU with a new container.",
      docSlug: "local-docker",
      docLabel: tr ? "Yerel Docker rehberi" : "Local Docker guide",
    },
    {
      tag: "desktop-v0.2.5",
      date: "2026-12-26",
      title: tr ? "Bulut kontrolleri geri döndü" : "Cloud controls restored",
      summary: tr
        ? "Resmî masaüstü paketlerinde bulut makinesi seçimi ve çalışma alanı ayarları tekrar kullanılabilir."
        : "The official desktop installers once again include the cloud machine switcher and cloud workspace settings.",
      docSlug: "cloud-vms",
      docLabel: tr ? "Bulut VM rehberi" : "Cloud VMs guide",
    },
    {
      tag: "desktop-v0.2.4",
      date: "2026-12-25",
      title: tr ? "Bağımsız Codex sohbetleri" : "Independent Codex conversations",
      summary: tr
        ? "Paralel sohbetlerin yanıtları ve iptal işlemleri birbirinden ayrıldı. Her PR için sohbet başına tek özet gösteriliyor."
        : "Parallel conversations now keep their responses and cancellation state separate. Each pull request gets one summary per chat.",
      docSlug: "supported-agents",
      docLabel: tr ? "Desteklenen ajanlar" : "Supported AI Agents",
    },
    {
      tag: "desktop-v0.2.3",
      date: "2026-12-24",
      title: tr ? "Sohbet içinde PR inceleme" : "Pull request review in chat",
      summary: tr
        ? "PR bağlantılarını çalışma alanında açın. Değişiklikleri ve CI sonuçlarını sohbet akışından takip edin."
        : "Open linked pull requests inside the workspace and follow code changes and CI results directly in the conversation.",
      docSlug: "git-and-github",
      docLabel: tr ? "Kod inceleme rehberi" : "Git & Reviews guide",
    },
    {
      tag: "desktop-v0.2.2",
      date: "2026-12-23",
      title: tr ? "OpenCode ve Antigravity düzeltmeleri" : "More reliable local agent streams",
      summary: tr
        ? "OpenCode ve Antigravity yanıtları ile araç çağrılarının işlenmesi düzeltildi. Antigravity oturum tespiti iyileştirildi."
        : "OpenCode and Antigravity now stream responses and tool calls more reliably. Desktop also recognizes more Antigravity sign-in states.",
      docSlug: "supported-agents",
      docLabel: tr ? "Desteklenen ajanlar" : "Supported AI Agents",
    },
    {
      tag: "desktop-v0.2.1",
      date: "2026-12-23",
      title: tr ? "Pencere kontrolleri düzeltildi" : "Window controls respond to clicks",
      summary: tr
        ? "Pencere sürükleme alanının araç çubuğuna ve pencere düğmelerine tıklamayı engellemesi düzeltildi."
        : "The draggable title area no longer intercepts clicks on the toolbar and window controls.",
      docSlug: "install-desktop",
      docLabel: tr ? "Desktop kurulumu" : "Install Desktop",
    },
    {
      tag: "desktop-v0.2.0",
      date: "2026-12-23",
      title: tr ? "Makineler ve projeler tek menüde" : "Machines and projects in one sidebar",
      summary: tr
        ? "Yerel ve uzak makineler arasında geçiş yapın ve kaynak kullanımını canlı izleyin."
        : "Switch between local and remote machines from the sidebar and monitor resource usage as your agent works.",
      docSlug: "ways-to-run",
      docLabel: tr ? "Çalıştırma seçenekleri" : "Ways to run",
    },
    {
      tag: "desktop-v0.1.1",
      date: "2026-12-22",
      title: tr ? "Intel Mac sürüm paketi" : "Intel Mac build update",
      summary: tr
        ? "Intel işlemcili Mac bilgisayarlar için masaüstü paketinin derleme ortamı güncellendi."
        : "The Intel macOS release build now runs on a dedicated Intel runner.",
      docSlug: "install-desktop",
      docLabel: tr ? "Desktop kurulumu" : "Install Desktop",
    },
    {
      tag: "desktop-v0.1.0",
      date: "2026-12-22",
      title: tr ? "Neuron Runner Desktop yayımlandı" : "Introducing Neuron Runner Desktop",
      summary: tr
        ? "macOS, Windows ve Linux için ilk masaüstü sürümü."
        : "The first desktop release brings Neuron Runner to macOS, Windows and Linux.",
      docSlug: "install-desktop",
      docLabel: tr ? "Desktop kurulumu" : "Install Desktop",
    },
    {
      tag: "v0.1.0",
      date: "2026-11-23",
      title: tr ? "İlk açık kaynak sürümü" : "First open-source release",
      summary: tr
        ? "Docker çalışma alanları, tarayıcı terminali, Git ve MCP entegrasyonlarıyla Neuron Runner’ı kendi sunucunuza kurun."
        : "Self-host Neuron Runner with Docker workspaces, a browser terminal, Git and MCP integrations.",
      docSlug: "quickstart",
      docLabel: tr ? "Docker Compose ile self-hosting" : "Self-host with Docker Compose",
    },
  ];
}

export default function ChangelogPage() {
  const { t, i18n } = useTranslation("landing");
  const locale = i18n.resolvedLanguage || "en";
  const tr = locale === "tr";
  const [updates, setUpdates] = useState<Entry[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    fetch("https://api.github.com/repos/" + GITHUB_REPO + "/releases?per_page=50", {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((releases) => {
        if (!Array.isArray(releases) || controller.signal.aborted) return;
        const known = new Set(releaseHistory(false).map((entry) => entry.tag));
        const entries: Entry[] = [];
        for (const r of releases) {
          if (
            r.draft ||
            r.prerelease ||
            known.has(r.tag_name) ||
            !/^(desktop-)?v\d+\.\d+\.\d+$/.test(r.tag_name) ||
            !Number.isFinite(Date.parse(r.published_at))
          )
            continue;
          entries.push({
            tag: r.tag_name,
            date: r.published_at.slice(0, 10),
            title: r.name || r.tag_name,
            summary: "",
          });
        }
        setUpdates(entries);
      })
      .catch(() => {
        /* The bundled releases remain available offline. */
      });
    return () => controller.abort();
  }, []);
  const entries = [...updates, ...releaseHistory(tr)].sort((a, b) => b.date.localeCompare(a.date));
  const dateFormat = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const description = tr
    ? "Neuron Runner ve Desktop sürümlerindeki yenilikler ve düzeltmeler."
    : "New features and fixes in Neuron Runner and Neuron Runner Desktop.";
  return (
    <div className="landing-scroll relative min-h-0 flex-1 overflow-y-auto">
      <SEO
        title={t("changelog") + " — Neuron Runner"}
        description={description}
        canonical="https://neuronrunner.com/changelog"
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-96 bg-[radial-gradient(ellipse_at_top,rgba(99,102,241,0.14),transparent_72%)]" />
      <div className="relative mx-auto max-w-4xl px-5 pb-20 pt-28 sm:px-8 md:pt-36">
        <h1 className="text-balance text-4xl font-semibold tracking-[-.045em] sm:text-6xl">
          {t("changelog")}
        </h1>
        <p className="mt-4 text-pretty text-muted-foreground">{description}</p>
        <div className="mt-7 flex flex-wrap items-center gap-5 text-sm font-medium">
          <Link
            to="/download"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-foreground px-5 text-background hover:opacity-85"
          >
            <LuDownload />
            {t("tour.localAction")}
          </Link>
          <a href={releasesUrl} className="inline-flex items-center gap-2 hover:underline">
            GitHub Releases <LuArrowUpRight />
          </a>
        </div>
        <ol className="mt-14 border-t pt-10">
          {entries.map(({ tag, date, title, summary, docSlug, docLabel }, i) => (
            <li
              key={tag}
              id={tag}
              className="relative grid scroll-mt-24 gap-3 border-l pl-7 pb-12 last:pb-0 md:grid-cols-[11rem_1fr] md:gap-8 md:border-0 md:pl-0 md:pb-0"
            >
              <time dateTime={date} className="text-sm text-muted-foreground md:pt-1">
                {dateFormat.format(new Date(date))}
              </time>
              <article className="md:relative md:border-l md:pb-12 md:pl-10">
                <LuGitCommitHorizontal
                  aria-hidden
                  className="absolute -left-3 top-0 size-6 bg-background text-indigo-500 dark:text-indigo-300"
                />
                <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-muted-foreground">
                  {tag.startsWith("desktop-") ? "Desktop" : "Core"} {tag.replace("desktop-", "")}
                  {i === 0 && (
                    <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-emerald-700 dark:text-emerald-300">
                      {tr ? "En son" : "Latest"}
                    </span>
                  )}
                </div>
                <h2 className="mt-3 text-balance text-xl font-semibold tracking-tight sm:text-2xl">
                  {title}
                </h2>
                {summary && (
                  <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">
                    {summary}
                  </p>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-4 text-sm font-medium">
                  <a
                    href={
                      tag === "v0.1.0"
                        ? GITHUB_REPO_URL + "/blob/main/CHANGELOG.md"
                        : releasesUrl + "/tag/" + tag
                    }
                    className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-300"
                  >
                    {tr ? "Sürüm notları" : "Release notes"} <LuArrowUpRight />
                  </a>
                  {env.ENABLE_DOCS && docSlug && (
                    <Link
                      to={`/docs/${docSlug}`}
                      className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <LuBookOpen className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
                      <span>{docLabel || (tr ? "Rehberi oku" : "Read guide")}</span>
                    </Link>
                  )}
                </div>
              </article>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
