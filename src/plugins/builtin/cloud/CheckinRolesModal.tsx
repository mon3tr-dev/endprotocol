import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  GlassButton,
  GlassChip,
  GlassInput,
  GlassModal,
  GlassSelect,
  GlassSwitch,
} from "@/components/ui/glass";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import { ChevronLeftIcon, ChevronRightIcon, LoadingIcon } from "@/components/ui/app-icon";
import { SearchIcon } from "@/components/icons";
import {
  cloudListRoles,
  cloudUpdateRole,
  type CloudCheckinStatus,
  type CloudGame,
  type CloudRole,
} from "@/utils/cloudService";
import { CheckinStatusChip } from "./widgets";
import { formatTime } from "./shared";

const PAGE_SIZE = 20;

export type RoleStatusFilter = "all" | "never" | CloudCheckinStatus;

/**
 * 签到角色明细：概览页环形图/统计磁贴点击后打开。
 * 默认按点击的状态过滤，支持搜索、游戏筛选、分页与云端签到开关。
 */
export function CheckinRolesModal({
  open,
  onOpenChange,
  initialStatus = "all",
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialStatus?: RoleStatusFilter;
  /** 开关变更后回调（宿主刷新 overview）。 */
  onChanged?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [roles, setRoles] = useState<CloudRole[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [game, setGame] = useState("all");
  const [status, setStatus] = useState<RoleStatusFilter>(initialStatus);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const searchTimer = useRef<number | null>(null);

  useEffect(() => {
    if (open) setStatus(initialStatus);
  }, [open, initialStatus]);

  const load = useCallback(
    async (targetOffset: number) => {
      setLoading(true);
      setError(null);
      const result = await cloudListRoles({
        limit: PAGE_SIZE,
        offset: targetOffset,
        game: game === "all" ? undefined : (game as CloudGame),
        status:
          status === "all"
            ? undefined
            : (status as CloudCheckinStatus | "never"),
        search: search.trim() || undefined,
      });
      if (result.ok) {
        setRoles(result.value.data);
        setTotal(result.value.meta.total);
        setOffset(targetOffset);
      } else {
        setError(result.error);
      }
      setLoading(false);
    },
    [game, status, search],
  );

  useEffect(() => {
    if (!open) return;
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => void load(0), 300);
    return () => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    };
  }, [open, load]);

  const handleToggle = async (role: CloudRole, enabled: boolean) => {
    setBusyKey(role.key);
    const result = await cloudUpdateRole(role.key, enabled);
    if (result.ok) {
      setRoles((prev) =>
        prev.map((item) => (item.key === role.key ? result.value.role : item)),
      );
      onChanged?.();
    } else {
      pushGlobalAlert("danger", t("cloud_page.roles.toggle_failed"));
    }
    setBusyKey(null);
  };

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(search.trim() || game !== "all" || status !== "all");

  return (
    <GlassModal isOpen={open} onOpenChange={onOpenChange}>
      <GlassModal.Backdrop>
        <GlassModal.Container size="lg" placement="center" scroll="outside">
          <GlassModal.Dialog className="border border-separator/60 p-0">
            <GlassModal.Header className="px-6 pb-2 pt-5">
              <GlassModal.Heading>{t("cloud_page.roles.title")}</GlassModal.Heading>
            </GlassModal.Header>
            <GlassModal.Body className="max-h-[64vh] space-y-3 px-6 py-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <GlassInput
                  value={search}
                  onValueChange={setSearch}
                  placeholder={t("cloud_page.roles.search_placeholder")}
                  startContent={<SearchIcon className="h-4 w-4" />}
                  className="flex-1"
                />
                <div className="flex shrink-0 gap-2">
                  <GlassSelect
                    value={game}
                    onChange={setGame}
                    size="sm"
                    options={[
                      { value: "all", label: t("cloud_page.roles.game_all") },
                      { value: "endfield", label: t("cloud_page.roles.game_endfield") },
                      { value: "arknights", label: t("cloud_page.roles.game_arknights") },
                    ]}
                  />
                  <GlassSelect
                    value={status}
                    onChange={(value) => setStatus(value as RoleStatusFilter)}
                    size="sm"
                    options={[
                      { value: "all", label: t("cloud_page.roles.status_all") },
                      { value: "success", label: t("cloud_page.roles.status_success") },
                      {
                        value: "already_signed",
                        label: t("cloud_page.roles.status_already_signed"),
                      },
                      { value: "failed", label: t("cloud_page.roles.status_failed") },
                      { value: "never", label: t("cloud_page.roles.status_never") },
                    ]}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-muted">
                <span>{t("cloud_page.roles.total", { total })}</span>
                {loading && <LoadingIcon className="h-4 w-4 animate-spin" />}
              </div>

              {error ? (
                <p className="break-words py-6 text-center text-sm text-muted">{error}</p>
              ) : loading && roles.length === 0 ? (
                <div className="flex items-center justify-center py-10">
                  <LoadingIcon className="h-5 w-5 animate-spin text-muted" />
                </div>
              ) : roles.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted">
                  {t(
                    filtered ? "cloud_page.roles.empty_filtered" : "cloud_page.roles.empty",
                  )}
                </p>
              ) : (
                <div className="space-y-2">
                  {roles.map((role) => (
                    <div
                      key={role.key}
                      className="flex flex-col gap-3 rounded-xl border border-separator/70 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <GlassChip size="sm" variant="outline">
                            {t(`cloud_page.roles.game_${role.game}`)}
                          </GlassChip>
                          <span className="truncate text-sm font-medium">
                            {role.nickname || role.roleId}
                          </span>
                          {role.level != null && (
                            <span className="text-xs text-muted">Lv.{role.level}</span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                          <span>
                            {t("cloud_page.roles.account")}: {role.accountUserId}
                          </span>
                          <span>
                            {t("cloud_page.roles.last_checked")}:{" "}
                            {role.lastCheckedAt
                              ? formatTime(role.lastCheckedAt, i18n.language)
                              : t("cloud_page.roles.never_checked")}
                          </span>
                        </div>
                        {role.lastError && (
                          <p className="break-words text-xs text-danger-text">
                            {t("cloud_page.roles.last_error")}: {role.lastError}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <CheckinStatusChip status={role.lastStatus} />
                        <GlassSwitch
                          isSelected={role.cloudSign}
                          onValueChange={(value) => void handleToggle(role, value)}
                          isDisabled={busyKey !== null}
                        >
                          <GlassSwitch.Control>
                            <GlassSwitch.Thumb />
                          </GlassSwitch.Control>
                        </GlassSwitch>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {total > PAGE_SIZE && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <GlassButton
                    variant="outline"
                    size="sm"
                    onPress={() => void load(Math.max(0, offset - PAGE_SIZE))}
                    isDisabled={loading || offset <= 0}
                    startContent={<ChevronLeftIcon className="h-4 w-4" />}
                  >
                    {t("cloud_page.roles.prev")}
                  </GlassButton>
                  <span className="text-xs text-muted">
                    {t("cloud_page.roles.page", { page, pages })}
                  </span>
                  <GlassButton
                    variant="outline"
                    size="sm"
                    onPress={() => void load(offset + PAGE_SIZE)}
                    isDisabled={loading || offset + PAGE_SIZE >= total}
                    endContent={<ChevronRightIcon className="h-4 w-4" />}
                  >
                    {t("cloud_page.roles.next")}
                  </GlassButton>
                </div>
              )}
            </GlassModal.Body>
            <GlassModal.Footer className="border-t border-separator px-6 py-4">
              <div className="flex w-full justify-end">
                <GlassButton variant="secondary" onPress={() => onOpenChange(false)}>
                  {t("cloud_page.history.close")}
                </GlassButton>
              </div>
            </GlassModal.Footer>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
