import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AtSign, ImagePlus, Smile, X } from "lucide";
import { MorphIcon } from "morphicons/react";
import { GlassButton } from "@/components/ui/glass";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { PlusIcon } from "@/components/icons";
import { logError } from "@/utils/logger";
import {
  loadStickerEntries,
  type StickerAsset,
} from "@/utils/stickerAssets";
import {
  searchSklandMentionUsers,
  submitSklandWebComment,
  uploadSklandImage,
} from "@/utils/feedWebService";
import {
  buildWebCommentDraft,
  readLocalImageFile,
  type FeedCommentExtra,
  type FeedCommentMention,
  type FeedMentionUser,
  type FeedUploadedImage,
} from "@/types/feedWeb";

interface Props {
  userId: string;
  itemId: string;
  /** 评论提交成功后通知外层刷新列表 / 计数；回复时带回楼主评论 id */
  onPosted: (replyParentId?: string) => void | Promise<void>;
  /**
   * 回复目标（楼中楼）。给出时：
   * - `parentId` 指向**楼主评论**（网页版 level=2 一律挂在楼主下，子回复归属靠 @ 提及表达）；
   * - `mention` 是被回复人（回复楼中楼里的子回复时给，回复楼主本身不填）。
   */
  replyTarget?: { parentId: string; nickname: string; mention?: FeedCommentMention | null } | null;
  /** 取消回复模式（指示条上的 × 与提交成功后都会触发） */
  onCancelReply?: () => void;
}

const MENTION_RETRY_DEBOUNCE_MS = 180;

/** 从光标前的文本里取出 `@关键词`；返回 `@` 的位置与关键词。 */
function detectMentionQuery(value: string, caret: number): { start: number; keyword: string } | null {
  const before = value.slice(0, caret);
  const match = /(^|[\s\n])@([^\s@]{0,15})$/.exec(before);
  if (!match) return null;
  const keyword = match[2];
  return { start: caret - keyword.length - 1, keyword };
}

/**
 * 详情页评论输入框：支持表情（小表情 + 大贴纸）、图片与 @ 提及。
 *
 * 提交走网页版 `comment/post`，正文按官方 v1 `format` + slices 序列化：
 * 小表情是 `textSlice` 的 `[​文案​]`，大贴纸是段落内的 `{type:"emoji", id}`，
 * `@` 是 `{type:"at", contentId}` + `atSlice`，图片是上传结果组成的 `imageListSlice`。
 */
