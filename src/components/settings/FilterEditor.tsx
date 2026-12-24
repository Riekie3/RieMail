// Modified for RieMail by Rie Sources. See NOTICE.
import { useState, useEffect, useCallback } from "react";
import { Trash2, Pencil } from "lucide-react";
import { useAccountStore } from "@/stores/accountStore";
import { useRuleDialogStore } from "@/stores/ruleDialogStore";
import { RULES_CHANGED_EVENT } from "@/components/rules/RuleDialog";
import { getLabelsForAccount, type DbLabel } from "@/services/db/labels";
import {
  getFiltersForAccount,
  updateFilter,
  deleteFilter,
  type DbFilterRule,
  type FilterCriteria,
  type FilterActions,
} from "@/services/db/filters";
import { describeRule } from "@/services/filters/ruleText";

export function FilterEditor() {
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const openDialog = useRuleDialogStore((s) => s.open);
  const [filters, setFilters] = useState<DbFilterRule[]>([]);
  const [labels, setLabels] = useState<DbLabel[]>([]);

  const load = useCallback(async () => {
    if (!activeAccountId) return;
    setFilters(await getFiltersForAccount(activeAccountId));
    // Read again each time: the dialog can create a folder
    setLabels(await getLabelsForAccount(activeAccountId));
  }, [activeAccountId]);

  useEffect(() => {
    load();
    window.addEventListener(RULES_CHANGED_EVENT, load);
    return () => window.removeEventListener(RULES_CHANGED_EVENT, load);
  }, [load]);

  const folderName = (id: string) => labels.find((l) => l.id === id)?.name ?? "a missing folder";

  const describe = (filter: DbFilterRule) => {
    try {
      return describeRule(
        JSON.parse(filter.criteria_json) as FilterCriteria,
        JSON.parse(filter.actions_json) as FilterActions,
        folderName,
      );
    } catch {
      return "This rule can't be read";
    }
  };

  const handleDelete = async (id: string) => {
    await deleteFilter(id);
    await load();
  };

  const handleToggleEnabled = async (filter: DbFilterRule) => {
    await updateFilter(filter.id, { isEnabled: filter.is_enabled !== 1 });
    await load();
  };

  return (
    <div className="space-y-3">
      {filters.map((filter) => (
        <div
          key={filter.id}
          className="flex items-center justify-between gap-2 py-2 px-3 bg-bg-secondary rounded-md"
        >
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-text-primary flex items-center gap-2">
              {filter.name}
              {filter.is_enabled !== 1 && (
                <span className="text-[0.625rem] bg-bg-tertiary text-text-tertiary px-1.5 py-0.5 rounded">
                  Disabled
                </span>
              )}
            </div>
            <div className="text-xs text-text-tertiary truncate" title={describe(filter)}>
              {describe(filter)}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => handleToggleEnabled(filter)}
              className={`w-8 h-4 rounded-full transition-colors relative ${
                filter.is_enabled === 1 ? "bg-accent" : "bg-bg-tertiary"
              }`}
              title={filter.is_enabled === 1 ? "Disable" : "Enable"}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-3 h-3 bg-white rounded-full transition-transform shadow ${
                  filter.is_enabled === 1 ? "translate-x-4" : ""
                }`}
              />
            </button>
            <button
              onClick={() => activeAccountId && openDialog({ accountId: activeAccountId, kind: "wizard", rule: filter })}
              title="Edit rule"
              className="p-1 text-text-tertiary hover:text-text-primary"
            >
              <Pencil size={13} />
            </button>
            <button
              onClick={() => handleDelete(filter.id)}
              title="Delete rule"
              className="p-1 text-text-tertiary hover:text-danger"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ))}

      <button
        onClick={() => activeAccountId && openDialog({ accountId: activeAccountId, kind: "wizard" })}
        className="text-xs text-accent hover:text-accent-hover"
      >
        + New rule
      </button>
    </div>
  );
}
