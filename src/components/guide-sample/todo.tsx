import { useTranslation } from "react-i18next";
import {
  GlassButton,
  GlassCard,
  GlassInput,
  GlassProgressCircle,
  GlassSelect,
  GlassSwitch,
} from "@/components/ui/glass";
import { PageHeader } from "@/components/ui/page-header";
import { TodoIcon } from "@/components/cards/todo/todo-icon";
import {
  FILTER_OPTIONS,
  SORT_MODE_OPTIONS,
  type TodoItem,
} from "@/types/todo";
import { guideSnapshot } from "@/data/guideSnapshot";
import { GuideMarker } from "./shared";

function StaticTodoItemRow({ item }: { item: TodoItem }) {
  return (
    <div className="group rounded-xl border px-2.5 py-2 border-separator/60 bg-default-50/30">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 w-[18px] h-[18px] rounded-md border border-default-400 flex items-center justify-center shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-left text-sm w-full break-words text-foreground">
            {item.content}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1 min-h-[1px]" />
        </div>
      </div>
    </div>
  );
}

/**
 * 待办事项页的静态模板：页头操作、左侧清单面板与右侧详情面板
 * （标题 / 进度环 / 今日统计 / 筛选工具栏 / 快速添加 / 条目列表 / 底部操作）。
 */
export default function GuideTodo() {
  const { t } = useTranslation();
  const list = guideSnapshot.todo.lists[0];
  const items = list?.items ?? [];
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  const progress = total === 0 ? 0 : Math.round((done / total) * 100);
  const color = list?.color ?? "#6366f1";

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-12">
      <PageHeader
        id="todo-header"
        title={t("todo_page.title")}
        description={t("todo_page.description")}
        actions={
          <>
            <GlassButton
              size="sm"
              variant="secondary"
              tabIndex={-1}
              className="pointer-events-none"
            >
              {t("todo_page.import")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              tabIndex={-1}
              className="pointer-events-none"
            >
              {t("todo_page.export_md")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              tabIndex={-1}
              className="pointer-events-none"
            >
              {t("todo_page.export_json")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="primary"
              tabIndex={-1}
              className="pointer-events-none"
            >
              + {t("todo_page.new_list")}
            </GlassButton>
          </>
        }
      />

      <div className="flex flex-col lg:flex-row gap-4 min-h-[70vh]">
        {/* 左侧：清单列表 */}
        <GlassCard className="lg:w-72 shrink-0 border border-separator/90 p-3 flex flex-col gap-2 max-h-[40vh] lg:max-h-[78vh]">
          <GlassInput
            size="sm"
            readOnly
            placeholder={t("todo_page.search_lists")}
            className="pointer-events-none"
          />
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted">
              {t("todo_page.list_count", { n: guideSnapshot.todo.lists.length })}
            </span>
            <div className="flex items-center gap-1.5 text-xs text-muted">
              {t("todo_page.group_by")}
              <GlassSwitch isSelected={false} className="pointer-events-none">
                <GlassSwitch.Control>
                  <GlassSwitch.Thumb />
                </GlassSwitch.Control>
              </GlassSwitch>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto space-y-1">
            {list ? (
              <div className="group flex items-center gap-2 px-2 py-2 rounded-xl bg-primary/10 border border-primary/40">
                <span className="flex shrink-0 text-primary-text">
                  <TodoIcon icon={list.icon} size={16} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm truncate">
                    {list.title || t("card:todo_untitled")}
                  </div>
                  <div className="text-[10px] text-muted">
                    {done}/{total}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </GlassCard>

        {/* 右侧：清单详情 */}
        <GlassCard className="flex-1 min-w-0 border border-separator/90 p-4 flex flex-col lg:max-h-[78vh]">
          <div className="flex flex-col min-h-0 h-full">
            {/* Header */}
            <div className="flex items-center gap-3 pb-3 shrink-0">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0"
                style={{ backgroundColor: `${color}22` }}
              >
                <TodoIcon icon={list?.icon} size={22} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold text-foreground truncate">
                    {list?.title || t("card:todo_untitled")}
                  </h2>
                </div>
                <p className="text-xs text-muted truncate">
                  {list?.description ||
                    t("card:todo_progress", { done, total })}
                </p>
              </div>
              <div className="relative shrink-0" style={{ color }}>
                <GlassProgressCircle value={progress} size={42} aria-label="progress">
                  <GlassProgressCircle.Track>
                    <GlassProgressCircle.TrackCircle />
                    <GlassProgressCircle.FillCircle />
                  </GlassProgressCircle.Track>
                </GlassProgressCircle>
                <span className="absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-foreground">
                  {progress}%
                </span>
              </div>
            </div>

            {/* 今日统计 */}
            <div className="flex items-center gap-4 text-[11px] text-muted pb-2 shrink-0">
              <span>
                {t("card:todo_today_completed")}:{" "}
                <b className="text-foreground">0</b>
              </span>
              <span>
                {t("card:todo_today_added")}:{" "}
                <b className="text-foreground">0</b>
              </span>
              <span>
                {t("card:todo_remaining")}:{" "}
                <b className="text-foreground">{total - done}</b>
              </span>
            </div>

            {/* 工具栏 */}
            <div className="flex flex-wrap items-center gap-2 pb-2 shrink-0">
              <div className="flex items-center gap-1 flex-wrap">
                {FILTER_OPTIONS.map((option, idx) => (
                  <span
                    key={option.value}
                    className={`px-2.5 py-1 text-xs rounded-full border ${
                      idx === 0
                        ? "border-primary bg-primary/10 text-primary-text"
                        : "border-separator text-muted"
                    }`}
                  >
                    {t(`card:${option.labelKey}`)}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2 ml-auto">
                <GlassInput
                  size="sm"
                  readOnly
                  className="w-40 pointer-events-none"
                  placeholder={t("common.search")}
                />
                <GlassSelect
                  value={list?.sortMode ?? "manual"}
                  options={SORT_MODE_OPTIONS.map((o) => ({
                    value: o.value,
                    label: t(`card:${o.labelKey}`),
                  }))}
                  onChange={() => {}}
                />
                <GlassButton
                  size="sm"
                  variant="secondary"
                  tabIndex={-1}
                  className="pointer-events-none"
                >
                  {t("card:todo_select")}
                </GlassButton>
              </div>
            </div>

            {/* 快速添加 */}
            <div className="pb-2 shrink-0">
              <GlassInput
                readOnly
                className="pointer-events-none"
                placeholder={t("card:todo_quick_add_placeholder")}
                startContent={<span className="text-muted">＋</span>}
              />
              <p className="text-[10px] text-muted/70 mt-1">
                {t("card:todo_quick_add_hint")}
              </p>
            </div>

            {/* 条目 */}
            <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-1">
              {items.map((item) => (
                <StaticTodoItemRow key={item.id} item={item} />
              ))}
            </div>

            {/* 底部操作 */}
            <div className="flex items-center gap-2 pt-2 shrink-0">
              <GlassButton
                size="sm"
                variant="ghost"
                tabIndex={-1}
                className="pointer-events-none"
              >
                {t("card:todo_list_settings")}
              </GlassButton>
            </div>
          </div>
        </GlassCard>
      </div>

      <GuideMarker />
    </div>
  );
}