export function FeedCommentComposer({ userId, itemId, onPosted, replyTarget, onCancelReply }: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [extras, setExtras] = useState<FeedCommentExtra[]>([]);
  const [images, setImages] = useState<FeedUploadedImage[]>([]);
  const [mentions, setMentions] = useState<FeedCommentMention[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [picker, setPicker] = useState<"emoji" | "sticker" | null>(null);
  const [pickerMounted, setPickerMounted] = useState(false);
  const [catalog, setCatalog] = useState<StickerAsset[]>([]);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [mentionStart, setMentionStart] = useState<number | null>(null);
  const [mentionKeyword, setMentionKeyword] = useState("");
  const [mentionResults, setMentionResults] = useState<FeedMentionUser[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionFailed, setMentionFailed] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);

  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const mentionReqRef = useRef(0);
  const catalogRequestedRef = useRef(false);
  const lastPickerRef = useRef<"emoji" | "sticker">("emoji");

  useEffect(() => {
    if (picker) {
      lastPickerRef.current = picker;
      setPickerMounted(true);
      return;
    }
    if (!pickerMounted) return;
    const timer = window.setTimeout(() => setPickerMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [picker, pickerMounted]);

  useEffect(() => {
    if (!picker) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (pickerRef.current?.contains(target) || emojiBtnRef.current?.contains(target)) return;
      setPicker(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [picker]);

  // 进入回复模式时把焦点带回输入框：点「回复」后直接可打字
  useEffect(() => {
    if (replyTarget) textRef.current?.focus();
  }, [replyTarget]);

  useEffect(() => {
    if (!picker || catalog.length > 0 || catalogRequestedRef.current) return;
    catalogRequestedRef.current = true;
    void loadStickerEntries()
      .then((list) => {
        setCatalog(list);
        setCatalogFailed(false);
      })
      .catch((cause) => {
        catalogRequestedRef.current = false;
        setCatalogFailed(true);
        logError("Failed to load sticker catalog for comment composer", cause, "FeedCommentComposer");
      });
  }, [catalog.length, picker]);

  useEffect(() => {
    if (!mentionOpen) return;
    const requestId = ++mentionReqRef.current;
    setMentionLoading(true);
    setMentionFailed(false);
    const timer = setTimeout(() => {
      void searchSklandMentionUsers(userId, mentionKeyword).then((page) => {
        if (requestId !== mentionReqRef.current) return;
        if (!page) {
          setMentionResults([]);
          setMentionFailed(true);
        } else {
          setMentionResults(page.list);
        }
        setMentionLoading(false);
      });
    }, MENTION_RETRY_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [mentionKeyword, mentionOpen, userId]);

  const syncMention = useCallback((element: HTMLTextAreaElement) => {
    const query = detectMentionQuery(element.value, element.selectionStart ?? element.value.length);
    if (!query) {
      setMentionOpen(false);
      setMentionStart(null);
      return;
    }
    setMentionOpen(true);
    setMentionStart(query.start);
    setMentionKeyword(query.keyword);
  }, []);

  const insertMentionTrigger = useCallback(() => {
    const element = textRef.current;
    const caret = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? caret;
    if (text.length - (end - caret) >= 500) return;
    const next = `${text.slice(0, caret)}@${text.slice(end)}`;
    setText(next);
    setMentionOpen(true);
    setMentionStart(caret);
    setMentionKeyword("");
    window.requestAnimationFrame(() => {
      if (!textRef.current) return;
      textRef.current.focus();
      textRef.current.setSelectionRange(caret + 1, caret + 1);
    });
  }, [text]);

  const pickMention = useCallback((user: FeedMentionUser) => {
    if (mentionStart === null) return;
    const element = textRef.current;
    const caret = element?.selectionStart ?? mentionStart + mentionKeyword.length + 1;
    const end = Math.max(caret, mentionStart + mentionKeyword.length + 1);
    const inserted = `@${user.nickname} `;
    const next = `${text.slice(0, mentionStart)}${inserted}${text.slice(end)}`;
    if (next.length > 500) return;
    setText(next);
    setMentions((list) =>
      list.some((item) => item.uid === user.id)
        ? list
        : [...list, { uid: user.id, nickname: user.nickname }],
    );
    setMentionOpen(false);
    setMentionStart(null);
    setMentionResults([]);
    const pos = mentionStart + inserted.length;
    window.requestAnimationFrame(() => {
      if (!textRef.current) return;
      textRef.current.focus();
      textRef.current.setSelectionRange(pos, pos);
    });
  }, [mentionKeyword.length, mentionStart, text]);

  const upload = useCallback(async (files: FileList | null) => {
    if (!files?.length || uploading) return;
    setUploading(true);
    setError("");
    try {
      for (const file of Array.from(files).slice(0, 9 - images.length)) {
        if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
          throw new Error(t("media_feed_page.web_image_only"));
        }
        if (file.size > 15 * 1024 * 1024) {
          throw new Error(t("media_feed_page.web_image_too_large"));
        }
        const local = await readLocalImageFile(file);
        const uploaded = await uploadSklandImage(userId, local.dataUrl, file.name);
        if (!uploaded) throw new Error(t("media_feed_page.web_upload_failed"));
        setImages((prev) =>
          prev.length >= 9 ? prev : [...prev, { ...uploaded, width: local.width, height: local.height }],
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  }, [images.length, t, uploading, userId]);

  const submit = useCallback(async () => {
    const trimmed = text.trim();
    if (!itemId || busy || uploading) return;
    if (!trimmed && extras.length === 0 && images.length === 0) return;
    setBusy(true);
    setError("");
    /*
     * 回复模式：`level=2`、`parentId` 指向楼主评论；被回复人经 @ 提及写进
     * `atSlice`（官方网页版同款，见 docs/feed_api.md §15.2）。
     */
    const target = replyTarget ?? null;
    const draft = buildWebCommentDraft({
      parentId: target?.parentId ?? itemId,
      level: target ? 2 : 1,
      text: trimmed,
      mentions: target?.mention ? [target.mention, ...mentions] : mentions,
      extras,
      images,
    });
    const result = await submitSklandWebComment(userId, draft);
    if (!result.ok) {
      setError(result.message || t("media_feed_page.comment_failed"));
      setBusy(false);
      return;
    }
    setText("");
    setExtras([]);
    setImages([]);
    setMentions([]);
    setMentionOpen(false);
    setMentionStart(null);
    setPicker(null);
    setBusy(false);
    if (target) onCancelReply?.();
    await onPosted(target?.parentId);
  }, [busy, extras, images, itemId, mentions, onCancelReply, onPosted, replyTarget, t, text, uploading, userId]);

  const activePicker = picker ?? lastPickerRef.current;
  const visibleCatalog = useMemo(
    () => (pickerMounted || picker ? catalog.filter((item) => item.kind === activePicker) : []),
    [activePicker, catalog, picker, pickerMounted],
  );
  const canSubmit = !busy && !uploading && (Boolean(text.trim()) || extras.length > 0 || images.length > 0);

  return (
    <div className="relative flex flex-col gap-1.5">
      {extras.length > 0 || images.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {extras.map((extra, index) => (
            <button
              key={`${extra.id}-${index}`}
              type="button"
              title={extra.title}
              aria-label={extra.title}
              onClick={() => setExtras((list) => list.filter((_, i) => i !== index))}
              className="relative inline-flex items-center gap-1 rounded-lg bg-foreground/[0.06] p-1"
            >
              {extra.url ? (
                <RemoteThumb
                  src={extra.url}
                  alt={extra.title}
                  className="h-6 w-6 object-contain"
                  fallbackClassName="h-6 w-6"
                />
              ) : (
                <span className="px-1 text-xs text-foreground/80">{extra.title}</span>
              )}
              <PlusIcon className="h-3 w-3 rotate-45" />
            </button>
          ))}
          {images.map((image, index) => (
            <button
              key={`${image.id}-${index}`}
              type="button"
              title={t("media_feed_page.comment_remove_attachment")}
              aria-label={t("media_feed_page.comment_remove_attachment")}
              onClick={() => setImages((list) => list.filter((_, i) => i !== index))}
              className="relative h-14 w-14 overflow-hidden rounded-lg"
            >
              <RemoteThumb
                src={image.url}
                alt=""
                className="h-full w-full object-cover"
                fallbackClassName="h-full w-full"
              />
              <span className="absolute right-0 top-0 bg-black/65 p-0.5 text-white">
                <PlusIcon className="h-3 w-3 rotate-45" />
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {/* 回复模式指示条：与独立评论页（feed-web-comments）同款交互 */}
      {replyTarget ? (
        <div className="flex items-center gap-1 rounded-lg bg-primary/[0.08] px-2 py-1 text-xs text-muted">
          <span className="min-w-0 truncate">
            {t("media_feed_page.web_replying_to", { name: replyTarget.nickname })}
          </span>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label={t("media_feed_page.web_cancel_reply")}
            title={t("media_feed_page.web_cancel_reply")}
            className="ml-auto inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <MorphIcon icon={X} size={12} />
          </button>
        </div>
      ) : null}

      <div className="relative">
        <textarea
          ref={textRef}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (error) setError("");
            syncMention(event.target);
          }}
          onSelect={(event) => syncMention(event.currentTarget)}
          onClick={(event) => syncMention(event.currentTarget)}
          onKeyUp={(event) => syncMention(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setMentionOpen(false);
              setPicker(null);
            }
          }}
          onBlur={() => {
            window.setTimeout(() => setMentionOpen(false), 120);
          }}
          placeholder={
            replyTarget
              ? t("media_feed_page.web_reply_placeholder", { name: replyTarget.nickname })
              : t("media_feed_page.comment_placeholder")
          }
          rows={2}
          maxLength={500}
          disabled={busy}
          className={[
            "lg-field w-full resize-none rounded-lg px-2.5 py-2 text-sm text-foreground",
            "placeholder:text-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
            "disabled:opacity-60",
          ].join(" ")}
        />
        {mentionOpen ? (
          <div
            role="listbox"
            aria-label={t("media_feed_page.comment_mention_tool")}
            className="absolute left-0 top-full z-20 mt-1 max-h-44 w-60 overflow-y-auto rounded-lg border border-separator/70 bg-background/95 p-1 shadow-lg backdrop-blur scroll-touch"
          >
            {mentionLoading ? (
              <p className="p-2 text-center text-xs text-muted">{t("media_feed_page.comment_mention_loading")}</p>
            ) : mentionFailed ? (
              <p className="p-2 text-center text-xs text-danger">{t("media_feed_page.comment_mention_failed")}</p>
            ) : mentionResults.length === 0 ? (
              <p className="p-2 text-center text-xs text-muted">{t("media_feed_page.comment_mention_empty")}</p>
            ) : (
              mentionResults.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickMention(user)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-foreground/[0.06]"
                >
                  <RemoteThumb
                    src={user.avatar}
                    alt={user.nickname}
                    className="h-5 w-5 shrink-0 rounded-full"
                    fallbackClassName="h-5 w-5 shrink-0 rounded-full"
                  />
                  <span className="truncate">{user.nickname}</span>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>

      <div className="relative flex flex-wrap items-center gap-2">
        <div className="lg-control relative flex items-center gap-0.5 rounded-xl p-1">
          <button
            ref={emojiBtnRef}
            type="button"
            aria-expanded={Boolean(picker)}
            aria-label={t("media_feed_page.web_emoji_picker")}
            title={t("media_feed_page.web_emoji_picker")}
            onClick={() => setPicker((current) => (current ? null : "emoji"))}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <MorphIcon icon={Smile} size={18} />
          </button>
          <button
            type="button"
            aria-label={t("media_feed_page.comment_mention_tool")}
            title={t("media_feed_page.comment_mention_tool")}
            disabled={busy}
            onClick={insertMentionTrigger}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-40"
          >
            <MorphIcon icon={AtSign} size={18} />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={(event) => void upload(event.target.files)}
          />
          <button
            type="button"
            disabled={uploading || images.length >= 9}
            onClick={() => fileRef.current?.click()}
            aria-label={t("media_feed_page.web_add_image")}
            title={t("media_feed_page.web_add_image")}
            className="inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded-lg px-1 text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-40"
          >
            <MorphIcon icon={ImagePlus} size={18} />
            {uploading ? (
              <span className="text-[11px]">{t("media_feed_page.web_uploading")}</span>
            ) : images.length ? (
              <span className="text-[11px]">{images.length}/9</span>
            ) : null}
          </button>
        </div>
        <span className="ml-auto text-[11px] text-muted/70">{text.length}/500</span>
        <GlassButton
          size="sm"
          variant="primary"
          isDisabled={!canSubmit}
          onPress={() => void submit()}
        >
          {busy ? t("media_feed_page.comment_submitting") : t("media_feed_page.comment_submit")}
        </GlassButton>
        {picker || pickerMounted ? (
          <div
            ref={pickerRef}
            className={[
              "absolute left-0 top-full z-30 mt-1.5 max-h-80 w-[min(22rem,100%)] overflow-x-hidden overflow-y-auto rounded-xl border border-separator/60 bg-background/95 p-2 shadow-lg backdrop-blur scroll-touch",
              picker ? "lg-float-in-sm" : "lg-float-out-sm",
            ].join(" ")}
          >
            <div className="mb-1.5 flex items-center gap-1">
              {(["emoji", "sticker"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={activePicker === tab}
                  onClick={() => setPicker(tab)}
                  className={`cursor-pointer rounded-md px-2 py-0.5 text-xs transition-colors ${
                    activePicker === tab
                      ? "bg-primary/15 font-semibold text-primary"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {t(tab === "emoji" ? "media_feed_page.comment_emoji_tab" : "media_feed_page.comment_sticker_tab")}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPicker(null)}
                aria-label={t("common.close")}
                className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <MorphIcon icon={X} size={14} />
              </button>
            </div>
            {catalogFailed ? (
              <p className="p-2 text-center text-xs text-danger">
                {t("media_feed_page.web_comment_sticker_load_failed")}
              </p>
            ) : visibleCatalog.length === 0 ? (
              <p className="p-2 text-center text-xs text-muted">{t("media_feed_page.loading")}</p>
            ) : (
              <div className="grid grid-cols-5 gap-1">
                {visibleCatalog.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    title={item.title}
                    aria-label={item.title}
                    onClick={() => {
                      setExtras((list) => [
                        ...list,
                        { id: item.id, title: item.title, kind: item.kind, url: item.url },
                      ]);
                      setPicker(null);
                    }}
                    className="flex h-16 w-full min-w-0 cursor-pointer items-center justify-center rounded-lg hover:bg-foreground/10"
                  >
                    <RemoteThumb
                      src={item.url}
                      alt={item.title}
                      className="h-[50px] w-[50px] object-contain"
                      fallbackClassName="h-[50px] w-[50px]"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        {error ? (
          <span className="truncate text-[11px] text-danger">{error}</span>
        ) : (
          <span className="text-[11px] text-muted/70">
            {t("media_feed_page.comment_public_notice")}
          </span>
        )}
      </div>
    </div>
  );
}
