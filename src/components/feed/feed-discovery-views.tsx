import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EditIcon, TrashIcon } from "@/components/icons";

import { EmptyState } from "@/components/ui/empty-state";
import { GlassButton, GlassSelect } from "@/components/ui/glass";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { RefreshIcon } from "@/components/ui/app-icon";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { fetchSklandUserItems } from "@/utils/feedService";
import {
  EMPTY_FEED_DRAFT,
  deleteLocalDraft,
  deleteSklandItem,
  fetchSklandCreationDetail,
  fetchSklandCreationItems,
  readLocalDrafts,
  saveLocalDraft,
  saveSklandCreation,
  uploadSklandImage,
} from "@/utils/feedWebService";
import {
  readLocalImageFile,
  type FeedBoard,
  type FeedDraft,
  type FeedUploadedImage,
} from "@/types/feedWeb";
import type { FeedEntry, FeedView } from "@/types/feed";

interface ComposeProps {
  userId: string;
  boards: FeedBoard[];
  editingId?: string | null;
  initial: FeedDraft | Record<string, unknown> | null;
  onBack: () => void;
}

function isLocalDraft(value: unknown): value is FeedDraft {
  return Boolean(
    value &&
      typeof value === "object" &&
      "draftId" in value &&
      typeof value.draftId === "string" &&
      "tagIds" in value,
  );
}

function isUploadedArray(value: unknown): value is FeedUploadedImage[] {
  return Array.isArray(value);
}

/** 发布编辑器：图文/纯文字、游戏分区、标题/正文/封面、图片上传、草稿(本地)、编辑与二次确认发布。 */
export function FeedComposeView({
  userId,
  boards,
  editingId,
  initial,
  onBack,
}: ComposeProps) {
  const { t } = useTranslation();
  const firstBoard = boards.find((b) => b.game.gameId === 1) ?? boards[0];
  const firstCate = firstBoard?.cates.find((c) => c.kind === 20) ?? firstBoard?.cates[0];
  const [draft, setDraft] = useState<FeedDraft>(() =>
    isLocalDraft(initial)
      ? { ...initial }
      : {
          ...EMPTY_FEED_DRAFT,
          gameId: firstBoard?.game.gameId ?? 1,
          cateId: firstCate?.id ?? 0,
          draftId: `local-${Date.now()}`,
        },
  );
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dirty = useRef(false);

  useEffect(() => {
    if (isLocalDraft(initial) || !editingId || !initial) return;
    let alive = true;
    const item = (
      initial.item && typeof initial.item === "object" ? initial.item : initial
    ) as Record<string, unknown>;
    const document = (initial.document ?? item.document) as
      | {
          blockIds?: string[];
          blockMap?: Record<
            string,
            {
              kind?: string;
              text?: {
                inlineElements?: {
                  kind: string;
                  text?: { text?: string };
                  emoji?: { id?: string; text?: string };
                  at?: { id?: string; text?: string };
                  sticker?: { id?: string; text?: string };
                }[];
              };
            }
          >;
        }
      | undefined;
    const e = document?.blockMap ?? {};
    const lines: string[] = [];
    const tags: number[] = [];
    // 读取已有文档只填充编辑器，不自动重发。
    for (const id of document?.blockIds ?? []) {
      const block = e[id];
      if (block?.kind === "text") {
        const line = (block.text?.inlineElements ?? [])
          .map((run) =>
            run.kind === "text"
              ? run.text?.text ?? ""
              : run.kind === "at"
                ? `@${run.at?.text ?? ""}`
                : run.kind === "sticker"
                  ? `[${run.sticker?.text ?? ""}]`
                  : `[${run.emoji?.text ?? ""}]`,
          )
          .join("");
        if (line) lines.push(line);
      }
    }
    void fetchSklandCreationDetail(userId, editingId).then((raw) => {
      if (!alive || !raw) return;
      const found = (
        raw.item && typeof raw.item === "object" ? raw.item : raw
      ) as Record<string, unknown>;
      setDraft({
        ...EMPTY_FEED_DRAFT,
        draftId: `edit-${editingId}`,
        title: String(item.title ?? found.title ?? ""),
        text:
          lines.join("\n") ||
          (String(item.title ?? "") ? "" : String(found.document ?? "")),
        gameId: Number(item.gameId ?? found.gameId ?? firstBoard?.game.gameId ?? 1),
        cateId: Number(item.cateId ?? found.cateId ?? firstCate?.id ?? 0),
        viewKind: Number(item.viewKind ?? found.viewKind) === 2 ? 2 : 3,
        images: isUploadedArray(found.imageList) ? found.imageList : [],
        coverImageId: String(found.coverImageId ?? ""),
        tagIds: tags,
      });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const board = boards.find((b) => b.game.gameId === draft.gameId);
  const cates = (board?.cates ?? []).filter((c) => c.kind === 20);
  const active = cates.find((c) => c.id === draft.cateId);
  const hasContent = Boolean(draft.title.trim() || draft.text.trim() || draft.images.length);
  const update = (patch: Partial<FeedDraft>) => {
    dirty.current = true;
    setDraft((d) => ({ ...d, ...patch }));
    setError("");
    setNotice("");
  };

  // 本地自动保存：只在用户编辑并且有内容时触发，不上传草稿；关闭时再落盘一次。
  useEffect(() => {
    if (!dirty.current || !hasContent || editingId) return;
    const timer = setTimeout(() => {
      if (dirty.current) {
        saveLocalDraft(draft);
        dirty.current = false;
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [draft, editingId, hasContent]);

  const back = () => {
    if (!editingId && dirty.current && hasContent && saveLocalDraft(draft)) {
      dirty.current = false;
    }
    onBack();
  };

  const canPublish =
    !busy &&
    !uploading &&
    Boolean(draft.title.trim()) &&
    (draft.viewKind === 3 ? Boolean(draft.text.trim()) : draft.images.length > 0);

  const upload = async (files: FileList | null) => {
    if (!files?.length || uploading) return;
    setUploading(true);
    setError("");
    try {
      for (const file of Array.from(files).slice(0, 20 - draft.images.length)) {
        if (
          !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)
        ) {
          throw new Error(t("media_feed_page.web_image_only"));
        }
        if (file.size > 15 * 1024 * 1024) {
          throw new Error(t("media_feed_page.web_image_too_large"));
        }
        const local = await readLocalImageFile(file);
        const uploaded = await uploadSklandImage(userId, local.dataUrl, file.name);
        if (!uploaded) throw new Error(t("media_feed_page.web_upload_failed"));
        dirty.current = true;
        setDraft((d) => ({
          ...d,
          images: [
            ...d.images,
            { ...uploaded, width: local.width, height: local.height },
          ],
          coverImageId: d.coverImageId || uploaded.id,
        }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  const save = async (published: boolean) => {
    if (busy || uploading) return;
    setBusy(true);
    setError("");
    setNotice("");
    if (!editingId && !published) {
      if (saveLocalDraft(draft)) {
        dirty.current = false;
        setNotice(t("media_feed_page.compose_draft_saved"));
      } else {
        setError(t("media_feed_page.compose_draft_storage_failed"));
      }
      setBusy(false);
      return;
    }
    const result = await saveSklandCreation(
      userId,
      draft,
      published,
      editingId ?? undefined,
    );
    if (result.ok) {
      dirty.current = false;
      if (editingId) deleteLocalDraft(draft.draftId);
      if (published) {
        setNotice(t("media_feed_page.compose_published"));
      } else if (saveLocalDraft(draft)) {
        dirty.current = false;
        setNotice(t("media_feed_page.compose_draft_saved"));
      } else {
        setError(t("media_feed_page.compose_draft_storage_failed"));
      }
    } else {
      setError(result.message);
    }
    setBusy(false);
    setConfirm(false);
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <FeedViewHeader
        title={
          editingId
            ? t("media_feed_page.compose_edit_title")
            : t("media_feed_page.compose_title")
        }
        onBack={back}
        actions={
          <GlassButton
            size="sm"
            variant="ghost"
            isDisabled={busy || uploading}
            onPress={() => void save(false)}
          >
            {t("media_feed_page.compose_save_draft")}
          </GlassButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-touch">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4">
          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {error}
            </p>
          ) : null}
          {notice ? (
            <p
              role="status"
              className="rounded-lg bg-primary/10 px-3 py-2 text-sm text-primary"
            >
              {notice}
            </p>
          ) : null}
          <input
            aria-label={t("media_feed_page.compose_post_title")}
            value={draft.title}
            onChange={(e) => update({ title: e.target.value })}
            maxLength={100}
            placeholder={t("media_feed_page.compose_title_placeholder")}
            className="lg-field w-full rounded-xl px-3 py-2.5 text-base font-semibold text-foreground outline-none placeholder:text-muted/70 focus:ring-2 focus:ring-primary/40"
          />
          <div className="flex flex-wrap items-center gap-2">
            <FeedSegmented
              ariaLabel={t("media_feed_page.compose_kind_label")}
              value={draft.viewKind}
              onChange={(value) => update({ viewKind: value })}
              options={[
                { value: 3 as const, label: t("media_feed_page.compose_text") },
                { value: 2 as const, label: t("media_feed_page.compose_images") },
              ]}
            />
            <GlassSelect
              size="sm"
              value={String(draft.gameId)}
              options={boards.map((b) => ({
                value: String(b.game.gameId),
                label: b.game.name,
              }))}
              onChange={(value) => {
                const gameId = Number(value);
                const next = boards
                  .find((b) => b.game.gameId === gameId)
                  ?.cates.find((c) => c.kind === 20);
                update({
                  gameId,
                  cateId: next?.id ?? 0,
                  contentCategoryId: 0,
                  tagIds: [],
                  images: [],
                  coverImageId: "",
                });
              }}
            />
            <GlassSelect
              size="sm"
              value={String(draft.cateId)}
              options={cates.map((c) => ({ value: String(c.id), label: c.name }))}
              onChange={(value) => update({ cateId: Number(value) })}
            />
          </div>
          {active?.contentCategories?.length ? (
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label={t("media_feed_page.compose_category_label")}
            >
              {active.contentCategories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={draft.contentCategoryId === c.id}
                  onClick={() =>
                    update({
                      contentCategoryId:
                        draft.contentCategoryId === c.id ? 0 : c.id,
                    })
                  }
                  className={`rounded-full border px-2.5 py-1 text-xs ${
                    draft.contentCategoryId === c.id
                      ? "border-primary/50 bg-primary/15 text-primary"
                      : "border-separator/60 text-muted hover:text-foreground"
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          ) : null}
          {draft.viewKind === 2 ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <GlassButton
                  size="sm"
                  variant="secondary"
                  isDisabled={uploading || draft.images.length >= 20}
                  onPress={() => fileRef.current?.click()}
                >
                  {uploading
                    ? t("media_feed_page.web_uploading")
                    : t("media_feed_page.web_add_image")}
                </GlassButton>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  hidden
                  onChange={(e) => void upload(e.target.files)}
                />
                <span className="text-xs text-muted">{draft.images.length}/20</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {draft.images.map((img, i) => (
                  <div
                    key={`${img.id}-${i}`}
                    className="relative h-28 w-28 overflow-hidden rounded-xl border border-separator/60"
                  >
                    <RemoteThumb
                      src={img.url}
                      alt={t("media_feed_page.compose_image_alt", { index: i + 1 })}
                      className="h-full w-full object-cover"
                      fallbackClassName="h-full w-full"
                    />
                    <button
                      type="button"
                      aria-label={t("media_feed_page.compose_remove_image")}
                      title={t("media_feed_page.compose_remove_image")}
                      onClick={() =>
                        update({
                          images: draft.images.filter((_, j) => j !== i),
                          coverImageId:
                            draft.coverImageId === img.id ? "" : draft.coverImageId,
                        })
                      }
                      className="absolute right-1 top-1 rounded-full bg-black/65 p-1 text-white hover:bg-danger"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-pressed={
                        draft.coverImageId === img.id ||
                        (!draft.coverImageId && i === 0)
                      }
                      onClick={() => update({ coverImageId: img.id })}
                      className={`absolute bottom-0 inset-x-0 py-1 text-[10px] font-semibold ${
                        draft.coverImageId === img.id ||
                        (!draft.coverImageId && i === 0)
                          ? "bg-primary text-primary-foreground"
                          : "bg-black/55 text-white"
                      }`}
                    >
                      {t("media_feed_page.compose_set_cover")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <textarea
            aria-label={t("media_feed_page.compose_body_label")}
            value={draft.text}
            onChange={(e) => update({ text: e.target.value })}
            rows={11}
            maxLength={draft.viewKind === 3 ? 500 : 20000}
            placeholder={t("media_feed_page.compose_body_placeholder")}
            className="lg-field w-full resize-y rounded-xl px-3 py-2.5 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted/70 focus:ring-2 focus:ring-primary/40"
          />
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>
              {draft.viewKind === 3
                ? `${draft.text.length}/500`
                : `${draft.text.length}/20000`}
            </span>
            <span>{t("media_feed_page.compose_public_hint")}</span>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={draft.isAigcStatementOn}
              onChange={(e) => update({ isAigcStatementOn: e.target.checked })}
            />
            {t("media_feed_page.compose_aigc")}
          </label>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-separator/50 pt-3">
            <GlassButton
              size="sm"
              variant="ghost"
              isDisabled={busy || uploading}
              onPress={back}
            >
              {t("common.cancel")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="primary"
              isDisabled={!canPublish}
              isLoading={busy}
              onPress={() => {
                if (editingId) void save(true);
                else setConfirm(true);
              }}
            >
              {editingId
                ? t("media_feed_page.compose_save_changes")
                : t("media_feed_page.compose_publish")}
            </GlassButton>
          </div>
          {confirm ? (
            <div className="rounded-xl border border-primary/30 bg-primary/[0.06] p-3">
              <p className="text-sm text-foreground">
                {t("media_feed_page.compose_confirm_publish")}
              </p>
              <div className="mt-2 flex justify-end gap-2">
                <GlassButton
                  size="sm"
                  variant="ghost"
                  isDisabled={busy}
                  onPress={() => setConfirm(false)}
                >
                  {t("common.cancel")}
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="primary"
                  isLoading={busy}
                  onPress={() => void save(true)}
                >
                  {t("media_feed_page.compose_confirm_action")}
                </GlassButton>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** 我的作品：已通过、审核中与本地草稿；远端编辑/删除需确认，失败保留原项，仅在自己的账号可操作。 */
export function FeedCreationsView({
  userId,
  boards,
  onBack,
  onOpenEntry,
  pushView,
}: Pick<ComposeProps, "userId" | "boards" | "onBack"> & {
  onOpenEntry: (entry: FeedEntry) => void;
  pushView: (view: FeedView) => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"pass" | "audit" | "draft">("pass");
  const [rows, setRows] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [local, setLocal] = useState<FeedDraft[]>([]);
  const [confirm, setConfirm] = useState<FeedEntry | null>(null);
  const [busyId, setBusyId] = useState("");
  const [editing, setEditing] = useState<{ id: string; data: Record<string, unknown> } | null>(
    null,
  );

  const load = useCallback(async () => {
    setLocal(readLocalDrafts());
    setError("");
    if (tab === "draft") {
      setRows([]);
      setFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    const found = await fetchSklandCreationItems(userId, tab === "pass" ? 2 : 1);
    if (!found && tab === "pass") {
      const fallback = await fetchSklandUserItems({
        userId,
        authorId: userId,
        pageSize: 10,
      });
      if (fallback?.list.some((e) => e.item.userId === userId)) {
        setRows(fallback.list.filter((e) => e.item.userId === userId));
        setLoading(false);
        return;
      }
    }
    if (!found) setFailed(true);
    setRows(found?.list.filter((e) => !e.item.userId || e.item.userId === userId) ?? []);
    setLoading(false);
  }, [tab, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const edit = async (entry: FeedEntry) => {
    setBusyId(entry.item.id);
    setError("");
    const raw = await fetchSklandCreationDetail(userId, entry.item.id);
    setBusyId("");
    if (!raw) {
      setError(t("media_feed_page.web_action_failed"));
      return;
    }
    setEditing({
      id: entry.item.id,
      data: {
        ...raw,
        item:
          raw.item && typeof raw.item === "object"
            ? raw.item
            : (entry as unknown as Record<string, unknown>),
      },
    });
  };

  const remove = async () => {
    if (!confirm || busyId) return;
    setBusyId(confirm.item.id);
    setError("");
    const result = await deleteSklandItem(userId, confirm.item.id);
    if (!result.ok) {
      setError(`${t("media_feed_page.web_action_failed")} ${result.message}`);
    } else {
      setRows((list) => list.filter((r) => r.item.id !== confirm.item.id));
    }
    setConfirm(null);
    setBusyId("");
  };

  if (editing) {
    return (
      <FeedComposeView
        userId={userId}
        boards={boards}
        editingId={editing.id}
        initial={editing.data}
        onBack={() => setEditing(null)}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <FeedViewHeader
        title={t("media_feed_page.creations_title")}
        onBack={onBack}
        actions={
          <GlassButton
            size="sm"
            variant="primary"
            onPress={() => pushView({ kind: "compose", editingId: null, initial: null })}
          >
            <EditIcon className="h-3.5 w-3.5" />
            {t("media_feed_page.compose_title")}
          </GlassButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-touch p-4 wide:p-6">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <FeedSegmented
            ariaLabel={t("media_feed_page.creations_title")}
            value={tab}
            onChange={(value) => setTab(value)}
            options={[
              { value: "pass" as const, label: t("media_feed_page.creation_published") },
              { value: "audit" as const, label: t("media_feed_page.creation_auditing") },
              { value: "draft" as const, label: t("media_feed_page.creation_drafts") },
            ]}
          />
          <GlassButton
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label={t("media_feed_page.refresh")}
            title={t("media_feed_page.refresh")}
            onPress={() => void load()}
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${loading ? "lg-spin" : ""}`} />
          </GlassButton>
        </div>
        {error ? (
          <p
            role="alert"
            className="mb-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {error}
          </p>
        ) : null}
        {tab === "draft" ? (
          local.length === 0 ? (
            <EmptyState
              title={t("media_feed_page.creation_draft_empty")}
              description={t("media_feed_page.creation_draft_local_hint")}
            />
          ) : (
            <div className="flex flex-col gap-2">
              {local.map((d) => (
                <div
                  key={d.draftId}
                  className="flex items-center gap-3 rounded-xl border border-separator/60 p-3"
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() =>
                      pushView({ kind: "compose", editingId: null, initial: d })
                    }
                  >
                    <p className="truncate text-sm font-semibold text-foreground">
                      {d.title ||
                        d.text.slice(0, 30) ||
                        t("media_feed_page.compose_untitled")}
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      {t(
                        d.viewKind === 2
                          ? "media_feed_page.compose_images"
                          : "media_feed_page.compose_text",
                      )}{" "}
                      ·{" "}
                      {boards.find((b) => b.game.gameId === d.gameId)?.game.name ??
                        d.gameId}{" "}
                      · {t("media_feed_page.creation_local_badge")}
                    </p>
                  </button>
                  <GlassButton
                    size="sm"
                    variant="ghost"
                    onPress={() =>
                      pushView({ kind: "compose", editingId: null, initial: d })
                    }
                  >
                    <EditIcon className="h-3.5 w-3.5" />
                    {t("media_feed_page.edit_action")}
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label={t("media_feed_page.delete_action")}
                    title={t("media_feed_page.delete_action")}
                    onPress={() => {
                      deleteLocalDraft(d.draftId);
                      setLocal((list) => list.filter((x) => x.draftId !== d.draftId));
                    }}
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </GlassButton>
                </div>
              ))}
            </div>
          )
        ) : loading ? (
          <LoadingBlock label={t("media_feed_page.loading")} minHeight={220} />
        ) : failed ? (
          <EmptyState
            title={t("media_feed_page.creations_load_failed")}
            description={t("media_feed_page.creations_manage_hint")}
            action={
              <GlassButton size="sm" onPress={() => void load()}>
                {t("media_feed_page.retry")}
              </GlassButton>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title={t("media_feed_page.creation_empty")}
            description={t("media_feed_page.creation_empty_desc")}
            action={
              <GlassButton
                size="sm"
                variant="primary"
                onPress={() =>
                  pushView({ kind: "compose", editingId: null, initial: null })
                }
              >
                {t("media_feed_page.compose_title")}
              </GlassButton>
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {rows.map((entry) => (
              <div
                key={entry.item.id}
                className="flex items-center gap-3 rounded-xl border border-separator/60 p-3"
              >
                <button
                  type="button"
                  onClick={() => onOpenEntry(entry)}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="truncate text-sm font-semibold text-foreground">
                    {entry.item.title || t("media_feed_page.compose_untitled")}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {boards.find((b) => b.game.gameId === entry.item.gameId)?.game.name ??
                      entry.item.gameId}{" "}
                    ·{" "}
                    {t(
                      entry.item.viewKind === 1
                        ? "media_feed_page.badge_video"
                        : entry.item.viewKind === 2
                          ? "media_feed_page.badge_images"
                          : "media_feed_page.compose_text",
                    )}
                  </p>
                </button>
                <GlassButton
                  size="sm"
                  variant="ghost"
                  isLoading={busyId === entry.item.id}
                  onPress={() => void edit(entry)}
                >
                  <EditIcon className="h-3.5 w-3.5" />
                  {t("media_feed_page.edit_action")}
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="ghost"
                  isIconOnly
                  aria-label={t("media_feed_page.delete_action")}
                  title={t("media_feed_page.delete_action")}
                  onPress={() => setConfirm(entry)}
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                </GlassButton>
              </div>
            ))}
          </div>
        )}
        {confirm ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-label={t("media_feed_page.compose_delete_title")}
              className="w-full max-w-sm rounded-2xl border border-separator bg-background p-4 shadow-xl"
            >
              <h3 className="text-base font-semibold text-foreground">
                {t("media_feed_page.compose_delete_title")}
              </h3>
              <p className="mt-2 text-sm text-muted">
                {t("media_feed_page.compose_delete_desc")}
              </p>
              <p className="mt-2 truncate text-sm font-medium text-foreground">
                {confirm.item.title}
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <GlassButton
                  size="sm"
                  variant="ghost"
                  onPress={() => setConfirm(null)}
                >
                  {t("common.cancel")}
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="danger"
                  isLoading={busyId === confirm.item.id}
                  onPress={() => void remove()}
                >
                  {t("media_feed_page.delete_action")}
                </GlassButton>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
